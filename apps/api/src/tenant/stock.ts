import { randomUUID } from 'node:crypto';
import type { Client, InStatement } from '@libsql/client';

/** Everything here needs tenant schema 3; a shop still on 2 during a rollout simply has no stock yet. */
export const STOCK_SCHEMA = 3;

const ph = (n: number) => Array.from({ length: n }, () => '?').join(',');

/**
 * What an order takes off the shelf, as statements for the order's own transaction. Stock never
 * blocks a sale: a wrong count must not stop a customer from paying, so on_hand may go below zero.
 */
export async function useStock(
  db: Client,
  orderId: string,
  lines: { variantId: string; modifierIds: string[]; quantity: number }[],
  memberId: string,
  at: string,
): Promise<InStatement[]> {
  const variants = [...new Set(lines.map((l) => l.variantId))];
  const modifiers = [...new Set(lines.flatMap((l) => l.modifierIds))];
  const rs = await db.execute({
    sql: `SELECT source_kind, source_id, stock_item_id, quantity FROM recipe_lines
           WHERE (source_kind = 'variant' AND source_id IN (${ph(variants.length)}))
              OR (source_kind = 'modifier' AND source_id IN (${ph(modifiers.length)}))`,
    args: [...variants, ...modifiers],
  });
  const used = new Map<string, number>();
  for (const r of rs.rows) {
    const sold = lines
      .filter((l) => (r.source_kind === 'variant' ? l.variantId === r.source_id : l.modifierIds.includes(String(r.source_id))))
      .reduce((n, l) => n + l.quantity, 0);
    const id = String(r.stock_item_id);
    used.set(id, (used.get(id) ?? 0) + sold * Number(r.quantity));
  }
  return [...used].flatMap(([id, n]) => moveStock({ stockItemId: id, change: -n, reason: 'sale', orderId, memberId, at }));
}

export interface StockMove {
  stockItemId: string;
  change: number;
  reason: 'sale' | 'received' | 'waste';
  orderId?: string;
  note?: string | null;
  memberId: string;
  at: string;
}

export function moveStock(m: StockMove): InStatement[] {
  return [
    {
      sql: 'INSERT INTO stock_movements (id, stock_item_id, change, reason, order_id, note, member_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      args: [randomUUID(), m.stockItemId, m.change, m.reason, m.orderId ?? null, m.note || null, m.memberId, m.at],
    },
    { sql: 'UPDATE stock_items SET on_hand = on_hand + ? WHERE id = ?', args: [m.change, m.stockItemId] },
  ];
}

/** "I counted 42": stores the difference, worked out inside the statement so a sale in between is not lost. */
export function countStock(m: { stockItemId: string; counted: number; note?: string | null; memberId: string; at: string }): InStatement[] {
  return [
    {
      sql: `INSERT INTO stock_movements (id, stock_item_id, change, reason, note, member_id, at)
            SELECT ?, id, ? - on_hand, 'count', ?, ?, ? FROM stock_items WHERE id = ?`,
      args: [randomUUID(), m.counted, m.note || null, m.memberId, m.at, m.stockItemId],
    },
    { sql: 'UPDATE stock_items SET on_hand = ? WHERE id = ?', args: [m.counted, m.stockItemId] },
  ];
}

/** Puts a voided order's stock back, but only if this void (and not one sent a moment earlier) was saved. */
export function returnStock(orderId: string, voidId: string, memberId: string, at: string): InStatement[] {
  const saved = 'EXISTS (SELECT 1 FROM order_adjustments WHERE id = ?)';
  return [
    {
      sql: `UPDATE stock_items SET on_hand = on_hand - (SELECT SUM(m.change) FROM stock_movements m WHERE m.order_id = ? AND m.reason = 'sale' AND m.stock_item_id = stock_items.id)
             WHERE id IN (SELECT stock_item_id FROM stock_movements WHERE order_id = ? AND reason = 'sale') AND ${saved}`,
      args: [orderId, orderId, voidId],
    },
    {
      sql: `INSERT INTO stock_movements (id, stock_item_id, change, reason, order_id, member_id, at)
            SELECT lower(hex(randomblob(16))), stock_item_id, -change, 'void', order_id, ?, ? FROM stock_movements
             WHERE order_id = ? AND reason = 'sale' AND ${saved}`,
      args: [memberId, at, orderId, voidId],
    },
  ];
}
