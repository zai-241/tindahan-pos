import type { Client } from '@libsql/client';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { overLimits } from '@pos/core';
import { FakeProvider, checkoutPaidEvent, invoicePaidEvent, subscriptionActivatedEvent } from '../billing/fakeProvider.js';
import { BillingError, type BillingService } from '../billing/service.js';
import { WebhookError } from '../billing/provider.js';
import type { ControlRepo } from '../control/controlDb.js';
import { apiError, requireRole, type TenantEnv } from '../routing/tenantRouter.js';

const PlanChoice = z.object({ planId: z.string().min(1).max(40), interval: z.enum(['monthly', 'yearly']) });

const toHttp = (e: unknown): never => {
  if (e instanceof BillingError) throw apiError(e.status, e.message, e.code);
  throw e;
};

async function usage(control: ControlRepo, tenantId: string, db: Client) {
  const [devices, users, items] = await Promise.all([
    control.listDevices(tenantId).then((d) => d.length),
    db.execute('SELECT COUNT(*) AS n FROM members WHERE active = 1').then((r) => Number(r.rows[0]!.n)),
    db.execute('SELECT COUNT(*) AS n FROM items WHERE active = 1').then((r) => Number(r.rows[0]!.n)),
  ]);
  return { devices, users, items };
}

/**
 * The business's own plan and payments. Everyone sees the plan status (for the banner);
 * only the owner sees prices and history, and only the owner pays, changes or cancels.
 * These routes keep working while the business is read-only, so a lapsed shop can pay.
 */
export function registerBillingRoutes(api: Hono<TenantEnv>, deps: { control: ControlRepo; billing: BillingService }) {
  const { control, billing } = deps;

  api.get('/billing/status', async (c) => {
    const t = c.get('tenant');
    const status = await billing.status(t.tenantId);
    const used = await usage(control, t.tenantId, t.db);
    return c.json({ ...status, usage: used, over: overLimits(status.entitlements, used) });
  });

  api.get('/billing', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const [status, plans, payments, settings, used] = await Promise.all([
      billing.status(t.tenantId),
      billing.plans(),
      billing.payments(t.tenantId),
      billing.settings(),
      usage(control, t.tenantId, t.db),
    ]);
    return c.json({ ...status, plans, payments, settings, usage: used, over: overLimits(status.entitlements, used), provider: billing.provider.kind });
  });

  api.get('/billing/quote', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const { planId, interval } = PlanChoice.parse({ planId: c.req.query('planId'), interval: c.req.query('interval') });
    try {
      const q = await billing.quote(t.tenantId, planId, interval);
      return c.json({ amountCentavos: q.amountCentavos, kind: q.kind, periodStart: q.periodStart, periodEnd: q.periodEnd, creditDays: q.creditDays, creditCentavos: q.creditCentavos });
    } catch (e) {
      return toHttp(e);
    }
  });

  const ownerEmail = async (userId: string | null) =>
    userId ? ((await control.db.execute({ sql: 'SELECT email FROM users WHERE id = ?', args: [userId] })).rows[0]?.email as string | null) ?? null : null;

  api.post('/billing/checkout', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const body = PlanChoice.parse(await c.req.json());
    const tenant = await control.getTenant(t.tenantId);
    try {
      const r = await billing.startCheckout(t.tenantId, {
        ...body,
        actor: `member:${t.member.id}`,
        email: await ownerEmail(t.userId),
        businessName: tenant?.business_name ?? '',
      });
      return c.json({ paymentId: r.paymentId, url: r.url }, 201);
    } catch (e) {
      return toHttp(e);
    }
  });

  api.post('/billing/auto-renew', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const body = PlanChoice.parse(await c.req.json());
    try {
      const r = await billing.startAutoRenew(t.tenantId, { ...body, actor: `member:${t.member.id}`, email: await ownerEmail(t.userId), ownerName: t.member.name });
      return c.json({ paymentId: r.paymentId, url: r.url }, 201);
    } catch (e) {
      return toHttp(e);
    }
  });

  api.delete('/billing/auto-renew', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    await billing.stopAutoRenew(t.tenantId, `member:${t.member.id}`).catch(toHttp);
    return c.json({ ok: true });
  });

  api.post('/billing/change-plan', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const { planId } = z.object({ planId: z.string().min(1).max(40) }).parse(await c.req.json());
    try {
      return c.json(await billing.changePlan(t.tenantId, planId, `member:${t.member.id}`));
    } catch (e) {
      return toHttp(e);
    }
  });

  api.post('/billing/cancel', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    await billing.cancel(t.tenantId, `member:${t.member.id}`).catch(toHttp);
    return c.json({ ok: true });
  });

  api.post('/billing/resume', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    await billing.resume(t.tenantId, `member:${t.member.id}`).catch(toHttp);
    return c.json({ ok: true });
  });

  api.get('/billing/payments/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const p = await billing.payment(t.tenantId, c.req.param('id'));
    if (!p) throw new HTTPException(404, { message: 'Payment not found' });
    return c.json({ payment: p });
  });
}

/** Provider webhooks: raw body, signature checked before anything is read or stored. */
export function webhookRoutes(billing: BillingService) {
  const app = new Hono();
  const receive = async (c: Context) => {
    const raw = await c.req.text();
    try {
      const r = await billing.handleWebhook(raw, c.req.header());
      return c.json({ received: true, duplicate: r.duplicate });
    } catch (e) {
      if (e instanceof WebhookError) return c.json({ error: e.message }, 400);
      console.error('[billing] webhook failed', e);
      return c.json({ error: 'Could not process the event' }, 500);
    }
  };
  // One path per provider, so a PayMongo endpoint can never be fed fake-provider events.
  app.post(`/${billing.provider.kind}`, receive);
  return app;
}

/**
 * Development and tests only: a stand-in for PayMongo's hosted page. "Pay" sends a signed
 * webhook to this API exactly as PayMongo would, then goes back to the shop.
 */
export function fakePayRoutes(billing: BillingService, fake: FakeProvider, appUrl: string) {
  const app = new Hono();
  const load = async (id: string) =>
    (await billing.control.db.execute({ sql: 'SELECT p.*, pl.name AS plan_name FROM billing_payments p JOIN plans pl ON pl.id = p.plan_id WHERE p.id = ?', args: [id] })).rows[0];

  app.get('/:id', async (c) => {
    const p = await load(c.req.param('id'));
    if (!p) return c.text('Unknown payment', 404);
    const peso = (Number(p.amount_centavos) / 100).toLocaleString('en-PH', { style: 'currency', currency: 'PHP' });
    const auto = p.kind === 'auto_start';
    return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Test payment</title><style>
body{font-family:system-ui,-apple-system,sans-serif;background:#f2f2f7;color:#111;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border-radius:16px;padding:24px;max-width:380px;width:calc(100% - 32px);box-shadow:0 4px 24px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 4px}p{margin:4px 0;color:#3a3a3c}.amt{font-size:34px;font-weight:700;color:#111;margin:16px 0;font-variant-numeric:tabular-nums}
button{display:block;width:100%;min-height:52px;border-radius:12px;border:0;font-size:17px;font-weight:600;margin-top:12px;cursor:pointer}
.pay{background:#0a5bd6;color:#fff}.cancel{background:#e5e5ea;color:#111}.tag{display:inline-block;background:#fff4cc;color:#5c4400;border-radius:8px;padding:4px 8px;font-size:13px;font-weight:600}
</style></head><body><main>
<span class="tag">TEST MODE · no real money</span>
<h1>${auto ? 'Approve Maya auto-renew' : 'Pay for your plan'}</h1>
<p>${escapeHtml(String(p.plan_name))} plan, ${p.billing_interval === 'yearly' ? '1 year' : '1 month'}</p>
<p class="amt">${peso}</p>
${p.status === 'pending' ? `<form method="post"><input type="hidden" name="outcome" value="pay"><button class="pay" type="submit">${auto ? 'Approve with Maya' : 'Pay with GCash'}</button></form>
<form method="post"><input type="hidden" name="outcome" value="cancel"><button class="cancel" type="submit">Cancel</button></form>` : `<p>This payment is ${escapeHtml(String(p.status))}.</p><p><a href="${appUrl}/manage/billing">Back to the shop</a></p>`}
</main></body></html>`);
  });

  app.post('/:id', async (c) => {
    const id = c.req.param('id');
    const p = await load(id);
    if (!p) return c.text('Unknown payment', 404);
    const form = await c.req.parseBody();
    const back = `${appUrl}/manage/billing?payment=${id}`;
    if (form.outcome !== 'pay') return c.redirect(`${back}&canceled=1`, 303);
    const events =
      p.kind === 'auto_start'
        ? [
            invoicePaidEvent({ subscriptionRef: String(p.provider_ref), invoiceRef: `in_fake_${id}`, amountCentavos: Number(p.amount_centavos) }),
            subscriptionActivatedEvent(String(p.provider_ref)),
          ]
        : [checkoutPaidEvent({ checkoutRef: String(p.provider_ref), paymentId: id, amountCentavos: Number(p.amount_centavos) })];
    for (const ev of events) {
      const signed = fake.sign(ev);
      await billing.handleWebhook(signed.body, signed.headers);
    }
    return c.redirect(back, 303);
  });
  return app;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
