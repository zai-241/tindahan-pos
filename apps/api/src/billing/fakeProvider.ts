import { randomUUID } from 'node:crypto';
import { mapPaymongoEvent } from './paymongo.js';
import { signPaymongoStyle, verifyPaymongoSignature, WebhookError, type AutoRenewInput, type BillingEvent, type BillingProvider, type CheckoutInput } from './provider.js';

/**
 * Development and test stand-in for PayMongo. Its "hosted page" is a small page on this API
 * (/fake-pay/...), and its webhooks use PayMongo's envelope and signature, so the real
 * verification and event mapping run on every test payment. Refused in production.
 */
export class FakeProvider implements BillingProvider {
  readonly kind = 'fake' as const;
  readonly canceled: string[] = [];

  constructor(
    private readonly apiPublicUrl: string,
    readonly webhookSecret: string,
  ) {}

  async createCheckout(input: CheckoutInput): Promise<{ ref: string; url: string }> {
    return { ref: `cs_fake_${input.paymentId}`, url: `${this.apiPublicUrl}/fake-pay/${input.paymentId}` };
  }

  async startAutoRenew(input: AutoRenewInput): Promise<{ subscriptionRef: string; customerRef: string; url: string }> {
    return { subscriptionRef: `sub_fake_${input.paymentId}`, customerRef: `cus_fake_${input.paymentId}`, url: `${this.apiPublicUrl}/fake-pay/${input.paymentId}` };
  }

  async cancelAutoRenew(subscriptionRef: string): Promise<void> {
    this.canceled.push(subscriptionRef);
  }

  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): BillingEvent {
    if (!verifyPaymongoSignature(rawBody, headers['paymongo-signature'], this.webhookSecret, false)) {
      throw new WebhookError('Signature does not match');
    }
    try {
      return mapPaymongoEvent(JSON.parse(rawBody));
    } catch (e) {
      if (e instanceof WebhookError) throw e;
      throw new WebhookError('Body is not JSON');
    }
  }

  /** A signed webhook exactly as PayMongo would send it. */
  sign(envelope: unknown): { body: string; headers: Record<string, string> } {
    const body = JSON.stringify(envelope);
    return { body, headers: { 'paymongo-signature': signPaymongoStyle(body, this.webhookSecret), 'content-type': 'application/json' } };
  }
}

const envelope = (type: string, data: unknown, eventId = `evt_${randomUUID().replace(/-/g, '')}`) => ({
  data: { id: eventId, type: 'event', attributes: { type, livemode: false, created_at: Math.floor(Date.now() / 1000), data } },
});

export function checkoutPaidEvent(args: { checkoutRef: string; paymentId: string; amountCentavos: number; method?: string; eventId?: string }) {
  return envelope(
    'checkout_session.payment.paid',
    {
      id: args.checkoutRef,
      type: 'checkout_session',
      attributes: {
        reference_number: args.paymentId,
        metadata: { payment_id: args.paymentId },
        status: 'active',
        payment_method_used: args.method ?? 'gcash',
        payments: [{ id: `pay_${args.paymentId}`, attributes: { amount: args.amountCentavos, currency: 'PHP', status: 'paid' } }],
      },
    },
    args.eventId,
  );
}

export function subscriptionActivatedEvent(subscriptionRef: string, eventId?: string) {
  return envelope('subscription.activated', { id: subscriptionRef, type: 'subscription', attributes: { status: 'active' } }, eventId);
}

export function invoicePaidEvent(args: { subscriptionRef: string; invoiceRef: string; amountCentavos: number; eventId?: string }) {
  return envelope(
    'subscription.invoice.paid',
    { id: args.invoiceRef, type: 'invoice', attributes: { amount: args.amountCentavos, currency: 'PHP', status: 'paid', resource_id: args.subscriptionRef } },
    args.eventId,
  );
}

export function invoiceFailedEvent(args: { subscriptionRef: string; invoiceRef: string; eventId?: string }) {
  return envelope(
    'subscription.invoice.payment_failed',
    { id: args.invoiceRef, type: 'invoice', attributes: { status: 'open', resource_id: args.subscriptionRef } },
    args.eventId,
  );
}

export function subscriptionEndedEvent(subscriptionRef: string, status = 'cancelled', eventId?: string) {
  return envelope('subscription.updated', { id: subscriptionRef, type: 'subscription', attributes: { status } }, eventId);
}
