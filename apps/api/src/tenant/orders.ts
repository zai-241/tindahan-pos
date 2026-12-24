import { randomUUID } from 'node:crypto';
import type { Client, InStatement, Row } from '@libsql/client';
import { computeTotals, MoneyError, type DiscountInput, type PaymentInput } from '@pos/core';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Approvals } from './approvals.js';
import { readSettings } from './settings.js';

const now = () => new Date().toISOString();

// ---- Business day (Asia/Manila, UTC+8, no daylight saving) ------------------------------
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC ISO bounds of the Manila calendar day containing `at`. */
export function manilaDay(at = new Date()): { start: string; end: string; date: string } {
  const local = at.getTime() + MANILA_OFFSET_MS;
  const startLocal = Math.floor(local / DAY_MS) * DAY_MS;
  const start = new Date(startLocal - MANILA_OFFSET_MS);
  return {
    start: start.toISOString(),
    end: new Date(start.getTime() + DAY_MS).toISOString(),
    date: new Date(startLocal).toISOString().slice(0, 10),
  };
}

// ---- Request shape ---------------------------------------------------------------------
const Id = z.string().min(1).max(64);
const money = z.number().int().min(0);

export const CreateOrderBody = z.object({
  deviceId: z.string().uuid(),
  orderType: z.enum(['dine_in', 'take_out', 'delivery']),
  note: z.string().trim().max(200).nullish(),
  lines: z
    .array(
      z.object({
        itemId: Id,
        variantId: Id,
        quantity: z.number().int().min(1).max(999),
        modifierIds: z.array(Id).max(20).default([]),
        note: z.string().trim().max(120).nullish(),
      }),
    )
    .min(1)
    .max(100),
  discount: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('percent'), basisPoints: z.number().int().min(1).max(10000), label: z.string().trim().max(60).optional() }),
      z.object({ kind: z.literal('fixed'), amountCentavos: z.number().int().min(1), label: z.string().trim().max(60).optional() }),
      z.object({ kind: z.literal('senior'), lineIndexes: z.array(z.number().int().min(0)).min(1), idNumber: z.string().trim().min(3).max(40) }),
      z.object({ kind: z.literal('pwd'), lineIndexes: z.array(z.number().int().min(0)).min(1), idNumber: z.string().trim().min(3).max(40) }),
    ])
    .nullish(),
  approvalToken: z.string().max(2000).optional(),
  payments: z
    .array(
      z.discriminatedUnion('method', [
        z.object({ method: z.literal('cash'), tenderedCentavos: money }),
        z.object({ method: z.literal('gcash'), amountCentavos: money, reference: z.string().trim().max(60).nullish() }),
        z.object({ method: z.literal('maya'), amountCentavos: money, reference: z.string().trim().max(60).nullish() }),
      ]),
    )
    .min(1)
    .max(5),
  /** What the device showed the customer. If the server gets a different total, nothing is saved. */
  expectedTotalCentavos: money,
});
export type CreateOrderBody = z.infer<typeof CreateOrderBody>;

/** Who is acting, as resolved by the tenant router from an owner sign-in or a staff PIN session. */
export interface Actor {
  tenantId: string;
  memberId: string;
  /** The registered device of a PIN session; null for an owner signed in by email. */
  deviceId: string | null;
}

const DISCOUNT_LABEL: Record<string, string> = { senior: 'Senior Citizen', pwd: 'PWD' };

/** The signed-in user's member record in this tenant's database. */
export async function memberForUser(db: Client, userId: string): Promise<{ id: string; display_name: string; role: string; has_pin: number }> {
  const rs = await db.execute({
    sql: 'SELECT id, display_name, role, pin_hash IS NOT NULL AS has_pin FROM members WHERE control_user_id = ? AND active = 1',
    args: [userId],
  });
  const row = rs.rows[0];
  if (!row) throw new HTTPException(403, { message: 'Your account is not a member of this business' });
  return row as unknown as { id: string; display_name: string; role: string; has_pin: number };
}

function placeholders(n: number) {
  return Array.from({ length: n }, () => '?').join(',');
}

/**
 * Save a completed sale. Prices come from this tenant's catalog, never from the device;
 * the one totals function works out every amount; then the order, its lines, discount,
 * payments and audit entry are written in one transaction.
 *
 * Idempotent on the client-generated order id: sending the same order again returns the
 * saved one (200) instead of a duplicate.
 */
export async function createOrder(
  db: Client,
  actor: Actor,
  orderId: string,
  body: CreateOrderBody,
  approvals: Approvals,
): Promise<{ created: boolean; order: OrderDetail }> {
  if (!z.string().uuid().safeParse(orderId).success) throw new HTTPException(400, { message: 'Order id must be a UUID' });

  // A PIN session belongs to one register and may only save orders as that register.
  if (actor.deviceId && body.deviceId !== actor.deviceId) {
    throw new HTTPException(403, { message: 'This order was started on another register' });
  }

  const existing = await getOrder(db, orderId);
  if (existing) {
    if (existing.deviceId !== body.deviceId) throw new HTTPException(409, { message: 'That order id is already used' });
    return { created: false, order: existing };
  }

  const cashier = { id: actor.memberId };
  const settings = await readSettings(db);

  // ---- Look up every price on the server --------------------------------------------------
  const variantIds = [...new Set(body.lines.map((l) => l.variantId))];
  const modifierIds = [...new Set(body.lines.flatMap((l) => l.modifierIds))];
  const itemIds = [...new Set(body.lines.map((l) => l.itemId))];

  const [variantRs, modifierRs, linkRs] = await Promise.all([
    db.execute({
      sql: `SELECT v.id, v.item_id, v.name AS variant_name, v.price_centavos, v.active AS variant_active,
                   i.name AS item_name, i.active AS item_active, i.sold_out
              FROM item_variants v JOIN items i ON i.id = v.item_id
             WHERE v.id IN (${placeholders(variantIds.length)})`,
      args: variantIds,
    }),
    modifierIds.length
      ? db.execute({
          sql: `SELECT m.id, m.group_id, m.name, m.price_centavos, m.active, g.name AS group_name, g.selection
                  FROM modifiers m JOIN modifier_groups g ON g.id = m.group_id
                 WHERE m.id IN (${placeholders(modifierIds.length)})`,
          args: modifierIds,
        })
      : Promise.resolve({ rows: [] as Row[] }),
    db.execute({
      sql: `SELECT l.item_id, l.group_id, g.name AS group_name, g.required
              FROM item_modifier_groups l JOIN modifier_groups g ON g.id = l.group_id
             WHERE l.item_id IN (${placeholders(itemIds.length)})`,
      args: itemIds,
    }),
  ]);
  const variants = new Map(variantRs.rows.map((r) => [String(r.id), r]));
  const modifiers = new Map(modifierRs.rows.map((r) => [String(r.id), r]));

  const priced = body.lines.map((line, i) => {
    const v = variants.get(line.variantId);
    if (!v || String(v.item_id) !== line.itemId || !Number(v.variant_active) || !Number(v.item_active)) {
      throw new HTTPException(409, { message: `Line ${i + 1} is no longer on the menu. Refresh and try again.` });
    }
    if (Number(v.sold_out)) throw new HTTPException(409, { message: `${String(v.item_name)} is sold out` });

    const links = linkRs.rows.filter((r) => String(r.item_id) === line.itemId);
    const linked = new Set(links.map((r) => String(r.group_id)));
    if (new Set(line.modifierIds).size !== line.modifierIds.length) {
      throw new HTTPException(400, { message: `Line ${i + 1} lists the same option twice` });
    }
    const chosen = line.modifierIds.map((id) => {
      const m = modifiers.get(id);
      if (!m || !Number(m.active) || !linked.has(String(m.group_id))) {
        throw new HTTPException(409, { message: `An option on line ${i + 1} is no longer available. Refresh and try again.` });
      }
      return m;
    });
    for (const link of links) {
      const inGroup = chosen.filter((m) => String(m.group_id) === String(link.group_id));
      const single = inGroup[0] && String(inGroup[0].selection) === 'single';
      if (single && inGroup.length > 1) throw new HTTPException(400, { message: `Pick one ${String(link.group_name)} on line ${i + 1}` });
      if (Number(link.required) && inGroup.length === 0) {
        throw new HTTPException(400, { message: `Line ${i + 1} needs a ${String(link.group_name)}` });
      }
    }
    return { line, v, chosen };
  });

  // ---- Discount and its approval ---------------------------------------------------------
  let discount: DiscountInput | null = null;
  let approverId: string | null = null;
  const d = body.discount ?? null;
  if (d?.kind === 'percent' || d?.kind === 'fixed') {
    approverId = await approvals.check(body.approvalToken, { tenantId: actor.tenantId, action: 'discount', orderId });
    if (!approverId) throw new HTTPException(403, { message: 'A manager must approve this discount' });
    discount = d.kind === 'percent' ? { kind: 'percent', basisPoints: d.basisPoints } : { kind: 'fixed', amountCentavos: d.amountCentavos };
  } else if (d) {
    discount = { kind: d.kind, lineIndexes: d.lineIndexes };
  }

  // ---- The one totals function -----------------------------------------------------------
  let totals;
  try {
    totals = computeTotals({
      lines: priced.map(({ line, v, chosen }) => ({
        unitPriceCentavos: Number(v.price_centavos),
        modifierPricesCentavos: chosen.map((m) => Number(m.price_centavos)),
        quantity: line.quantity,
      })),
      discount,
      tax: settings.tax,
      payments: body.payments as PaymentInput[],
    });
  } catch (err) {
    if (err instanceof MoneyError) throw new HTTPException(400, { message: err.message });
    throw err;
  }
  if (totals.totalCentavos !== body.expectedTotalCentavos) {
    throw new HTTPException(409, {
      message: `Prices changed: the total is now ₱${(totals.totalCentavos / 100).toFixed(2)}. Check the order and try again.`,
    });
  }
  if (totals.issues.length) throw new HTTPException(400, { message: `Payment problem: ${totals.issues.join(', ')}` });
  if (!totals.canComplete) throw new HTTPException(400, { message: 'The order is not fully paid' });

  // ---- Write it all in one transaction ---------------------------------------------------
  const t = now();
  const day = manilaDay(new Date(t));
  const stmts: InStatement[] = [
    {
      // Order numbers restart each Manila business day. Computed inside the insert, so two
      // sales saved at the same moment still get different numbers.
      sql: `INSERT INTO orders (id, device_id, order_number, order_type, status, queue_status, note,
              subtotal_centavos, discount_centavos, vatable_centavos, vat_centavos, vat_exempt_centavos,
              total_centavos, cashier_member_id, created_at, completed_at)
            VALUES (?, ?, (SELECT COALESCE(MAX(order_number), 0) + 1 FROM orders WHERE created_at >= ? AND created_at < ?),
              ?, 'completed', 'preparing', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        orderId, body.deviceId, day.start, day.end, body.orderType, body.note || null,
        totals.subtotalCentavos, totals.discountCentavos, totals.vatableCentavos, totals.vatCentavos,
        totals.vatExemptCentavos, totals.totalCentavos, cashier.id, t, t,
      ],
    },
    ...priced.map(({ line, v, chosen }, i): InStatement => ({
      sql: `INSERT INTO order_lines (id, order_id, item_id, item_name, variant_name, unit_price_centavos, modifiers_json,
              modifiers_total_centavos, quantity, line_total_centavos, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(), orderId, line.itemId, String(v.item_name), String(v.variant_name), Number(v.price_centavos),
        JSON.stringify(chosen.map((m) => ({ id: String(m.id), group: String(m.group_name), name: String(m.name), priceCentavos: Number(m.price_centavos) }))),
        chosen.reduce((s, m) => s + Number(m.price_centavos), 0), line.quantity, totals.lines[i]!.grossCentavos, line.note || null,
      ],
    })),
    ...totals.payments.map((p): InStatement => ({
      sql: `INSERT INTO payments (id, order_id, method, amount_centavos, tendered_centavos, change_centavos, reference, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [randomUUID(), orderId, p.method, p.amountCentavos, p.tenderedCentavos, p.changeCentavos, p.reference, t],
    })),
    audit(t, cashier.id, 'order_completed', 'order', orderId, { total: totals.totalCentavos, payments: totals.payments.map((p) => p.method) }),
  ];
  if (d && totals.discountCentavos + totals.vatRemovedCentavos > 0) {
    stmts.push({
      sql: `INSERT INTO order_discounts (id, order_id, kind, label, basis_points, amount_centavos, approved_by_member_id, id_number, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(), orderId, d.kind,
        d.kind === 'percent' || d.kind === 'fixed' ? d.label || (d.kind === 'percent' ? `Promo ${d.basisPoints / 100}%` : 'Promo') : DISCOUNT_LABEL[d.kind]!,
        d.kind === 'percent' ? d.basisPoints : d.kind === 'fixed' ? null : settings.tax.seniorPwdDiscountBasisPoints,
        totals.discountCentavos, approverId, d.kind === 'senior' || d.kind === 'pwd' ? d.idNumber : null, t,
      ],
    });
    stmts.push(audit(t, cashier.id, 'discount_applied', 'order', orderId, { kind: d.kind, amount: totals.discountCentavos, approvedBy: approverId }));
  }

  try {
    await db.batch(stmts, 'write');
  } catch (err) {
    // Same order sent twice at the same moment: the second insert loses; return the first.
    if (String(err).includes('UNIQUE constraint failed: orders.id')) {
      const saved = await getOrder(db, orderId);
      if (saved && saved.deviceId === body.deviceId) return { created: false, order: saved };
    }
    throw err;
  }
  return { created: true, order: (await getOrder(db, orderId))! };
}

function audit(at: string, memberId: string | null, action: string, entity: string, entityId: string, detail: unknown): InStatement {
  return {
    sql: 'INSERT INTO audit_log (id, at, member_id, action, entity, entity_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    args: [randomUUID(), at, memberId, action, entity, entityId, JSON.stringify(detail)],
  };
}

// ---- Reading orders ---------------------------------------------------------------------
export interface OrderLineView {
  itemName: string;
  variantName: string | null;
  unitPriceCentavos: number;
  modifiers: { group: string; name: string; priceCentavos: number }[];
  quantity: number;
  lineTotalCentavos: number;
  note: string | null;
}

export interface OrderDetail {
  id: string;
  deviceId: string;
  orderNumber: number;
  orderType: 'dine_in' | 'take_out' | 'delivery';
  queueStatus: 'preparing' | 'ready' | 'completed';
  note: string | null;
  subtotalCentavos: number;
  discountCentavos: number;
  vatableCentavos: number;
  vatCentavos: number;
  vatExemptCentavos: number;
  totalCentavos: number;
  cashierName: string | null;
  createdAt: string;
  lines: OrderLineView[];
  discount: { kind: string; label: string; basisPoints: number | null; amountCentavos: number; idNumber: string | null; approvedBy: string | null } | null;
  payments: { method: string; amountCentavos: number; tenderedCentavos: number | null; changeCentavos: number | null; reference: string | null }[];
  void: { reason: string; at: string; approvedBy: string | null } | null;
}

const ORDER_SELECT = `SELECT o.*, c.display_name AS cashier_name FROM orders o LEFT JOIN members c ON c.id = o.cashier_member_id`;

function toLine(r: Row): OrderLineView {
  return {
    itemName: String(r.item_name),
    variantName: r.variant_name == null ? null : String(r.variant_name),
    unitPriceCentavos: Number(r.unit_price_centavos),
    modifiers: (JSON.parse(String(r.modifiers_json)) as { group: string; name: string; priceCentavos: number }[]).map(
      ({ group, name, priceCentavos }) => ({ group, name, priceCentavos }),
    ),
    quantity: Number(r.quantity),
    lineTotalCentavos: Number(r.line_total_centavos),
    note: r.note == null ? null : String(r.note),
  };
}

function assemble(o: Row, lines: Row[], discounts: Row[], payments: Row[], voids: Row[]): OrderDetail {
  const d = discounts[0];
  const v = voids[0];
  return {
    id: String(o.id),
    deviceId: String(o.device_id),
    orderNumber: Number(o.order_number),
    orderType: o.order_type as OrderDetail['orderType'],
    queueStatus: o.queue_status as OrderDetail['queueStatus'],
    note: o.note == null ? null : String(o.note),
    subtotalCentavos: Number(o.subtotal_centavos),
    discountCentavos: Number(o.discount_centavos),
    vatableCentavos: Number(o.vatable_centavos),
    vatCentavos: Number(o.vat_centavos),
    vatExemptCentavos: Number(o.vat_exempt_centavos),
    totalCentavos: Number(o.total_centavos),
    cashierName: o.cashier_name == null ? null : String(o.cashier_name),
    createdAt: String(o.created_at),
    lines: lines.map(toLine),
    discount: d
      ? {
          kind: String(d.kind),
          label: String(d.label),
          basisPoints: d.basis_points == null ? null : Number(d.basis_points),
          amountCentavos: Number(d.amount_centavos),
          idNumber: d.id_number == null ? null : String(d.id_number),
          approvedBy: d.approver_name == null ? null : String(d.approver_name),
        }
      : null,
    payments: payments.map((p) => ({
      method: String(p.method),
      amountCentavos: Number(p.amount_centavos),
      tenderedCentavos: p.tendered_centavos == null ? null : Number(p.tendered_centavos),
      changeCentavos: p.change_centavos == null ? null : Number(p.change_centavos),
      reference: p.reference == null ? null : String(p.reference),
    })),
    void: v ? { reason: String(v.reason), at: String(v.created_at), approvedBy: v.approver_name == null ? null : String(v.approver_name) } : null,
  };
}

async function children(db: Client, where: string, args: string[]) {
  const [lines, discounts, payments, voids] = await Promise.all([
    db.execute({ sql: `SELECT l.* FROM order_lines l WHERE l.order_id IN (${where}) ORDER BY l.rowid`, args }),
    db.execute({
      sql: `SELECT d.*, m.display_name AS approver_name FROM order_discounts d LEFT JOIN members m ON m.id = d.approved_by_member_id WHERE d.order_id IN (${where})`,
      args,
    }),
    db.execute({ sql: `SELECT p.* FROM payments p WHERE p.order_id IN (${where}) ORDER BY p.rowid`, args }),
    db.execute({
      sql: `SELECT a.*, m.display_name AS approver_name FROM order_adjustments a LEFT JOIN members m ON m.id = a.approved_by_member_id
             WHERE a.kind = 'void' AND a.order_id IN (${where})`,
      args,
    }),
  ]);
  const by = (rows: Row[]) => {
    const map = new Map<string, Row[]>();
    for (const r of rows) map.set(String(r.order_id), [...(map.get(String(r.order_id)) ?? []), r]);
    return (id: string) => map.get(id) ?? [];
  };
  return { lines: by(lines.rows), discounts: by(discounts.rows), payments: by(payments.rows), voids: by(voids.rows) };
}

export async function getOrder(db: Client, orderId: string): Promise<OrderDetail | null> {
  const rs = await db.execute({ sql: `${ORDER_SELECT} WHERE o.id = ?`, args: [orderId] });
  const o = rs.rows[0];
  if (!o) return null;
  const c = await children(db, '?', [orderId]);
  return assemble(o, c.lines(orderId), c.discounts(orderId), c.payments(orderId), c.voids(orderId));
}

/** Every completed order of one Manila business day, newest first. */
export async function listOrdersForDay(db: Client, at = new Date()): Promise<OrderDetail[]> {
  const day = manilaDay(at);
  const rs = await db.execute({
    sql: `${ORDER_SELECT} WHERE o.status = 'completed' AND o.created_at >= ? AND o.created_at < ? ORDER BY o.created_at DESC`,
    args: [day.start, day.end],
  });
  if (!rs.rows.length) return [];
  const sub = "SELECT id FROM orders WHERE status = 'completed' AND created_at >= ? AND created_at < ?";
  const c = await children(db, sub, [day.start, day.end]);
  return rs.rows.map((o) => {
    const id = String(o.id);
    return assemble(o, c.lines(id), c.discounts(id), c.payments(id), c.voids(id));
  });
}

// ---- Queue and voids --------------------------------------------------------------------
export async function setQueueStatus(db: Client, actor: Actor, orderId: string, status: 'preparing' | 'ready' | 'completed') {
  const order = await getOrder(db, orderId);
  if (!order) throw new HTTPException(404, { message: 'Order not found' });
  if (order.void) throw new HTTPException(409, { message: 'This order was voided' });
  const member = { id: actor.memberId };
  const t = now();
  await db.batch(
    [
      { sql: 'UPDATE orders SET queue_status = ? WHERE id = ?', args: [status, orderId] },
      audit(t, member.id, 'queue_status', 'order', orderId, { from: order.queueStatus, to: status }),
    ],
    'write',
  );
  return { ...order, queueStatus: status };
}

export const VoidBody = z.object({ reason: z.string().trim().min(1).max(200), approvalToken: z.string().max(2000) });

/**
 * Voiding never touches the order: it adds an order_adjustments row (reason, who, approver)
 * and an audit entry. The insert only happens if no void exists yet, in the same statement,
 * so two taps cannot void twice.
 */
export async function voidOrder(db: Client, actor: Actor, orderId: string, body: z.infer<typeof VoidBody>, approvals: Approvals) {
  const approverId = await approvals.check(body.approvalToken, { tenantId: actor.tenantId, action: 'void', orderId });
  if (!approverId) throw new HTTPException(403, { message: 'A manager must approve this void' });
  const order = await getOrder(db, orderId);
  if (!order) throw new HTTPException(404, { message: 'Order not found' });
  if (order.void) throw new HTTPException(409, { message: 'This order is already voided' });
  if (order.totalCentavos === 0) throw new HTTPException(400, { message: 'A ₱0.00 order has nothing to void' });
  const member = { id: actor.memberId };
  const t = now();
  const id = randomUUID();
  const [ins] = await db.batch(
    [
      {
        sql: `INSERT INTO order_adjustments (id, order_id, kind, amount_centavos, reason, performed_by_member_id, approved_by_member_id, created_at)
              SELECT ?, ?, 'void', ?, ?, ?, ?, ?
               WHERE NOT EXISTS (SELECT 1 FROM order_adjustments WHERE order_id = ? AND kind = 'void')`,
        args: [id, orderId, order.totalCentavos, body.reason, member.id, approverId, t, orderId],
      },
      audit(t, member.id, 'order_voided', 'order', orderId, { reason: body.reason, approvedBy: approverId, amount: order.totalCentavos }),
    ],
    'write',
  );
  if (!ins?.rowsAffected) throw new HTTPException(409, { message: 'This order is already voided' });
  return (await getOrder(db, orderId))!;
}

/** Day totals. Voided orders stay on record but are excluded from net sales. */
export async function salesSummary(db: Client, at = new Date()) {
  const day = manilaDay(at);
  const rs = await db.execute({
    sql: `SELECT COUNT(*) AS orders,
                 COALESCE(SUM(o.total_centavos), 0) AS gross,
                 COALESCE(SUM(CASE WHEN v.id IS NOT NULL THEN o.total_centavos ELSE 0 END), 0) AS voided,
                 COALESCE(SUM(CASE WHEN v.id IS NOT NULL THEN 1 ELSE 0 END), 0) AS voided_orders
            FROM orders o
            LEFT JOIN order_adjustments v ON v.order_id = o.id AND v.kind = 'void'
           WHERE o.status = 'completed' AND o.created_at >= ? AND o.created_at < ?`,
    args: [day.start, day.end],
  });
  const r = rs.rows[0]!;
  const gross = Number(r.gross);
  const voided = Number(r.voided);
  return { date: day.date, orders: Number(r.orders), voidedOrders: Number(r.voided_orders), grossCentavos: gross, voidedCentavos: voided, netCentavos: gross - voided };
}
