import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { createClient, type Client } from '@libsql/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendReminders, type Mail } from '../src/billing/reminders.js';
import { applyMigrations } from '../src/db/migrate.js';
import { tenantMigrations } from '../src/tenant/migrations/index.js';
import { manilaDay } from '../src/tenant/orders.js';
import { hashPin, setMemberPin, StoredPinLimiter } from '../src/tenant/pins.js';
import { toCsv } from '../src/tenant/reports.js';
import { makeHarness } from './helpers.js';

const OWNER = 'owner-p5';
const OTHER = 'owner-p5-other';
const PIN = '2468'; // test value
const DEVICE = randomUUID();
const TAX = { vatRegistered: false, vatRateBasisPoints: 1200, pricesIncludeVat: true, seniorPwdDiscountBasisPoints: 2000, seniorPwdVatExempt: true };
const today = () => manilaDay().date;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;

let h: Awaited<ReturnType<typeof makeHarness>>;
let db: Client;
let tenantId: string;
let ownerId: string;
let cat: { items: { id: string; name: string }[]; variants: { id: string; item_id: string; name: string; price_centavos: number }[]; modifiers: { id: string; name: string }[] };

const send = async (method: string, url: string, body?: unknown, subject = OWNER) => {
  const res = await h.call(subject, method, url, body);
  return { status: res.status, body: await res.json() };
};
const approve = async (action: string, orderId: string) => (await send('POST', '/api/approvals', { pin: PIN, action, orderId })).body.approvalToken as string;
const taro = () => cat.variants.find((v) => v.item_id === cat.items.find((i) => i.name === 'Taro')!.id && v.name === 'M')!;
const mods = () => ['100%', 'Normal ice'].map((n) => cat.modifiers.find((m) => m.name === n)!.id);

/** One or more Taro M (₱100.00 each). */
const sale = (quantity = 1, extra: Record<string, unknown> = {}) => ({
  deviceId: DEVICE,
  orderType: 'take_out',
  lines: [{ itemId: taro().item_id, variantId: taro().id, quantity, modifierIds: mods() }],
  payments: [{ method: 'cash', tenderedCentavos: 10000 * quantity }],
  expectedTotalCentavos: 10000 * quantity,
  ...extra,
});
const offlineSale = (soldAt: string, price = 10000, extra: Record<string, unknown> = {}) => ({
  ...sale(1, { payments: [{ method: 'cash', tenderedCentavos: price }], expectedTotalCentavos: price }),
  offline: {
    soldAt,
    cashierMemberId: ownerId,
    tax: TAX,
    lines: [{ itemName: 'Taro', variantName: 'M', unitPriceCentavos: price, modifiers: mods().map((id, i) => ({ id, group: i ? 'Ice' : 'Sugar', name: `m${i}`, priceCentavos: 0 })) }],
  },
  ...extra,
});

beforeAll(async () => {
  h = await makeHarness();
  tenantId = await h.provision('p5-shop', OWNER, { sampleMenu: true });
  await h.provision('p5-other', OTHER, { sampleMenu: true });
  db = await h.openTenant(tenantId);
  ownerId = String((await db.execute("SELECT id FROM members WHERE role = 'owner'")).rows[0]!.id);
  await setMemberPin(db, ownerId, PIN);
  cat = (await send('GET', '/api/catalog')).body;
});
afterAll(() => {
  db.close();
  h.cleanup();
});

describe('sales made offline', () => {
  it('are saved once, on the day they were sold, with a number from that day', async () => {
    const id = randomUUID();
    const soldAt = ago(30 * HOUR);
    const first = await send('PUT', `/api/offline-orders/${id}`, offlineSale(soldAt));
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ createdAt: soldAt, totalCentavos: 10000, queueStatus: 'completed', orderNumber: 1, offlineNote: null, syncedAt: expect.any(String) });
    expect((await send('PUT', `/api/offline-orders/${id}`, offlineSale(soldAt))).status).toBe(200);
    const report = await send('GET', `/api/reports/sales?from=${manilaDay(new Date(soldAt)).date}&to=${manilaDay(new Date(soldAt)).date}`);
    expect(report.body.totals).toMatchObject({ orders: 1, netCentavos: 10000 });
  });

  it('keep the price the customer paid, and say what changed on the menu', async () => {
    const res = await send('PUT', `/api/offline-orders/${randomUUID()}`, offlineSale(ago(60_000), 9500));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ totalCentavos: 9500, queueStatus: 'preparing' });
    expect(res.body.offlineNote).toBe('Taro M sold at ₱95.00, the menu says ₱100.00');
  });

  it('must still add up, and can’t come from another business’s register', async () => {
    expect((await send('PUT', `/api/offline-orders/${randomUUID()}`, offlineSale(ago(0), 10000, { expectedTotalCentavos: 5000 }))).status).toBe(409);
    const theirs = randomUUID();
    const other = (await h.control.listTenants()).find((t) => t.slug === 'p5-other')!;
    await h.control.registerDevice({ id: theirs, tenantId: other.id, name: 'X', registeredBy: null, limit: null });
    expect((await send('PUT', `/api/offline-orders/${randomUUID()}`, offlineSale(ago(0), 10000, { deviceId: theirs }))).status).toBe(403);
  });

  it('a manager’s approval still counts hours later, but only for that order', async () => {
    const id = randomUUID();
    const { Approvals } = await import('../src/tenant/approvals.js');
    const { approvalSecret } = await import('../src/env.js');
    const old = await new Approvals(approvalSecret(h.env), '-6h').sign({ tenantId, memberId: ownerId, action: 'discount', orderId: id });
    const body = (offline: boolean) => ({
      ...(offline ? offlineSale(ago(6 * HOUR)) : sale()),
      discount: { kind: 'percent', basisPoints: 1000 },
      approvalToken: old,
      expectedTotalCentavos: 9000,
    });
    expect((await send('PUT', `/api/orders/${id}`, body(false))).status).toBe(403);
    expect((await send('PUT', `/api/offline-orders/${randomUUID()}`, body(true))).status).toBe(403);
    expect((await send('PUT', `/api/offline-orders/${id}`, body(true))).status).toBe(201);
  });

  it('a register with a wrong clock doesn’t lose the sale', async () => {
    const res = await send('PUT', `/api/offline-orders/${randomUUID()}`, offlineSale('2001-01-01T00:00:00.000Z'));
    expect(res.status).toBe(201);
    expect(res.body.createdAt.slice(0, 4)).toBe(String(new Date().getUTCFullYear()));
    expect(res.body.offlineNote).toMatch(/clock/);
  });
});

describe('stock and recipes', () => {
  const milk = randomUUID();
  const onHand = async () => (await send('GET', '/api/stock')).body.items.find((i: { id: string }) => i.id === milk).onHand;

  it('a sale uses what its recipe says, a void puts it back once, and a count sets it', async () => {
    expect((await send('PUT', `/api/stock/${milk}`, { name: 'Milk', unit: 'ml', lowAt: 500 })).status).toBe(200);
    await send('POST', `/api/stock/${milk}/moves`, { kind: 'received', quantity: 1000 });
    await send('PUT', `/api/recipes/variant/${taro().id}`, { lines: [{ stockItemId: milk, quantity: 200 }] });
    await send('PUT', `/api/recipes/modifier/${mods()[0]}`, { lines: [{ stockItemId: milk, quantity: 5 }] });
    const id = randomUUID();
    await send('PUT', `/api/orders/${id}`, sale(2));
    await send('PUT', `/api/orders/${id}`, sale(2)); // a retry uses nothing more
    expect(await onHand()).toBe(590);

    const approvalToken = await approve('void', id);
    const voids = await Promise.all([1, 2].map(() => send('POST', `/api/orders/${id}/void`, { reason: 'Wrong order', approvalToken })));
    expect(voids.map((v) => v.status).sort()).toEqual([200, 409]);
    expect(await onHand()).toBe(1000);

    await send('POST', `/api/stock/${milk}/moves`, { kind: 'waste', quantity: 100, note: 'Spilled' });
    await send('POST', `/api/stock/${milk}/moves`, { kind: 'count', quantity: 150 });
    // Never blocks a customer from paying
    expect((await send('PUT', `/api/orders/${randomUUID()}`, sale(1))).status).toBe(201);
    expect(await onHand()).toBe(-55);
    const { moves } = (await send('GET', `/api/stock/${milk}/moves`)).body;
    expect(moves.map((m: { change: number }) => m.change)).toEqual([-205, -750, -100, 410, -410, 1000]);
  });

  it('names are unique, removing an item frees its recipes, and history can’t be edited', async () => {
    expect((await send('PUT', `/api/stock/${randomUUID()}`, { name: 'milk', unit: 'ml', lowAt: 0 })).status).toBe(409);
    await expect(db.execute('DELETE FROM stock_movements')).rejects.toThrow(/append-only/);
    const after = await send('DELETE', `/api/stock/${milk}`);
    expect(after.body).toEqual({ items: [], recipes: [] });
  });
});

describe('refunds', () => {
  it('need a manager, never add up to more than was paid, and count once when sent twice', async () => {
    const id = randomUUID();
    await send('PUT', `/api/orders/${id}`, sale(1));
    const refund = async (amountCentavos: number, refundId = randomUUID()) =>
      send('POST', `/api/orders/${id}/refund`, { id: refundId, amountCentavos, method: 'cash', reason: 'Spilled', approvalToken: await approve('refund', id) });
    expect((await send('POST', `/api/orders/${id}/refund`, { id: randomUUID(), amountCentavos: 1, method: 'cash', reason: 'x', approvalToken: await approve('void', id) })).status).toBe(403);
    const same = randomUUID();
    expect((await refund(4000, same)).body.refunds).toHaveLength(1);
    expect((await refund(4000, same)).body.refunds).toHaveLength(1);
    expect((await refund(6001)).status).toBe(409);
    expect((await refund(6000)).body.refunds).toHaveLength(2);
    expect((await send('POST', `/api/orders/${id}/void`, { reason: 'x', approvalToken: await approve('void', id) })).status).toBe(409);
    const log = await db.execute({ sql: "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'order_refund' AND entity_id = ?", args: [id] });
    expect(Number(log.rows[0]!.n)).toBe(2);
  });
});

describe('shifts', () => {
  it('works out the drawer from cash sales, change given back, refunds, voids and cash in or out', async () => {
    const device = randomUUID();
    const id = randomUUID();
    expect((await send('PUT', `/api/shifts/${id}`, { deviceId: device, openingCentavos: 50000 })).status).toBe(201);
    expect((await send('PUT', `/api/shifts/${randomUUID()}`, { deviceId: device, openingCentavos: 0 })).status).toBe(409);
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    await send('PUT', `/api/orders/${a}`, sale(1, { deviceId: device, payments: [{ method: 'cash', tenderedCentavos: 50000 }] }));
    await send('PUT', `/api/orders/${b}`, sale(1, { deviceId: device }));
    await send('PUT', `/api/orders/${c}`, sale(1, { deviceId: device, payments: [{ method: 'gcash', amountCentavos: 10000, reference: 'R1' }] }));
    await send('POST', `/api/orders/${b}/void`, { reason: 'x', approvalToken: await approve('void', b) });
    await send('POST', `/api/orders/${a}/refund`, { id: randomUUID(), amountCentavos: 2500, method: 'cash', reason: 'x', approvalToken: await approve('refund', a) });
    await send('POST', `/api/shifts/${id}/cash`, { id: randomUUID(), changeCentavos: -5000, reason: 'Ice delivery' });
    const closed = await send('POST', `/api/shifts/${id}/close`, { countedCentavos: 52000 });
    // 500 + 100 + 100 - 100 (void) - 25 (refund) - 50 (ice) = 525
    expect(closed.body).toMatchObject({ expectedCentavos: 52500, differenceCentavos: -500, cashSalesCentavos: 20000, cashReturnedCentavos: 12500 });
    expect((await send('POST', `/api/shifts/${id}/close`, { countedCentavos: 1 })).status).toBe(409);

    // A sale made offline during the shift and sent after closing still belongs to it
    const during = new Date((Date.parse(closed.body.openedAt) + Date.parse(closed.body.closedAt)) / 2).toISOString();
    await send('PUT', `/api/offline-orders/${randomUUID()}`, offlineSale(during, 10000, { deviceId: device }));
    const { recent, open } = (await send('GET', `/api/shifts?deviceId=${device}`)).body;
    expect(open).toBeNull();
    expect(recent.find((s: { id: string }) => s.id === id).expectedCentavos).toBe(62500);
  });

  it('a cashier counts without seeing what is expected', async () => {
    const reg = randomUUID();
    await h.control.registerDevice({ id: reg, tenantId, name: 'Front', registeredBy: null, limit: null });
    const cashier = randomUUID();
    await db.execute({ sql: "INSERT INTO members (id, display_name, role, pin_hash, created_at) VALUES (?, 'Ana', 'cashier', ?, ?)", args: [cashier, await hashPin('8642'), ago(0)] });
    const { SessionTokens } = await import('../src/auth/sessionTokens.js');
    const { deviceSecret } = await import('../src/env.js');
    const token = await new SessionTokens(deviceSecret(h.env)).signStaff({ tenantId, deviceId: reg, memberId: cashier });
    const as = async (method: string, url: string, body?: unknown) => (await h.withToken(token, method, url, body)).json();
    const id = randomUUID();
    expect(await as('PUT', `/api/shifts/${id}`, { openingCentavos: 1000 })).toMatchObject({ expectedCentavos: null, openedBy: 'Ana', deviceId: reg });
    expect(await as('POST', `/api/shifts/${id}/close`, { countedCentavos: 900 })).toMatchObject({ expectedCentavos: 1000, differenceCentavos: -100 });
    expect((await as('GET', '/api/shifts')).recent).toEqual([]);
    expect((await h.withToken(token, 'GET', `/api/reports/sales?from=${today()}&to=${today()}`)).status).toBe(403);
    expect((await h.withToken(token, 'GET', '/api/stock')).status).toBe(403);
  });
});

describe('reports', () => {
  it('parts add up to the totals', async () => {
    const { body: r } = await send('GET', `/api/reports/sales?from=${today()}&to=${today()}`);
    const add = (rows: Record<string, number>[], k: string) => rows.reduce((n, x) => n + x[k]!, 0);
    const kept = r.totals.salesCentavos - r.totals.voidedCentavos;
    expect(r.totals.netCentavos).toBe(kept - r.totals.refundedCentavos);
    expect(r.totals.refundedCentavos).toBe(12500);
    for (const [rows, k] of [[r.methods, 'amountCentavos'], [r.cashiers, 'salesCentavos'], [r.hours, 'salesCentavos']]) expect(add(rows, k)).toBe(kept);
    expect(add(r.items, 'salesCentavos') - r.totals.discountCentavos).toBe(kept);
  });

  it('exports one row per order, safe to open in Excel', async () => {
    const { body } = await send('GET', `/api/reports/export?kind=orders&from=2020-01-01&to=2020-01-31`);
    expect(body.csv.trim().split('\r\n')).toHaveLength(1);
    const now = (await send('GET', `/api/reports/export?kind=orders&from=${today()}&to=${today()}`)).body;
    expect(now.name).toBe(`orders-${today()}.csv`);
    expect(now.csv).toContain('1 x Taro M');
    expect(toCsv([['=1+1', '-5.00', 'a,"b"']])).toBe('\uFEFF\'=1+1,-5.00,"a,""b"""\r\n');
    expect((await send('GET', '/api/reports/sales?from=2020-01-01&to=2024-01-01')).status).toBe(400);
  });

  it('Starter sees one day; longer reports, exports, stock and shifts ask to upgrade', async () => {
    await h.provision('p7-starter', 'p7-starter', { planId: 'starter' });
    const get = async (url: string) => (await send('GET', url, undefined, 'p7-starter')).status;
    expect(await get(`/api/reports/sales?from=${today()}&to=${today()}`)).toBe(200);
    expect(await get(`/api/reports/sales?from=2026-01-01&to=2026-01-31`)).toBe(402);
    expect(await get(`/api/reports/export?kind=orders&from=${today()}&to=${today()}`)).toBe(402);
    expect(await get('/api/stock')).toBe(402);
    expect(await get(`/api/shifts?deviceId=${DEVICE}`)).toBe(402);
  });
});

describe('a business one schema behind during a rollout', () => {
  it('can still sell and void', async () => {
    const owner = 'p5-behind';
    const id = await h.provision('p5-behind', owner, { sampleMenu: true });
    const row = (await h.control.getTenantDatabase(id))!;
    h.connections.evict(id);
    // Rebuild its database at schema 2, menu included
    const file = path.join(h.dataDir, row.location!);
    const full = createClient({ url: `file:${file.replace(/\\/g, '/')}` });
    const tables = ['settings', 'members', 'categories', 'items', 'item_variants', 'modifier_groups', 'modifiers', 'item_modifier_groups'];
    const copy = await Promise.all(tables.map(async (t) => [t, (await full.execute(`SELECT * FROM ${t}`)).rows] as const));
    full.close();
    const location = `tenants/${randomUUID()}.db`;
    const old = createClient({ url: `file:${path.join(h.dataDir, location).replace(/\\/g, '/')}` });
    await applyMigrations(old, tenantMigrations.slice(0, 2));
    for (const [t, rows] of copy)
      for (const r of rows) {
        const cols = Object.keys(r);
        await old.execute({ sql: `INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, args: cols.map((c) => r[c]!) });
      }
    await setMemberPin(old, String((await old.execute('SELECT id FROM members')).rows[0]!.id), PIN);
    old.close();
    await h.control.db.execute({ sql: 'UPDATE tenant_databases SET location = ?, schema_version = 2 WHERE tenant_id = ?', args: [location, id] });

    const mine = (await send('GET', '/api/catalog', undefined, owner)).body as typeof cat;
    const v = mine.variants.find((x) => x.item_id === mine.items.find((i) => i.name === 'Taro')!.id && x.name === 'M')!;
    const order = randomUUID();
    const body = sale(1, { lines: [{ itemId: v.item_id, variantId: v.id, quantity: 1, modifierIds: ['100%', 'Normal ice'].map((n) => mine.modifiers.find((m) => m.name === n)!.id) }] });
    expect((await send('PUT', `/api/orders/${order}`, body, owner)).status).toBe(201);
    const { approvalToken } = (await send('POST', '/api/approvals', { pin: PIN, action: 'void', orderId: order }, owner)).body;
    expect((await send('POST', `/api/orders/${order}/void`, { reason: 'x', approvalToken }, owner)).status).toBe(200);
    expect((await send('GET', '/api/stock', undefined, owner)).status).toBe(503);
  });
});

describe('PIN locks', () => {
  it('outlive a restart, are shared by servers, and guesses sent together all count', async () => {
    const [one, two] = [new StoredPinLimiter(h.control.db), new StoredPinLimiter(h.control.db)];
    await Promise.all([1, 2, 3].map(() => one.fail('k')));
    expect(await two.lockedFor('k')).toBe(0);
    await Promise.all([one.fail('k'), two.fail('k')]);
    expect(await two.lockedFor('k')).toBeGreaterThan(290);
    for (let i = 0; i < 5; i++) await two.fail('k');
    expect(await one.lockedFor('k')).toBeGreaterThan(590); // doubled
    await one.succeed('k');
    expect(await two.lockedFor('k')).toBe(0);
  });
});

describe('when a plan ends', () => {
  it('reminds the owner 7 days and 1 day before, once each, and tries again after a failure', async () => {
    const id = await h.provision('p8-mail', 'p8-mail');
    const end = Date.parse((await h.billing.subscription(id))!.trial_ends_at!);
    const mails: Mail[] = [];
    let broken = true;
    const run = (daysBefore: number) =>
      sendReminders(h.control, async (m) => {
        if (m.to !== 'p8-mail@example.test') return;
        if (broken) throw new Error('mail server is down');
        mails.push(m);
      }, 'https://app.test/', new Date(end - daysBefore * 86_400_000));
    await run(8);
    await run(6.9);
    broken = false;
    for (const d of [8, 6.8, 6, 2, 0.9, 0.5, -1]) await run(d);
    expect(mails).toHaveLength(2);
    expect(mails[0]!.text).toContain('https://app.test/manage/billing');
    expect(mails[0]!.subject).toMatch(/^Your free trial ends on /);
  });

  it('offline sales from before still arrive; later ones don’t. Data is only deleted after 90 days, by an admin who types the name', async () => {
    const owner = 'p7-gone';
    const id = await h.provision('p7-gone', owner, { sampleMenu: true });
    const location = (await h.control.getTenantDatabase(id))!.location!;
    const mine = (await send('GET', '/api/catalog', undefined, owner)).body as typeof cat;
    const v = mine.variants[0]!;
    const late = (soldAt: string) => {
      const b = offlineSale(soldAt);
      return { ...b, lines: [{ itemId: v.item_id, variantId: v.id, quantity: 1, modifierIds: [] }], offline: { ...b.offline, lines: [{ ...b.offline.lines[0]!, modifiers: [] }] } };
    };
    await h.control.db.execute({ sql: "UPDATE subscriptions SET status = 'active', cancel_at_period_end = 1, current_period_end = ? WHERE tenant_id = ?", args: [ago(10 * 24 * HOUR), id] });
    expect((await send('PUT', `/api/orders/${randomUUID()}`, sale(), owner)).status).toBe(403);
    expect((await send('PUT', `/api/offline-orders/${randomUUID()}`, late(ago(11 * 24 * HOUR)), owner)).status).toBe(201);
    expect((await send('PUT', `/api/offline-orders/${randomUUID()}`, late(ago(HOUR)), owner)).status).toBe(403);
    expect((await send('GET', `/api/reports/export?kind=orders&from=${today()}&to=${today()}`, undefined, owner)).status).toBe(200);

    const admin = await h.control.upsertUser('p7-admin', 'a@example.test');
    await h.control.db.execute({ sql: "INSERT INTO platform_admins (user_id, granted_by, granted_at) VALUES (?, 'test', '')", args: [admin] });
    const remove = (confirmSlug: string, who = 'p7-admin') => send('POST', `/platform/tenants/${id}/delete-data`, { confirmSlug }, who);
    const file = path.join(h.dataDir, location);
    expect((await remove('p7-gone')).status).toBe(409); // too early
    h.clock.advanceDays(91);
    expect((await remove('p7-gone', owner)).status).toBe(403);
    expect((await remove('wrong')).status).toBe(400);
    expect(fs.existsSync(file)).toBe(true);
    // Windows only: libSQL lets go of a closed file once its old statements are garbage-collected
    setFlagsFromString('--expose-gc');
    h.connections.evict(id);
    (runInNewContext('gc') as () => void)();
    expect((await remove('p7-gone')).status).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
    expect((await send('GET', '/api/me', undefined, owner)).status).toBe(410);
    expect((await h.control.getTenantDatabase(id))!.state).toBe('deleted');
    h.clock.advanceDays(-91);
  });
});
