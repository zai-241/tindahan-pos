import { describe, expect, it } from 'vitest';
import { computeTotals, MoneyError, mulDivRound, type LineInput, type TaxSettings } from './totals';

const NON_VAT: TaxSettings = {
  vatRegistered: false,
  vatRateBasisPoints: 1200,
  pricesIncludeVat: true,
  seniorPwdDiscountBasisPoints: 2000,
  seniorPwdVatExempt: true,
};
const VAT_INCLUSIVE: TaxSettings = { ...NON_VAT, vatRegistered: true };
const VAT_EXCLUSIVE: TaxSettings = { ...VAT_INCLUSIVE, pricesIncludeVat: false };

const classicMPearls: LineInput = { unitPriceCentavos: 9000, modifierPricesCentavos: [1500, 0, 0], quantity: 2 };

describe('acceptance tests', () => {
  it('#4: 2 × Classic Milk Tea M + Pearls → ₱210.00; cash ₱500 → change ₱290.00', () => {
    const t = computeTotals({ lines: [classicMPearls], tax: NON_VAT, payments: [{ method: 'cash', tenderedCentavos: 50000 }] });
    expect(t.totalCentavos).toBe(21000);
    expect(t.changeCentavos).toBe(29000);
    expect(t.payments).toEqual([{ method: 'cash', amountCentavos: 21000, tenderedCentavos: 50000, changeCentavos: 29000, reference: null }]);
    expect(t.canComplete).toBe(true);
  });

  it('#5: ₱350.00 with a 10% promo → ₱315.00; ₱200 cash + ₱115 GCash (reference required)', () => {
    const lines = [{ unitPriceCentavos: 35000, quantity: 1 }];
    const discount = { kind: 'percent' as const, basisPoints: 1000 };
    const noRef = computeTotals({
      lines,
      discount,
      tax: NON_VAT,
      payments: [{ method: 'cash', tenderedCentavos: 20000 }, { method: 'gcash', amountCentavos: 11500, reference: '  ' }],
    });
    expect(noRef.totalCentavos).toBe(31500);
    expect(noRef.discountCentavos).toBe(3500);
    expect(noRef.issues).toContain('reference_required');
    expect(noRef.canComplete).toBe(false);

    const ok = computeTotals({
      lines,
      discount,
      tax: NON_VAT,
      payments: [{ method: 'cash', tenderedCentavos: 20000 }, { method: 'gcash', amountCentavos: 11500, reference: '1009 234 5678' }],
    });
    expect(ok.balanceDueCentavos).toBe(0);
    expect(ok.changeCentavos).toBe(0);
    expect(ok.paidCentavos).toBe(31500);
    expect(ok.canComplete).toBe(true);
  });

  it('#6: VAT-registered, VAT-inclusive ₱112.00 → VATable ₱100.00, VAT ₱12.00', () => {
    const t = computeTotals({ lines: [{ unitPriceCentavos: 11200, quantity: 1 }], tax: VAT_INCLUSIVE });
    expect(t.vatableCentavos).toBe(10000);
    expect(t.vatCentavos).toBe(1200);
    expect(t.totalCentavos).toBe(11200);
  });
});

describe('VAT', () => {
  it('non-VAT businesses show no VAT at all', () => {
    const t = computeTotals({ lines: [{ unitPriceCentavos: 11200, quantity: 1 }], tax: NON_VAT });
    expect([t.vatableCentavos, t.vatCentavos, t.vatExemptCentavos]).toEqual([0, 0, 0]);
  });

  it('VAT-exclusive prices add VAT on top', () => {
    const t = computeTotals({ lines: [{ unitPriceCentavos: 10000, quantity: 1 }], tax: VAT_EXCLUSIVE });
    expect(t).toMatchObject({ vatableCentavos: 10000, vatCentavos: 1200, totalCentavos: 11200 });
  });

  it('a promo comes off before VAT is worked out', () => {
    const t = computeTotals({
      lines: [{ unitPriceCentavos: 11200, quantity: 1 }],
      discount: { kind: 'percent', basisPoints: 1000 },
      tax: VAT_INCLUSIVE,
    });
    expect(t).toMatchObject({ discountCentavos: 1120, totalCentavos: 10080, vatableCentavos: 9000, vatCentavos: 1080 });
  });

  it('the VAT rate comes from settings, not a constant', () => {
    const t = computeTotals({ lines: [{ unitPriceCentavos: 10500, quantity: 1 }], tax: { ...VAT_INCLUSIVE, vatRateBasisPoints: 500 } });
    expect(t).toMatchObject({ vatableCentavos: 10000, vatCentavos: 500 });
  });
});

describe('Senior Citizen / PWD (placeholder rules: confirm with an accountant or BIR)', () => {
  it('VAT-registered: remove VAT, then 20% off the VAT-free price', () => {
    const t = computeTotals({
      lines: [{ unitPriceCentavos: 11200, quantity: 1 }],
      discount: { kind: 'senior', lineIndexes: [0] },
      tax: VAT_INCLUSIVE,
    });
    expect(t).toMatchObject({
      subtotalCentavos: 11200,
      vatRemovedCentavos: 1200,
      discountCentavos: 2000,
      vatExemptCentavos: 8000,
      vatCentavos: 0,
      totalCentavos: 8000,
    });
    expect(t.lines[0]!.vatExempt).toBe(true);
  });

  it('non-VAT: 20% off the menu price', () => {
    const t = computeTotals({ lines: [{ unitPriceCentavos: 11200, quantity: 1 }], discount: { kind: 'pwd', lineIndexes: [0] }, tax: NON_VAT });
    expect(t).toMatchObject({ discountCentavos: 2240, vatRemovedCentavos: 0, totalCentavos: 8960 });
  });

  it('only the lines that belong to the senior are discounted; the rest stay VATable', () => {
    const t = computeTotals({
      lines: [
        { unitPriceCentavos: 11200, quantity: 1 }, // the senior's drink
        { unitPriceCentavos: 11200, quantity: 1 }, // a companion's drink
      ],
      discount: { kind: 'senior', lineIndexes: [0] },
      tax: VAT_INCLUSIVE,
    });
    expect(t).toMatchObject({ vatExemptCentavos: 8000, vatableCentavos: 10000, vatCentavos: 1200, totalCentavos: 19200 });
  });

  it('the discount rate comes from settings', () => {
    const t = computeTotals({
      lines: [{ unitPriceCentavos: 10000, quantity: 1 }],
      discount: { kind: 'senior', lineIndexes: [0] },
      tax: { ...NON_VAT, seniorPwdDiscountBasisPoints: 500 },
    });
    expect(t.totalCentavos).toBe(9500);
  });

  it('rejects a line that is not on the order', () => {
    expect(() =>
      computeTotals({ lines: [classicMPearls], discount: { kind: 'senior', lineIndexes: [3] }, tax: NON_VAT }),
    ).toThrow(MoneyError);
  });
});

describe('discounts and rounding', () => {
  it('rounds to the nearest centavo, halves up', () => {
    expect(mulDivRound(33333, 1000, 10000)).toBe(3333); // 3333.3
    expect(mulDivRound(15, 1000, 10000)).toBe(2); // 1.5
    expect(mulDivRound(14, 1000, 10000)).toBe(1); // 1.4
    expect(mulDivRound(11200, 10000, 11200)).toBe(10000);
  });

  it('a fixed discount can never make the total negative', () => {
    const t = computeTotals({ lines: [{ unitPriceCentavos: 5000, quantity: 1 }], discount: { kind: 'fixed', amountCentavos: 9000 }, tax: NON_VAT });
    expect(t).toMatchObject({ discountCentavos: 5000, totalCentavos: 0, canComplete: true });
  });

  it('rejects floats, negatives and bad quantities', () => {
    expect(() => computeTotals({ lines: [{ unitPriceCentavos: 90.5, quantity: 1 }], tax: NON_VAT })).toThrow(MoneyError);
    expect(() => computeTotals({ lines: [{ unitPriceCentavos: -100, quantity: 1 }], tax: NON_VAT })).toThrow(MoneyError);
    expect(() => computeTotals({ lines: [{ unitPriceCentavos: 100, quantity: 0 }], tax: NON_VAT })).toThrow(MoneyError);
    expect(() => computeTotals({ lines: [{ unitPriceCentavos: 100, quantity: 1.5 }], tax: NON_VAT })).toThrow(MoneyError);
    expect(() =>
      computeTotals({ lines: [{ unitPriceCentavos: 100, quantity: 1 }], discount: { kind: 'percent', basisPoints: 12000 }, tax: NON_VAT }),
    ).toThrow(MoneyError);
  });
});

describe('payments', () => {
  const lines = [classicMPearls]; // ₱210

  it('short cash leaves a balance and blocks completing the sale', () => {
    const t = computeTotals({ lines, tax: NON_VAT, payments: [{ method: 'cash', tenderedCentavos: 10000 }] });
    expect(t).toMatchObject({ balanceDueCentavos: 11000, changeCentavos: 0, canComplete: false });
  });

  it('no payment yet: cannot complete', () => {
    expect(computeTotals({ lines, tax: NON_VAT }).canComplete).toBe(false);
  });

  it('Maya needs a reference too; card does not (it comes from the terminal later)', () => {
    expect(computeTotals({ lines, tax: NON_VAT, payments: [{ method: 'maya', amountCentavos: 21000 }] }).issues).toEqual(['reference_required']);
    expect(computeTotals({ lines, tax: NON_VAT, payments: [{ method: 'card', amountCentavos: 21000 }] }).canComplete).toBe(true);
  });

  it('e-wallet payments cannot exceed the total (no change from GCash)', () => {
    const t = computeTotals({ lines, tax: NON_VAT, payments: [{ method: 'gcash', amountCentavos: 30000, reference: 'x1' }] });
    expect(t.issues).toContain('non_cash_exceeds_total');
    expect(t.canComplete).toBe(false);
  });

  it('cash is not taken when e-wallets already cover the total', () => {
    const t = computeTotals({
      lines,
      tax: NON_VAT,
      payments: [{ method: 'gcash', amountCentavos: 21000, reference: 'x1' }, { method: 'cash', tenderedCentavos: 10000 }],
    });
    expect(t.issues).toEqual(['cash_not_needed']);
  });

  it('one cash payment per order', () => {
    const t = computeTotals({
      lines,
      tax: NON_VAT,
      payments: [{ method: 'cash', tenderedCentavos: 10000 }, { method: 'cash', tenderedCentavos: 20000 }],
    });
    expect(t.issues).toContain('more_than_one_cash');
  });
});

describe('invariants over 2,000 random orders', () => {
  // Small deterministic PRNG so a failure is reproducible.
  let seed = 42;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };

  it('every figure is an integer ≥ 0 and the parts always add up', () => {
    for (let run = 0; run < 2000; run++) {
      const lines: LineInput[] = Array.from({ length: 1 + rand(5) }, () => ({
        unitPriceCentavos: rand(50000),
        modifierPricesCentavos: Array.from({ length: rand(3) }, () => rand(5000)),
        quantity: 1 + rand(6),
      }));
      const tax: TaxSettings = {
        vatRegistered: rand(2) === 1,
        vatRateBasisPoints: [1200, 0, 500][rand(3)]!,
        pricesIncludeVat: rand(2) === 1,
        seniorPwdDiscountBasisPoints: 2000,
        seniorPwdVatExempt: rand(2) === 1,
      };
      const kinds = [null, 'percent', 'fixed', 'senior'] as const;
      const k = kinds[rand(4)]!;
      const discount =
        k === 'percent' ? { kind: k, basisPoints: rand(10001) }
        : k === 'fixed' ? { kind: k, amountCentavos: rand(100000) }
        : k === 'senior' ? { kind: k, lineIndexes: [rand(lines.length)] }
        : null;
      const tendered = rand(3_000_000);
      const t = computeTotals({ lines, discount, tax, payments: [{ method: 'cash', tenderedCentavos: tendered }] });

      for (const [key, v] of Object.entries(t)) {
        if (typeof v === 'number') {
          expect(Number.isSafeInteger(v) && v >= 0, `${key}=${v}`).toBe(true);
        }
      }
      // VAT parts: vatable + vat + exempt sales make up the total.
      if (tax.vatRegistered) expect(t.vatableCentavos + t.vatCentavos + t.vatExemptCentavos).toBe(t.totalCentavos);
      // What came off is what the menu says minus what is due (plus VAT added on exclusive prices).
      const added = tax.vatRegistered && !tax.pricesIncludeVat ? t.vatCentavos : 0;
      expect(t.subtotalCentavos - t.discountCentavos - t.vatRemovedCentavos + added).toBe(t.totalCentavos);
      // Cash: paid + balance = total; change only when fully paid.
      if (t.totalCentavos > 0) {
        expect(t.paidCentavos + t.balanceDueCentavos).toBe(t.totalCentavos);
        if (tendered >= t.totalCentavos) expect(t.changeCentavos).toBe(tendered - t.totalCentavos);
        else expect(t.changeCentavos).toBe(0);
      }
    }
  });
});
