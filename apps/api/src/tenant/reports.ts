import type { Client } from '@libsql/client';
import { manilaDay } from './orders.js';

/** UTC bounds for whole Manila days, both ends included. */
export function manilaRange(from: string, to: string) {
  const start = manilaDay(new Date(`${from}T00:00:00+08:00`));
  const end = manilaDay(new Date(`${to}T00:00:00+08:00`));
  return { start: start.start, end: end.end, days: Math.round((Date.parse(end.end) - Date.parse(start.start)) / 86_400_000) };
}

const IN_RANGE = "o.status = 'completed' AND o.created_at >= ? AND o.created_at < ?";
const VOIDED = "EXISTS (SELECT 1 FROM order_adjustments v WHERE v.order_id = o.id AND v.kind = 'void')";
const KEPT = `${IN_RANGE} AND NOT ${VOIDED}`;
const LOCAL = "datetime(o.created_at, '+8 hours')";

/**
 * Sales for a range of Manila days. Net sales = sales, minus voided orders (on the day of the sale),
 * minus refunds (on the day the money went back). Discounts are already taken off sales.
 */
export async function salesReport(db: Client, from: string, to: string) {
  const r = manilaRange(from, to);
  const args = [r.start, r.end];
  const all = async (sql: string) => (await db.execute({ sql, args })).rows;
  const [days, refunds, tax, methods, discounts, cashiers, items, hours] = await Promise.all([
    all(`SELECT date(${LOCAL}) AS day, COUNT(*) AS orders, SUM(o.total_centavos) AS sales,
                SUM(CASE WHEN ${VOIDED} THEN 1 ELSE 0 END) AS voided_orders,
                SUM(CASE WHEN ${VOIDED} THEN o.total_centavos ELSE 0 END) AS voided
           FROM orders o WHERE ${IN_RANGE} GROUP BY day ORDER BY day`),
    all(`SELECT date(datetime(a.created_at, '+8 hours')) AS day, SUM(a.amount_centavos) AS n
           FROM order_adjustments a WHERE a.kind = 'refund' AND a.created_at >= ? AND a.created_at < ? GROUP BY day`),
    all(`SELECT COALESCE(SUM(o.vatable_centavos), 0) AS vatable, COALESCE(SUM(o.vat_centavos), 0) AS vat, COALESCE(SUM(o.vat_exempt_centavos), 0) AS exempt
           FROM orders o WHERE ${KEPT}`),
    all(`SELECT p.method, COUNT(*) AS payments, SUM(p.amount_centavos) AS n FROM payments p JOIN orders o ON o.id = p.order_id WHERE ${KEPT} GROUP BY p.method ORDER BY n DESC`),
    all(`SELECT d.kind, COUNT(*) AS orders, SUM(d.amount_centavos) AS n FROM order_discounts d JOIN orders o ON o.id = d.order_id WHERE ${KEPT} GROUP BY d.kind ORDER BY n DESC`),
    all(`SELECT COALESCE(m.display_name, 'Unknown') AS name, COUNT(*) AS orders, SUM(o.total_centavos) AS n
           FROM orders o LEFT JOIN members m ON m.id = o.cashier_member_id WHERE ${KEPT} GROUP BY o.cashier_member_id ORDER BY n DESC`),
    all(`SELECT l.item_name, COALESCE(l.variant_name, '') AS variant_name, SUM(l.quantity) AS quantity, SUM(l.line_total_centavos) AS n
           FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE ${KEPT} GROUP BY l.item_name, l.variant_name ORDER BY quantity DESC, n DESC`),
    all(`SELECT CAST(strftime('%H', ${LOCAL}) AS INTEGER) AS hour, COUNT(*) AS orders, SUM(o.total_centavos) AS n FROM orders o WHERE ${KEPT} GROUP BY hour ORDER BY hour`),
  ]);

  const refundOn = new Map(refunds.map((x) => [String(x.day), Number(x.n)]));
  const byDay = new Map(days.map((d) => [String(d.day), d]));
  const dayRows = [...new Set([...byDay.keys(), ...refundOn.keys()])].sort().map((day) => {
    const d = byDay.get(day);
    const sales = Number(d?.sales ?? 0);
    const voided = Number(d?.voided ?? 0);
    const refunded = refundOn.get(day) ?? 0;
    return {
      day,
      orders: Number(d?.orders ?? 0) - Number(d?.voided_orders ?? 0),
      voidedOrders: Number(d?.voided_orders ?? 0),
      salesCentavos: sales,
      voidedCentavos: voided,
      refundedCentavos: refunded,
      netCentavos: sales - voided - refunded,
    };
  });
  const total = (k: 'orders' | 'voidedOrders' | 'salesCentavos' | 'voidedCentavos' | 'refundedCentavos' | 'netCentavos') => dayRows.reduce((n, d) => n + d[k], 0);
  return {
    from,
    to,
    totals: {
      orders: total('orders'),
      voidedOrders: total('voidedOrders'),
      salesCentavos: total('salesCentavos'),
      voidedCentavos: total('voidedCentavos'),
      refundedCentavos: total('refundedCentavos'),
      netCentavos: total('netCentavos'),
      discountCentavos: discounts.reduce((n, d) => n + Number(d.n), 0),
      vatableCentavos: Number(tax[0]!.vatable),
      vatCentavos: Number(tax[0]!.vat),
      vatExemptCentavos: Number(tax[0]!.exempt),
    },
    days: dayRows,
    methods: methods.map((m) => ({ method: String(m.method), payments: Number(m.payments), amountCentavos: Number(m.n) })),
    discounts: discounts.map((d) => ({ kind: String(d.kind), orders: Number(d.orders), amountCentavos: Number(d.n) })),
    cashiers: cashiers.map((x) => ({ name: String(x.name), orders: Number(x.orders), salesCentavos: Number(x.n) })),
    items: items.map((i) => ({ itemName: String(i.item_name), variantName: String(i.variant_name), quantity: Number(i.quantity), salesCentavos: Number(i.n) })),
    hours: hours.map((x) => ({ hour: Number(x.hour), orders: Number(x.orders), salesCentavos: Number(x.n) })),
  };
}

const pesos = (centavos: unknown) => (Number(centavos ?? 0) / 100).toFixed(2);

/** Opens in Excel with ₱ and ñ intact. A quote in front stops a name like "=1+1" from running as a formula. */
export function toCsv(rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** One row per order, in the order they were sold. */
export async function ordersCsv(db: Client, from: string, to: string): Promise<string> {
  const r = manilaRange(from, to);
  const rs = await db.execute({
    sql: `SELECT o.*, ${LOCAL} AS sold_at, m.display_name AS cashier,
                 (SELECT group_concat(l.quantity || ' x ' || l.item_name || COALESCE(' ' || l.variant_name, ''), '; ') FROM order_lines l WHERE l.order_id = o.id) AS items,
                 (SELECT group_concat(p.method || ' ' || printf('%.2f', p.amount_centavos / 100.0) || COALESCE(' ref ' || p.reference, ''), '; ') FROM payments p WHERE p.order_id = o.id) AS paid_by,
                 (SELECT group_concat(d.label, '; ') FROM order_discounts d WHERE d.order_id = o.id) AS discount_label,
                 (SELECT SUM(a.amount_centavos) FROM order_adjustments a WHERE a.order_id = o.id AND a.kind = 'refund') AS refunded,
                 (SELECT a.reason FROM order_adjustments a WHERE a.order_id = o.id AND a.kind = 'void') AS void_reason
            FROM orders o LEFT JOIN members m ON m.id = o.cashier_member_id WHERE ${IN_RANGE} ORDER BY o.created_at`,
    args: [r.start, r.end],
  });
  return toCsv([
    ['Sold at (Manila)', 'Order no.', 'Status', 'Type', 'Cashier', 'Items', 'Subtotal', 'Discount', 'Discount type', 'VATable', 'VAT', 'VAT-exempt', 'Total', 'Refunded', 'Paid by', 'Void reason', 'Order id'],
    ...rs.rows.map((o) => [
      String(o.sold_at), Number(o.order_number), o.void_reason == null ? 'completed' : 'voided', String(o.order_type), String(o.cashier ?? ''), String(o.items ?? ''),
      pesos(o.subtotal_centavos), pesos(o.discount_centavos), String(o.discount_label ?? ''), pesos(o.vatable_centavos), pesos(o.vat_centavos), pesos(o.vat_exempt_centavos),
      pesos(o.total_centavos), pesos(o.refunded), String(o.paid_by ?? ''), String(o.void_reason ?? ''), String(o.id),
    ]),
  ]);
}

export async function itemsCsv(db: Client, from: string, to: string): Promise<string> {
  const { items } = await salesReport(db, from, to);
  return toCsv([['Item', 'Size', 'Sold', 'Sales before discounts'], ...items.map((i) => [i.itemName, i.variantName, i.quantity, pesos(i.salesCentavos)])]);
}
