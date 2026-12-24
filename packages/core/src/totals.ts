/**
 * The one function that computes every money figure on an order: line totals, discount,
 * VAT, total due, payments applied and change. The sell screen, checkout, receipts and the
 * API all call this, so a total can never disagree with itself.
 *
 * Rules
 * - Every amount is an integer number of centavos. Non-integers or negatives throw.
 * - Rounding is to the nearest centavo, halves round up (₱0.005 → ₱0.01). [Confirmed by the owner, Phase 2 review.]
 * - One discount per order: a promo (percent or fixed) OR a Senior Citizen / PWD discount on
 *   the lines that belong to that customer. [Confirmed by the owner, Phase 2 review.]
 * - VAT, its rate, VAT-inclusive pricing and the Senior/PWD rules all come from the tenant's
 *   tax settings, never from constants here. Defaults are placeholders until an accountant
 *   or BIR confirms them.
 */

export interface TaxSettings {
  vatRegistered: boolean;
  /** 1200 = 12%. */
  vatRateBasisPoints: number;
  /** true: menu prices already include VAT. */
  pricesIncludeVat: boolean;
  /** 2000 = 20%. */
  seniorPwdDiscountBasisPoints: number;
  /** Senior/PWD lines are sold VAT-exempt (VAT is removed before the discount). */
  seniorPwdVatExempt: boolean;
}

export interface LineInput {
  unitPriceCentavos: number;
  /** Per-unit prices of the chosen modifiers (free ones are 0). */
  modifierPricesCentavos?: number[];
  quantity: number;
}

export type DiscountInput =
  | { kind: 'percent'; basisPoints: number }
  | { kind: 'fixed'; amountCentavos: number }
  | { kind: 'senior' | 'pwd'; lineIndexes: number[] };

export type PaymentMethod = 'cash' | 'gcash' | 'maya' | 'card';

export type PaymentInput =
  | { method: 'cash'; tenderedCentavos: number }
  | { method: 'gcash' | 'maya' | 'card'; amountCentavos: number; reference?: string | null };

export interface AppliedPayment {
  method: PaymentMethod;
  /** What this payment contributes to the order (for cash: tendered minus change). */
  amountCentavos: number;
  tenderedCentavos: number | null;
  changeCentavos: number | null;
  reference: string | null;
}

export type PaymentIssue =
  | 'reference_required'
  | 'non_cash_exceeds_total'
  | 'more_than_one_cash'
  | 'cash_not_needed'
  | 'empty_payment';

export interface LineTotals {
  /** (unit + modifiers) × quantity, as priced on the menu. */
  grossCentavos: number;
  /** True for Senior/PWD lines sold VAT-exempt. */
  vatExempt: boolean;
}

export interface OrderTotals {
  lines: LineTotals[];
  /** Sum of line gross amounts, as priced on the menu. */
  subtotalCentavos: number;
  /** The promo or Senior/PWD discount itself. */
  discountCentavos: number;
  /** VAT taken off Senior/PWD lines because they are VAT-exempt (0 otherwise). */
  vatRemovedCentavos: number;
  /** VATable sales, net of VAT. */
  vatableCentavos: number;
  vatCentavos: number;
  /** VAT-exempt sales (Senior/PWD lines after their discount). */
  vatExemptCentavos: number;
  /** Amount due. */
  totalCentavos: number;
  payments: AppliedPayment[];
  paidCentavos: number;
  /** Still owed; 0 when fully paid. */
  balanceDueCentavos: number;
  changeCentavos: number;
  issues: PaymentIssue[];
  /** Fully paid and no payment problems: the sale may be completed. */
  canComplete: boolean;
}

export class MoneyError extends Error {}

function cents(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MoneyError(`${what} must be a whole number of centavos ≥ 0, got ${value}`);
  }
  return value;
}

/** a × num / den, rounded to the nearest integer with halves up. Integer math only. */
export function mulDivRound(a: number, num: number, den: number): number {
  if (den <= 0) throw new MoneyError('division by zero');
  const p = BigInt(a) * BigInt(num);
  const d = BigInt(den);
  return Number((p * 2n + d) / (d * 2n));
}

function basisPoints(bp: number, what: string): number {
  if (!Number.isInteger(bp) || bp < 0 || bp > 10000) throw new MoneyError(`${what} must be 0–10000 basis points, got ${bp}`);
  return bp;
}

export function computeTotals(input: {
  lines: LineInput[];
  discount?: DiscountInput | null;
  tax: TaxSettings;
  payments?: PaymentInput[];
}): OrderTotals {
  const { tax } = input;
  const vatRate = basisPoints(tax.vatRateBasisPoints, 'VAT rate');
  const scRate = basisPoints(tax.seniorPwdDiscountBasisPoints, 'Senior/PWD discount');

  const lines: LineTotals[] = input.lines.map((l, i) => {
    if (!Number.isSafeInteger(l.quantity) || l.quantity < 1) throw new MoneyError(`line ${i + 1}: quantity must be a whole number ≥ 1`);
    const unit = cents(l.unitPriceCentavos, `line ${i + 1} price`) +
      (l.modifierPricesCentavos ?? []).reduce((s, m) => s + cents(m, `line ${i + 1} modifier price`), 0);
    return { grossCentavos: unit * l.quantity, vatExempt: false };
  });
  const subtotal = lines.reduce((s, l) => s + l.grossCentavos, 0);

  const discount = input.discount ?? null;
  let discountCentavos = 0;
  let vatRemoved = 0;
  let exemptSales = 0; // what the Senior/PWD lines finally cost

  if (discount?.kind === 'senior' || discount?.kind === 'pwd') {
    const picked = new Set(discount.lineIndexes);
    if (picked.size === 0) throw new MoneyError('Senior/PWD discount needs at least one line');
    for (const i of picked) {
      const line = lines[i];
      if (!Number.isInteger(i) || !line) throw new MoneyError(`Senior/PWD discount names line ${i + 1}, which does not exist`);
      const gross = line.grossCentavos;
      // VAT-registered and exempt: take the VAT out first, then discount the VAT-free price.
      const exempt = tax.vatRegistered && tax.seniorPwdVatExempt;
      const base = exempt && tax.pricesIncludeVat ? mulDivRound(gross, 10000, 10000 + vatRate) : gross;
      const off = mulDivRound(base, scRate, 10000);
      if (exempt) {
        line.vatExempt = true;
        vatRemoved += gross - base;
        exemptSales += base - off;
      }
      discountCentavos += off;
    }
  } else if (discount?.kind === 'percent') {
    discountCentavos = mulDivRound(subtotal, basisPoints(discount.basisPoints, 'Promo'), 10000);
  } else if (discount?.kind === 'fixed') {
    discountCentavos = Math.min(cents(discount.amountCentavos, 'Fixed discount'), subtotal);
  }

  // Everything not sold VAT-exempt.
  const exemptGross = lines.filter((l) => l.vatExempt).reduce((s, l) => s + l.grossCentavos, 0);
  const regularGross = subtotal - exemptGross;
  // Promo discounts reduce the regular sales; a Senior/PWD discount on a non-exempt setup does too.
  const regularAfterDiscount = regularGross - (exemptGross > 0 ? 0 : discountCentavos);

  let vatable = 0;
  let vat = 0;
  let regularDue = regularAfterDiscount;
  if (tax.vatRegistered) {
    if (tax.pricesIncludeVat) {
      vatable = mulDivRound(regularAfterDiscount, 10000, 10000 + vatRate);
      vat = regularAfterDiscount - vatable;
    } else {
      vatable = regularAfterDiscount;
      vat = mulDivRound(regularAfterDiscount, vatRate, 10000);
      regularDue = regularAfterDiscount + vat;
    }
  }
  const total = regularDue + exemptSales;

  // ---- Payments ---------------------------------------------------------------------------
  const issues = new Set<PaymentIssue>();
  const applied: AppliedPayment[] = [];
  const payments = input.payments ?? [];
  const cashPayments = payments.filter((p) => p.method === 'cash');
  if (cashPayments.length > 1) issues.add('more_than_one_cash');

  let nonCash = 0;
  for (const p of payments) {
    if (p.method === 'cash') continue;
    const amount = cents(p.amountCentavos, `${p.method} amount`);
    if (amount === 0) issues.add('empty_payment');
    const reference = p.reference?.trim() || null;
    if ((p.method === 'gcash' || p.method === 'maya') && !reference) issues.add('reference_required');
    nonCash += amount;
    applied.push({ method: p.method, amountCentavos: amount, tenderedCentavos: null, changeCentavos: null, reference });
  }
  if (nonCash > total) issues.add('non_cash_exceeds_total');

  const remaining = Math.max(0, total - nonCash);
  let change = 0;
  let cashApplied = 0;
  const cash = cashPayments[0];
  if (cash) {
    const tendered = cents(cash.tenderedCentavos, 'Cash tendered');
    if (tendered === 0) issues.add('empty_payment');
    else if (remaining === 0) issues.add('cash_not_needed');
    else {
      cashApplied = Math.min(tendered, remaining);
      change = tendered - cashApplied;
      // Cash goes first on the receipt.
      applied.unshift({ method: 'cash', amountCentavos: cashApplied, tenderedCentavos: tendered, changeCentavos: change, reference: null });
    }
  }

  const paid = nonCash + cashApplied;
  const balanceDue = Math.max(0, total - paid);
  const issueList = [...issues];

  return {
    lines,
    subtotalCentavos: subtotal,
    discountCentavos,
    vatRemovedCentavos: vatRemoved,
    vatableCentavos: vatable,
    vatCentavos: vat,
    vatExemptCentavos: exemptSales,
    totalCentavos: total,
    payments: applied,
    paidCentavos: paid,
    balanceDueCentavos: balanceDue,
    changeCentavos: change,
    issues: issueList,
    canComplete: issueList.length === 0 && balanceDue === 0 && (payments.length > 0 || total === 0),
  };
}
