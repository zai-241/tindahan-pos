import { verifyPaymongoSignature, WebhookError, type AutoRenewInput, type BillingEvent, type BillingProvider, type CheckoutInput } from './provider.js';

/** Where the PayMongo plan id for one of our plans at one price is remembered. */
export interface ProviderPlanStore {
  get(key: { planId: string; interval: string; amountCentavos: number }): Promise<string | null>;
  set(key: { planId: string; interval: string; amountCentavos: number }, providerPlanId: string): Promise<void>;
}

export interface PaymongoConfig {
  secretKey: string;
  webhookSecret: string;
  /** Payment methods offered on the hosted checkout page, e.g. gcash,paymaya,card,qrph. */
  methods: string[];
  plans: ProviderPlanStore;
  baseUrl?: string;
  fetch?: typeof fetch;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * PayMongo, built from its published API docs (December 2026). Not yet run against a real
 * PayMongo test account: the first real test event will confirm the webhook signature format
 * and the subscription response shapes (see docs/phase-4/REVIEW.md).
 */
export class PaymongoProvider implements BillingProvider {
  readonly kind = 'paymongo' as const;
  private readonly base: string;
  private readonly http: typeof fetch;

  constructor(private readonly cfg: PaymongoConfig) {
    if (!cfg.secretKey.startsWith('sk_')) throw new Error('PAYMONGO_SECRET_KEY must be a secret key (sk_...)');
    this.base = cfg.baseUrl ?? 'https://api.paymongo.com';
    this.http = cfg.fetch ?? fetch;
  }

  private async call(method: string, path: string, attributes?: Json, idempotencyKey?: string): Promise<Json> {
    const res = await this.http(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Basic ${Buffer.from(`${this.cfg.secretKey}:`).toString('base64')}`,
        accept: 'application/json',
        ...(attributes ? { 'content-type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey.slice(0, 255) } : {}),
      },
      body: attributes ? JSON.stringify({ data: { attributes } }) : undefined,
    });
    const text = await res.text();
    let body: Json = {};
    try {
      body = text ? (JSON.parse(text) as Json) : {};
    } catch {
      /* plain-text error such as a 429 */
    }
    if (!res.ok) {
      const detail = Array.isArray(body.errors) ? body.errors.map((e: Json) => e.detail ?? e.code).join('; ') : text.slice(0, 200);
      throw new Error(`PayMongo ${method} ${path} failed (${res.status}): ${detail}`);
    }
    return body;
  }

  async createCheckout(input: CheckoutInput): Promise<{ ref: string; url: string }> {
    const body = await this.call(
      'POST',
      '/v1/checkout_sessions',
      {
        line_items: [{ name: input.description, amount: input.amountCentavos, currency: 'PHP', quantity: 1 }],
        payment_method_types: this.cfg.methods,
        description: input.description,
        reference_number: input.paymentId,
        metadata: { payment_id: input.paymentId },
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        send_email_receipt: Boolean(input.customerEmail),
        ...(input.customerEmail ? { billing: { email: input.customerEmail } } : {}),
      },
      `checkout-${input.paymentId}`,
    );
    const url = body.data?.attributes?.checkout_url;
    if (!body.data?.id || typeof url !== 'string') throw new Error('PayMongo checkout session had no checkout_url');
    return { ref: String(body.data.id), url };
  }

  /** Maya auto-renew: customer → plan → subscription → Maya approval page for the first invoice. */
  async startAutoRenew(input: AutoRenewInput): Promise<{ subscriptionRef: string; customerRef: string; url: string }> {
    const [first, ...rest] = input.customer.name.trim().split(/\s+/);
    const customer = await this.call(
      'POST',
      '/v1/customers',
      { first_name: first || 'Owner', last_name: rest.join(' ') || '-', email: input.customer.email ?? undefined },
      `customer-${input.paymentId}`,
    );
    const customerRef = String(customer.data?.id ?? '');

    const key = { planId: input.planId, interval: input.interval, amountCentavos: input.amountCentavos };
    let planRef = await this.cfg.plans.get(key);
    if (!planRef) {
      const plan = await this.call('POST', '/v1/subscriptions/plans', {
        name: `${input.planName} (${input.interval})`,
        description: `${input.planName} plan, billed ${input.interval}`,
        amount: input.amountCentavos,
        currency: 'PHP',
        interval: input.interval,
        interval_count: 1,
        metadata: { plan_id: input.planId },
      });
      planRef = String(plan.data?.id ?? '');
      if (!planRef) throw new Error('PayMongo plan had no id');
      await this.cfg.plans.set(key, planRef);
    }

    const sub = await this.call('POST', '/v1/subscriptions', { plan_id: planRef, customer_id: customerRef }, `subscription-${input.paymentId}`);
    const subscriptionRef = String(sub.data?.id ?? '');
    const intentId =
      sub.data?.attributes?.latest_invoice?.payment_intent?.id ?? sub.data?.attributes?.latest_invoice?.payment_intent_id;
    if (!subscriptionRef || !intentId) throw new Error('PayMongo subscription had no first invoice to pay');

    const pm = await this.call('POST', '/v1/payment_methods', {
      type: 'paymaya',
      billing: { name: input.customer.name, ...(input.customer.email ? { email: input.customer.email } : {}) },
    });
    const attached = await this.call('POST', `/v1/payment_intents/${encodeURIComponent(String(intentId))}/attach`, {
      payment_method: pm.data?.id,
      return_url: input.returnUrl,
    });
    const url = attached.data?.attributes?.next_action?.redirect?.url;
    if (typeof url !== 'string') throw new Error('PayMongo did not return a Maya approval page');
    return { subscriptionRef, customerRef, url };
  }

  async cancelAutoRenew(subscriptionRef: string): Promise<void> {
    await this.call('DELETE', `/v1/subscriptions/${encodeURIComponent(subscriptionRef)}`);
  }

  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): BillingEvent {
    let envelope: Json;
    try {
      envelope = JSON.parse(rawBody) as Json;
    } catch {
      throw new WebhookError('Body is not JSON');
    }
    const attrs = envelope?.data?.attributes ?? {};
    const livemode = attrs.livemode === true;
    if (!verifyPaymongoSignature(rawBody, headers['paymongo-signature'], this.cfg.webhookSecret, livemode)) {
      throw new WebhookError('Signature does not match');
    }
    return mapPaymongoEvent(envelope);
  }
}

/** PayMongo event envelope → our event. Exported for tests. */
export function mapPaymongoEvent(envelope: Json): BillingEvent {
  const id = String(envelope?.data?.id ?? '');
  if (!id) throw new WebhookError('Event has no id');
  const attrs = envelope.data.attributes ?? {};
  const livemode = attrs.livemode === true;
  const type = String(attrs.type ?? '');
  const res = attrs.data ?? {};
  const r = res.attributes ?? {};

  switch (type) {
    case 'checkout_session.payment.paid': {
      const payments: Json[] = Array.isArray(r.payments) ? r.payments : [];
      const paid = payments.find((p) => p?.attributes?.status === 'paid') ?? payments[0];
      const amount = paid?.attributes?.amount ?? r.payment_intent?.attributes?.amount;
      return {
        id,
        livemode,
        type: 'checkout.paid',
        ref: String(res.id ?? ''),
        reference: r.reference_number ?? r.metadata?.payment_id ?? null,
        amountCentavos: Number(amount),
        currency: String(paid?.attributes?.currency ?? r.payment_intent?.attributes?.currency ?? ''),
        method: r.payment_method_used ?? paid?.attributes?.source?.type ?? null,
      };
    }
    case 'subscription.invoice.paid':
      return {
        id,
        livemode,
        type: 'renewal.paid',
        subscriptionRef: String(r.subscription_id ?? r.resource_id ?? ''),
        invoiceRef: String(res.id ?? ''),
        amountCentavos: Number(r.amount),
        currency: String(r.currency ?? ''),
      };
    case 'subscription.invoice.payment_failed':
      return { id, livemode, type: 'renewal.failed', subscriptionRef: String(r.subscription_id ?? r.resource_id ?? ''), invoiceRef: String(res.id ?? '') };
    case 'subscription.activated':
      return { id, livemode, type: 'auto_renew.started', subscriptionRef: String(res.id ?? '') };
    case 'subscription.unpaid':
      return { id, livemode, type: 'auto_renew.ended', subscriptionRef: String(res.id ?? ''), status: 'unpaid' };
    case 'subscription.updated':
      if (['cancelled', 'incomplete_cancelled', 'unpaid'].includes(String(r.status))) {
        return { id, livemode, type: 'auto_renew.ended', subscriptionRef: String(res.id ?? ''), status: String(r.status) };
      }
      return { id, livemode, type: 'ignored', providerType: type };
    default:
      return { id, livemode, type: 'ignored', providerType: type };
  }
}
