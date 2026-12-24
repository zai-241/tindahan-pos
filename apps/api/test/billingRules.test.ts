import { describe, expect, it, vi } from 'vitest';
import { addInterval, evaluate, mrrCentavos, planPayment, upgradeCreditDays, type PlanPrice, type SubState } from '../src/billing/lifecycle.js';
import { mapPaymongoEvent, PaymongoProvider } from '../src/billing/paymongo.js';
import { signPaymongoStyle, verifyPaymongoSignature } from '../src/billing/provider.js';
import { createHmac } from 'node:crypto';

const STARTER: PlanPrice = { id: 'starter', name: 'Starter', priceMonthlyCentavos: 49900, priceYearlyCentavos: 499000 };
const GROWTH: PlanPrice = { id: 'growth', name: 'Growth', priceMonthlyCentavos: 99900, priceYearlyCentavos: 999000 };

const base: SubState = {
  planId: 'starter', status: 'active', interval: 'monthly', trialEndsAt: null,
  currentPeriodStart: '2027-03-01T00:00:00.000Z', currentPeriodEnd: '2027-03-31T00:00:00.000Z', cancelAtPeriodEnd: false, pendingPlanId: null,
};

describe('periods', () => {
  it('adds calendar months without spilling into the next month', () => {
    expect(addInterval('2027-01-31T08:00:00.000Z', 'monthly')).toBe('2027-02-28T08:00:00.000Z');
    expect(addInterval('2028-01-31T08:00:00.000Z', 'monthly')).toBe('2028-02-29T08:00:00.000Z');
    expect(addInterval('2028-02-29T08:00:00.000Z', 'yearly')).toBe('2029-02-28T08:00:00.000Z');
    expect(addInterval('2027-12-15T00:00:00.000Z', 'monthly')).toBe('2028-01-15T00:00:00.000Z');
  });
});

describe('trial, grace and read-only', () => {
  const trial: SubState = { ...base, status: 'trialing', trialEndsAt: '2027-03-15T00:00:00.000Z', currentPeriodStart: null, currentPeriodEnd: null };

  it('a running trial has full access', () => {
    expect(evaluate(trial, '2027-03-10T00:00:00.000Z', 7)).toMatchObject({ status: 'trialing', access: 'full', graceEndsAt: null });
  });

  it('an unpaid trial gets 7 days of grace, then goes read-only', () => {
    expect(evaluate(trial, '2027-03-16T00:00:00.000Z', 7)).toMatchObject({ status: 'past_due', access: 'full', graceEndsAt: '2027-03-22T00:00:00.000Z' });
    expect(evaluate(trial, '2027-03-22T00:00:00.000Z', 7)).toMatchObject({ status: 'past_due', access: 'read_only' });
  });

  it('an unpaid paid period does the same', () => {
    expect(evaluate(base, '2027-04-03T00:00:00.000Z', 7)).toMatchObject({ status: 'past_due', access: 'full', graceEndsAt: '2027-04-07T00:00:00.000Z' });
    expect(evaluate(base, '2027-04-08T00:00:00.000Z', 7).access).toBe('read_only');
  });

  it('a cancel takes effect when the paid time ends, with no grace', () => {
    const c = { ...base, cancelAtPeriodEnd: true };
    expect(evaluate(c, '2027-03-30T00:00:00.000Z', 7)).toMatchObject({ status: 'active', access: 'full' });
    expect(evaluate(c, '2027-03-31T00:00:00.000Z', 7)).toMatchObject({ status: 'canceled', access: 'canceled' });
  });

  it('a scheduled downgrade switches the plan when the paid time ends', () => {
    const g = { ...base, planId: 'growth', pendingPlanId: 'starter' };
    expect(evaluate(g, '2027-03-30T00:00:00.000Z', 7).switchToPlanId).toBeNull();
    expect(evaluate(g, '2027-04-01T00:00:00.000Z', 7)).toMatchObject({ switchToPlanId: 'starter', status: 'past_due', access: 'full' });
  });
});

describe('what a payment buys', () => {
  it('upgrade credit: 15 of 30 days of ₱499 left is ₱249.50, which buys 7 whole days of ₱999', () => {
    expect(
      upgradeCreditDays({
        nowIso: '2027-03-16T00:00:00.000Z',
        periodStart: '2027-03-01T00:00:00.000Z',
        periodEnd: '2027-03-31T00:00:00.000Z',
        oldPeriodPriceCentavos: 49900,
        newPeriodPriceCentavos: 99900,
        newPeriodStart: '2027-03-16T00:00:00.000Z',
        newPeriodEnd: '2027-04-15T00:00:00.000Z',
      }),
    ).toEqual({ creditCentavos: 24950, creditDays: 7 });
  });

  it('paying during the trial keeps the rest of the trial', () => {
    const trial: SubState = { ...base, status: 'trialing', trialEndsAt: '2027-03-15T00:00:00.000Z', currentPeriodStart: null, currentPeriodEnd: null };
    expect(planPayment(trial, STARTER, STARTER, 'monthly', '2027-03-05T00:00:00.000Z')).toMatchObject({
      kind: 'after_trial', periodStart: '2027-03-15T00:00:00.000Z', periodEnd: '2027-04-15T00:00:00.000Z',
    });
  });

  it('renewing the same plan early extends from the current end', () => {
    expect(planPayment(base, STARTER, STARTER, 'yearly', '2027-03-20T00:00:00.000Z')).toMatchObject({
      kind: 'extend', periodStart: '2027-03-31T00:00:00.000Z', periodEnd: '2028-03-31T00:00:00.000Z',
    });
  });

  it('upgrading starts now, with the credit added as days', () => {
    const p = planPayment(base, STARTER, GROWTH, 'monthly', '2027-03-16T00:00:00.000Z');
    expect(p).toMatchObject({ kind: 'upgrade', periodStart: '2027-03-16T00:00:00.000Z', creditCentavos: 24950, creditDays: 7 });
    expect(p.periodEnd).toBe('2027-04-23T00:00:00.000Z');
  });

  it('a cheaper plan cannot be bought while paid time is left: it is scheduled instead', () => {
    expect(() => planPayment({ ...base, planId: 'growth' }, GROWTH, STARTER, 'monthly', '2027-03-16T00:00:00.000Z')).toThrow(/starts when your paid time ends/);
  });

  it('after a lapse a payment starts a new period now', () => {
    expect(planPayment({ ...base, status: 'past_due' }, STARTER, STARTER, 'monthly', '2027-04-10T00:00:00.000Z')).toMatchObject({
      kind: 'new_period', periodStart: '2027-04-10T00:00:00.000Z', periodEnd: '2027-05-10T00:00:00.000Z',
    });
  });

  it('MRR counts yearly plans as a twelfth, rounding halves up', () => {
    expect(mrrCentavos([{ priceCentavos: 49900, interval: 'monthly' }, { priceCentavos: 999000, interval: 'yearly' }])).toBe(49900 + 83250);
    expect(mrrCentavos([{ priceCentavos: 18, interval: 'yearly' }])).toBe(2); // 1.5 → 2
  });
});

describe('PayMongo adapter (against the documented API shapes)', () => {
  const secret = 'whsk_test_secret';

  it('accepts the t=/te=/li= signature and a bare HMAC of the body, and nothing else', () => {
    const body = '{"data":{"id":"evt_1"}}';
    expect(verifyPaymongoSignature(body, signPaymongoStyle(body, secret), secret, false)).toBe(true);
    expect(verifyPaymongoSignature(body, signPaymongoStyle(body, secret, true), secret, true)).toBe(true);
    expect(verifyPaymongoSignature(body, signPaymongoStyle(body, secret), secret, true)).toBe(false); // test signature on a live event
    expect(verifyPaymongoSignature(body, createHmac('sha256', secret).update(body).digest('hex'), secret, false)).toBe(true);
    expect(verifyPaymongoSignature(body + ' ', signPaymongoStyle(body, secret), secret, false)).toBe(false);
    expect(verifyPaymongoSignature(body, signPaymongoStyle(body, 'other'), secret, false)).toBe(false);
    expect(verifyPaymongoSignature(body, undefined, secret, false)).toBe(false);
  });

  it('maps a paid checkout session', () => {
    const ev = mapPaymongoEvent({
      data: {
        id: 'evt_9', type: 'event',
        attributes: {
          type: 'checkout_session.payment.paid', livemode: false,
          data: { id: 'cs_1', type: 'checkout_session', attributes: { reference_number: 'pay-1', payment_method_used: 'gcash', payments: [{ attributes: { amount: 49900, currency: 'PHP', status: 'paid' } }] } },
        },
      },
    });
    expect(ev).toEqual({ id: 'evt_9', livemode: false, type: 'checkout.paid', ref: 'cs_1', reference: 'pay-1', amountCentavos: 49900, currency: 'PHP', method: 'gcash' });
  });

  it('creates a hosted checkout with Basic auth, centavos and our reference number', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { id: 'cs_1', attributes: { checkout_url: 'https://checkout.paymongo.com/cs_1' } } }), { status: 200 }));
    const pm = new PaymongoProvider({ secretKey: 'sk_test_abc', webhookSecret: secret, methods: ['gcash', 'paymaya', 'card'], plans: { get: async () => null, set: async () => {} }, fetch: fetchMock as never });
    const r = await pm.createCheckout({ paymentId: 'pay-1', amountCentavos: 49900, description: 'Starter plan, 1 month', customerEmail: 'o@example.test', successUrl: 'https://app/s', cancelUrl: 'https://app/c' });
    expect(r).toEqual({ ref: 'cs_1', url: 'https://checkout.paymongo.com/cs_1' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe('https://api.paymongo.com/v1/checkout_sessions');
    expect(init.headers.authorization).toBe(`Basic ${Buffer.from('sk_test_abc:').toString('base64')}`);
    expect(init.headers['idempotency-key']).toBe('checkout-pay-1');
    const sent = JSON.parse(String(init.body)).data.attributes;
    expect(sent).toMatchObject({
      line_items: [{ name: 'Starter plan, 1 month', amount: 49900, currency: 'PHP', quantity: 1 }],
      payment_method_types: ['gcash', 'paymaya', 'card'],
      reference_number: 'pay-1',
      success_url: 'https://app/s',
      cancel_url: 'https://app/c',
    });
    expect(JSON.stringify(sent)).not.toMatch(/card_number|cvc/);
  });

  it('Maya auto-renew: customer, plan, subscription, Maya method, then Maya\'s own approval page', async () => {
    const calls: string[] = [];
    const replies: Record<string, unknown> = {
      'POST /v1/customers': { data: { id: 'cus_1' } },
      'POST /v1/subscriptions/plans': { data: { id: 'plan_1' } },
      'POST /v1/subscriptions': { data: { id: 'sub_1', attributes: { latest_invoice: { payment_intent: { id: 'pi_1' } } } } },
      'POST /v1/payment_methods': { data: { id: 'pm_1' } },
      'POST /v1/payment_intents/pi_1/attach': { data: { attributes: { next_action: { type: 'redirect', redirect: { url: 'https://maya.example/approve' } } } } },
    };
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const key = `${init.method} ${new URL(url).pathname}`;
      calls.push(key);
      return new Response(JSON.stringify(replies[key] ?? {}), { status: 200 });
    });
    const stored: string[] = [];
    const pm = new PaymongoProvider({ secretKey: 'sk_test_abc', webhookSecret: secret, methods: ['gcash'], plans: { get: async () => null, set: async (_k, id) => void stored.push(id) }, fetch: fetchMock as never });
    const r = await pm.startAutoRenew({ paymentId: 'p1', planId: 'starter', planName: 'Starter', interval: 'monthly', amountCentavos: 49900, customer: { email: 'o@example.test', name: 'Juan dela Cruz' }, returnUrl: 'https://app/back' });
    expect(r).toEqual({ subscriptionRef: 'sub_1', customerRef: 'cus_1', url: 'https://maya.example/approve' });
    expect(calls).toEqual(['POST /v1/customers', 'POST /v1/subscriptions/plans', 'POST /v1/subscriptions', 'POST /v1/payment_methods', 'POST /v1/payment_intents/pi_1/attach']);
    expect(stored).toEqual(['plan_1']);
    const pmBody = JSON.parse(String((fetchMock.mock.calls[3] as unknown as [string, RequestInit])[1].body)).data.attributes;
    expect(pmBody.type).toBe('paymaya');
  });
});
