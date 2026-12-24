import { describe, expect, it } from 'vitest';
import { canAdd, hasFeature, limitMessage, overLimits, parseFeatures, parseLimits, UNRESTRICTED, type Entitlements } from './entitlements';

const starter: Entitlements = {
  planId: 'starter',
  planName: 'Starter',
  limits: parseLimits({ devices: 1, users: 3, items: 200, branches: 1 }),
  features: parseFeatures(['daily_report']),
};

describe('entitlements', () => {
  it('#9: a Starter business with one register cannot add a second', () => {
    expect(canAdd(starter, 'devices', 0)).toBe(true);
    expect(canAdd(starter, 'devices', 1)).toBe(false);
    expect(limitMessage(starter, 'devices')).toBe('Your Starter plan allows 1 register. Upgrade to add another.');
  });

  it('counts staff and menu items against the plan', () => {
    expect(canAdd(starter, 'users', 2)).toBe(true);
    expect(canAdd(starter, 'users', 3)).toBe(false);
    expect(canAdd(starter, 'items', 199)).toBe(true);
    expect(canAdd(starter, 'items', 200)).toBe(false);
    expect(limitMessage(starter, 'users')).toBe('Your Starter plan allows 3 staff members. Upgrade to add another.');
  });

  it('null means no limit, and a business with no plan is unrestricted', () => {
    expect(canAdd(UNRESTRICTED, 'devices', 10_000)).toBe(true);
    expect(hasFeature(UNRESTRICTED, 'inventory')).toBe(true);
  });

  it('features come only from the plan', () => {
    expect(hasFeature(starter, 'daily_report')).toBe(true);
    expect(hasFeature(starter, 'inventory')).toBe(false);
    expect(hasFeature(starter, 'csv_export')).toBe(false);
  });

  it('after a downgrade, reports what is over the limit without removing anything', () => {
    expect(overLimits(starter, { devices: 3, users: 2, items: 250 })).toEqual([
      { key: 'devices', limit: 1, used: 3 },
      { key: 'items', limit: 200, used: 250 },
    ]);
  });

  it('malformed stored limits count as no limit instead of locking the shop out', () => {
    expect(parseLimits({ devices: -1, users: 2.5, items: '9', branches: null })).toEqual({ devices: null, users: null, items: null, branches: null });
    expect(parseLimits('nonsense')).toEqual({ devices: null, users: null, items: null, branches: null });
    expect(parseFeatures(['inventory', 'teleport'])).toEqual(['inventory']);
  });
});
