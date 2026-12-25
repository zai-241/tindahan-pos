import { LIMIT_NOUN, type Entitlements, type FeatureKey, type LimitKey, type Limits } from '@pos/core';
import { formatPeso } from '@/lib/money';

export type BillingInterval = 'monthly' | 'yearly';
export type SubStatus = 'trialing' | 'active' | 'past_due' | 'canceled';
export type Access = 'full' | 'read_only' | 'canceled';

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
  daysLeft: number | null;
  entitlements: Entitlements;
  usage: Record<'devices' | 'users' | 'items', number>;
  over: { key: LimitKey; limit: number; used: number }[];
}

export const NO_BILLING: BillingStatus = {
  hasPlan: false, plan: null, status: null, access: 'full', interval: null, renewal: 'manual', trialEndsAt: null, paidThrough: null,
  graceEndsAt: null, cancelAtPeriodEnd: false, pendingPlan: null, daysLeft: null,
  entitlements: { planId: null, planName: null, limits: { devices: null, users: null, items: null, branches: null }, features: [] },
  usage: { devices: 0, users: 0, items: 0 }, over: [],
};

const FEATURE_LABEL: Record<FeatureKey, string> = {
  daily_report: 'Daily sales report',
  full_reports: 'Full reports',
  csv_export: 'CSV export',
  inventory: 'Inventory and recipes',
  shifts: 'Shifts and cash count',
  multi_branch: 'Multi-branch reports',
  loyalty: 'Loyalty',
};

export const priceOf = (plan: Plan, interval: BillingInterval) => (interval === 'yearly' ? plan.priceYearlyCentavos : plan.priceMonthlyCentavos);

/** "₱499.00 a month" / "₱4,990.00 a year". */
export const priceLabel = (plan: Plan, interval: BillingInterval) => `${formatPeso(priceOf(plan, interval))} a ${interval === 'yearly' ? 'year' : 'month'}`;

const limitText = (key: LimitKey, n: number | null) => {
  const [one, many] = LIMIT_NOUN[key];
  return n === null ? `Unlimited ${many}` : `${n} ${n === 1 ? one : many}`;
};

/** "1 register · 3 staff members · 200 menu items" */
export function limitsSummary(limits: Limits): string {
  return (['devices', 'users', 'items'] as const).map((k) => limitText(k, limits[k])).join(' · ');
}

/** Not built yet, so shops are never told they are paying for them. */
export const UNBUILT: readonly FeatureKey[] = ['multi_branch', 'loyalty'];

export const featuresSummary = (features: FeatureKey[]) =>
  features.filter((f) => !UNBUILT.includes(f)).map((f) => FEATURE_LABEL[f]).join(', ');

export const FEATURE_LABELS = FEATURE_LABEL;

const DATE_PARTS = new Intl.DateTimeFormat('en-PH', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Manila' });

/** "15 Dec 2026" in Philippine time, the same on every browser (built from parts, not locale order). */
export function shortDate(iso: string | null): string {
  if (!iso) return '';
  const p = Object.fromEntries(DATE_PARTS.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.year}`;
}

export const daysWord = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export function overSummary(over: BillingStatus['over']): string {
  return over.map((o) => `${o.used} ${LIMIT_NOUN[o.key][o.used === 1 ? 0 : 1]} (plan allows ${o.limit})`).join(', ');
}
