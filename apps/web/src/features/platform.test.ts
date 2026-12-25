import { describe, expect, it } from 'vitest';
import { matchesFilter, TENANT_FILTERS, type TenantRow } from './platform';

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const inDays = (d: number) => new Date(NOW + d * 86_400_000).toISOString();
const row = (over: Partial<TenantRow>): TenantRow => ({
  id: 'x', slug: 'x', business_name: 'X', status: 'active', created_at: inDays(-30), read_only_until: null, db_state: 'ready', schema_version: 2, last_error: null,
  sub_status: 'trialing', plan_name: 'Growth', billing_interval: 'monthly', renewal: 'manual', trial_ends_at: inDays(10), current_period_end: null,
  grace_ends_at: null, price_centavos: null, devices: 0, last_paid_at: null, ...over,
});
const filtersFor = (r: TenantRow) => TENANT_FILTERS.map((f) => f.value).filter((f) => f !== 'all' && matchesFilter(r, f, NOW));

describe('business status filter', () => {
  it('puts each kind of business under the right filters', () => {
    expect(filtersFor(row({}))).toEqual(['trialing']);
    expect(filtersFor(row({ sub_status: 'active', price_centavos: 49900 }))).toEqual(['paying']);
    expect(filtersFor(row({ sub_status: 'canceled', status: 'canceled' }))).toEqual(['canceled']);
    expect(filtersFor(row({ sub_status: null, trial_ends_at: null }))).toEqual(['no_plan']);
  });

  it('a trial is "ending" at 7 days or less, and only while it is a trial', () => {
    expect(filtersFor(row({ trial_ends_at: inDays(7) }))).toEqual(['trial_ending', 'trialing']);
    expect(filtersFor(row({ trial_ends_at: inDays(7.01) }))).toEqual(['trialing']);
    expect(filtersFor(row({ sub_status: 'active', price_centavos: 1, trial_ends_at: inDays(2) }))).toEqual(['paying']);
  });

  it('overdue means still in grace; after grace it is read-only', () => {
    expect(filtersFor(row({ sub_status: 'past_due' }))).toEqual(['overdue']);
    expect(filtersFor(row({ sub_status: 'past_due', status: 'read_only' }))).toEqual(['read_only']);
  });
});
