import { randomUUID } from 'node:crypto';
import type { Client, InStatement } from '@libsql/client';
import { hasFeature, type FeatureKey } from '@pos/core';
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { BillingService } from '../billing/service.js';
import { apiError, requireRole, type TenantContext, type TenantEnv } from '../routing/tenantRouter.js';
import { itemsCsv, manilaRange, ordersCsv, salesReport } from '../tenant/reports.js';
import { getShift, openShift, recentShifts, type ShiftView } from '../tenant/shifts.js';
import { countStock, moveStock, STOCK_SCHEMA } from '../tenant/stock.js';

const now = () => new Date().toISOString();
const Money = z.number().int().min(0).max(1_000_000_000);
const Units = z.number().int('Use whole numbers').min(0).max(1_000_000_000);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Not a date');

function audit(t: TenantContext, action: string, entity: string, entityId: string, detail: unknown): InStatement {
  return {
    sql: 'INSERT INTO audit_log (id, at, member_id, action, entity, entity_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    args: [randomUUID(), now(), t.member.id, action, entity, entityId, JSON.stringify(detail)],
  };
}

/** Stock and recipes, shifts, and reports (Phases 6 and 7). Each part is a plan feature. */
export function registerStoreRoutes(api: Hono<TenantEnv>, deps: { billing: BillingService }) {
  const { billing } = deps;

  const requireFeature = async (t: TenantContext, feature: FeatureKey, what: string) => {
    if (t.schemaVersion < STOCK_SCHEMA) throw new HTTPException(503, { message: 'Your business is being upgraded. Try again in a minute.' });
    const ent = await billing.entitlements(t.tenantId);
    if (!hasFeature(ent, feature)) throw apiError(402, `${what} aren’t part of your ${ent.planName ?? 'current'} plan. Upgrade to use them.`, 'plan_feature', { feature });
  };

  // ---- Stock --------------------------------------------------------------------------------
  const listStock = async (db: Client) => {
    const [items, recipes] = await Promise.all([
      db.execute('SELECT id, name, unit, on_hand, low_at FROM stock_items WHERE active = 1 ORDER BY name COLLATE NOCASE'),
      db.execute('SELECT r.* FROM recipe_lines r JOIN stock_items s ON s.id = r.stock_item_id WHERE s.active = 1'),
    ]);
    return {
      items: items.rows.map((r) => ({ id: String(r.id), name: String(r.name), unit: String(r.unit), onHand: Number(r.on_hand), lowAt: Number(r.low_at) })),
      recipes: recipes.rows.map((r) => ({ kind: String(r.source_kind), sourceId: String(r.source_id), stockItemId: String(r.stock_item_id), quantity: Number(r.quantity) })),
    };
  };

  api.get('/stock', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    await requireFeature(t, 'inventory', 'Stock and recipes');
    return c.json(await listStock(t.db));
  });

  const StockBody = z.object({ name: z.string().trim().min(1, 'Enter a name').max(60), unit: z.string().trim().min(1, 'Enter a unit, like pcs, g or ml').max(12), lowAt: Units });

  // PUT with a client-made id, like everything else here: sending it twice changes nothing.
  api.put('/stock/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    await requireFeature(t, 'inventory', 'Stock and recipes');
    const id = z.string().uuid().parse(c.req.param('id'));
    const body = StockBody.parse(await c.req.json());
    const twin = await t.db.execute({ sql: 'SELECT 1 FROM stock_items WHERE active = 1 AND name = ? COLLATE NOCASE AND id <> ?', args: [body.name, id] });
    if (twin.rows.length) throw apiError(409, `“${body.name}” is already on the list.`, 'name_taken');
    await t.db.batch(
      [
        {
          sql: `INSERT INTO stock_items (id, name, unit, low_at, created_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET name = excluded.name, unit = excluded.unit, low_at = excluded.low_at`,
          args: [id, body.name, body.unit, body.lowAt, now()],
        },
        audit(t, 'stock_item_saved', 'stock_item', id, body),
      ],
      'write',
    );
    return c.json(await listStock(t.db));
  });

  api.delete('/stock/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    await requireFeature(t, 'inventory', 'Stock and recipes');
    const id = c.req.param('id');
    // Its history stays; only the recipes stop using it.
    await t.db.batch(
      [
        { sql: 'UPDATE stock_items SET active = 0 WHERE id = ?', args: [id] },
        { sql: 'DELETE FROM recipe_lines WHERE stock_item_id = ?', args: [id] },
        audit(t, 'stock_item_archived', 'stock_item', id, {}),
      ],
      'write',
    );
    return c.json(await listStock(t.db));
  });

  const MoveBody = z.object({ kind: z.enum(['received', 'waste', 'count']), quantity: Units, note: z.string().trim().max(120).nullish() });

  api.post('/stock/:id/moves', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    await requireFeature(t, 'inventory', 'Stock and recipes');
    const id = c.req.param('id');
    const body = MoveBody.parse(await c.req.json());
    if (body.kind !== 'count' && body.quantity === 0) throw apiError(400, 'Enter how many.', 'empty');
    const found = await t.db.execute({ sql: 'SELECT 1 FROM stock_items WHERE id = ? AND active = 1', args: [id] });
    if (!found.rows.length) throw new HTTPException(404, { message: 'That stock item was removed' });
    const common = { stockItemId: id, note: body.note, memberId: t.member.id, at: now() };
    await t.db.batch(
      body.kind === 'count'
        ? countStock({ ...common, counted: body.quantity })
        : moveStock({ ...common, reason: body.kind, change: body.kind === 'waste' ? -body.quantity : body.quantity }),
      'write',
    );
    return c.json(await listStock(t.db));
  });

  api.get('/stock/:id/moves', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    await requireFeature(t, 'inventory', 'Stock and recipes');
    const rs = await t.db.execute({
      sql: `SELECT s.change, s.reason, s.note, s.at, m.display_name, o.order_number FROM stock_movements s
              LEFT JOIN members m ON m.id = s.member_id LEFT JOIN orders o ON o.id = s.order_id
             WHERE s.stock_item_id = ? ORDER BY s.at DESC, s.rowid DESC LIMIT 100`,
      args: [c.req.param('id')],
    });
    return c.json({
      moves: rs.rows.map((r) => ({
        change: Number(r.change), reason: String(r.reason), note: r.note == null ? null : String(r.note), at: String(r.at),
        by: r.display_name == null ? null : String(r.display_name), orderNumber: r.order_number == null ? null : Number(r.order_number),
      })),
    });
  });

  /** Replaces what one size or one option uses up. An empty list means it uses nothing. */
  api.put('/recipes/:kind/:sourceId', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    await requireFeature(t, 'inventory', 'Stock and recipes');
    const kind = z.enum(['variant', 'modifier']).parse(c.req.param('kind'));
    const sourceId = c.req.param('sourceId');
    const { lines } = z
      .object({ lines: z.array(z.object({ stockItemId: z.string().uuid(), quantity: Units.min(1, 'Enter how much it uses') })).max(30) })
      .parse(await c.req.json());
    if (new Set(lines.map((l) => l.stockItemId)).size !== lines.length) throw apiError(400, 'List each stock item once.', 'duplicate');
    const source = await t.db.execute({ sql: `SELECT 1 FROM ${kind === 'variant' ? 'item_variants' : 'modifiers'} WHERE id = ?`, args: [sourceId] });
    if (!source.rows.length) throw new HTTPException(404, { message: 'That menu choice was removed' });
    await t.db.batch(
      [
        { sql: 'DELETE FROM recipe_lines WHERE source_kind = ? AND source_id = ?', args: [kind, sourceId] },
        ...lines.map((l): InStatement => ({
          sql: 'INSERT INTO recipe_lines (source_kind, source_id, stock_item_id, quantity) SELECT ?, ?, id, ? FROM stock_items WHERE id = ? AND active = 1',
          args: [kind, sourceId, l.quantity, l.stockItemId],
        })),
        audit(t, 'recipe_saved', kind, sourceId, { lines }),
      ],
      'write',
    );
    return c.json(await listStock(t.db));
  });

  // ---- Shifts -------------------------------------------------------------------------------
  /** A PIN session is tied to its register; an owner's own phone sends the id of that browser. */
  const deviceOf = (t: TenantContext, given: string | undefined) => t.deviceId ?? z.string().uuid().parse(given);
  /** Whoever counts the drawer does so before seeing what should be in it. */
  const blind = (t: TenantContext, s: ShiftView) =>
    s.closedAt || t.role !== 'cashier' ? s : { ...s, expectedCentavos: null, cashSalesCentavos: null, cashReturnedCentavos: null };

  api.get('/shifts', async (c) => {
    const t = c.get('tenant');
    await requireFeature(t, 'shifts', 'Shifts');
    const open = await openShift(t.db, deviceOf(t, c.req.query('deviceId')));
    return c.json({ open: open && blind(t, open), recent: t.role === 'cashier' ? [] : await recentShifts(t.db) });
  });

  api.put('/shifts/:id', async (c) => {
    const t = c.get('tenant');
    await requireFeature(t, 'shifts', 'Shifts');
    const id = z.string().uuid().parse(c.req.param('id'));
    const body = z.object({ deviceId: z.string().uuid().optional(), openingCentavos: Money }).parse(await c.req.json());
    const deviceId = deviceOf(t, body.deviceId);
    await t.db.batch(
      [
        // The unique index allows one open shift per register, so a second one is simply not added.
        { sql: 'INSERT OR IGNORE INTO shifts (id, device_id, opened_by, opened_at, opening_centavos) VALUES (?, ?, ?, ?, ?)', args: [id, deviceId, t.member.id, now(), body.openingCentavos] },
        audit(t, 'shift_opened', 'shift', id, { openingCentavos: body.openingCentavos }),
      ],
      'write',
    );
    const open = await openShift(t.db, deviceId);
    if (open?.id !== id) throw apiError(409, 'A shift is already open on this register. Close it first.', 'shift_open');
    return c.json(blind(t, open), 201);
  });

  /** The caller's own register's shift; managers may also close one left open somewhere else. */
  const findShift = async (t: TenantContext, id: string) => {
    const s = await getShift(t.db, id);
    if (!s || (t.role === 'cashier' && s.deviceId !== t.deviceId)) throw new HTTPException(404, { message: 'Shift not found' });
    if (s.closedAt) throw apiError(409, 'This shift is already closed.', 'shift_closed');
    return s;
  };

  api.post('/shifts/:id/cash', async (c) => {
    const t = c.get('tenant');
    await requireFeature(t, 'shifts', 'Shifts');
    const s = await findShift(t, c.req.param('id'));
    const body = z
      .object({ id: z.string().uuid(), changeCentavos: z.number().int().min(-1_000_000_000).max(1_000_000_000).refine((n) => n !== 0, 'Enter an amount'), reason: z.string().trim().min(1, 'Say what it’s for').max(120) })
      .parse(await c.req.json());
    await t.db.execute({
      sql: 'INSERT OR IGNORE INTO cash_movements (id, shift_id, change_centavos, reason, member_id, at) VALUES (?, ?, ?, ?, ?, ?)',
      args: [body.id, s.id, body.changeCentavos, body.reason, t.member.id, now()],
    });
    return c.json(blind(t, (await getShift(t.db, s.id))!));
  });

  api.post('/shifts/:id/close', async (c) => {
    const t = c.get('tenant');
    await requireFeature(t, 'shifts', 'Shifts');
    const s = await findShift(t, c.req.param('id'));
    const body = z.object({ countedCentavos: Money, note: z.string().trim().max(200).nullish() }).parse(await c.req.json());
    await t.db.batch(
      [
        { sql: 'UPDATE shifts SET closed_by = ?, closed_at = ?, counted_centavos = ?, note = ? WHERE id = ? AND closed_at IS NULL', args: [t.member.id, now(), body.countedCentavos, body.note || null, s.id] },
        audit(t, 'shift_closed', 'shift', s.id, { countedCentavos: body.countedCentavos }),
      ],
      'write',
    );
    return c.json((await getShift(t.db, s.id))!);
  });

  // ---- Reports ------------------------------------------------------------------------------
  const Range = z.object({ from: Day, to: Day }).refine((r) => r.from <= r.to, 'The first day must come before the last');
  const range = (query: Record<string, string>) => {
    const r = Range.parse(query);
    if (manilaRange(r.from, r.to).days > 366) throw apiError(400, 'Pick a year or less.', 'range');
    return r;
  };

  api.get('/reports/sales', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const r = range(c.req.query());
    await (r.from === r.to ? requireFeature(t, 'daily_report', 'Daily reports') : requireFeature(t, 'full_reports', 'Reports for more than one day'));
    return c.json(await salesReport(t.db, r.from, r.to));
  });

  api.get('/reports/export', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const r = range(c.req.query());
    const kind = z.enum(['orders', 'items']).parse(c.req.query('kind'));
    // Someone leaving can always take their own records along, whatever plan they had.
    if (t.tenantStatus !== 'canceled') await requireFeature(t, 'csv_export', 'Spreadsheet exports');
    const csv = kind === 'orders' ? await ordersCsv(t.db, r.from, r.to) : await itemsCsv(t.db, r.from, r.to);
    return c.json({ name: `${kind}-${r.from}${r.from === r.to ? '' : `-to-${r.to}`}.csv`, csv });
  });
}
