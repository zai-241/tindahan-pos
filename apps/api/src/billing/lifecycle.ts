/**
 * The subscription rules, as pure functions of the stored row and the time. Everything that
 * decides what a shop may do or what a payment buys lives here, so it is tested in one place.
 *
 * Rules Zai confirmed for Phase 4:
 * - 14-day trial on the plan picked at signup, no card.
 * - When a trial or a paid period ends unpaid: 7 days of grace with a banner, then read-only
 *   (no selling; reports, export and paying still work). Nothing is deleted.
 * - Upgrade mid-period: starts now; the unused value of the old period becomes extra days.
 * - Downgrade and cancel: take effect when the paid period ends. No refunds from the system.
 * - Over a plan's limits after a downgrade or lapse: keep everything, block adding more.
 */

export type BillingInterval = 'monthly' | 'yearly';
export type SubStatus = 'trialing' | 'active' | 'past_due' | 'canceled';
export type Access = 'full' | 'read_only' | 'canceled';

export const DAY_MS = 86_400_000;

export interface PlanPrice {
  id: string;
  name: string;
  priceMonthlyCentavos: number;
  priceYearlyCentavos: number;
}

export interface SubState {
  planId: string;
  status: SubStatus;
  interval: BillingInterval;
  trialEndsAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  pendingPlanId: string | null;
}

export interface Evaluation {
  status: SubStatus;
  access: Access;
  /** When the paid (or trial) time runs out. */
  paidThrough: string | null;
  /** Last day selling still works after paidThrough; null while paid. */
  graceEndsAt: string | null;
  /** A downgrade scheduled for the end of the period that has now arrived. */
  switchToPlanId: string | null;
}

export const priceFor = (plan: PlanPrice, interval: BillingInterval) =>
  interval === 'yearly' ? plan.priceYearlyCentavos : plan.priceMonthlyCentavos;

/** Calendar months/years in UTC. 31 January + 1 month = 28 (or 29) February, never 3 March. */
export function addInterval(iso: string, interval: BillingInterval, count = 1): string {
  const d = new Date(iso);
  const months = interval === 'yearly' ? 12 * count : count;
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const targetYear = y + Math.floor(m / 12);
  const targetMonth = ((m % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const out = new Date(d);
  out.setUTCFullYear(targetYear, targetMonth, Math.min(d.getUTCDate(), lastDay));
  return out.toISOString();
}

export const addDays = (iso: string, days: number) => new Date(new Date(iso).getTime() + days * DAY_MS).toISOString();

/** Where the shop stands right now. Never moves money; the caller stores the result. */
export function evaluate(sub: SubState, nowIso: string, graceDays: number): Evaluation {
  const now = new Date(nowIso).getTime();
  if (sub.status === 'canceled') {
    return { status: 'canceled', access: 'canceled', paidThrough: sub.currentPeriodEnd, graceEndsAt: null, switchToPlanId: null };
  }
  const paidThrough = sub.status === 'trialing' ? sub.trialEndsAt : (sub.currentPeriodEnd ?? sub.trialEndsAt);
  if (paidThrough && now < new Date(paidThrough).getTime()) {
    return { status: sub.status === 'trialing' ? 'trialing' : 'active', access: 'full', paidThrough, graceEndsAt: null, switchToPlanId: null };
  }
  // Paid time is over.
  if (sub.cancelAtPeriodEnd) {
    return { status: 'canceled', access: 'canceled', paidThrough, graceEndsAt: null, switchToPlanId: null };
  }
  const graceEndsAt = addDays(paidThrough ?? nowIso, graceDays);
  return {
    status: 'past_due',
    access: now < new Date(graceEndsAt).getTime() ? 'full' : 'read_only',
    paidThrough,
    graceEndsAt,
    switchToPlanId: sub.pendingPlanId && sub.pendingPlanId !== sub.planId ? sub.pendingPlanId : null,
  };
}

export const isUpgrade = (from: PlanPrice, to: PlanPrice) => to.priceMonthlyCentavos > from.priceMonthlyCentavos;

/**
 * Unused value of the current paid period, converted to whole days of the new plan.
 * Example: 15 of 30 days left on ₱499/month = ₱249.50 of value; Growth at ₱999/month buys
 * 7 whole days with it. Integer centavos and floor rounding, so we never give away more than paid.
 */
export function upgradeCreditDays(args: {
  nowIso: string;
  periodStart: string;
  periodEnd: string;
  oldPeriodPriceCentavos: number;
  newPeriodPriceCentavos: number;
  newPeriodStart: string;
  newPeriodEnd: string;
}): { creditCentavos: number; creditDays: number } {
  const now = new Date(args.nowIso).getTime();
  const start = new Date(args.periodStart).getTime();
  const end = new Date(args.periodEnd).getTime();
  const remaining = Math.max(0, end - Math.max(now, start));
  const length = end - start;
  if (remaining <= 0 || length <= 0 || args.oldPeriodPriceCentavos <= 0 || args.newPeriodPriceCentavos <= 0) {
    return { creditCentavos: 0, creditDays: 0 };
  }
  const creditCentavos = Math.floor((args.oldPeriodPriceCentavos * remaining) / length);
  const newLength = new Date(args.newPeriodEnd).getTime() - new Date(args.newPeriodStart).getTime();
  const creditMs = Math.floor((creditCentavos * newLength) / args.newPeriodPriceCentavos);
  return { creditCentavos, creditDays: Math.floor(creditMs / DAY_MS) };
}

export interface PaymentPlan {
  /** Why this payment is allowed or not. */
  kind: 'new_period' | 'extend' | 'upgrade' | 'after_trial';
  periodStart: string;
  periodEnd: string;
  creditDays: number;
  creditCentavos: number;
}

export class BillingRuleError extends Error {
  constructor(
    readonly code: 'downgrade_at_period_end' | 'unknown_plan' | 'canceled',
    message: string,
  ) {
    super(message);
  }
}

/**
 * What paying for `plan` on `interval` now would buy. Used both to quote it before checkout
 * and to apply it when the payment arrives (with the time it arrived).
 */
export function planPayment(sub: SubState, current: PlanPrice, next: PlanPrice, interval: BillingInterval, nowIso: string): PaymentPlan {
  const now = new Date(nowIso).getTime();
  const nextPrice = priceFor(next, interval);

  // Paying during the trial keeps the rest of the trial; the paid time starts after it.
  if (sub.status === 'trialing' && sub.trialEndsAt && now < new Date(sub.trialEndsAt).getTime()) {
    return { kind: 'after_trial', periodStart: sub.trialEndsAt, periodEnd: addInterval(sub.trialEndsAt, interval), creditDays: 0, creditCentavos: 0 };
  }

  const paidThrough = sub.status === 'active' || sub.status === 'past_due' ? sub.currentPeriodEnd : null;
  const stillPaid = paidThrough !== null && now < new Date(paidThrough).getTime();

  if (stillPaid && next.id === current.id) {
    return { kind: 'extend', periodStart: paidThrough, periodEnd: addInterval(paidThrough, interval), creditDays: 0, creditCentavos: 0 };
  }
  if (stillPaid && !isUpgrade(current, next)) {
    throw new BillingRuleError('downgrade_at_period_end', `Moving to ${next.name} starts when your paid time ends. Schedule it instead of paying now.`);
  }
  if (stillPaid) {
    const end = addInterval(nowIso, interval);
    const credit = upgradeCreditDays({
      nowIso,
      periodStart: sub.currentPeriodStart ?? nowIso,
      periodEnd: paidThrough,
      oldPeriodPriceCentavos: priceFor(current, sub.interval),
      newPeriodPriceCentavos: nextPrice,
      newPeriodStart: nowIso,
      newPeriodEnd: end,
    });
    return { kind: 'upgrade', periodStart: nowIso, periodEnd: addDays(end, credit.creditDays), ...credit };
  }
  return { kind: 'new_period', periodStart: nowIso, periodEnd: addInterval(nowIso, interval), creditDays: 0, creditCentavos: 0 };
}

/** Monthly recurring revenue from what paying shops pay: yearly counts as a twelfth, halves up. */
export function mrrCentavos(paying: { priceCentavos: number; interval: BillingInterval }[]): number {
  return paying.reduce((sum, s) => sum + (s.interval === 'yearly' ? Math.floor((s.priceCentavos + 6) / 12) : s.priceCentavos), 0);
}
