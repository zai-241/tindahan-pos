import { randomUUID } from 'node:crypto';
import type { Client } from '@libsql/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { salesSummary } from '../src/tenant/orders.js';
import { setMemberPin } from '../src/tenant/pins.js';
import { makeHarness } from './helpers.js';

const OWNER = 'owner-orders';
const OTHER = 'owner-other-shop';
const PIN = '2468'; // test value
const DEVICE = randomUUID();

type Harness = Awaited<ReturnType<typeof makeHarness>>;
let h: Harness;
let db: Client;
let tenantId: string;

interface Catalog {
  items: { id: string; name: string }[];
  variants: { id: string; item_id: string; name: string }[];
  modifiers: { id: string; group_id: string; name: string }[];
}
let cat: Catalog;

const item = (name: string) => cat.items.find((i) => i.name === name)!.id;
const variant = (itemName: string, size: string) => cat.variants.find((v) => v.item_id === item(itemName) && v.name === size)!.id;
const mod = (name: string) => cat.modifiers.find((m) => m.name === name)!.id;
const defaults = () => [mod('100%'), mod('Normal ice')];

function line(itemName: string, size: string, quantity = 1, extra: string[] = []) {
  return { itemId: item(itemName), variantId: variant(itemName, size), quantity, modifierIds: [...defaults(), ...extra.map(mod)] };
}

const put = (orderId: string, body: unknown, subject = OWNER) => h.call(subject, 'PUT', `/api/orders/${orderId}`, body);
const approve = async (action: 'discount' | 'void', orderId: string, pin = PIN) =>
  h.call(OWNER, 'POST', '/api/approvals', { pin, action, orderId });

beforeAll(async () => {
  h = await makeHarness();
  tenantId = await h.provision('orders-shop', OWNER, { sampleMenu: true });
  await h.provision('other-shop', OTHER, { sampleMenu: true });
  db = await h.openTenant(tenantId);
  const owner = await db.execute("SELECT id FROM members WHERE role = 'owner'");
  await setMemberPin(db, String(owner.rows[0]!.id), PIN);
  cat = (await (await h.asUser(OWNER, '/api/catalog')).json()) as Catalog;
});
afterAll(() => {
  db.close();
  h.cleanup();
});

describe('acceptance #4 through the API', () => {
  it('2 × Classic Milk Tea M + Pearls → ₱210.00; ₱500 cash → ₱290.00 change; saved with snapshots', async () => {
    const id = randomUUID();
    const body = {
      deviceId: DEVICE,
      orderType: 'take_out',
      lines: [line('Classic Milk Tea', 'M', 2, ['Pearls'])],
      payments: [{ method: 'cash', tenderedCentavos: 50000 }],
      expectedTotalCentavos: 21000,
    };
    const res = await put(id, body);
    expect(res.status).toBe(201);
    const order = await res.json();
    expect(order).toMatchObject({ totalCentavos: 21000, queueStatus: 'preparing', orderNumber: expect.any(Number) });
    expect(order.payments).toEqual([{ method: 'cash', amountCentavos: 21000, tenderedCentavos: 50000, changeCentavos: 29000, reference: null }]);
    expect(order.lines[0]).toMatchObject({ itemName: 'Classic Milk Tea', variantName: 'M', unitPriceCentavos: 9000, quantity: 2, lineTotalCentavos: 21000 });
    expect(order.lines[0].modifiers.map((m: { name: string }) => m.name)).toEqual(['100%', 'Normal ice', 'Pearls']);

    // Sending the same order again (a retry) returns it and creates nothing new.
    const again = await put(id, body);
    expect(again.status).toBe(200);
    const count = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM orders WHERE id = ?', args: [id] });
    expect(Number(count.rows[0]!.n)).toBe(1);
  });

  it('later menu price changes do not rewrite a saved order', async () => {
    const id = randomUUID();
    await put(id, {
      deviceId: DEVICE,
      orderType: 'dine_in',
      lines: [line('Taro', 'M')],
      payments: [{ method: 'cash', tenderedCentavos: 10000 }],
      expectedTotalCentavos: 10000,
    });
    await db.execute({ sql: 'UPDATE item_variants SET price_centavos = 10500 WHERE id = ?', args: [variant('Taro', 'M')] });
    const order = await (await h.asUser(OWNER, `/api/orders/${id}`)).json();
    expect(order.lines[0].unitPriceCentavos).toBe(10000);
    expect(order.totalCentavos).toBe(10000);
    await db.execute({ sql: 'UPDATE item_variants SET price_centavos = 10000 WHERE id = ?', args: [variant('Taro', 'M')] });
  });
});

describe('the server, not the device, decides prices', () => {
  it('a total that does not match the catalog is refused and nothing is saved', async () => {
    const id = randomUUID();
    const res = await put(id, {
      deviceId: DEVICE,
      orderType: 'take_out',
      lines: [line('Classic Milk Tea', 'M')],
      payments: [{ method: 'cash', tenderedCentavos: 5000 }],
      expectedTotalCentavos: 5000, // device claims ₱50; catalog says ₱90
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/Prices changed/);
    expect((await db.execute({ sql: 'SELECT 1 FROM orders WHERE id = ?', args: [id] })).rows).toHaveLength(0);
  });

  it('required choices (sugar, ice) must be picked; single-choice groups take one', async () => {
    const noSugar = await put(randomUUID(), {
      deviceId: DEVICE,
      orderType: 'take_out',
      lines: [{ itemId: item('Taro'), variantId: variant('Taro', 'M'), quantity: 1, modifierIds: [mod('Normal ice')] }],
      payments: [{ method: 'cash', tenderedCentavos: 10000 }],
      expectedTotalCentavos: 10000,
    });
    expect(noSugar.status).toBe(400);
    expect((await noSugar.json()).error).toMatch(/Sugar level/);

    const twoSugars = await put(randomUUID(), {
      deviceId: DEVICE,
      orderType: 'take_out',
      lines: [{ itemId: item('Taro'), variantId: variant('Taro', 'M'), quantity: 1, modifierIds: [mod('50%'), mod('100%'), mod('Normal ice')] }],
      payments: [{ method: 'cash', tenderedCentavos: 10000 }],
      expectedTotalCentavos: 10000,
    });
    expect(twoSugars.status).toBe(400);
  });

  it('sold-out items cannot be sold', async () => {
    await db.execute({ sql: 'UPDATE items SET sold_out = 1 WHERE id = ?', args: [item('Taro')] });
    const res = await put(randomUUID(), {
      deviceId: DEVICE,
      orderType: 'take_out',
      lines: [line('Taro', 'L')],
      payments: [{ method: 'cash', tenderedCentavos: 12000 }],
      expectedTotalCentavos: 12000,
    });
    expect(res.status).toBe(409);
    await db.execute({ sql: 'UPDATE items SET sold_out = 0 WHERE id = ?', args: [item('Taro')] });
  });

  it('short payment is refused', async () => {
    const res = await put(randomUUID(), {
      deviceId: DEVICE,
      orderType: 'take_out',
      lines: [line('Taro', 'L')],
      payments: [{ method: 'cash', tenderedCentavos: 10000 }],
      expectedTotalCentavos: 12000,
    });
    expect(res.status).toBe(400);
  });
});

describe('acceptance #5: manager-approved 10% promo, split cash + GCash', () => {
  // Taro L ₱120 × 2 + Classic L ₱110 = ₱350.00
  const order = (approvalToken: string | undefined, gcashRef: string | null) => ({
    deviceId: DEVICE,
    orderType: 'dine_in',
    lines: [line('Taro', 'L', 2), line('Classic Milk Tea', 'L')],
    discount: { kind: 'percent', basisPoints: 1000 },
    approvalToken,
    payments: [
      { method: 'cash', tenderedCentavos: 20000 },
      { method: 'gcash', amountCentavos: 11500, reference: gcashRef },
    ],
    expectedTotalCentavos: 31500,
  });

  it('needs a manager approval, a correct PIN, and a GCash reference', async () => {
    const id = randomUUID();
    expect((await put(id, order(undefined, 'GC-1'))).status).toBe(403);

    expect((await approve('discount', id, '0000')).status).toBe(403);

    const ok = await approve('discount', id);
    expect(ok.status).toBe(200);
    const { approvalToken, approverName } = await ok.json();
    expect(approverName).toBe(OWNER);

    // An approval for a different order does not carry over.
    expect((await put(randomUUID(), order(approvalToken, 'GC-1'))).status).toBe(403);

    expect((await put(id, order(approvalToken, null))).status).toBe(400); // GCash reference missing

    const res = await put(id, order(approvalToken, '1009 234 5678'));
    expect(res.status).toBe(201);
    const saved = await res.json();
    expect(saved).toMatchObject({ subtotalCentavos: 35000, discountCentavos: 3500, totalCentavos: 31500 });
    expect(saved.discount).toMatchObject({ kind: 'percent', label: 'Promo 10%', amountCentavos: 3500, approvedBy: OWNER });
    expect(saved.payments).toEqual([
      { method: 'cash', amountCentavos: 20000, tenderedCentavos: 20000, changeCentavos: 0, reference: null },
      { method: 'gcash', amountCentavos: 11500, tenderedCentavos: null, changeCentavos: null, reference: '1009 234 5678' },
    ]);
    const log = await db.execute({ sql: "SELECT action FROM audit_log WHERE entity_id = ? ORDER BY at", args: [id] });
    expect(log.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['approval_failed', 'approval_granted', 'order_completed', 'discount_applied']));
  });
});

describe('acceptance #6: VAT-inclusive ₱112.00 → VATable ₱100.00 + VAT ₱12.00', () => {
  it('uses the tenant’s own tax settings', async () => {
    const t = new Date().toISOString();
    const itemId = randomUUID();
    const variantId = randomUUID();
    const catId = String((await db.execute('SELECT id FROM categories LIMIT 1')).rows[0]!.id);
    await db.batch([
      { sql: 'INSERT INTO items (id, category_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', args: [itemId, catId, 'Tumbler', t, t] },
      { sql: 'INSERT INTO item_variants (id, item_id, name, price_centavos) VALUES (?, ?, ?, ?)', args: [variantId, itemId, 'Regular', 11200] },
      {
        sql: "UPDATE settings SET value_json = json_set(value_json, '$.vat_registered', json('true')) WHERE key = 'tax'",
        args: [],
      },
    ]);
    try {
      const res = await put(randomUUID(), {
        deviceId: DEVICE,
        orderType: 'take_out',
        lines: [{ itemId, variantId, quantity: 1, modifierIds: [] }],
        payments: [{ method: 'cash', tenderedCentavos: 11200 }],
        expectedTotalCentavos: 11200,
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ vatableCentavos: 10000, vatCentavos: 1200, totalCentavos: 11200 });
    } finally {
      await db.execute("UPDATE settings SET value_json = json_set(value_json, '$.vat_registered', json('false')) WHERE key = 'tax'");
    }
  });
});

describe('Senior Citizen / PWD', () => {
  it('needs an ID number and needs no manager PIN', async () => {
    const base = {
      deviceId: DEVICE,
      orderType: 'dine_in',
      lines: [line('Classic Milk Tea', 'M')],
      payments: [{ method: 'cash', tenderedCentavos: 10000 }],
      expectedTotalCentavos: 7200, // ₱90 − 20% (non-VAT tenant)
    };
    expect((await put(randomUUID(), { ...base, discount: { kind: 'senior', lineIndexes: [0] } })).status).toBe(400);
    const res = await put(randomUUID(), { ...base, discount: { kind: 'senior', lineIndexes: [0], idNumber: 'SC-12345' } });
    expect(res.status).toBe(201);
    expect((await res.json()).discount).toMatchObject({ label: 'Senior Citizen', idNumber: 'SC-12345', amountCentavos: 1800 });
  });
});

describe('order queue', () => {
  it('moves preparing → ready → completed', async () => {
    const id = randomUUID();
    await put(id, {
      deviceId: DEVICE,
      orderType: 'take_out',
      lines: [line('Taro', 'M')],
      payments: [{ method: 'cash', tenderedCentavos: 10000 }],
      expectedTotalCentavos: 10000,
    });
    for (const status of ['ready', 'completed'] as const) {
      const res = await h.call(OWNER, 'POST', `/api/orders/${id}/queue`, { status });
      expect((await res.json()).queueStatus).toBe(status);
    }
    const list = (await (await h.asUser(OWNER, '/api/orders')).json()).orders as { id: string; orderNumber: number }[];
    expect(list.find((o) => o.id === id)).toBeTruthy();
    // Numbers are unique within the day.
    expect(new Set(list.map((o) => o.orderNumber)).size).toBe(list.length);
  });
});

describe('acceptance #8: void a completed order', () => {
  it('needs a manager PIN, keeps the original, and net sales exclude it', async () => {
    const id = randomUUID();
    await put(id, {
      deviceId: DEVICE,
      orderType: 'take_out',
      lines: [line('Classic Milk Tea', 'L')],
      payments: [{ method: 'cash', tenderedCentavos: 11000 }],
      expectedTotalCentavos: 11000,
    });
    const before = await salesSummary(db);

    expect((await h.call(OWNER, 'POST', `/api/orders/${id}/void`, { reason: 'Wrong flavor', approvalToken: 'nope' })).status).toBe(403);
    // A discount approval is not a void approval.
    const discountToken = (await (await approve('discount', id)).json()).approvalToken;
    expect((await h.call(OWNER, 'POST', `/api/orders/${id}/void`, { reason: 'Wrong flavor', approvalToken: discountToken })).status).toBe(403);

    const { approvalToken } = await (await approve('void', id)).json();
    expect((await h.call(OWNER, 'POST', `/api/orders/${id}/void`, { reason: '  ', approvalToken })).status).toBe(400);
    const res = await h.call(OWNER, 'POST', `/api/orders/${id}/void`, { reason: 'Wrong flavor', approvalToken });
    expect(res.status).toBe(200);
    const voided = await res.json();
    expect(voided.void).toMatchObject({ reason: 'Wrong flavor', approvedBy: OWNER });
    expect(voided.totalCentavos).toBe(11000); // original kept as it was

    const row = await db.execute({ sql: "SELECT status, total_centavos FROM orders WHERE id = ?", args: [id] });
    expect(row.rows[0]).toMatchObject({ status: 'completed', total_centavos: 11000 });

    const after = await salesSummary(db);
    expect(after.grossCentavos).toBe(before.grossCentavos);
    expect(after.netCentavos).toBe(before.netCentavos - 11000);
    expect(after.voidedOrders).toBe(before.voidedOrders + 1);

    expect((await h.call(OWNER, 'POST', `/api/orders/${id}/void`, { reason: 'again', approvalToken })).status).toBe(409);
    expect((await h.call(OWNER, 'POST', `/api/orders/${id}/queue`, { status: 'ready' })).status).toBe(409);
  });
});

describe('isolation and PIN guessing', () => {
  it('another business cannot see this order or approve with this PIN', async () => {
    const list = (await (await h.asUser(OWNER, '/api/orders')).json()).orders as { id: string }[];
    const someId = list[0]!.id;
    expect((await h.asUser(OTHER, `/api/orders/${someId}`)).status).toBe(404);
    const res = await h.call(OTHER, 'POST', '/api/approvals', { pin: PIN, action: 'void', orderId: someId });
    expect(res.status).toBe(403); // the other shop has no manager with this PIN
  });

  it('5 wrong PINs lock approvals for this business', async () => {
    const orderId = randomUUID();
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await approve('void', orderId, '9999')).status;
    expect(last).toBe(429);
    expect((await approve('void', orderId)).status).toBe(429); // even the right PIN waits
  });
});
