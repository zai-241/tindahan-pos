import { describe, expect, it } from 'vitest';
import { daysWord, featuresSummary, limitsSummary, overSummary, priceLabel, shortDate, type Plan } from './billing';

const starter: Plan = {
  id: 'starter',
  name: 'Starter',
  description: '',
  priceMonthlyCentavos: 49900,
  priceYearlyCentavos: 499000,
  limits: { devices: 1, users: 3, items: 200, branches: 1 },
  features: ['daily_report'],
  active: true,
  sortOrder: 1,
};

describe('billing display helpers', () => {
  it('prices plans per interval in pesos', () => {
    expect(priceLabel(starter, 'monthly')).toBe('₱499.00 a month');
    expect(priceLabel(starter, 'yearly')).toBe('₱4,990.00 a year');
  });

  it('summarises limits with singular and plural nouns, and unlimited', () => {
    expect(limitsSummary(starter.limits)).toBe('1 register · 3 staff members · 200 menu items');
    expect(limitsSummary({ devices: null, users: null, items: null, branches: null })).toBe('Unlimited registers · Unlimited staff members · Unlimited menu items');
  });

  it('names features in plain words', () => {
    expect(featuresSummary(['inventory', 'csv_export'])).toBe('Inventory and recipes, CSV export');
  });

  it('describes what is over the limit', () => {
    expect(overSummary([{ key: 'users', limit: 3, used: 5 }])).toBe('5 staff members (plan allows 3)');
  });

  it('formats dates in Philippine time and counts days', () => {
    // 16:30 UTC on 14 Dec is already 15 Dec in Manila (UTC+8).
    expect(shortDate('2026-12-14T16:30:00.000Z')).toBe('15 Dec 2026');
    expect(shortDate(null)).toBe('');
    expect(daysWord(1)).toBe('1 day');
    expect(daysWord(0)).toBe('0 days');
  });
});
