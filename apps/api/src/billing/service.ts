import { randomUUID } from 'node:crypto';
import { parseFeatures, parseLimits, UNRESTRICTED, type Entitlements, type FeatureKey, type Limits } from '@pos/core';
import type { ControlRepo } from '../control/controlDb.js';
import {
  addDays,
  addInterval,
  BillingRuleError,
  DAY_MS,
  evaluate,
  isUpgrade,
  mrrCentavos,
  planPayment,
  priceFor,
  type Access,
  type BillingInterval,
  type PaymentPlan,
  type SubState,
  type SubStatus,
} from './lifecycle.js';
import { WebhookError, type BillingEvent, type BillingProvider } from './provider.js';

export interface Plan {
  id: string;
  name: string;
  description: string;
  priceMonthlyCentavos: number;
  priceYearlyCentavos: number;
  limits: Limits;
  features: FeatureKey[];
  active: boolean;
  sortOrder: number;
}

export interface SubscriptionRow {
  id: string;
  tenant_id: string;
  plan_id: string;
  status: SubStatus;
  billing_interval: BillingInterval;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  grace_ends_at: string | null;
  cancel_at_period_end: number;
  canceled_at: string | null;
  pending_plan_id: string | null;
  renewal: 'manual' | 'auto';
  provider: string | null;
  provider_ref: string | null;
  provider_customer_id: string | null;
  price_centavos: number | null;
}

export interface BillingStatus {
  hasPlan: boolean;
  plan: Plan | null;
  status: SubStatus | null;
  access: Access;
  interval: BillingInterval | null;
  renewal: 'manual' | 'auto';
  trialEndsAt: string | null;
  paidThrough: string | null;
  graceEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  pendingPlan: Plan | null;
  /** Whole days until paid (or trial) time ends; negative once it has. */
  daysLeft: number | null;
  entitlements: Entitlements;
}

export class BillingError extends Error {
  constructor(
    readonly status: 400 | 402 | 404 | 409,
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

const toPlan = (r: Record<string, unknown>): Plan => {
  const json = (v: unknown) => {
    try {
      return JSON.parse(String(v)) as unknown;
    } catch {
      return null;
    }
  };
  return {
    id: String(r.id),
    name: String(r.name),
    description: r.description == null ? '' : String(r.description),
    priceMonthlyCentavos: Number(r.price_monthly_centavos),
    priceYearlyCentavos: Number(r.price_yearly_centavos),
    limits: parseLimits(json(r.limits_json)),
    features: parseFeatures(json(r.features_json)),
    active: Number(r.active) === 1,
    sortOrder: Number(r.sort_order ?? 0),
  };
};

const toState = (s: SubscriptionRow): SubState => ({
  planId: s.plan_id,
  status: s.status,
  interval: s.billing_interval,
  trialEndsAt: s.trial_ends_at,
  currentPeriodStart: s.current_period_start,
  currentPeriodEnd: s.current_period_end,
  cancelAtPeriodEnd: Number(s.cancel_at_period_end) === 1,
  pendingPlanId: s.pending_plan_id,
});

const TENANT_STATUS: Record<Access, 'active' | 'read_only' | 'canceled'> = { full: 'active', read_only: 'read_only', canceled: 'canceled' };
/** How long a canceled business stays readable before the deletion process (Phase 7) may start. */
export const CANCELED_KEEP_DAYS = 90;
/** Hosted checkout pages we stop waiting for. */
const CHECKOUT_EXPIRES_MS = DAY_MS;

export interface BillingOptions {
  /** The web app, for "back to the shop" links from the hosted page. */
  appUrl: string;
  clock?: () => Date;
  /** How long a tenant's evaluated status is trusted before checking again (ms). */
  refreshEveryMs?: number;
}

/**
 * Subscriptions for every business, kept in the control database. The provider only collects
 * money; what a payment buys and what a shop may do is decided here, by the rules in lifecycle.ts.
 */
export class BillingService {
  private readonly clock: () => Date;
  private readonly lastRefresh = new Map<string, number>();
  private readonly locks = new Map<string, Promise<unknown>>();

  get appUrl(): string {
    return this.opts.appUrl;
  }

  constructor(
    readonly control: ControlRepo,
    readonly provider: BillingProvider,
    private readonly opts: BillingOptions,
  ) {
    this.clock = opts.clock ?? (() => new Date());
  }

  readonly now = () => this.clock();

  private nowIso() {
    return this.clock().toISOString();
  }

  /** One change at a time per business, so two payments landing together can't both extend from the same old date. */
  private async serial<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(tenantId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    this.locks.set(tenantId, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(tenantId) === run) this.locks.delete(tenantId);
    }
  }

  // ---- Plans and platform settings -------------------------------------------------------

  async settings(): Promise<{ trialDays: number; graceDays: number }> {
    const rs = await this.control.db.execute("SELECT key, value FROM platform_settings WHERE key IN ('trial_days','grace_days')");
    const map = new Map(rs.rows.map((r) => [String(r.key), Number(r.value)]));
    const ok = (v: number | undefined, d: number) => (v !== undefined && Number.isSafeInteger(v) && v >= 0 && v <= 365 ? v : d);
    return { trialDays: ok(map.get('trial_days'), 14), graceDays: ok(map.get('grace_days'), 7) };
  }

  async plans(includeInactive = false): Promise<Plan[]> {
    const rs = await this.control.db.execute(`SELECT * FROM plans ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY sort_order, price_monthly_centavos`);
    return rs.rows.map((r) => toPlan(r as Record<string, unknown>));
  }

  async plan(id: string): Promise<Plan | null> {
    const rs = await this.control.db.execute({ sql: 'SELECT * FROM plans WHERE id = ?', args: [id] });
    return rs.rows[0] ? toPlan(rs.rows[0] as Record<string, unknown>) : null;
  }

  async subscription(tenantId: string): Promise<SubscriptionRow | null> {
    const rs = await this.control.db.execute({
      sql: 'SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1',
      args: [tenantId],
    });
    return (rs.rows[0] as unknown as SubscriptionRow) ?? null;
  }

  // ---- Trial ----------------------------------------------------------------------------

  /** Starts the free trial on the plan picked at signup. Does nothing if the business already has a subscription. */
  async startTrial(tenantId: string, planId: string): Promise<void> {
    await startTrial(this.control, tenantId, planId, this.nowIso());
  }


  // ---- Status and entitlements ----------------------------------------------------------

  /**
   * Re-evaluates the business against the clock and stores the result: a trial or paid period
   * that ended moves to grace, then read-only; a scheduled downgrade or cancel takes effect.
   * Called on requests (at most once a minute per business) and by the periodic sweep.
   */
  async refresh(tenantId: string, force = false): Promise<void> {
    const every = this.opts.refreshEveryMs ?? 60_000;
    const last = this.lastRefresh.get(tenantId);
    if (!force && last !== undefined && this.clock().getTime() - last < every) return;
    await this.serial(tenantId, () => this.refreshLocked(tenantId));
  }

  /** The body of refresh, for callers that already hold the business's lock. */
  private async refreshLocked(tenantId: string): Promise<void> {
    {
      const sub = await this.subscription(tenantId);
      this.lastRefresh.set(tenantId, this.clock().getTime());
      if (!sub) return;
      const { graceDays } = await this.settings();
      const t = this.nowIso();
      const ev = evaluate(toState(sub), t, graceDays);
      const planId = ev.switchToPlanId ?? sub.plan_id;
      const changed =
        ev.status !== sub.status || ev.graceEndsAt !== sub.grace_ends_at || planId !== sub.plan_id || (ev.status === 'canceled' && !sub.canceled_at);
      if (changed) {
        await this.control.db.execute({
          sql: `UPDATE subscriptions
                   SET status = ?, grace_ends_at = ?, plan_id = ?,
                       pending_plan_id = CASE WHEN ? = 1 THEN NULL ELSE pending_plan_id END,
                       price_centavos = CASE WHEN ? = 1 THEN NULL ELSE price_centavos END,
                       canceled_at = CASE WHEN ? = 'canceled' THEN COALESCE(canceled_at, ?) ELSE canceled_at END,
                       updated_at = ?
                 WHERE id = ?`,
          args: [ev.status, ev.graceEndsAt, planId, ev.switchToPlanId ? 1 : 0, ev.switchToPlanId ? 1 : 0, ev.status, t, t, sub.id],
        });
        if (ev.switchToPlanId) await this.control.audit('system', 'plan_switched_at_period_end', tenantId, { from: sub.plan_id, to: planId });
        if (ev.status !== sub.status) await this.control.audit('system', 'subscription_status', tenantId, { from: sub.status, to: ev.status, access: ev.access });
      }
      await this.setTenantAccess(tenantId, ev.access, t);
    }
  }

  private async setTenantAccess(tenantId: string, access: Access, t: string) {
    const status = TENANT_STATUS[access];
    // Only businesses that are open (never one being set up or deleted).
    await this.control.db.execute({
      sql: `UPDATE tenants
               SET status = ?,
                   canceled_at = CASE WHEN ? = 'canceled' THEN COALESCE(canceled_at, ?) ELSE NULL END,
                   read_only_until = CASE WHEN ? = 'canceled' THEN COALESCE(read_only_until, ?) ELSE NULL END
             WHERE id = ? AND status IN ('active','read_only','canceled') AND status <> ?`,
      args: [status, status, t, status, addDays(t, CANCELED_KEEP_DAYS), tenantId, status],
    });
  }

  async status(tenantId: string): Promise<BillingStatus> {
    await this.refresh(tenantId);
    const sub = await this.subscription(tenantId);
    if (!sub) {
      return {
        hasPlan: false, plan: null, status: null, access: 'full', interval: null, renewal: 'manual', trialEndsAt: null, paidThrough: null,
        graceEndsAt: null, cancelAtPeriodEnd: false, pendingPlan: null, daysLeft: null, entitlements: UNRESTRICTED,
      };
    }
    const { graceDays } = await this.settings();
    const ev = evaluate(toState(sub), this.nowIso(), graceDays);
    const plan = await this.plan(sub.plan_id);
    const pendingPlan = sub.pending_plan_id ? await this.plan(sub.pending_plan_id) : null;
    const daysLeft = ev.paidThrough ? Math.ceil((new Date(ev.paidThrough).getTime() - this.clock().getTime()) / DAY_MS) : null;
    return {
      hasPlan: true,
      plan,
      status: ev.status,
      access: ev.access,
      interval: sub.billing_interval,
      renewal: sub.renewal,
      trialEndsAt: sub.trial_ends_at,
      paidThrough: ev.paidThrough,
      graceEndsAt: ev.graceEndsAt,
      cancelAtPeriodEnd: Number(sub.cancel_at_period_end) === 1,
      pendingPlan,
      daysLeft,
      entitlements: plan ? { planId: plan.id, planName: plan.name, limits: plan.limits, features: plan.features } : UNRESTRICTED,
    };
  }

  /** The one entitlement lookup for the API. A business with no subscription is unrestricted. */
  async entitlements(tenantId: string): Promise<Entitlements> {
    const sub = await this.subscription(tenantId);
    if (!sub) return UNRESTRICTED;
    const plan = await this.plan(sub.plan_id);
    return plan ? { planId: plan.id, planName: plan.name, limits: plan.limits, features: plan.features } : UNRESTRICTED;
  }

  // ---- Paying ---------------------------------------------------------------------------

  private async requireSub(tenantId: string, locked = false): Promise<SubscriptionRow> {
    if (locked) await this.refreshLocked(tenantId);
    else await this.refresh(tenantId, true);
    const sub = await this.subscription(tenantId);
    if (!sub) throw new BillingError(404, 'This business has no plan yet. Contact support.', 'no_subscription');
    return sub;
  }

  /** What paying for this plan now would buy, before sending the owner to the payment page. */
  async quote(tenantId: string, planId: string, interval: BillingInterval): Promise<{ plan: Plan; amountCentavos: number } & PaymentPlan> {
    const sub = await this.requireSub(tenantId);
    const [current, next] = await Promise.all([this.plan(sub.plan_id), this.plan(planId)]);
    if (!next || !next.active) throw new BillingError(400, 'Pick one of the plans on offer.', 'unknown_plan');
    if (!current) throw new BillingError(409, 'Your current plan is no longer available. Contact support.', 'unknown_plan');
    try {
      const p = planPayment(toState(sub), current, next, interval, this.nowIso());
      return { plan: next, amountCentavos: priceFor(next, interval), ...p };
    } catch (e) {
      if (e instanceof BillingRuleError) throw new BillingError(409, e.message, e.code);
      throw e;
    }
  }

  /** Hosted checkout for one period. Returns the provider's page to send the owner to. */
  async startCheckout(tenantId: string, args: { planId: string; interval: BillingInterval; actor: string; email: string | null; businessName: string }) {
    const q = await this.quote(tenantId, args.planId, args.interval);
    const sub = (await this.subscription(tenantId))!;
    if (sub.renewal === 'auto' && sub.status !== 'past_due') {
      throw new BillingError(409, 'Auto-renew with Maya is on, so the next period is paid automatically.', 'auto_renew_on');
    }
    const paymentId = randomUUID();
    const t = this.nowIso();
    await this.control.db.execute({
      sql: `INSERT INTO billing_payments (id, tenant_id, subscription_id, plan_id, billing_interval, amount_centavos, kind, status, provider, created_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'checkout', 'pending', ?, ?, ?)`,
      args: [paymentId, tenantId, sub.id, q.plan.id, args.interval, q.amountCentavos, this.provider.kind, args.actor, t],
    });
    const back = `${this.opts.appUrl}/manage/billing?payment=${paymentId}`;
    const { ref, url } = await this.provider.createCheckout({
      paymentId,
      amountCentavos: q.amountCentavos,
      description: `${q.plan.name} plan, ${args.interval === 'yearly' ? '1 year' : '1 month'} (${args.businessName})`.slice(0, 120),
      customerEmail: args.email,
      successUrl: back,
      cancelUrl: `${back}&canceled=1`,
    });
    await this.control.db.execute({
      sql: 'UPDATE billing_payments SET provider_ref = ?, checkout_url = ? WHERE id = ?',
      args: [ref, url, paymentId],
    });
    await this.control.audit(args.actor, 'checkout_started', tenantId, { paymentId, planId: q.plan.id, interval: args.interval, amountCentavos: q.amountCentavos });
    return { paymentId, url, quote: q };
  }

  /** Maya auto-renew: the first period is paid on Maya's page, later ones are charged by PayMongo. */
  async startAutoRenew(tenantId: string, args: { planId: string; interval: BillingInterval; actor: string; email: string | null; ownerName: string }) {
    const q = await this.quote(tenantId, args.planId, args.interval);
    const sub = (await this.subscription(tenantId))!;
    if (sub.renewal === 'auto') throw new BillingError(409, 'Auto-renew is already on.', 'auto_renew_on');
    const paymentId = randomUUID();
    const t = this.nowIso();
    await this.control.db.execute({
      sql: `INSERT INTO billing_payments (id, tenant_id, subscription_id, plan_id, billing_interval, amount_centavos, kind, status, provider, created_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'auto_start', 'pending', ?, ?, ?)`,
      args: [paymentId, tenantId, sub.id, q.plan.id, args.interval, q.amountCentavos, this.provider.kind, args.actor, t],
    });
    const started = await this.provider.startAutoRenew({
      paymentId,
      planId: q.plan.id,
      planName: q.plan.name,
      interval: args.interval,
      amountCentavos: q.amountCentavos,
      customer: { email: args.email, name: args.ownerName },
      returnUrl: `${this.opts.appUrl}/manage/billing?payment=${paymentId}`,
    });
    await this.control.db.execute({
      sql: 'UPDATE billing_payments SET provider_ref = ?, checkout_url = ? WHERE id = ?',
      args: [started.subscriptionRef, started.url, paymentId],
    });
    await this.control.audit(args.actor, 'auto_renew_started', tenantId, { paymentId, planId: q.plan.id, interval: args.interval });
    return { paymentId, url: started.url, quote: q };
  }

  async payment(tenantId: string, paymentId: string) {
    const rs = await this.control.db.execute({
      sql: 'SELECT id, plan_id, billing_interval, amount_centavos, kind, status, method, credit_days, period_start, period_end, created_at, paid_at FROM billing_payments WHERE id = ? AND tenant_id = ?',
      args: [paymentId, tenantId],
    });
    return rs.rows[0] ?? null;
  }

  async payments(tenantId: string, limit = 20) {
    const rs = await this.control.db.execute({
      sql: `SELECT p.id, p.plan_id, pl.name AS plan_name, p.billing_interval, p.amount_centavos, p.kind, p.status, p.method, p.credit_days,
                   p.period_start, p.period_end, p.created_at, p.paid_at
              FROM billing_payments p JOIN plans pl ON pl.id = p.plan_id
             WHERE p.tenant_id = ? AND p.status <> 'expired' ORDER BY p.created_at DESC LIMIT ?`,
      args: [tenantId, limit],
    });
    return rs.rows;
  }

  // ---- Plan changes and canceling --------------------------------------------------------

  /**
   * During the trial: switch plans right away (nothing to pay yet). With paid time left: a
   * cheaper plan is scheduled for when it ends; a dearer one is paid for now (see quote).
   */
  async changePlan(tenantId: string, planId: string, actor: string): Promise<{ applied: 'now' | 'at_period_end' }> {
    return this.serial(tenantId, async () => {
      const sub = await this.requireSub(tenantId, true);
      const [current, next] = await Promise.all([this.plan(sub.plan_id), this.plan(planId)]);
      if (!next || !next.active) throw new BillingError(400, 'Pick one of the plans on offer.', 'unknown_plan');
      const t = this.nowIso();
      if (sub.status === 'trialing') {
        await this.control.db.execute({ sql: 'UPDATE subscriptions SET plan_id = ?, pending_plan_id = NULL, updated_at = ? WHERE id = ?', args: [planId, t, sub.id] });
        await this.control.audit(actor, 'plan_changed', tenantId, { from: sub.plan_id, to: planId, during: 'trial' });
        return { applied: 'now' };
      }
      if (planId === sub.plan_id) {
        await this.control.db.execute({ sql: 'UPDATE subscriptions SET pending_plan_id = NULL, updated_at = ? WHERE id = ?', args: [t, sub.id] });
        return { applied: 'now' };
      }
      if (current && isUpgrade(current, next)) {
        throw new BillingError(409, `Upgrading to ${next.name} starts when you pay for it.`, 'pay_to_upgrade');
      }
      if (sub.renewal === 'auto') {
        throw new BillingError(409, 'Turn off auto-renew first. You can turn it on again for the new plan.', 'auto_renew_on');
      }
      await this.control.db.execute({ sql: 'UPDATE subscriptions SET pending_plan_id = ?, updated_at = ? WHERE id = ?', args: [planId, t, sub.id] });
      await this.control.audit(actor, 'plan_change_scheduled', tenantId, { from: sub.plan_id, to: planId, at: sub.current_period_end });
      return { applied: 'at_period_end' };
    });
  }

  /** Stops renewal. Everything keeps working until the paid time ends; nothing is refunded. */
  async cancel(tenantId: string, actor: string): Promise<void> {
    await this.serial(tenantId, async () => {
      const sub = await this.requireSub(tenantId, true);
      if (sub.status === 'canceled') return;
      if (sub.renewal === 'auto' && sub.provider_ref) await this.provider.cancelAutoRenew(sub.provider_ref);
      await this.control.db.execute({
        sql: "UPDATE subscriptions SET cancel_at_period_end = 1, renewal = 'manual', updated_at = ? WHERE id = ?",
        args: [this.nowIso(), sub.id],
      });
      await this.control.audit(actor, 'subscription_cancel_requested', tenantId, { paidThrough: sub.current_period_end ?? sub.trial_ends_at });
    });
    await this.refresh(tenantId, true);
  }

  /** Undo a cancel before the paid time ends. */
  async resume(tenantId: string, actor: string): Promise<void> {
    await this.serial(tenantId, async () => {
      const sub = await this.requireSub(tenantId, true);
      if (sub.status === 'canceled') throw new BillingError(409, 'This plan has ended. Pay for a new period to reopen.', 'canceled');
      await this.control.db.execute({ sql: 'UPDATE subscriptions SET cancel_at_period_end = 0, updated_at = ? WHERE id = ?', args: [this.nowIso(), sub.id] });
      await this.control.audit(actor, 'subscription_resumed', tenantId);
    });
  }

  /** Stop Maya auto-renew but keep the plan; the next period is paid on the hosted page. */
  async stopAutoRenew(tenantId: string, actor: string): Promise<void> {
    await this.serial(tenantId, async () => {
      const sub = await this.requireSub(tenantId, true);
      if (sub.renewal !== 'auto') return;
      if (sub.provider_ref) await this.provider.cancelAutoRenew(sub.provider_ref);
      await this.control.db.execute({ sql: "UPDATE subscriptions SET renewal = 'manual', updated_at = ? WHERE id = ?", args: [this.nowIso(), sub.id] });
      await this.control.audit(actor, 'auto_renew_stopped', tenantId);
    });
  }

  // ---- Webhooks -------------------------------------------------------------------------

  /**
   * Verifies, records and applies one provider webhook. Safe to receive twice: the event id is
   * unique, and a payment moves from pending to paid only once. Throws WebhookError for a bad
   * signature; any other error leaves the event unprocessed so the provider retries it.
   */
  async handleWebhook(rawBody: string, headers: Record<string, string | undefined>): Promise<{ duplicate: boolean; type: string }> {
    const event = this.provider.parseWebhook(rawBody, headers);
    const t = this.nowIso();
    const rowId = randomUUID();
    await this.control.db.execute({
      sql: `INSERT INTO billing_events (id, provider, provider_event_id, type, payload_json, received_at)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(provider, provider_event_id) DO NOTHING`,
      args: [rowId, this.provider.kind, event.id, event.type === 'ignored' ? `ignored:${event.providerType}` : event.type, rawBody.slice(0, 100_000), t],
    });
    const rec = (
      await this.control.db.execute({
        sql: 'SELECT id, processed_at FROM billing_events WHERE provider = ? AND provider_event_id = ?',
        args: [this.provider.kind, event.id],
      })
    ).rows[0]!;
    if (rec.processed_at) return { duplicate: true, type: event.type };

    const tenantId = await this.applyEvent(event);
    await this.control.db.execute({
      sql: 'UPDATE billing_events SET processed_at = ?, tenant_id = COALESCE(tenant_id, ?) WHERE id = ?',
      args: [this.nowIso(), tenantId, String(rec.id)],
    });
    return { duplicate: false, type: event.type };
  }

  private async applyEvent(event: BillingEvent): Promise<string | null> {
    switch (event.type) {
      case 'checkout.paid': {
        const pay = await this.findPayment(event.reference, event.ref);
        if (!pay) return null;
        await this.serial(pay.tenant_id, () => this.markPaid(pay, { amountCentavos: event.amountCentavos, currency: event.currency, method: event.method }));
        return pay.tenant_id;
      }
      case 'renewal.paid': {
        const sub = await this.subByRef(event.subscriptionRef);
        if (!sub) return null;
        await this.serial(sub.tenant_id, async () => {
          // The first charge of a new auto-renew is the pending "auto_start" payment.
          const start = (
            await this.control.db.execute({
              sql: "SELECT * FROM billing_payments WHERE provider = ? AND provider_ref = ? AND kind = 'auto_start'",
              args: [this.provider.kind, event.subscriptionRef],
            })
          ).rows[0] as unknown as PaymentRow | undefined;
          // A failed first charge that the provider retried and collected counts as that same payment.
          if (start?.status === 'failed') {
            await this.control.db.execute({ sql: "UPDATE billing_payments SET status = 'pending', note = NULL WHERE id = ? AND status = 'failed'", args: [start.id] });
            start.status = 'pending';
          }
          let pay: PaymentRow | undefined = start?.status === 'pending' ? start : undefined;
          if (!pay) {
            const fresh = await this.latestSub(sub.tenant_id);
            const plan = await this.plan(fresh.plan_id);
            const id = randomUUID();
            await this.control.db.execute({
              sql: `INSERT INTO billing_payments (id, tenant_id, subscription_id, plan_id, billing_interval, amount_centavos, kind, status, provider, provider_ref, method, created_by, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'renewal', 'pending', ?, ?, 'paymaya', 'provider', ?)
                    ON CONFLICT(provider, provider_ref) WHERE provider_ref IS NOT NULL DO UPDATE
                      SET status = 'pending', note = NULL, plan_id = excluded.plan_id, billing_interval = excluded.billing_interval, amount_centavos = excluded.amount_centavos
                    WHERE billing_payments.status = 'failed'`,
              args: [id, sub.tenant_id, fresh.id, fresh.plan_id, fresh.billing_interval, plan ? priceFor(plan, fresh.billing_interval) : Math.max(1, event.amountCentavos), this.provider.kind, event.invoiceRef, this.nowIso()],
            });
            pay = (
              await this.control.db.execute({ sql: 'SELECT * FROM billing_payments WHERE provider = ? AND provider_ref = ?', args: [this.provider.kind, event.invoiceRef] })
            ).rows[0] as unknown as PaymentRow;
          }
          await this.markPaid(pay, { amountCentavos: event.amountCentavos, currency: event.currency, method: 'paymaya' });
          await this.control.db.execute({
            sql: "UPDATE subscriptions SET renewal = 'auto', provider = ?, provider_ref = ?, updated_at = ? WHERE id = ?",
            args: [this.provider.kind, event.subscriptionRef, this.nowIso(), sub.id],
          });
        });
        return sub.tenant_id;
      }
      case 'auto_renew.started': {
        const start = (
          await this.control.db.execute({
            sql: "SELECT * FROM billing_payments WHERE provider = ? AND provider_ref = ? AND kind = 'auto_start'",
            args: [this.provider.kind, event.subscriptionRef],
          })
        ).rows[0] as unknown as PaymentRow | undefined;
        if (!start) return null;
        await this.control.db.execute({
          sql: "UPDATE subscriptions SET renewal = 'auto', provider = ?, provider_ref = ?, cancel_at_period_end = 0, updated_at = ? WHERE id = ? AND (provider_ref IS NULL OR provider_ref = ?)",
          args: [this.provider.kind, event.subscriptionRef, this.nowIso(), start.subscription_id, event.subscriptionRef],
        });
        return start.tenant_id;
      }
      case 'auto_renew.ended': {
        const sub = await this.subByRef(event.subscriptionRef);
        if (!sub) return null;
        await this.control.db.execute({
          sql: "UPDATE subscriptions SET renewal = 'manual', updated_at = ? WHERE id = ?",
          args: [this.nowIso(), sub.id],
        });
        await this.control.audit('provider', 'auto_renew_ended', sub.tenant_id, { status: event.status });
        return sub.tenant_id;
      }
      case 'renewal.failed': {
        const sub = await this.subByRef(event.subscriptionRef);
        if (!sub) return null;
        await this.serial(sub.tenant_id, () => this.recordFailedRenewal(sub.tenant_id, event));
        await this.control.audit('provider', 'renewal_failed', sub.tenant_id, { invoice: event.invoiceRef });
        return sub.tenant_id;
      }
      default:
        return null;
    }
  }

  /**
   * Keeps a failed Maya charge as a payment so the owner and the console can see it. It never
   * touches one already paid (events can arrive out of order), and if the provider collects
   * the same invoice later, 'renewal.paid' turns this row into the paid one.
   */
  private async recordFailedRenewal(tenantId: string, event: { subscriptionRef: string; invoiceRef: string }): Promise<void> {
    const note = 'Maya could not collect this payment';
    const first = await this.control.db.execute({
      sql: "UPDATE billing_payments SET status = 'failed', note = ? WHERE provider = ? AND provider_ref = ? AND kind = 'auto_start' AND status = 'pending'",
      args: [note, this.provider.kind, event.subscriptionRef],
    });
    if (first.rowsAffected > 0 || !event.invoiceRef) return;
    const sub = await this.latestSub(tenantId);
    const plan = await this.plan(sub.plan_id);
    const amount = plan ? priceFor(plan, sub.billing_interval) : 0;
    if (amount <= 0) return;
    await this.control.db.execute({
      sql: `INSERT INTO billing_payments (id, tenant_id, subscription_id, plan_id, billing_interval, amount_centavos, kind, status, provider, provider_ref, method, note, created_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'renewal', 'failed', ?, ?, 'paymaya', ?, 'provider', ?)
            ON CONFLICT DO NOTHING`,
      args: [randomUUID(), tenantId, sub.id, sub.plan_id, sub.billing_interval, amount, this.provider.kind, event.invoiceRef, note, this.nowIso()],
    });
  }

  private async findPayment(reference: string | null, providerRef: string): Promise<PaymentRow | null> {
    const rs = await this.control.db.execute({
      sql: 'SELECT * FROM billing_payments WHERE (id = ? OR (provider = ? AND provider_ref = ?)) LIMIT 1',
      args: [reference ?? '', this.provider.kind, providerRef],
    });
    return (rs.rows[0] as unknown as PaymentRow) ?? null;
  }

  private async subByRef(ref: string): Promise<SubscriptionRow | null> {
    if (!ref) return null;
    const rs = await this.control.db.execute({ sql: 'SELECT * FROM subscriptions WHERE provider = ? AND provider_ref = ?', args: [this.provider.kind, ref] });
    if (rs.rows[0]) return rs.rows[0] as unknown as SubscriptionRow;
    // Not linked yet (the "activated" event may come after the first invoice).
    const start = (
      await this.control.db.execute({
        sql: "SELECT subscription_id FROM billing_payments WHERE provider = ? AND provider_ref = ? AND kind = 'auto_start'",
        args: [this.provider.kind, ref],
      })
    ).rows[0];
    if (!start) return null;
    const rs2 = await this.control.db.execute({ sql: 'SELECT * FROM subscriptions WHERE id = ?', args: [String(start.subscription_id)] });
    return (rs2.rows[0] as unknown as SubscriptionRow) ?? null;
  }

  private async latestSub(tenantId: string): Promise<SubscriptionRow> {
    const s = await this.subscription(tenantId);
    if (!s) throw new Error(`no subscription for ${tenantId}`);
    return s;
  }

  /**
   * The money arrived: work out the new paid period from the payment's plan, the time it
   * arrived and the subscription as it is now, then store payment, subscription and access in
   * one batch. A payment that is not pending any more changes nothing.
   */
  private async markPaid(pay: PaymentRow, got: { amountCentavos: number; currency: string; method: string | null }): Promise<void> {
    if (pay.status !== 'pending') return;
    const t = this.nowIso();
    if (got.amountCentavos !== Number(pay.amount_centavos) || got.currency.toUpperCase() !== 'PHP') {
      await this.control.db.execute({
        sql: "UPDATE billing_payments SET status = 'mismatch', note = ?, paid_at = ? WHERE id = ? AND status = 'pending'",
        args: [`Received ${got.amountCentavos} ${got.currency}, expected ${pay.amount_centavos} PHP`, t, pay.id],
      });
      await this.control.audit('provider', 'payment_amount_mismatch', pay.tenant_id, { paymentId: pay.id, got, expected: pay.amount_centavos });
      return;
    }
    const sub = await this.latestSub(pay.tenant_id);
    const [current, next] = await Promise.all([this.plan(sub.plan_id), this.plan(pay.plan_id)]);
    if (!next) throw new Error(`payment ${pay.id} is for unknown plan ${pay.plan_id}`);
    let p: PaymentPlan;
    try {
      p = planPayment(toState(sub), current ?? next, next, pay.billing_interval, t);
    } catch (e) {
      // Paid for a cheaper plan while paid time is left (started before an upgrade landed):
      // the money is real, so the period starts when the current one ends.
      if (!(e instanceof BillingRuleError) || !sub.current_period_end) throw e;
      p = { kind: 'extend', periodStart: sub.current_period_end, periodEnd: addInterval(sub.current_period_end, pay.billing_interval), creditDays: 0, creditCentavos: 0 };
    }
    await this.control.db.batch(
      [
        {
          sql: `UPDATE subscriptions
                   SET plan_id = ?, status = 'active', billing_interval = ?, current_period_start = ?, current_period_end = ?,
                       grace_ends_at = NULL, cancel_at_period_end = 0, canceled_at = NULL, pending_plan_id = NULL, price_centavos = ?,
                       updated_at = ?
                 WHERE id = ? AND EXISTS (SELECT 1 FROM billing_payments WHERE id = ? AND status = 'pending')`,
          args: [pay.plan_id, pay.billing_interval, p.periodStart, p.periodEnd, Number(pay.amount_centavos), t, sub.id, pay.id],
        },
        {
          sql: `UPDATE billing_payments SET status = 'paid', paid_at = ?, method = COALESCE(?, method), period_start = ?, period_end = ?, credit_days = ?
                 WHERE id = ? AND status = 'pending'`,
          args: [t, got.method, p.periodStart, p.periodEnd, p.creditDays, pay.id],
        },
        {
          sql: "UPDATE tenants SET status = 'active', canceled_at = NULL, read_only_until = NULL WHERE id = ? AND status IN ('read_only','canceled')",
          args: [pay.tenant_id],
        },
      ],
      'write',
    );
    this.lastRefresh.delete(pay.tenant_id);
    await this.control.audit('provider', 'payment_received', pay.tenant_id, {
      paymentId: pay.id, planId: pay.plan_id, amountCentavos: Number(pay.amount_centavos), kind: p.kind, periodEnd: p.periodEnd, creditDays: p.creditDays,
    });
  }

  // ---- Periodic sweep -------------------------------------------------------------------

  /** Re-evaluates every business with a plan and expires abandoned checkout pages. */
  async sweep(): Promise<{ checked: number; expired: number }> {
    const cutoff = new Date(this.clock().getTime() - CHECKOUT_EXPIRES_MS).toISOString();
    const expired = await this.control.db.execute({
      sql: "UPDATE billing_payments SET status = 'expired' WHERE status = 'pending' AND kind = 'checkout' AND created_at < ?",
      args: [cutoff],
    });
    const rs = await this.control.db.execute("SELECT DISTINCT s.tenant_id FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id WHERE t.status IN ('active','read_only','canceled')");
    for (const r of rs.rows) {
      try {
        await this.refresh(String(r.tenant_id), true);
      } catch (e) {
        console.error('billing sweep', r.tenant_id, e);
      }
    }
    return { checked: rs.rows.length, expired: expired.rowsAffected };
  }

  // ---- Platform numbers ------------------------------------------------------------------

  /** Every business's payments, newest first. `before` is the last payment id already shown. */
  async allPayments(opts: { status?: PaymentRow['status']; before?: string; limit: number }) {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.status) {
      where.push('p.status = ?');
      args.push(opts.status);
    }
    if (opts.before) {
      where.push('(p.created_at, p.id) < (SELECT created_at, id FROM billing_payments WHERE id = ?)');
      args.push(opts.before);
    }
    const [page, counts] = await Promise.all([
      this.control.db.execute({
        sql: `SELECT p.id, p.tenant_id, t.business_name, pl.name AS plan_name, p.billing_interval, p.amount_centavos, p.kind, p.status, p.method, p.note,
                     p.created_at, p.paid_at
                FROM billing_payments p JOIN tenants t ON t.id = p.tenant_id JOIN plans pl ON pl.id = p.plan_id
               ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY p.created_at DESC, p.id DESC LIMIT ?`,
        args: [...args, opts.limit + 1],
      }),
      this.control.db.execute('SELECT status, COUNT(*) AS n FROM billing_payments GROUP BY status'),
    ]);
    const payments = page.rows.slice(0, opts.limit);
    return {
      payments,
      counts: Object.fromEntries(counts.rows.map((r) => [String(r.status), Number(r.n)])),
      nextCursor: page.rows.length > opts.limit ? String(payments.at(-1)!.id) : null,
    };
  }

  async overview() {
    const subs = (
      await this.control.db.execute(
        `SELECT s.status, s.billing_interval, s.price_centavos, s.trial_started_at, t.status AS tenant_status,
                EXISTS (SELECT 1 FROM billing_payments p WHERE p.subscription_id = s.id AND p.status = 'paid') AS ever_paid
           FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id WHERE t.status <> 'deleted'`,
      )
    ).rows;
    const tenants = (await this.control.db.execute("SELECT status, COUNT(*) AS n FROM tenants GROUP BY status")).rows;
    const paying = subs.filter((s) => s.status === 'active' && s.price_centavos != null);
    const trials = subs.filter((s) => s.trial_started_at != null);
    const trialsDone = trials.filter((s) => s.status !== 'trialing');
    const converted = trialsDone.filter((s) => Number(s.ever_paid) === 1);
    return {
      mrrCentavos: mrrCentavos(paying.map((s) => ({ priceCentavos: Number(s.price_centavos), interval: s.billing_interval as BillingInterval }))),
      paying: paying.length,
      trialing: subs.filter((s) => s.status === 'trialing').length,
      pastDue: subs.filter((s) => s.status === 'past_due' && s.tenant_status === 'active').length,
      readOnly: subs.filter((s) => s.tenant_status === 'read_only').length,
      canceled: subs.filter((s) => s.status === 'canceled').length,
      trialConversions: { ended: trialsDone.length, converted: converted.length, stillTrialing: trials.length - trialsDone.length },
      tenantsByStatus: Object.fromEntries(tenants.map((r) => [String(r.status), Number(r.n)])),
    };
  }
}

export interface PaymentRow {
  id: string;
  tenant_id: string;
  subscription_id: string;
  plan_id: string;
  billing_interval: BillingInterval;
  amount_centavos: number;
  kind: 'checkout' | 'auto_start' | 'renewal';
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'mismatch';
  provider_ref: string | null;
}

export { WebhookError };

/** Starts the free trial on the plan picked at signup. Does nothing if the business already has a subscription. */
export async function startTrial(control: ControlRepo, tenantId: string, planId: string, nowIso = new Date().toISOString()): Promise<void> {
  const rs = await control.db.execute({ sql: 'SELECT active FROM plans WHERE id = ?', args: [planId] });
  if (!rs.rows[0] || Number(rs.rows[0].active) !== 1) throw new BillingError(400, 'Pick one of the plans on offer.', 'unknown_plan');
  const days = Number((await control.db.execute("SELECT value FROM platform_settings WHERE key = 'trial_days'")).rows[0]?.value ?? 14);
  const trialDays = Number.isSafeInteger(days) && days >= 0 && days <= 365 ? days : 14;
  await control.db.execute({
    sql: `INSERT INTO subscriptions (id, tenant_id, plan_id, status, billing_interval, trial_started_at, trial_ends_at, created_at, updated_at)
          SELECT ?, ?, ?, 'trialing', 'monthly', ?, ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM subscriptions WHERE tenant_id = ?)`,
    args: [randomUUID(), tenantId, planId, nowIso, addDays(nowIso, trialDays), nowIso, nowIso, tenantId],
  });
}
