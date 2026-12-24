import { randomUUID } from 'node:crypto';
import type { Client } from '@libsql/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeHarness } from './helpers.js';

let h: Awaited<ReturnType<typeof makeHarness>>;
let db: Client;
let orderId: string;
let owner: string;
const t = () => new Date().toISOString();

beforeEach(async () => {
  h = await makeHarness();
  db = await h.openTenant(await h.provision('immut', 'owner-i'));
  owner = String((await db.execute("SELECT id FROM members WHERE role = 'owner'")).rows[0]!.id);
  orderId = randomUUID();
  // Test #4 from the prompt: 2 x Classic Milk Tea M + Pearls = P210.00, cash P500, change P290.
  await db.batch(
    [
      {
        sql: `INSERT INTO orders (id, device_id, order_type, status, subtotal_centavos, total_centavos, created_at, completed_at)
              VALUES (?, 'dev-1', 'take_out', 'completed', 21000, 21000, ?, ?)`,
        args: [orderId, t(), t()],
      },
      {
        sql: `INSERT INTO order_lines (id, order_id, item_name, variant_name, unit_price_centavos, modifiers_json,
                                       modifiers_total_centavos, quantity, line_total_centavos)
              VALUES (?, ?, 'Classic Milk Tea', 'M', 9000, '[{"name":"Pearls","price_centavos":1500}]', 1500, 2, 21000)`,
        args: [randomUUID(), orderId],
      },
      {
        sql: `INSERT INTO payments (id, order_id, method, amount_centavos, tendered_centavos, change_centavos, created_at)
              VALUES (?, ?, 'cash', 21000, 50000, 29000, ?)`,
        args: [randomUUID(), orderId, t()],
      },
    ],
    'write',
  );
});
afterEach(() => {
  db.close();
  h.cleanup();
});

describe('completed orders are immutable in the database itself', () => {
  it('blocks editing or deleting a completed order, its lines and payments', async () => {
    await expect(db.execute({ sql: 'UPDATE orders SET total_centavos = 1 WHERE id = ?', args: [orderId] })).rejects.toThrow(/immutable/);
    await expect(db.execute({ sql: 'DELETE FROM orders WHERE id = ?', args: [orderId] })).rejects.toThrow(/cannot be deleted/);
    await expect(db.execute({ sql: 'UPDATE order_lines SET quantity = 1 WHERE order_id = ?', args: [orderId] })).rejects.toThrow(/immutable/);
    await expect(db.execute({ sql: 'DELETE FROM payments WHERE order_id = ?', args: [orderId] })).rejects.toThrow(/immutable/);
  });

  it('still lets the order move through the queue', async () => {
    await db.execute({ sql: "UPDATE orders SET queue_status = 'ready' WHERE id = ?", args: [orderId] });
    const rs = await db.execute({ sql: 'SELECT queue_status FROM orders WHERE id = ?', args: [orderId] });
    expect(rs.rows[0]!.queue_status).toBe('ready');
  });

  it('a void is a new record that needs a reason and an approver; the original stays', async () => {
    const insertVoid = (reason: string) =>
      db.execute({
        sql: `INSERT INTO order_adjustments (id, order_id, kind, amount_centavos, reason, performed_by_member_id, approved_by_member_id, created_at)
              VALUES (?, ?, 'void', 21000, ?, ?, ?, ?)`,
        args: [randomUUID(), orderId, reason, owner, owner, t()],
      });
    await expect(insertVoid('   ')).rejects.toThrow(/CHECK/);
    await insertVoid('wrong flavor');
    const rs = await db.execute({ sql: 'SELECT total_centavos FROM orders WHERE id = ?', args: [orderId] });
    expect(rs.rows[0]!.total_centavos).toBe(21000);
  });
});

describe('money rules enforced by the schema', () => {
  it('rejects fractional centavos and negative prices', async () => {
    const insertOrder = (total: number) =>
      db.execute({
        sql: `INSERT INTO orders (id, device_id, order_type, status, subtotal_centavos, total_centavos, created_at)
              VALUES (?, 'dev-1', 'take_out', 'open', ?, ?, ?)`,
        args: [randomUUID(), total, total, t()],
      });
    await expect(insertOrder(90.5)).rejects.toThrow(/CHECK/);
    await expect(insertOrder(-100)).rejects.toThrow(/CHECK/);
    await expect(insertOrder(9050)).resolves.toBeDefined();
  });

  it('requires a reference number for GCash and Maya', async () => {
    const pay = (method: string, reference: string | null) =>
      db.execute({
        sql: 'INSERT INTO payments (id, order_id, method, amount_centavos, reference, created_at) VALUES (?, ?, ?, 11500, ?, ?)',
        args: [randomUUID(), orderId, method, reference, t()],
      });
    await expect(pay('gcash', null)).rejects.toThrow(/CHECK/);
    await expect(pay('maya', '  ')).rejects.toThrow(/CHECK/);
    await expect(pay('gcash', '1009 234 567')).resolves.toBeDefined();
  });
});
