import { describe, expect, it } from 'vitest';
import type { Cart } from './cart';
import { offlineSale, savedCopyExpired } from './offline';
import { addDays, manilaToday, rangeOf } from './reportDates';
import type { Me, Settings } from './types';

const cart: Cart = {
  orderId: '3f2a9c10-0000-4000-8000-000000000000',
  orderType: 'take_out',
  note: '',
  discount: { kind: 'senior', lineKeys: ['a'], idNumber: 'SC-1' },
  lines: [
    { key: 'a', itemId: 'i1', variantId: 'v1', itemName: 'Taro', variantName: 'M', unitPriceCentavos: 10000, modifiers: [{ id: 'm1', group: 'Add-ons', name: 'Pearls', priceCentavos: 1200 }], quantity: 1 },
    { key: 'b', itemId: 'i2', variantId: 'v2', itemName: 'Latte', variantName: '', unitPriceCentavos: 5000, modifiers: [], quantity: 2 },
  ],
};
const me = { tenantId: 't1', member: { id: 'm', name: 'Ana' } } as Me;
const tax = { vatRegistered: true, vatRateBasisPoints: 1200, pricesIncludeVat: true, seniorPwdDiscountBasisPoints: 2000, seniorPwdVatExempt: true };
const settings = { tax: { ...tax, confirmed: false } } as Settings;

describe('a sale made offline', () => {
  const sale = offlineSale(cart, [{ method: 'cash', tenderedCentavos: 20000 }], 'device-1', me, settings, '2026-12-25T02:00:00.000Z');
  it('shows the same totals it sends, and keeps the prices and tax rules it was sold under', () => {
    // ₱112.00 senior, VAT-exempt → ₱80.00; plus 2 × ₱50.00
    expect(sale.order.totalCentavos).toBe(18000);
    expect(sale.body).toMatchObject({
      expectedTotalCentavos: 18000,
      deviceId: 'device-1',
      discount: { kind: 'senior', idNumber: 'SC-1', lineIndexes: [0] },
      offline: { soldAt: '2026-12-25T02:00:00.000Z', cashierMemberId: 'm', tax },
    });
    expect(sale.order.payments[0]!.changeCentavos).toBe(2000);
    expect(sale.order.offlineCode).toBe('3F2A9');
  });
  it('is only allowed for a week on the same saved copy', () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    expect(savedCopyExpired(ago(6.9))).toBe(false);
    expect(savedCopyExpired(ago(7.1))).toBe(true);
  });
});

describe('report dates', () => {
  it('follow the Philippine day, months and years', () => {
    expect(manilaToday(new Date('2026-12-31T15:59:00Z'))).toBe('2026-12-31');
    expect(manilaToday(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01');
    const any = { from: '', to: '' };
    expect(rangeOf('lastMonth', any, '2027-01-15')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(rangeOf('month', any, '2027-03-09')).toEqual({ from: '2027-03-01', to: '2027-03-09' });
    expect(rangeOf('week', any, '2027-03-03')).toEqual({ from: '2027-02-25', to: '2027-03-03' });
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
});
