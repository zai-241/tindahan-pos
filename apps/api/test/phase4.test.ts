import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkoutPaidEvent, invoiceFailedEvent, invoicePaidEvent } from '../src/billing/fakeProvider.js';
import { makeHarness } from './helpers.js';

type Harness = Awaited<ReturnType<typeof makeHarness>>;
let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(() => h.cleanup());

const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, any> }); // eslint-disable-line @typescript-eslint/no-explicit-any

const status = async (subject: string) => (await json(await h.call(subject, 'GET', '/api/billing/status'))).body;

/** Owner starts a checkout and "pays" on the test page, the way a shop owner would. */
async function pay(subject: string, planId: string, interval: 'monthly' | 'yearly' = 'monthly') {
  const start = await json(await h.call(subject, 'POST', '/api/billing/checkout', { planId, interval }));
  expect(start.status).toBe(201);
  expect(start.body.url).toBe(`http://api.test/fake-pay/${start.body.paymentId}`);
  const done = await h.app.request(`/fake-pay/${start.body.paymentId}`, { method: 'POST', body: new URLSearchParams({ outcome: 'pay' }) });
  expect(done.status).toBe(303);
  expect(done.headers.get('location')).toBe(`http://app.test/manage/billing?payment=${start.body.paymentId}`);
  return start.body.paymentId as string;
}

async function signed(envelope: unknown) {
  const s = h.fake.sign(envelope);
  return h.app.request('/webhooks/fake', { method: 'POST', headers: s.headers, body: s.body });
}

const tryWrite = (subject: string) => h.call(subject, 'POST', '/api/orders', {});

describe('trial', () => {
  it('a new business starts a 14-day trial on the plan picked at signup', async () => {
    const res = await h.call('owner-a', 'POST', '/account/businesses', {
      businessName: 'Kape ni Ana', businessType: 'cafe', ownerName: 'Ana', ownerPin: '2580',
      tax: { vatRegistered: false, pricesIncludeVat: true }, sampleMenu: false, planId: 'starter',
    });
    expect(res.status).toBe(201);
    const s = await status('owner-a');
    expect(s).toMatchObject({ hasPlan: true, status: 'trialing', access: 'full', daysLeft: 14, plan: { id: 'starter', priceMonthlyCentavos: 49900 } });
    expect(s.entitlements.limits).toEqual({ branches: 1, devices: 1, users: 3, items: 200 });
  });

  it('signup refuses a plan that is not on offer, and offers the three plans', async () => {
    const plans = (await json(await h.call('owner-b', 'GET', '/account/plans'))).body;
    expect(plans.trialDays).toBe(14);
    expect(plans.plans.map((p: { id: string; priceMonthlyCentavos: number; priceYearlyCentavos: number }) => [p.id, p.priceMonthlyCentavos, p.priceYearlyCentavos])).toEqual([
      ['starter', 49900, 499000], ['growth', 99900, 999000], ['pro', 199900, 1999000],
    ]);
    const res = await h.call('owner-b', 'POST', '/account/businesses', {
      businessName: 'Shop B', businessType: 'cafe', ownerName: 'B', ownerPin: '2580', tax: { vatRegistered: false, pricesIncludeVat: true }, sampleMenu: false, planId: 'gold',
    });
    expect(res.status).toBe(400);
    expect((await h.control.db.execute('SELECT COUNT(*) AS n FROM tenants')).rows[0]!.n).toBe(0);
  });

  it('during the trial the owner can switch plans for free', async () => {
    await h.provision('trial-switch', 'owner-t', { planId: 'growth' });
    expect((await json(await h.call('owner-t', 'POST', '/api/billing/change-plan', { planId: 'pro' }))).body).toEqual({ applied: 'now' });
    expect((await status('owner-t')).plan.id).toBe('pro');
  });
});

describe('entitlements (one check, enforced by the API)', () => {
  it('#9: a Starter business is blocked from a 2nd register with an upgrade message', async () => {
    await h.provision('starter-shop', 'owner-s', { planId: 'starter' });
    expect((await h.call('owner-s', 'POST', '/api/devices', { name: 'Counter' })).status).toBe(201);
    const second = await json(await h.call('owner-s', 'POST', '/api/devices', { name: 'Second' }));
    expect(second.status).toBe(402);
    expect(second.body).toMatchObject({ code: 'plan_limit', key: 'devices', limit: 1, planName: 'Starter', error: 'Your Starter plan allows 1 register. Upgrade to add another.' });
  });

  it('Starter allows 3 staff including the owner', async () => {
    await h.provision('starter-staff', 'owner-s', { planId: 'starter' });
    const add = (name: string) => h.call('owner-s', 'PUT', `/api/members/${randomUUID()}`, { name, role: 'cashier', pin: '7391' });
    expect((await add('Ana')).status).toBe(201);
    expect((await add('Ben')).status).toBe(201);
    const third = await json(await add('Cel'));
    expect(third.status).toBe(402);
    expect(third.body.error).toBe('Your Starter plan allows 3 staff members. Upgrade to add another.');
  });

  it('menu items count against the plan, and a business over its limit keeps everything', async () => {
    const tenantId = await h.provision('item-limit', 'owner-i', { planId: 'starter', sampleMenu: true });
    await h.control.db.execute(`UPDATE plans SET limits_json = '{"devices":1,"users":3,"items":1}' WHERE id = 'starter'`);
    const s = await status('owner-i');
    expect(s.usage.items).toBeGreaterThan(1);
    expect(s.over).toEqual([{ key: 'items', limit: 1, used: s.usage.items }]);
    const db = await h.openTenant(tenantId);
    const categoryId = String((await db.execute('SELECT id FROM categories LIMIT 1')).rows[0]!.id);
    db.close();
    const res = await json(
      await h.call('owner-i', 'PUT', `/api/catalog/items/${randomUUID()}`, {
        categoryId, name: 'Ube Latte', variants: [{ id: randomUUID(), name: '', priceCentavos: 12000 }], modifierGroupIds: [], soldOut: false, active: true,
      }),
    );
    expect(res.status).toBe(402);
    expect(res.body.code).toBe('plan_limit');
    // Nothing was removed.
    expect((await status('owner-i')).usage.items).toBe(s.usage.items);
  });
});

describe('paying on the hosted page', () => {
  it('a test payment during the trial keeps the trial and adds a paid month after it', async () => {
    await h.provision('pay-shop', 'owner-p', { planId: 'starter' });
    const before = await status('owner-p');
    const paymentId = await pay('owner-p', 'starter');
    const after = await status('owner-p');
    expect(after).toMatchObject({ status: 'active', access: 'full', interval: 'monthly' });
    expect(new Date(after.paidThrough).getTime()).toBeGreaterThan(new Date(before.trialEndsAt).getTime() + 27 * 86_400_000);
    const p = (await json(await h.call('owner-p', 'GET', `/api/billing/payments/${paymentId}`))).body.payment;
    expect(p).toMatchObject({ status: 'paid', amount_centavos: 49900, method: 'gcash', period_start: before.trialEndsAt });
  });

  it('webhooks are idempotent: the same event twice, or a resend with a new id, pays once', async () => {
    const tenantId = await h.provision('idem-shop', 'owner-x', { planId: 'starter' });
    h.clock.advanceDays(30); // trial over, so the payment starts a period now
    const start = (await json(await h.call('owner-x', 'POST', '/api/billing/checkout', { planId: 'starter', interval: 'monthly' }))).body;
    const ref = String((await h.control.db.execute({ sql: 'SELECT provider_ref FROM billing_payments WHERE id = ?', args: [start.paymentId] })).rows[0]!.provider_ref);
    const event = checkoutPaidEvent({ checkoutRef: ref, paymentId: start.paymentId, amountCentavos: 49900, eventId: 'evt_same' });

    expect((await json(await signed(event))).body).toEqual({ received: true, duplicate: false });
    const end1 = (await status('owner-x')).paidThrough;
    expect((await json(await signed(event))).body).toEqual({ received: true, duplicate: true });
    expect((await json(await signed(checkoutPaidEvent({ checkoutRef: ref, paymentId: start.paymentId, amountCentavos: 49900, eventId: 'evt_resend' })))).body.duplicate).toBe(false);
    expect((await status('owner-x')).paidThrough).toBe(end1);
    const paid = await h.control.db.execute({ sql: "SELECT COUNT(*) AS n FROM billing_payments WHERE tenant_id = ? AND status = 'paid'", args: [tenantId] });
    expect(Number(paid.rows[0]!.n)).toBe(1);
  });

  it('a webhook with a bad signature is refused and stores nothing', async () => {
    await h.provision('sig-shop', 'owner-g', { planId: 'starter' });
    const start = (await json(await h.call('owner-g', 'POST', '/api/billing/checkout', { planId: 'starter', interval: 'monthly' }))).body;
    const body = JSON.stringify(checkoutPaidEvent({ checkoutRef: 'x', paymentId: start.paymentId, amountCentavos: 49900 }));
    const res = await h.app.request('/webhooks/fake', { method: 'POST', headers: { 'paymongo-signature': 't=1,te=deadbeef,li=' }, body });
    expect(res.status).toBe(400);
    expect((await h.control.db.execute('SELECT COUNT(*) AS n FROM billing_events')).rows[0]!.n).toBe(0);
    expect((await h.app.request('/webhooks/paymongo', { method: 'POST', body })).status).toBe(404); // only the configured provider's path exists
  });

  it('a payment for the wrong amount is flagged and buys nothing', async () => {
    await h.provision('amount-shop', 'owner-m', { planId: 'starter' });
    h.clock.advanceDays(30);
    const start = (await json(await h.call('owner-m', 'POST', '/api/billing/checkout', { planId: 'starter', interval: 'monthly' }))).body;
    await signed(checkoutPaidEvent({ checkoutRef: 'cs_x', paymentId: start.paymentId, amountCentavos: 100 }));
    const p = (await json(await h.call('owner-m', 'GET', `/api/billing/payments/${start.paymentId}`))).body.payment;
    expect(p.status).toBe('mismatch');
    expect((await status('owner-m')).status).toBe('past_due');
  });

  it('only the owner sees prices and pays; everyone sees the plan status', async () => {
    await h.provision('roles-shop', 'owner-r', { planId: 'growth' });
    const reg = (await json(await h.call('owner-r', 'POST', '/api/devices', { name: 'Counter' }))).body;
    const ownerMemberId = (await json(await h.call('owner-r', 'GET', '/api/me'))).body.member.id;
    await h.call('owner-r', 'PUT', `/api/members/${ownerMemberId}/pin`, { pin: '2580' });
    const cashierId = randomUUID();
    await h.call('owner-r', 'PUT', `/api/members/${cashierId}`, { name: 'Ana', role: 'cashier', pin: '7391' });
    const login = (await json(await h.withToken(reg.deviceToken, 'POST', '/device/login', { memberId: cashierId, pin: '7391' }))).body;
    expect((await h.withToken(login.token, 'GET', '/api/billing/status')).status).toBe(200);
    expect((await h.withToken(login.token, 'GET', '/api/billing')).status).toBe(403);
    expect((await h.withToken(login.token, 'POST', '/api/billing/checkout', { planId: 'pro', interval: 'monthly' })).status).toBe(403);
  });
});

describe('#10 lapse: grace, then read-only, then paying reopens', () => {
  it('runs the whole path', async () => {
    const tenantId = await h.provision('lapse-shop', 'owner-l', { planId: 'starter' });
    expect((await tryWrite('owner-l')).status).not.toBe(403);

    h.clock.advanceDays(15); // trial over: 7 days of grace, still selling
    let s = await status('owner-l');
    expect(s).toMatchObject({ status: 'past_due', access: 'full' });
    expect(s.graceEndsAt).toBeTruthy();
    expect((await tryWrite('owner-l')).status).not.toBe(403);

    h.clock.advanceDays(7); // grace over
    s = await status('owner-l');
    expect(s.access).toBe('read_only');
    const blocked = await json(await tryWrite('owner-l'));
    expect(blocked).toMatchObject({ status: 403, body: { code: 'read_only' } });
    expect((await h.control.getTenant(tenantId))!.status).toBe('read_only');
    // Reports, receipts and the billing page still work.
    expect((await h.call('owner-l', 'GET', '/api/orders')).status).toBe(200);
    expect((await h.call('owner-l', 'GET', '/api/billing')).status).toBe(200);

    // Paying is allowed while read-only, and reopens the shop at once.
    await pay('owner-l', 'starter');
    expect((await status('owner-l')).access).toBe('full');
    expect((await tryWrite('owner-l')).status).not.toBe(403);
    expect((await h.control.getTenant(tenantId))!.status).toBe('active');
  });

  it('the periodic sweep lapses businesses nobody is using', async () => {
    const tenantId = await h.provision('quiet-shop', 'owner-q', { planId: 'starter' });
    h.clock.advanceDays(22);
    expect(await h.billing.sweep()).toMatchObject({ checked: 1 });
    expect((await h.control.getTenant(tenantId))!.status).toBe('read_only');
  });
});

describe('changing plans', () => {
  it('upgrade mid-month starts now and turns unused days into extra days', async () => {
    await h.provision('up-shop', 'owner-u', { planId: 'starter' });
    h.clock.advanceDays(14.5);
    await pay('owner-u', 'starter'); // new period from now
    h.clock.advanceDays(15);
    const q = (await json(await h.call('owner-u', 'GET', '/api/billing/quote?planId=growth&interval=monthly'))).body;
    expect(q).toMatchObject({ kind: 'upgrade', amountCentavos: 99900 });
    expect(q.creditDays).toBeGreaterThanOrEqual(7);
    expect(q.creditDays).toBeLessThanOrEqual(8);
    await pay('owner-u', 'growth');
    const s = await status('owner-u');
    expect(s.plan.id).toBe('growth');
    expect(s.entitlements.limits.devices).toBe(3);
    const days = (new Date(s.paidThrough).getTime() - h.clock.now().getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(28 + q.creditDays - 1);
  });

  it('downgrade waits for the end of the paid period; the extra registers stay', async () => {
    await h.provision('down-shop', 'owner-d', { planId: 'growth' });
    h.clock.advanceDays(15);
    await pay('owner-d', 'growth');
    for (const name of ['One', 'Two']) expect((await h.call('owner-d', 'POST', '/api/devices', { name })).status).toBe(201);

    const paidCheaper = await json(await h.call('owner-d', 'POST', '/api/billing/checkout', { planId: 'starter', interval: 'monthly' }));
    expect(paidCheaper).toMatchObject({ status: 409, body: { code: 'downgrade_at_period_end' } });
    expect((await json(await h.call('owner-d', 'POST', '/api/billing/change-plan', { planId: 'starter' }))).body).toEqual({ applied: 'at_period_end' });
    expect((await status('owner-d'))).toMatchObject({ plan: { id: 'growth' }, pendingPlan: { id: 'starter' } });

    h.clock.advanceDays(32);
    const s = await status('owner-d');
    expect(s).toMatchObject({ plan: { id: 'starter' }, status: 'past_due', access: 'full', pendingPlan: null });
    expect(s.over).toEqual([{ key: 'devices', limit: 1, used: 2 }]);
    expect((await h.call('owner-d', 'GET', '/api/devices')).status).toBe(200);
    expect((await h.call('owner-d', 'POST', '/api/devices', { name: 'Three' })).status).toBe(402);
  });

  it('cancel keeps everything until the paid time ends, can be undone, then goes read-only with no refund', async () => {
    const tenantId = await h.provision('cancel-shop', 'owner-c', { planId: 'starter' });
    h.clock.advanceDays(15);
    await pay('owner-c', 'starter');
    expect((await h.call('owner-c', 'POST', '/api/billing/cancel')).status).toBe(200);
    expect(await status('owner-c')).toMatchObject({ access: 'full', cancelAtPeriodEnd: true });
    expect((await h.call('owner-c', 'POST', '/api/billing/resume')).status).toBe(200);
    expect((await status('owner-c')).cancelAtPeriodEnd).toBe(false);
    await h.call('owner-c', 'POST', '/api/billing/cancel');

    h.clock.advanceDays(32);
    expect(await status('owner-c')).toMatchObject({ status: 'canceled', access: 'canceled' });
    const tenant = (await h.control.db.execute({ sql: 'SELECT status, read_only_until FROM tenants WHERE id = ?', args: [tenantId] })).rows[0]!;
    expect(tenant.status).toBe('canceled');
    expect(tenant.read_only_until).toBeTruthy();
    expect((await json(await tryWrite('owner-c'))).body.code).toBe('read_only');
    expect((await h.call('owner-c', 'GET', '/api/orders')).status).toBe(200);
    const refunds = await h.control.db.execute("SELECT COUNT(*) AS n FROM control_audit WHERE action LIKE '%refund%'");
    expect(Number(refunds.rows[0]!.n)).toBe(0);
  });
});

describe('Maya auto-renew', () => {
  const rows = async () => (await h.control.db.execute('SELECT kind, status FROM billing_payments ORDER BY created_at, kind')).rows.map((r) => [r.kind, r.status]);

  it('a failed renewal is listed as failed, and a later successful retry of that invoice still pays for the period', async () => {
    await h.provision('retry-shop', 'owner-r', { planId: 'starter' });
    h.clock.advanceDays(15);
    const start = (await json(await h.call('owner-r', 'POST', '/api/billing/auto-renew', { planId: 'starter', interval: 'monthly' }))).body;
    await h.app.request(`/fake-pay/${start.paymentId}`, { method: 'POST', body: new URLSearchParams({ outcome: 'pay' }) });
    const firstEnd = (await status('owner-r')).paidThrough;
    const ref = String((await h.control.db.execute("SELECT provider_ref FROM subscriptions WHERE renewal = 'auto'")).rows[0]!.provider_ref);

    h.clock.advanceDays(32);
    expect((await signed(invoiceFailedEvent({ subscriptionRef: ref, invoiceRef: 'in_r' }))).status).toBe(200);
    expect(await rows()).toEqual([['auto_start', 'paid'], ['renewal', 'failed']]);
    expect((await status('owner-r')).paidThrough).toBe(firstEnd);

    await signed(invoicePaidEvent({ subscriptionRef: ref, invoiceRef: 'in_r', amountCentavos: 49900 }));
    expect(await rows()).toEqual([['auto_start', 'paid'], ['renewal', 'paid']]);
    const after = await status('owner-r');
    expect(after).toMatchObject({ status: 'active', access: 'full' });
    expect(after.paidThrough > firstEnd).toBe(true);

    // A late "failed" for an invoice that was already paid changes nothing.
    await signed(invoiceFailedEvent({ subscriptionRef: ref, invoiceRef: 'in_r' }));
    expect(await rows()).toEqual([['auto_start', 'paid'], ['renewal', 'paid']]);
    expect((await status('owner-r')).paidThrough).toBe(after.paidThrough);
  });

  it('a failed first charge that is collected later becomes the paid one', async () => {
    await h.provision('first-shop', 'owner-f', { planId: 'starter' });
    h.clock.advanceDays(15);
    const start = (await json(await h.call('owner-f', 'POST', '/api/billing/auto-renew', { planId: 'starter', interval: 'monthly' }))).body;
    const ref = `sub_fake_${start.paymentId}`;
    await signed(invoiceFailedEvent({ subscriptionRef: ref, invoiceRef: 'in_f' }));
    expect(await rows()).toEqual([['auto_start', 'failed']]);
    await signed(invoicePaidEvent({ subscriptionRef: ref, invoiceRef: 'in_f', amountCentavos: 49900 }));
    expect(await rows()).toEqual([['auto_start', 'paid']]);
    expect(await status('owner-f')).toMatchObject({ status: 'active', renewal: 'auto' });
  });

  it('first period on Maya\'s page, then each renewal charge extends the plan', async () => {
    await h.provision('auto-shop', 'owner-y', { planId: 'starter' });
    h.clock.advanceDays(15);
    const start = (await json(await h.call('owner-y', 'POST', '/api/billing/auto-renew', { planId: 'starter', interval: 'monthly' }))).body;
    expect((await h.app.request(`/fake-pay/${start.paymentId}`, { method: 'POST', body: new URLSearchParams({ outcome: 'pay' }) })).status).toBe(303);
    let s = await status('owner-y');
    expect(s).toMatchObject({ status: 'active', renewal: 'auto' });
    const firstEnd = s.paidThrough;

    expect((await json(await h.call('owner-y', 'POST', '/api/billing/checkout', { planId: 'starter', interval: 'monthly' }))).body.code).toBe('auto_renew_on');

    h.clock.advanceDays(31); // PayMongo charges Maya at the period end
    const sub = (await h.control.db.execute("SELECT provider_ref FROM subscriptions WHERE renewal = 'auto'")).rows[0]!;
    await signed(invoicePaidEvent({ subscriptionRef: String(sub.provider_ref), invoiceRef: 'in_2', amountCentavos: 49900 }));
    s = await status('owner-y');
    expect(s.access).toBe('full');
    expect(new Date(s.paidThrough).getTime()).toBeGreaterThan(new Date(firstEnd).getTime());

    expect((await h.call('owner-y', 'DELETE', '/api/billing/auto-renew')).status).toBe(200);
    expect(h.fake.canceled).toEqual([String(sub.provider_ref)]);
    expect((await status('owner-y')).renewal).toBe('manual');
  });
});

describe('super-admin console API', () => {
  const grant = async (subject: string) => {
    const userId = await h.control.upsertUser(subject, `${subject}@example.test`);
    await h.control.db.execute({ sql: "INSERT INTO platform_admins (user_id, granted_by, granted_at) VALUES (?, 'test', datetime('now'))", args: [userId] });
  };

  it('is closed to shop owners and open to platform admins', async () => {
    await h.provision('some-shop', 'owner-z', { planId: 'starter' });
    expect((await h.call('owner-z', 'GET', '/platform/overview')).status).toBe(403);
    expect((await h.app.request('/platform/overview')).status).toBe(401);
    await grant('admin-1');
    expect((await h.call('admin-1', 'GET', '/platform/overview')).status).toBe(200);
    expect((await json(await h.call('admin-1', 'GET', '/account'))).body.isPlatformAdmin).toBe(true);
  });

  it('shows MRR, trial conversions, plan, status, database health and schema version', async () => {
    await grant('admin-1');
    await h.provision('paying-shop', 'owner-1', { planId: 'starter' });
    await h.provision('yearly-shop', 'owner-2', { planId: 'growth' });
    await h.provision('trial-shop', 'owner-3', { planId: 'pro' });
    h.clock.advanceDays(15);
    await pay('owner-1', 'starter');
    await pay('owner-2', 'growth', 'yearly');

    const o = (await json(await h.call('admin-1', 'GET', '/platform/overview'))).body;
    expect(o.mrrCentavos).toBe(49900 + 83250);
    expect(o).toMatchObject({ paying: 2, trialConversions: { ended: 3, converted: 2, stillTrialing: 0 } });

    const list = (await json(await h.call('admin-1', 'GET', '/platform/tenants'))).body;
    expect(list.tenants).toHaveLength(3);
    const row = list.tenants.find((t: { slug: string }) => t.slug === 'paying-shop');
    expect(row).toMatchObject({ plan_name: 'Starter', sub_status: 'active', db_state: 'ready', schema_version: list.latestTenantSchema });

    const health = (await json(await h.call('admin-1', 'POST', `/platform/tenants/${row.id}/health-check`))).body;
    expect(health).toMatchObject({ ok: true, schemaVersion: list.latestTenantSchema });
    const audit = await h.control.db.execute({ sql: "SELECT actor FROM control_audit WHERE action = 'db_health_check' AND tenant_id = ?", args: [row.id] });
    expect(String(audit.rows[0]!.actor)).toMatch(/^admin:/);
  });

  it('lists every shop\'s payments, by status and a page at a time; owners are refused', async () => {
    await grant('admin-1');
    await h.provision('shop-one', 'owner-1', { planId: 'starter' });
    await h.provision('shop-two', 'owner-2', { planId: 'growth' });
    expect((await h.call('owner-1', 'GET', '/platform/payments')).status).toBe(403);
    await pay('owner-1', 'starter');
    h.clock.advanceDays(1);
    await pay('owner-2', 'growth');
    h.clock.advanceDays(1);
    expect((await h.call('owner-1', 'POST', '/api/billing/checkout', { planId: 'starter', interval: 'monthly' })).status).toBe(201);

    const all = (await json(await h.call('admin-1', 'GET', '/platform/payments'))).body;
    expect(all.payments.map((p: Record<string, unknown>) => [p.status, p.amount_centavos])).toEqual([['pending', 49900], ['paid', 99900], ['paid', 49900]]);
    expect(all.payments[1]).toMatchObject({ plan_name: 'Growth', method: 'gcash' });
    expect(all.payments[1].business_name).toBeTruthy();
    expect(all).toMatchObject({ counts: { paid: 2, pending: 1 }, nextCursor: null });
    expect((await json(await h.call('admin-1', 'GET', '/platform/payments?status=paid'))).body.payments).toHaveLength(2);
    expect((await h.call('admin-1', 'GET', '/platform/payments?status=nonsense')).status).toBe(400);

    // 60 more at one shared moment: two pages, nothing missing and nothing twice.
    await h.control.db.execute(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
      INSERT INTO billing_payments (id, tenant_id, subscription_id, plan_id, billing_interval, amount_centavos, kind, status, provider, created_at)
      SELECT 'bulk-' || n.i, s.tenant_id, s.id, 'starter', 'monthly', 49900, 'checkout', 'expired', 'fake', '2020-01-01T00:00:00.000Z'
        FROM n, (SELECT * FROM subscriptions LIMIT 1) s`);
    const one = (await json(await h.call('admin-1', 'GET', '/platform/payments'))).body;
    const two = (await json(await h.call('admin-1', 'GET', `/platform/payments?before=${one.nextCursor}`))).body;
    expect([one.payments.length, two.payments.length, two.nextCursor]).toEqual([50, 13, null]);
    expect(new Set([...one.payments, ...two.payments].map((p: { id: string }) => p.id)).size).toBe(63);
  });

  it('edits plans (logged, prices apply to the next payment) and extends trials', async () => {
    await grant('admin-1');
    const tenantId = await h.provision('edit-shop', 'owner-e', { planId: 'starter' });
    const res = await h.call('admin-1', 'PUT', '/platform/plans/starter', {
      name: 'Starter', description: 'One counter', priceMonthlyCentavos: 59900, priceYearlyCentavos: 599000,
      limits: { devices: 1, users: 3, items: 200, branches: 1 }, features: ['daily_report'], active: true, sortOrder: 1,
    });
    expect(res.status).toBe(200);
    const logged = await h.control.db.execute("SELECT detail_json FROM control_audit WHERE action = 'plan_updated'");
    expect(JSON.parse(String(logged.rows[0]!.detail_json)).before.priceMonthlyCentavos).toBe(49900);
    expect((await json(await h.call('owner-e', 'GET', '/api/billing/quote?planId=starter&interval=monthly'))).body.amountCentavos).toBe(59900);

    const before = (await status('owner-e')).trialEndsAt;
    const ext = (await json(await h.call('admin-1', 'POST', `/platform/tenants/${tenantId}/extend-trial`, { days: 7 }))).body;
    expect(new Date(ext.trialEndsAt).getTime() - new Date(before).getTime()).toBe(7 * 86_400_000);

    const bad = await h.call('admin-1', 'PUT', '/platform/plans/starter', { name: 'x', priceMonthlyCentavos: 1.5, priceYearlyCentavos: 1, limits: {}, features: [], active: true });
    expect(bad.status).toBe(400);
  });
});
