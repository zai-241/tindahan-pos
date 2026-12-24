/**
 * What a plan allows. One check, used by the API (which enforces it) and the web app (which
 * only hides or explains). Plans themselves are data in the control database.
 */

export const FEATURES = ['daily_report', 'full_reports', 'csv_export', 'inventory', 'shifts', 'multi_branch', 'loyalty'] as const;
export type FeatureKey = (typeof FEATURES)[number];

export const LIMIT_KEYS = ['devices', 'users', 'items', 'branches'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** null = no limit. */
export type Limits = Record<LimitKey, number | null>;

export interface Entitlements {
  planId: string | null;
  planName: string | null;
  limits: Limits;
  features: FeatureKey[];
}

export const NO_LIMITS: Limits = { devices: null, users: null, items: null, branches: null };

/** A business with no subscription row (set up by an admin before plans existed): nothing limited. */
export const UNRESTRICTED: Entitlements = { planId: null, planName: null, limits: NO_LIMITS, features: [...FEATURES] };

export const LIMIT_NOUN: Record<LimitKey, [singular: string, plural: string]> = {
  devices: ['register', 'registers'],
  users: ['staff member', 'staff members'],
  items: ['menu item', 'menu items'],
  branches: ['branch', 'branches'],
};

/** Reads limits from stored JSON. Anything malformed counts as "no limit" rather than locking a shop out. */
export function parseLimits(raw: unknown): Limits {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...NO_LIMITS };
  for (const k of LIMIT_KEYS) {
    const v = obj[k];
    out[k] = typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  }
  return out;
}

export function parseFeatures(raw: unknown): FeatureKey[] {
  if (!Array.isArray(raw)) return [];
  return FEATURES.filter((f) => raw.includes(f));
}

export function hasFeature(e: Entitlements, feature: FeatureKey): boolean {
  return e.features.includes(feature);
}

/** May one more be added, given how many are in use now? */
export function canAdd(e: Entitlements, key: LimitKey, inUse: number): boolean {
  const limit = e.limits[key];
  return limit === null || inUse < limit;
}

/** Everything over the plan's limits (after a downgrade or lapse). Nothing is removed; adding is blocked. */
export function overLimits(e: Entitlements, usage: Partial<Record<LimitKey, number>>): { key: LimitKey; limit: number; used: number }[] {
  const out: { key: LimitKey; limit: number; used: number }[] = [];
  for (const key of LIMIT_KEYS) {
    const limit = e.limits[key];
    const used = usage[key];
    if (limit !== null && used !== undefined && used > limit) out.push({ key, limit, used });
  }
  return out;
}

/** "Your Starter plan allows 1 register. Upgrade to add another." */
export function limitMessage(e: Entitlements, key: LimitKey): string {
  const limit = e.limits[key] ?? 0;
  const [one, many] = LIMIT_NOUN[key];
  return `Your ${e.planName ?? 'current'} plan allows ${limit} ${limit === 1 ? one : many}. Upgrade to add another.`;
}
