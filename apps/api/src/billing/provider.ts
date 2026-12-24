import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * A recurring-billing provider. Only hosted pages: card numbers never touch this app.
 *   - checkout: a one-off hosted payment for one period (GCash, Maya, cards).
 *   - auto-renew: Maya only, approved on Maya's own page, then charged each period.
 * Webhooks arrive as raw bytes; `parseWebhook` verifies the signature before anything is read.
 */
export interface BillingProvider {
  readonly kind: 'fake' | 'paymongo';
  createCheckout(input: CheckoutInput): Promise<{ ref: string; url: string }>;
  startAutoRenew(input: AutoRenewInput): Promise<{ subscriptionRef: string; customerRef: string; url: string }>;
  cancelAutoRenew(subscriptionRef: string): Promise<void>;
  /** Throws WebhookError when the signature is wrong or the body is not an event. */
  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): BillingEvent;
}

export interface CheckoutInput {
  /** Our billing_payments id; comes back in the webhook as the reference number. */
  paymentId: string;
  amountCentavos: number;
  description: string;
  customerEmail: string | null;
  successUrl: string;
  cancelUrl: string;
}

export interface AutoRenewInput {
  paymentId: string;
  planId: string;
  planName: string;
  interval: 'monthly' | 'yearly';
  amountCentavos: number;
  customer: { email: string | null; name: string };
  returnUrl: string;
}

/** Provider events in our own words. Anything else is stored and ignored. */
export type BillingEvent = { id: string; livemode: boolean } & (
  | { type: 'checkout.paid'; ref: string; reference: string | null; amountCentavos: number; currency: string; method: string | null }
  | { type: 'renewal.paid'; subscriptionRef: string; invoiceRef: string; amountCentavos: number; currency: string }
  | { type: 'renewal.failed'; subscriptionRef: string; invoiceRef: string }
  | { type: 'auto_renew.started'; subscriptionRef: string }
  | { type: 'auto_renew.ended'; subscriptionRef: string; status: string }
  | { type: 'ignored'; providerType: string }
);

export class WebhookError extends Error {}

/**
 * The Paymongo-Signature check. The header we expect is "t=<unix>,te=<hex>,li=<hex>": an
 * HMAC-SHA256 of "<t>.<raw body>" with the endpoint's secret, `te` for test mode and `li` for
 * live. PayMongo's current docs show only the HMAC of the raw body, so a bare hex header is
 * accepted too. Confirm against a real test event before going live (see Phase 4 review).
 */
export function verifyPaymongoSignature(rawBody: string, header: string | undefined, secret: string, livemode: boolean): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(
    header.split(',').map((p) => {
      const i = p.indexOf('=');
      return i < 0 ? [p.trim(), ''] : [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  if (parts.t) {
    const given = livemode ? parts.li : parts.te;
    return Boolean(given) && safeHexEqual(given!, hmac(secret, `${parts.t}.${rawBody}`));
  }
  return safeHexEqual(header.trim(), hmac(secret, rawBody));
}

export function signPaymongoStyle(rawBody: string, secret: string, livemode = false, t = Math.floor(Date.now() / 1000)): string {
  const sig = hmac(secret, `${t}.${rawBody}`);
  return `t=${t},te=${livemode ? '' : sig},li=${livemode ? sig : ''}`;
}

const hmac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('hex');

function safeHexEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
