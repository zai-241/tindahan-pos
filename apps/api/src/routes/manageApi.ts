import { randomUUID } from 'node:crypto';
import type { Client, InStatement } from '@libsql/client';
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { SessionTokens } from '../auth/sessionTokens.js';
import { now, type ControlRepo, type MemberRole } from '../control/controlDb.js';
import { canAdd, limitMessage, type Entitlements, type LimitKey } from '@pos/core';
import type { BillingService } from '../billing/service.js';
import { apiError, outranks, requireRole, type TenantContext, type TenantEnv } from '../routing/tenantRouter.js';
import { hashPin, verifyPin, weakPinReason } from '../tenant/pins.js';
import { readSettings } from '../tenant/settings.js';

const Uuid = z.string().uuid();
const Name = (max: number, what: string) => z.string().trim().min(1, `Enter ${what}`).max(max);
/** ₱0.00 to ₱100,000.00, whole centavos only. */
const Price = z.number().int('Prices are whole centavos').min(0).max(10_000_000);

function audit(t: TenantContext, action: string, entity: string, entityId: string, detail: unknown): InStatement {
  return {
    sql: 'INSERT INTO audit_log (id, at, member_id, action, entity, entity_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    args: [randomUUID(), now(), t.member.id, action, entity, entityId, JSON.stringify(detail)],
  };
}

const ph = (n: number) => Array.from({ length: n }, () => '?').join(',');

/**
 * Phase 3: staff and roles, registers, catalog editing, business settings.
 *
 * Who may do what:
 *   cashier  sell, queue, today's orders, mark items sold out
 *   manager  + edit the menu, add cashiers, set up and remove registers
 *   owner    + add managers, business, receipt and tax settings
 * Voids and promos still need a manager PIN at the register, whoever is signed in.
 */
export function registerManageRoutes(api: Hono<TenantEnv>, deps: { control: ControlRepo; tokens: SessionTokens; billing: BillingService }) {
  const { control, billing } = deps;

  /** Over the plan limit: nothing is removed, but nothing more may be added (402 + upgrade prompt). */
  const overLimit = (ent: Entitlements, key: LimitKey) =>
    apiError(402, limitMessage(ent, key), 'plan_limit', { limit: ent.limits[key], planName: ent.planName, key });
  const activeCount = async (db: Client, table: 'members' | 'items') =>
    Number((await db.execute(`SELECT COUNT(*) AS n FROM ${table} WHERE active = 1`)).rows[0]!.n);

  // ---- Staff --------------------------------------------------------------------------------
  const MemberBody = z.object({
    name: Name(40, 'a name'),
    role: z.enum(['manager', 'cashier']),
    pin: z.string(),
  });

  const listMembers = async (db: Client) =>
    (
      await db.execute(
        `SELECT id, display_name, role, active, pin_hash IS NOT NULL AS has_pin, control_user_id IS NOT NULL AS has_email, created_at
           FROM members
          ORDER BY active DESC, CASE role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, display_name COLLATE NOCASE`,
      )
    ).rows.map((r) => ({
      id: String(r.id),
      name: String(r.display_name),
      role: String(r.role) as MemberRole,
      active: Boolean(Number(r.active)),
      hasPin: Boolean(Number(r.has_pin)),
      hasEmail: Boolean(Number(r.has_email)),
      createdAt: String(r.created_at),
    }));

  const nameTaken = async (db: Client, name: string, exceptId: string | null) =>
    (
      await db.execute({
        sql: 'SELECT 1 FROM members WHERE active = 1 AND display_name = ? COLLATE NOCASE AND id <> ?',
        args: [name, exceptId ?? ''],
      })
    ).rows.length > 0;

  api.get('/members', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    return c.json({ members: await listMembers(t.db) });
  });

  // PUT with a client-made id: sending it twice adds one person, not two.
  api.put('/members/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const id = Uuid.parse(c.req.param('id'));
    const body = MemberBody.parse(await c.req.json());
    const existing = (await t.db.execute({ sql: 'SELECT id FROM members WHERE id = ?', args: [id] })).rows[0];
    if (existing) return c.json({ member: (await listMembers(t.db)).find((m) => m.id === id) }, 200);
    if (!outranks(t.role, body.role)) throw apiError(403, 'Only the owner can add a manager.', 'role');
    const weak = weakPinReason(body.pin);
    if (weak) throw apiError(400, weak, 'weak_pin');
    if (await nameTaken(t.db, body.name, null)) throw apiError(409, `Someone named “${body.name}” is already on the staff list.`, 'name_taken');
    const ent = await billing.entitlements(t.tenantId);
    if (!canAdd(ent, 'users', await activeCount(t.db, 'members'))) throw overLimit(ent, 'users');
    await t.db.batch(
      [
        {
          sql: 'INSERT INTO members (id, control_user_id, display_name, role, pin_hash, active, created_at) VALUES (?, NULL, ?, ?, ?, 1, ?)',
          args: [id, body.name, body.role, await hashPin(body.pin), now()],
        },
        audit(t, 'member_added', 'member', id, { name: body.name, role: body.role }),
      ],
      'write',
    );
    return c.json({ member: (await listMembers(t.db)).find((m) => m.id === id) }, 201);
  });

  const MemberPatch = z.object({ name: Name(40, 'a name').optional(), role: z.enum(['manager', 'cashier']).optional(), active: z.boolean().optional() });

  api.patch('/members/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const id = c.req.param('id');
    const body = MemberPatch.parse(await c.req.json());
    const target = (await listMembers(t.db)).find((m) => m.id === id);
    if (!target) throw new HTTPException(404, { message: 'Staff member not found' });

    const self = target.id === t.member.id;
    if (target.role === 'owner') {
      if (!self) throw apiError(403, 'Only the owner can change the owner.', 'role');
      if (body.role || body.active === false) throw apiError(400, 'The owner stays the owner and can’t be turned off.', 'owner');
    } else {
      if (!outranks(t.role, target.role)) throw apiError(403, 'Only the owner can change a manager.', 'role');
      if (body.role && !outranks(t.role, body.role)) throw apiError(403, 'Only the owner can make someone a manager.', 'role');
    }
    if (self && body.active === false) throw apiError(400, 'You can’t turn off your own account.', 'self');
    if (body.name && (await nameTaken(t.db, body.name, id))) throw apiError(409, `Someone named “${body.name}” is already on the staff list.`, 'name_taken');
    if (body.active === true && !body.name && (await nameTaken(t.db, target.name, id))) {
      throw apiError(409, `Someone named “${target.name}” is already on the staff list. Rename one of them first.`, 'name_taken');
    }

    if (body.active === true && !target.active) {
      const ent = await billing.entitlements(t.tenantId);
      if (!canAdd(ent, 'users', await activeCount(t.db, 'members'))) throw overLimit(ent, 'users');
    }

    const sets: string[] = [];
    const args: (string | number)[] = [];
    if (body.name !== undefined) sets.push('display_name = ?'), args.push(body.name);
    if (body.role !== undefined) sets.push('role = ?'), args.push(body.role);
    if (body.active !== undefined) sets.push('active = ?'), args.push(body.active ? 1 : 0);
    if (sets.length) {
      await t.db.batch(
        [
          { sql: `UPDATE members SET ${sets.join(', ')} WHERE id = ?`, args: [...args, id] },
          audit(t, body.active === false ? 'member_deactivated' : 'member_updated', 'member', id, { before: { name: target.name, role: target.role, active: target.active }, change: body }),
        ],
        'write',
      );
    }
    return c.json({ member: (await listMembers(t.db)).find((m) => m.id === id) });
  });

  /** Your own PIN (needs the current one), or a reset by someone who outranks the person. */
  api.put('/members/:id/pin', async (c) => {
    const t = c.get('tenant');
    const id = c.req.param('id');
    const body = z.object({ pin: z.string(), currentPin: z.string().optional() }).parse(await c.req.json());
    const row = (await t.db.execute({ sql: 'SELECT id, role, pin_hash FROM members WHERE id = ? AND active = 1', args: [id] })).rows[0];
    if (!row) throw new HTTPException(404, { message: 'Staff member not found' });
    const self = id === t.member.id;
    if (self) {
      if (row.pin_hash && !(body.currentPin && (await verifyPin(body.currentPin, String(row.pin_hash))))) {
        throw apiError(403, 'Your current PIN is wrong', 'wrong_pin');
      }
    } else if (!outranks(t.role, String(row.role) as MemberRole)) {
      throw apiError(403, 'Only someone above this person can reset their PIN.', 'role');
    }
    const weak = weakPinReason(body.pin);
    if (weak) throw apiError(400, weak, 'weak_pin');
    await t.db.batch(
      [
        { sql: 'UPDATE members SET pin_hash = ? WHERE id = ?', args: [await hashPin(body.pin), id] },
        audit(t, self ? 'pin_changed' : 'pin_reset', 'member', id, {}),
      ],
      'write',
    );
    return c.json({ ok: true });
  });

  // ---- Registers (devices) ----------------------------------------------------------------
  api.get('/devices', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const [devices, ent] = await Promise.all([control.listDevices(t.tenantId), billing.entitlements(t.tenantId)]);
    return c.json({
      devices: devices.map((d) => ({ id: d.id, name: d.name, registeredAt: d.registered_at, lastSeenAt: d.last_seen_at })),
      limit: ent.limits.devices,
      planName: ent.planName,
      thisDeviceId: t.deviceId,
    });
  });

  /**
   * Turn the device making this request into a register. Needs an owner or manager signed in
   * by email on that device; afterwards the device shows the PIN screen. Blocked when the plan's
   * register limit is reached.
   */
  api.post('/devices', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    if (t.via !== 'account') throw apiError(403, 'Sign in with your email on the new device to set it up.', 'needs_account');
    const { name } = z.object({ name: Name(40, 'a register name') }).parse(await c.req.json());
    const ent = await billing.entitlements(t.tenantId);
    const id = randomUUID();
    const ok = await control.registerDevice({ id, tenantId: t.tenantId, name, registeredBy: t.userId, limit: ent.limits.devices });
    if (!ok) throw overLimit(ent, 'devices');
    await control.audit(`member:${t.member.id}`, 'device_registered', t.tenantId, { deviceId: id, name });
    const deviceToken = await deps.tokens.signDevice({ tenantId: t.tenantId, deviceId: id });
    return c.json({ device: { id, name }, deviceToken }, 201);
  });

  api.patch('/devices/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const { name } = z.object({ name: Name(40, 'a register name') }).parse(await c.req.json());
    if (!(await control.renameDevice(c.req.param('id'), t.tenantId, name))) throw new HTTPException(404, { message: 'Register not found' });
    return c.json({ ok: true });
  });

  /** Removing a register signs it out at its next request. Its past orders stay. */
  api.delete('/devices/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const id = c.req.param('id');
    if (!(await control.revokeDevice(id, t.tenantId))) throw new HTTPException(404, { message: 'Register not found' });
    await control.audit(`member:${t.member.id}`, 'device_revoked', t.tenantId, { deviceId: id });
    return c.json({ ok: true });
  });

  // ---- Catalog ----------------------------------------------------------------------------
  /** Everything, archived rows included, for the Manage → Menu screen. */
  api.get('/catalog/manage', async (c) => {
    const { db, schemaVersion } = c.get('tenant');
    const groupActive = schemaVersion >= 2 ? 'active' : '1 AS active';
    const [categories, items, variants, groups, modifiers, links] = await Promise.all([
      db.execute('SELECT id, name, sort_order, active FROM categories ORDER BY sort_order, name'),
      db.execute('SELECT id, category_id, name, sold_out, active, sort_order FROM items ORDER BY sort_order, name'),
      db.execute('SELECT id, item_id, name, price_centavos, sort_order FROM item_variants WHERE active = 1 ORDER BY sort_order'),
      db.execute(`SELECT id, name, selection, required, max_select, sort_order, ${groupActive} FROM modifier_groups ORDER BY sort_order, name`),
      db.execute('SELECT id, group_id, name, price_centavos, is_default, sort_order FROM modifiers WHERE active = 1 ORDER BY sort_order'),
      db.execute('SELECT item_id, group_id, sort_order FROM item_modifier_groups ORDER BY sort_order'),
    ]);
    return c.json({
      categories: categories.rows,
      items: items.rows,
      variants: variants.rows,
      modifierGroups: groups.rows,
      modifiers: modifiers.rows,
      itemModifierGroups: links.rows,
    });
  });

  const CategoryBody = z.object({ name: Name(40, 'a category name'), active: z.boolean().default(true) });

  api.put('/catalog/categories/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const id = Uuid.parse(c.req.param('id'));
    const body = CategoryBody.parse(await c.req.json());
    const existing = (await t.db.execute({ sql: 'SELECT id FROM categories WHERE id = ?', args: [id] })).rows[0];
    if (!body.active) {
      const n = Number((await t.db.execute({ sql: 'SELECT COUNT(*) AS n FROM items WHERE category_id = ? AND active = 1', args: [id] })).rows[0]!.n);
      if (n > 0) throw apiError(409, `Move or archive its ${n} item${n === 1 ? '' : 's'} first.`, 'category_not_empty');
    }
    const at = now();
    await t.db.batch(
      [
        existing
          ? { sql: 'UPDATE categories SET name = ?, active = ?, updated_at = ? WHERE id = ?', args: [body.name, body.active ? 1 : 0, at, id] }
          : {
              sql: `INSERT INTO categories (id, name, sort_order, active, created_at, updated_at)
                    VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM categories), ?, ?, ?)`,
              args: [id, body.name, body.active ? 1 : 0, at, at],
            },
        audit(t, existing ? 'category_updated' : 'category_added', 'category', id, body),
      ],
      'write',
    );
    return c.json({ ok: true }, existing ? 200 : 201);
  });

  const OrderBody = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(500) });

  /** Save a new order for categories, or for the items of one category. */
  api.post('/catalog/:kind/order', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const table = c.req.param('kind') === 'categories' ? 'categories' : c.req.param('kind') === 'items' ? 'items' : null;
    if (!table) throw new HTTPException(404, { message: 'Not found' });
    const { ids } = OrderBody.parse(await c.req.json());
    await t.db.batch(
      ids.map((id, i) => ({ sql: `UPDATE ${table} SET sort_order = ? WHERE id = ?`, args: [i, id] })),
      'write',
    );
    return c.json({ ok: true });
  });

  const ItemBody = z.object({
    categoryId: z.string().min(1).max(64),
    name: Name(60, 'an item name'),
    variants: z
      .array(z.object({ id: Uuid, name: z.string().trim().max(30), priceCentavos: Price }))
      .min(1, 'Add at least one size or price')
      .max(10),
    modifierGroupIds: z.array(z.string().min(1).max(64)).max(10).default([]),
    soldOut: z.boolean().default(false),
    active: z.boolean().default(true),
  });

  /**
   * Create or update an item with its sizes and option groups in one step. Changing a price
   * never touches past orders: each order line kept its own copy of the name and price.
   */
  api.put('/catalog/items/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const id = Uuid.parse(c.req.param('id'));
    const body = ItemBody.parse(await c.req.json());
    const db = t.db;

    // A single price may have an empty name; several sizes each need a different name.
    const names = body.variants.map((v) => v.name.toLowerCase());
    if (body.variants.length > 1 && names.some((n) => !n)) throw apiError(400, 'Give each size a name (for example M and L).', 'variant_name');
    if (new Set(names).size !== names.length) throw apiError(400, 'Two sizes have the same name.', 'variant_name');

    const cat = (await db.execute({ sql: 'SELECT active FROM categories WHERE id = ?', args: [body.categoryId] })).rows[0];
    if (!cat || !Number(cat.active)) throw apiError(400, 'Pick a category that is in use.', 'category');

    const groupIds = [...new Set(body.modifierGroupIds)];
    if (groupIds.length) {
      const activeCol = t.schemaVersion >= 2 ? 'AND active = 1' : '';
      const found = await db.execute({ sql: `SELECT id FROM modifier_groups WHERE id IN (${ph(groupIds.length)}) ${activeCol}`, args: groupIds });
      if (found.rows.length !== groupIds.length) throw apiError(400, 'One of the option groups no longer exists.', 'group');
    }

    const item = (await db.execute({ sql: 'SELECT id, name, category_id, active FROM items WHERE id = ?', args: [id] })).rows[0];
    if (body.active && (!item || !Number(item.active))) {
      const ent = await billing.entitlements(t.tenantId);
      if (!canAdd(ent, 'items', await activeCount(db, 'items'))) throw overLimit(ent, 'items');
    }
    const oldVariants = (await db.execute({ sql: 'SELECT id, item_id, name, price_centavos, active FROM item_variants WHERE id IN (' + ph(body.variants.length) + ') OR item_id = ?', args: [...body.variants.map((v) => v.id), id] })).rows;
    const byId = new Map(oldVariants.map((v) => [String(v.id), v]));
    for (const v of body.variants) {
      const prev = byId.get(v.id);
      if (prev && String(prev.item_id) !== id) throw apiError(400, 'That size belongs to another item.', 'variant');
    }

    const at = now();
    const stmts: InStatement[] = [];
    if (item) {
      stmts.push({
        sql: 'UPDATE items SET category_id = ?, name = ?, sold_out = ?, active = ?, updated_at = ? WHERE id = ?',
        args: [body.categoryId, body.name, body.soldOut ? 1 : 0, body.active ? 1 : 0, at, id],
      });
    } else {
      stmts.push({
        sql: `INSERT INTO items (id, category_id, name, sold_out, active, sort_order, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM items WHERE category_id = ?), ?, ?)`,
        args: [id, body.categoryId, body.name, body.soldOut ? 1 : 0, body.active ? 1 : 0, body.categoryId, at, at],
      });
    }

    const priceChanges: { size: string; from: number | null; to: number }[] = [];
    body.variants.forEach((v, i) => {
      const prev = byId.get(v.id);
      if (prev) {
        if (Number(prev.price_centavos) !== v.priceCentavos || !Number(prev.active)) {
          priceChanges.push({ size: v.name, from: Number(prev.active) ? Number(prev.price_centavos) : null, to: v.priceCentavos });
        }
        stmts.push({ sql: 'UPDATE item_variants SET name = ?, price_centavos = ?, sort_order = ?, active = 1 WHERE id = ?', args: [v.name, v.priceCentavos, i, v.id] });
      } else {
        if (item) priceChanges.push({ size: v.name, from: null, to: v.priceCentavos });
        stmts.push({
          sql: 'INSERT INTO item_variants (id, item_id, name, price_centavos, sort_order, active) VALUES (?, ?, ?, ?, ?, 1)',
          args: [v.id, id, v.name, v.priceCentavos, i],
        });
      }
    });
    const keep = new Set(body.variants.map((v) => v.id));
    for (const v of oldVariants) {
      if (String(v.item_id) === id && Number(v.active) && !keep.has(String(v.id))) {
        stmts.push({ sql: 'UPDATE item_variants SET active = 0 WHERE id = ?', args: [String(v.id)] });
        priceChanges.push({ size: String(v.name), from: Number(v.price_centavos), to: -1 });
      }
    }

    stmts.push({ sql: 'DELETE FROM item_modifier_groups WHERE item_id = ?', args: [id] });
    groupIds.forEach((g, i) => stmts.push({ sql: 'INSERT INTO item_modifier_groups (item_id, group_id, sort_order) VALUES (?, ?, ?)', args: [id, g, i] }));
    stmts.push(
      audit(t, item ? 'item_updated' : 'item_added', 'item', id, {
        name: body.name,
        ...(item && String(item.name) !== body.name ? { renamedFrom: String(item.name) } : {}),
        priceChanges,
        active: body.active,
        soldOut: body.soldOut,
      }),
    );
    await db.batch(stmts, 'write');
    return c.json({ ok: true }, item ? 200 : 201);
  });

  /** Anyone at the register may mark an item sold out (or back in stock). */
  api.post('/catalog/items/:id/sold-out', async (c) => {
    const t = c.get('tenant');
    const { soldOut } = z.object({ soldOut: z.boolean() }).parse(await c.req.json());
    const id = c.req.param('id');
    const [res] = await t.db.batch(
      [
        { sql: 'UPDATE items SET sold_out = ?, updated_at = ? WHERE id = ?', args: [soldOut ? 1 : 0, now(), id] },
        audit(t, soldOut ? 'item_sold_out' : 'item_back_in_stock', 'item', id, {}),
      ],
      'write',
    );
    if (!res?.rowsAffected) throw new HTTPException(404, { message: 'Item not found' });
    return c.json({ ok: true });
  });

  const GroupBody = z.object({
    name: Name(40, 'a name for the option group'),
    selection: z.enum(['single', 'multiple']),
    required: z.boolean(),
    maxSelect: z.number().int().min(1).max(20).nullable().default(null),
    options: z
      .array(z.object({ id: Uuid, name: Name(30, 'an option name'), priceCentavos: Price, isDefault: z.boolean().default(false) }))
      .min(1, 'Add at least one option')
      .max(20),
    active: z.boolean().default(true),
  });

  api.put('/catalog/modifier-groups/:id', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'manager');
    const id = Uuid.parse(c.req.param('id'));
    const body = GroupBody.parse(await c.req.json());
    const db = t.db;
    if (!body.active && t.schemaVersion < 2) throw new HTTPException(503, { message: 'Your business is being upgraded. Try again in a minute.' });

    const names = body.options.map((o) => o.name.toLowerCase());
    if (new Set(names).size !== names.length) throw apiError(400, 'Two options have the same name.', 'option_name');
    const defaults = body.options.filter((o) => o.isDefault).length;
    if (body.selection === 'single' && defaults > 1) throw apiError(400, 'Pick at most one default for a one-choice group.', 'default');
    const maxSelect = body.selection === 'single' ? null : body.maxSelect;
    if (maxSelect !== null && maxSelect > body.options.length) throw apiError(400, 'The limit is more than the number of options.', 'max_select');
    if (maxSelect !== null && defaults > maxSelect) throw apiError(400, 'More defaults than the limit allows.', 'default');

    const group = (await db.execute({ sql: 'SELECT id FROM modifier_groups WHERE id = ?', args: [id] })).rows[0];
    const old = (await db.execute({ sql: `SELECT id, group_id, name, price_centavos, active FROM modifiers WHERE id IN (${ph(body.options.length)}) OR group_id = ?`, args: [...body.options.map((o) => o.id), id] })).rows;
    const byId = new Map(old.map((o) => [String(o.id), o]));
    for (const o of body.options) {
      const prev = byId.get(o.id);
      if (prev && String(prev.group_id) !== id) throw apiError(400, 'That option belongs to another group.', 'option');
    }

    const stmts: InStatement[] = [];
    const activeSet = t.schemaVersion >= 2 ? ', active = ?' : '';
    const activeArg = t.schemaVersion >= 2 ? [body.active ? 1 : 0] : [];
    if (group) {
      stmts.push({
        sql: `UPDATE modifier_groups SET name = ?, selection = ?, required = ?, max_select = ?${activeSet} WHERE id = ?`,
        args: [body.name, body.selection, body.required ? 1 : 0, maxSelect, ...activeArg, id],
      });
    } else {
      stmts.push({
        sql: `INSERT INTO modifier_groups (id, name, selection, required, max_select, sort_order)
              VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM modifier_groups))`,
        args: [id, body.name, body.selection, body.required ? 1 : 0, maxSelect],
      });
    }
    const priceChanges: { option: string; from: number | null; to: number }[] = [];
    body.options.forEach((o, i) => {
      const prev = byId.get(o.id);
      if (prev) {
        if (Number(prev.price_centavos) !== o.priceCentavos) priceChanges.push({ option: o.name, from: Number(prev.price_centavos), to: o.priceCentavos });
        stmts.push({ sql: 'UPDATE modifiers SET name = ?, price_centavos = ?, is_default = ?, sort_order = ?, active = 1 WHERE id = ?', args: [o.name, o.priceCentavos, o.isDefault ? 1 : 0, i, o.id] });
      } else {
        stmts.push({
          sql: 'INSERT INTO modifiers (id, group_id, name, price_centavos, is_default, sort_order, active) VALUES (?, ?, ?, ?, ?, ?, 1)',
          args: [o.id, id, o.name, o.priceCentavos, o.isDefault ? 1 : 0, i],
        });
      }
    });
    const keep = new Set(body.options.map((o) => o.id));
    for (const o of old) {
      if (String(o.group_id) === id && Number(o.active) && !keep.has(String(o.id))) {
        stmts.push({ sql: 'UPDATE modifiers SET active = 0 WHERE id = ?', args: [String(o.id)] });
      }
    }
    // An archived group comes off every item, so no register can still offer it.
    if (!body.active) stmts.push({ sql: 'DELETE FROM item_modifier_groups WHERE group_id = ?', args: [id] });
    stmts.push(audit(t, group ? (body.active ? 'option_group_updated' : 'option_group_archived') : 'option_group_added', 'modifier_group', id, { name: body.name, priceChanges }));
    await db.batch(stmts, 'write');
    return c.json({ ok: true }, group ? 200 : 201);
  });

  // ---- Business settings (owner) ------------------------------------------------------------
  const writeSetting = async (t: TenantContext, key: string, patch: Record<string, unknown>, action: string) => {
    const row = (await t.db.execute({ sql: 'SELECT value_json FROM settings WHERE key = ?', args: [key] })).rows[0];
    const before = row ? (JSON.parse(String(row.value_json)) as Record<string, unknown>) : {};
    const after = { ...before, ...patch };
    const at = now();
    await t.db.batch(
      [
        {
          sql: `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          args: [key, JSON.stringify(after), at],
        },
        audit(t, action, 'settings', key, { before, after }),
      ],
      'write',
    );
  };

  api.put('/settings/business', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const body = z
      .object({ name: Name(80, 'the business name'), address: z.string().trim().max(200), tin: z.string().trim().max(30) })
      .parse(await c.req.json());
    await writeSetting(t, 'business', body, 'settings_business');
    await control.db.execute({ sql: 'UPDATE tenants SET business_name = ? WHERE id = ?', args: [body.name, t.tenantId] });
    return c.json(await readSettings(t.db));
  });

  api.put('/settings/receipt', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const body = z
      .object({ header: z.string().trim().max(120), footer: z.string().trim().max(200), paperWidthMm: z.union([z.literal(58), z.literal(80)]) })
      .parse(await c.req.json());
    await writeSetting(t, 'receipt', { header: body.header, footer: body.footer, paper_width_mm: body.paperWidthMm }, 'settings_receipt');
    return c.json(await readSettings(t.db));
  });

  /** Tax settings change every total from now on, so only the owner may change them, and it is logged. */
  api.put('/settings/tax', async (c) => {
    const t = c.get('tenant');
    requireRole(t, 'owner');
    const body = z
      .object({
        vatRegistered: z.boolean(),
        vatRateBasisPoints: z.number().int().min(0).max(5000),
        pricesIncludeVat: z.boolean(),
        seniorPwdDiscountBasisPoints: z.number().int().min(0).max(10000),
        seniorPwdVatExempt: z.boolean(),
        confirmed: z.boolean(),
      })
      .parse(await c.req.json());
    await writeSetting(
      t,
      'tax',
      {
        vat_registered: body.vatRegistered,
        vat_rate_basis_points: body.vatRateBasisPoints,
        prices_include_vat: body.pricesIncludeVat,
        senior_pwd_discount_basis_points: body.seniorPwdDiscountBasisPoints,
        senior_pwd_vat_exempt: body.seniorPwdVatExempt,
        confirmed: body.confirmed,
      },
      'settings_tax',
    );
    return c.json(await readSettings(t.db));
  });
}
