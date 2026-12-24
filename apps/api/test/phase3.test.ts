import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { slugFor } from '../src/routes/accountApi.js';
import { PinAttemptLimiter, weakPinReason } from '../src/tenant/pins.js';
import { makeHarness } from './helpers.js';

type Harness = Awaited<ReturnType<typeof makeHarness>>;
let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(() => h.cleanup());

// Test values only.
const OWNER_PIN = '2580';
const CASHIER_PIN = '7391';

const signup = (subject: string, extra: Record<string, unknown> = {}) =>
  h.call(subject, 'POST', '/account/businesses', {
    businessName: 'Kape ni Juan',
    businessType: 'cafe',
    ownerName: 'Juan',
    ownerPin: OWNER_PIN,
    tax: { vatRegistered: true, pricesIncludeVat: true },
    sampleMenu: true,
    ...extra,
  });

/** Owner signs up, registers a register, and adds a cashier. */
async function shopWithRegister(subject = 'owner-juan') {
  expect((await signup(subject)).status).toBe(201);
  const reg = await h.call(subject, 'POST', '/api/devices', { name: 'Counter tablet' });
  expect(reg.status).toBe(201);
  const { deviceToken, device } = await reg.json();
  const cashierId = randomUUID();
  expect((await h.call(subject, 'PUT', `/api/members/${cashierId}`, { name: 'Ana', role: 'cashier', pin: CASHIER_PIN })).status).toBe(201);
  return { deviceToken: deviceToken as string, deviceId: device.id as string, cashierId };
}

async function pinLogin(deviceToken: string, memberId: string, pin: string) {
  return h.withToken(deviceToken, 'POST', '/device/login', { memberId, pin });
}

async function staffToken(deviceToken: string, memberId: string, pin: string) {
  const res = await pinLogin(deviceToken, memberId, pin);
  expect(res.status).toBe(200);
  return (await res.json()).token as string;
}

describe('self-serve signup', () => {
  it('creates the business with its own database, owner PIN and the tax answers, in under 30 s', async () => {
    const started = Date.now();
    const res = await signup('owner-juan');
    expect(res.status).toBe(201);
    const { tenantId } = await res.json();
    expect(Date.now() - started).toBeLessThan(30_000);

    const me = await (await h.call('owner-juan', 'GET', '/api/me')).json();
    expect(me).toMatchObject({ tenantId, businessName: 'Kape ni Juan', role: 'owner', via: 'account', member: { name: 'Juan', role: 'owner', hasPin: true } });

    const settings = await (await h.call('owner-juan', 'GET', '/api/settings')).json();
    expect(settings.tax).toMatchObject({ vatRegistered: true, pricesIncludeVat: true, confirmed: false });

    const account = await (await h.call('owner-juan', 'GET', '/account')).json();
    expect(account.businesses).toEqual([{ tenantId, businessName: 'Kape ni Juan', status: 'active', role: 'owner' }]);
    expect(account.pendingSignup).toBeNull();

    // The owner PIN from the wizard approves a manager action.
    const approval = await h.call('owner-juan', 'POST', '/api/approvals', { pin: OWNER_PIN, action: 'void', orderId: randomUUID() });
    expect(approval.status).toBe(200);
  });

  it('sending the signup again returns the same business instead of a second one', async () => {
    const first = await (await signup('owner-juan')).json();
    const again = await signup('owner-juan');
    expect(again.status).toBe(200);
    expect((await again.json()).tenantId).toBe(first.tenantId);
    expect((await h.control.listTenants()).length).toBe(1);
  });

  it('two signups sent at the same moment (double tap, second tab) still make exactly one business', async () => {
    const results = await Promise.all([signup('owner-juan'), signup('owner-juan'), signup('owner-juan')]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    // The others either waited for it (200) or were told it is already being set up (409).
    for (const r of results.filter((x) => x.status !== 201)) {
      expect([200, 409]).toContain(r.status);
      if (r.status === 409) expect((await r.json()).code).toBe('signup_in_progress');
    }
    expect((await h.control.listTenants()).length).toBe(1);
    const account = await (await h.call('owner-juan', 'GET', '/account')).json();
    expect(account.businesses).toHaveLength(1);
  });

  it('two owners get two databases, even with the same business name (acceptance #1 via signup)', async () => {
    const a = await (await signup('owner-a')).json();
    const b = await (await signup('owner-b')).json();
    const list = await h.control.listTenants();
    expect(a.tenantId).not.toBe(b.tenantId);
    expect(new Set(list.map((t) => t.location)).size).toBe(2);
    expect(new Set(list.map((t) => t.slug)).size).toBe(2);
  });

  it('refuses easy PINs and a missing business name', async () => {
    for (const pin of ['1111', '1234', '4321', '123456', '12a4', '123']) {
      const res = await signup('owner-weak', { ownerPin: pin });
      expect(res.status, pin).toBe(400);
    }
    expect((await signup('owner-weak', { businessName: ' ' })).status).toBe(400);
    expect(await h.control.listTenants()).toHaveLength(0);
  });

  it('a signed-in account with no business sees an empty list, and the tenant API says so', async () => {
    const account = await (await h.call('new-person', 'GET', '/account')).json();
    expect(account).toMatchObject({ businesses: [], pendingSignup: null });
    const me = await h.call('new-person', 'GET', '/api/me');
    expect(me.status).toBe(403);
    expect((await me.json()).code).toBe('no_business');
  });

  it('slugs are lowercase, short and unique-ish', () => {
    expect(slugFor("Juan's Milk Tea!")).toMatch(/^juan-s-milk-tea-[0-9a-f]{4}$/);
    expect(slugFor('!!')).toMatch(/^shop-[0-9a-f]{4}$/);
    expect(slugFor('A'.repeat(80)).length).toBeLessThanOrEqual(35);
  });
});

describe('development email sign-in', () => {
  const post = (url: string, body: unknown) =>
    h.app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('the code signs in (email is case-insensitive); a wrong code does not, and a code works once', async () => {
    expect((await post('/dev-auth/code', { email: 'Ana@Example.test' })).status).toBe(200);
    expect((await post('/dev-auth/verify', { email: 'ana@example.test', code: '000001' })).status).toBe(403);
    const ok = await post('/dev-auth/verify', { email: 'ana@example.test', code: h.env.DEV_AUTH_FIXED_CODE });
    expect(ok.status).toBe(200);
    const { token } = await ok.json();
    const account = await h.withToken(token, 'GET', '/account');
    expect(await account.json()).toMatchObject({ email: 'ana@example.test', businesses: [] });
    expect((await post('/dev-auth/verify', { email: 'ana@example.test', code: h.env.DEV_AUTH_FIXED_CODE })).status).toBe(403);
  });

  it('is not there in production', async () => {
    const { devAuthEnabled } = await import('../src/env.js');
    expect(devAuthEnabled({ ...h.env, NODE_ENV: 'production' })).toBe(false);
    expect(devAuthEnabled({ ...h.env, AUTH_JWKS_URL: 'https://example.test/jwks' })).toBe(false);
  });
});

describe('registers and PIN login', () => {
  it('owner sets up a register; the cashier signs in there with a PIN and sells', async () => {
    const { deviceToken, deviceId, cashierId } = await shopWithRegister();

    const screen = await (await h.withToken(deviceToken, 'GET', '/device')).json();
    expect(screen).toMatchObject({ businessName: 'Kape ni Juan', device: { id: deviceId, name: 'Counter tablet' } });
    expect(screen.staff.map((s: { name: string }) => s.name)).toEqual(['Ana', 'Juan']);

    expect((await pinLogin(deviceToken, cashierId, '12')).status).toBe(400); // not a PIN at all
    const wrong = await pinLogin(deviceToken, cashierId, '7392');
    expect(wrong.status).toBe(403);
    expect((await wrong.json()).code).toBe('wrong_pin');

    const token = await staffToken(deviceToken, cashierId, CASHIER_PIN);
    const me = await (await h.withToken(token, 'GET', '/api/me')).json();
    expect(me).toMatchObject({ via: 'staff', role: 'cashier', member: { id: cashierId, name: 'Ana' }, device: { id: deviceId, name: 'Counter tablet' } });

    const cat = await (await h.withToken(token, 'GET', '/api/catalog')).json();
    const classic = cat.items.find((i: { name: string }) => i.name === 'Classic Milk Tea');
    const m = cat.variants.find((v: { item_id: string; name: string }) => v.item_id === classic.id && v.name === 'M');
    const mods = ['100%', 'Normal ice', 'Pearls'].map((n) => cat.modifiers.find((x: { name: string }) => x.name === n).id);
    const order = {
      deviceId,
      orderType: 'take_out',
      lines: [{ itemId: classic.id, variantId: m.id, quantity: 2, modifierIds: mods }],
      payments: [{ method: 'cash', tenderedCentavos: 50000 }],
      // The tax answers made this business VAT-registered with VAT-inclusive prices: same total.
      expectedTotalCentavos: 21000,
    };
    const sold = await h.withToken(token, 'PUT', `/api/orders/${randomUUID()}`, order);
    expect(sold.status).toBe(201);
    expect(await sold.json()).toMatchObject({ totalCentavos: 21000, cashierName: 'Ana' });

    // A PIN session can only save orders as its own register.
    const elsewhere = await h.withToken(token, 'PUT', `/api/orders/${randomUUID()}`, { ...order, deviceId: randomUUID() });
    expect(elsewhere.status).toBe(403);
  });

  it('register and session tokens only work where they belong', async () => {
    const { deviceToken, cashierId } = await shopWithRegister();
    const token = await staffToken(deviceToken, cashierId, CASHIER_PIN);
    expect((await h.withToken(deviceToken, 'GET', '/api/me')).status).toBe(401);
    expect((await h.withToken(token, 'GET', '/account')).status).toBe(401);
    expect((await h.withToken(token, 'GET', '/device')).status).toBe(401);
    // A PIN session cannot set up another register: that needs the owner's email sign-in.
    const res = await h.withToken(token, 'POST', '/api/devices', { name: 'Sneaky' });
    expect(res.status).toBe(403);
  });

  it('removing a register signs it out at once; its orders stay', async () => {
    const { deviceToken, deviceId, cashierId } = await shopWithRegister();
    const token = await staffToken(deviceToken, cashierId, CASHIER_PIN);
    expect((await h.call('owner-juan', 'DELETE', `/api/devices/${deviceId}`)).status).toBe(200);

    const me = await h.withToken(token, 'GET', '/api/me');
    expect(me.status).toBe(401);
    expect((await me.json()).code).toBe('device_revoked');
    const screen = await h.withToken(deviceToken, 'GET', '/device');
    expect(screen.status).toBe(401);
    expect((await screen.json()).code).toBe('device_revoked');
    expect((await (await h.call('owner-juan', 'GET', '/api/devices')).json()).devices).toEqual([]);
  });

  it('turning a cashier off ends their session and hides them from the PIN screen', async () => {
    const { deviceToken, cashierId } = await shopWithRegister();
    const token = await staffToken(deviceToken, cashierId, CASHIER_PIN);
    expect((await h.call('owner-juan', 'PATCH', `/api/members/${cashierId}`, { active: false })).status).toBe(200);
    const me = await h.withToken(token, 'GET', '/api/me');
    expect(me.status).toBe(401);
    expect((await me.json()).code).toBe('staff_inactive');
    const screen = await (await h.withToken(deviceToken, 'GET', '/device')).json();
    expect(screen.staff.map((s: { name: string }) => s.name)).toEqual(['Juan']);
  });

  it('five wrong PINs lock that person on that register; others can still sign in', async () => {
    const { deviceToken, cashierId } = await shopWithRegister();
    for (let i = 0; i < 5; i++) expect((await pinLogin(deviceToken, cashierId, '8642')).status).toBe(403);
    const locked = await pinLogin(deviceToken, cashierId, CASHIER_PIN);
    expect(locked.status).toBe(429);
    const ownerId = (await (await h.call('owner-juan', 'GET', '/api/me')).json()).member.id;
    expect((await pinLogin(deviceToken, ownerId, OWNER_PIN)).status).toBe(200);
  });

  it('acceptance #9: a plan that allows 1 register blocks the 2nd with an upgrade message', async () => {
    const { tenantId } = await (await signup('owner-starter')).json();
    const t = new Date().toISOString();
    // Test plan only. Real plans, prices and limits are decided in Phase 4.
    await h.control.db.batch(
      [
        { sql: "INSERT INTO plans (id, name, price_monthly_centavos, price_yearly_centavos, limits_json, features_json, created_at, updated_at) VALUES ('test-starter', 'Starter', 0, 0, ?, '{}', ?, ?)", args: [JSON.stringify({ devices: 1 }), t, t] },
        { sql: "INSERT INTO subscriptions (id, tenant_id, plan_id, status, billing_interval, created_at, updated_at) VALUES (?, ?, 'test-starter', 'trialing', 'monthly', ?, ?)", args: [randomUUID(), tenantId, t, t] },
      ],
      'write',
    );
    expect((await h.call('owner-starter', 'POST', '/api/devices', { name: 'Register 1' })).status).toBe(201);
    const second = await h.call('owner-starter', 'POST', '/api/devices', { name: 'Register 2' });
    expect(second.status).toBe(402);
    const body = await second.json();
    expect(body).toMatchObject({ code: 'plan_limit', limit: 1, planName: 'Starter' });
    expect(body.error).toMatch(/Starter plan allows 1 register\. Upgrade/);
    expect((await h.control.listDevices(tenantId)).length).toBe(1);
    const list = await (await h.call('owner-starter', 'GET', '/api/devices')).json();
    expect(list).toMatchObject({ limit: 1, planName: 'Starter' });
  });
});

describe('roles', () => {
  it('a cashier sells but cannot manage staff, registers, the menu or settings', async () => {
    const { deviceToken, cashierId } = await shopWithRegister();
    const token = await staffToken(deviceToken, cashierId, CASHIER_PIN);
    const asCashier = (m: string, u: string, b?: unknown) => h.withToken(token, m, u, b);
    expect((await asCashier('GET', '/api/members')).status).toBe(403);
    expect((await asCashier('PUT', `/api/members/${randomUUID()}`, { name: 'Ben', role: 'cashier', pin: '5927' })).status).toBe(403);
    expect((await asCashier('GET', '/api/devices')).status).toBe(403);
    expect((await asCashier('PUT', `/api/catalog/categories/${randomUUID()}`, { name: 'Secret' })).status).toBe(403);
    expect((await asCashier('PUT', '/api/settings/tax', { vatRegistered: false, vatRateBasisPoints: 0, pricesIncludeVat: true, seniorPwdDiscountBasisPoints: 0, seniorPwdVatExempt: false, confirmed: true })).status).toBe(403);
    // A void still needs a manager's PIN approval, not just a signed-in cashier.
    expect((await asCashier('POST', `/api/orders/${randomUUID()}/void`, { reason: 'test', approvalToken: 'nope' })).status).toBe(403);

    // Marking an item sold out is allowed for everyone.
    const manage = await (await asCashier('GET', '/api/catalog/manage')).json();
    const taro = manage.items.find((i: { name: string }) => i.name === 'Taro');
    expect((await asCashier('POST', `/api/catalog/items/${taro.id}/sold-out`, { soldOut: true })).status).toBe(200);
    const cat = await (await asCashier('GET', '/api/catalog')).json();
    expect(cat.items.find((i: { id: string }) => i.id === taro.id).sold_out).toBe(1);
  });

  it('a manager adds cashiers but not managers, and cannot touch the owner or tax', async () => {
    const { deviceToken } = await shopWithRegister();
    const managerId = randomUUID();
    expect((await h.call('owner-juan', 'PUT', `/api/members/${managerId}`, { name: 'Mara', role: 'manager', pin: '4826' })).status).toBe(201);
    const token = await staffToken(deviceToken, managerId, '4826');
    const asManager = (m: string, u: string, b?: unknown) => h.withToken(token, m, u, b);

    expect((await asManager('PUT', `/api/members/${randomUUID()}`, { name: 'Ben', role: 'cashier', pin: '5927' })).status).toBe(201);
    expect((await asManager('PUT', `/api/members/${randomUUID()}`, { name: 'Max', role: 'manager', pin: '5927' })).status).toBe(403);
    const ownerId = (await (await h.call('owner-juan', 'GET', '/api/me')).json()).member.id;
    expect((await asManager('PATCH', `/api/members/${ownerId}`, { name: 'Not Juan' })).status).toBe(403);
    expect((await asManager('PUT', `/api/members/${ownerId}/pin`, { pin: '9157' })).status).toBe(403);
    expect((await asManager('PATCH', `/api/members/${managerId}`, { active: false })).status).toBe(403); // manager can't change a manager (even self-off)
    expect((await asManager('PUT', '/api/settings/receipt', { header: 'x', footer: 'y', paperWidthMm: 80 })).status).toBe(403);
    expect((await asManager('GET', '/api/devices')).status).toBe(200);
  });

  it('names on the PIN screen are unique; PIN change needs the current PIN; resets by the owner do not', async () => {
    const { deviceToken, cashierId } = await shopWithRegister();
    const dup = await h.call('owner-juan', 'PUT', `/api/members/${randomUUID()}`, { name: 'ana', role: 'cashier', pin: '5927' });
    expect(dup.status).toBe(409);

    const token = await staffToken(deviceToken, cashierId, CASHIER_PIN);
    expect((await h.withToken(token, 'PUT', `/api/members/${cashierId}/pin`, { pin: '8203', currentPin: '1357' })).status).toBe(403);
    expect((await h.withToken(token, 'PUT', `/api/members/${cashierId}/pin`, { pin: '8203', currentPin: CASHIER_PIN })).status).toBe(200);
    expect((await pinLogin(deviceToken, cashierId, '8203')).status).toBe(200);

    expect((await h.call('owner-juan', 'PUT', `/api/members/${cashierId}/pin`, { pin: '6174' })).status).toBe(200);
    expect((await pinLogin(deviceToken, cashierId, '6174')).status).toBe(200);

    const db = await h.openTenant((await (await h.call('owner-juan', 'GET', '/api/me')).json()).tenantId);
    const log = await db.execute("SELECT action, detail_json FROM audit_log WHERE action IN ('pin_changed','pin_reset','member_added')");
    expect(log.rows.map((r) => r.action).sort()).toEqual(['member_added', 'pin_changed', 'pin_reset']);
    // The audit log never holds a PIN or its hash.
    for (const r of log.rows) expect(String(r.detail_json)).not.toMatch(/8203|6174|scrypt/);
    db.close();
  });
});

describe('catalog management', () => {
  const OWNER = 'owner-juan';
  const manage = async () => (await h.call(OWNER, 'GET', '/api/catalog/manage')).json();
  const sell = async () => (await h.call(OWNER, 'GET', '/api/catalog')).json();

  it('adds a category and an item with two sizes and an option group; it appears on the sell screen', async () => {
    await signup(OWNER);
    const catId = randomUUID();
    expect((await h.call(OWNER, 'PUT', `/api/catalog/categories/${catId}`, { name: 'Frappes' })).status).toBe(201);

    const groupId = randomUUID();
    const groupBody = {
      name: 'Whipped cream',
      selection: 'single',
      required: true,
      options: [
        { id: randomUUID(), name: 'With cream', priceCentavos: 0, isDefault: true },
        { id: randomUUID(), name: 'No cream', priceCentavos: 0 },
      ],
    };
    expect((await h.call(OWNER, 'PUT', `/api/catalog/modifier-groups/${groupId}`, groupBody)).status).toBe(201);

    const itemId = randomUUID();
    const m = randomUUID();
    const l = randomUUID();
    const itemBody = {
      categoryId: catId,
      name: 'Java Chip',
      variants: [
        { id: m, name: 'M', priceCentavos: 12550 },
        { id: l, name: 'L', priceCentavos: 14500 },
      ],
      modifierGroupIds: [groupId],
    };
    expect((await h.call(OWNER, 'PUT', `/api/catalog/items/${itemId}`, itemBody)).status).toBe(201);
    // Saving the same thing again changes nothing and makes no duplicates.
    expect((await h.call(OWNER, 'PUT', `/api/catalog/items/${itemId}`, itemBody)).status).toBe(200);

    const cat = await sell();
    expect(cat.categories.map((c: { name: string }) => c.name)).toContain('Frappes');
    expect(cat.items.filter((i: { name: string }) => i.name === 'Java Chip')).toHaveLength(1);
    expect(cat.variants.filter((v: { item_id: string }) => v.item_id === itemId).map((v: { price_centavos: number }) => v.price_centavos)).toEqual([12550, 14500]);
    expect(cat.itemModifierGroups).toContainEqual({ item_id: itemId, group_id: groupId, sort_order: 0 });
  });

  it('a price change shows on new orders only, and is logged with old and new price', async () => {
    await signup(OWNER);
    const deviceId = randomUUID(); // the owner selling from their own phone, not a register
    const m = await manage();
    const classic = m.items.find((i: { name: string }) => i.name === 'Classic Milk Tea');
    const variants = m.variants.filter((v: { item_id: string }) => v.item_id === classic.id);
    const links = m.itemModifierGroups.filter((x: { item_id: string }) => x.item_id === classic.id).map((x: { group_id: string }) => x.group_id);
    const mods = ['100%', 'Normal ice'].map((n) => m.modifiers.find((x: { name: string }) => x.name === n).id);
    const sale = (expected: number) => ({
      deviceId,
      orderType: 'take_out',
      lines: [{ itemId: classic.id, variantId: variants[0].id, quantity: 1, modifierIds: mods }],
      payments: [{ method: 'cash', tenderedCentavos: 20000 }],
      expectedTotalCentavos: expected,
    });
    const before = await (await h.call(OWNER, 'PUT', `/api/orders/${randomUUID()}`, sale(9000))).json();

    const body = {
      categoryId: classic.category_id,
      name: 'Classic Milk Tea',
      variants: variants.map((v: { id: string; name: string; price_centavos: number }) => ({ id: v.id, name: v.name, priceCentavos: v.name === 'M' ? 9500 : v.price_centavos })),
      modifierGroupIds: links,
    };
    expect((await h.call(OWNER, 'PUT', `/api/catalog/items/${classic.id}`, body)).status).toBe(200);

    // The old order is untouched; a device still showing ₱90 is told prices changed.
    const old = await (await h.call(OWNER, 'GET', `/api/orders/${before.id}`)).json();
    expect(old.totalCentavos).toBe(9000);
    expect((await h.call(OWNER, 'PUT', `/api/orders/${randomUUID()}`, sale(9000))).status).toBe(409);
    expect((await h.call(OWNER, 'PUT', `/api/orders/${randomUUID()}`, sale(9500))).status).toBe(201);

    const db = await h.openTenant((await (await h.call(OWNER, 'GET', '/api/me')).json()).tenantId);
    const log = await db.execute("SELECT detail_json FROM audit_log WHERE action = 'item_updated'");
    expect(JSON.parse(String(log.rows[0]!.detail_json)).priceChanges).toEqual([{ size: 'M', from: 9000, to: 9500 }]);
    db.close();
  });

  it('archiving: items leave the sell screen and cannot be sold; a category with items cannot be archived', async () => {
    await signup(OWNER);
    const m = await manage();
    const taro = m.items.find((i: { name: string }) => i.name === 'Taro');
    const taroVariants = m.variants.filter((v: { item_id: string }) => v.item_id === taro.id);
    const archive = await h.call(OWNER, 'PUT', `/api/catalog/items/${taro.id}`, {
      categoryId: taro.category_id,
      name: 'Taro',
      variants: taroVariants.map((v: { id: string; name: string; price_centavos: number }) => ({ id: v.id, name: v.name, priceCentavos: v.price_centavos })),
      active: false,
    });
    expect(archive.status).toBe(200);
    expect((await sell()).items.map((i: { name: string }) => i.name)).not.toContain('Taro');
    expect((await manage()).items.find((i: { id: string }) => i.id === taro.id).active).toBe(0);

    const stillHasItems = await h.call(OWNER, 'PUT', `/api/catalog/categories/${taro.category_id}`, { name: 'Milk Tea', active: false });
    expect(stillHasItems.status).toBe(409);
    expect((await stillHasItems.json()).error).toMatch(/Move or archive its 1 item first/);
  });

  it('archiving an option group takes it off every item; sizes must have distinct names', async () => {
    await signup(OWNER);
    const m = await manage();
    const addOns = m.modifierGroups.find((g: { name: string }) => g.name === 'Add-ons');
    const opts = m.modifiers.filter((x: { group_id: string }) => x.group_id === addOns.id);
    const res = await h.call(OWNER, 'PUT', `/api/catalog/modifier-groups/${addOns.id}`, {
      name: 'Add-ons',
      selection: 'multiple',
      required: false,
      options: opts.map((o: { id: string; name: string; price_centavos: number }) => ({ id: o.id, name: o.name, priceCentavos: o.price_centavos })),
      active: false,
    });
    expect(res.status).toBe(200);
    const cat = await sell();
    expect(cat.modifierGroups.map((g: { name: string }) => g.name)).not.toContain('Add-ons');
    expect(cat.itemModifierGroups.some((x: { group_id: string }) => x.group_id === addOns.id)).toBe(false);

    const bad = await h.call(OWNER, 'PUT', `/api/catalog/items/${randomUUID()}`, {
      categoryId: m.categories[0].id,
      name: 'Twin sizes',
      variants: [
        { id: randomUUID(), name: 'M', priceCentavos: 100 },
        { id: randomUUID(), name: 'm', priceCentavos: 200 },
      ],
    });
    expect(bad.status).toBe(400);
    const floaty = await h.call(OWNER, 'PUT', `/api/catalog/items/${randomUUID()}`, {
      categoryId: m.categories[0].id,
      name: 'Float price',
      variants: [{ id: randomUUID(), name: '', priceCentavos: 99.5 }],
    });
    expect(floaty.status).toBe(400);
  });
});

describe('settings', () => {
  it('only the owner changes tax and receipt settings; the business name updates everywhere', async () => {
    await signup('owner-juan');
    const tax = { vatRegistered: false, vatRateBasisPoints: 1200, pricesIncludeVat: true, seniorPwdDiscountBasisPoints: 2000, seniorPwdVatExempt: true, confirmed: true };
    const res = await h.call('owner-juan', 'PUT', '/api/settings/tax', tax);
    expect(res.status).toBe(200);
    expect((await res.json()).tax).toMatchObject({ vatRegistered: false, confirmed: true });

    const biz = await h.call('owner-juan', 'PUT', '/api/settings/business', { name: 'Kape ni Juan 2', address: 'Marawi City', tin: '' });
    expect(biz.status).toBe(200);
    expect((await (await h.call('owner-juan', 'GET', '/api/me')).json()).businessName).toBe('Kape ni Juan 2');
  });
});

describe('PIN rules and lockout timing', () => {
  it('weak PINs are named', () => {
    expect(weakPinReason('0000')).toMatch(/repeated/);
    expect(weakPinReason('2345')).toMatch(/straight run/);
    expect(weakPinReason('987654')).toMatch(/straight run/);
    expect(weakPinReason('2580')).toBeNull();
    expect(weakPinReason('12')).toMatch(/4 to 6/);
  });

  it('each lockout in a row doubles, up to an hour', () => {
    let t = 0;
    const lim = new PinAttemptLimiter(5, 5 * 60_000, () => t);
    const lockOnce = () => {
      for (let i = 0; i < 5; i++) lim.fail('k');
      return lim.lockedFor('k');
    };
    expect(lockOnce()).toBe(300);
    t += 300_000;
    expect(lockOnce()).toBe(600);
    t += 600_000;
    expect(lockOnce()).toBe(1200);
    t += 1_200_000;
    expect(lockOnce()).toBe(2400);
    t += 2_400_000;
    expect(lockOnce()).toBe(3600);
    lim.succeed('k');
    expect(lockOnce()).toBe(300);
  });
});
