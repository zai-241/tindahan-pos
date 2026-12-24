import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getProvisioningStatus, provisionTenant } from '../src/provisioning/provision.js';
import { LATEST_TENANT_SCHEMA } from '../src/tenant/migrations/index.js';
import { makeHarness, signupBody } from './helpers.js';

let h: Awaited<ReturnType<typeof makeHarness>>;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(() => h.cleanup());

describe('Acceptance 1: one database per subscription', () => {
  it('two signups create two separate databases, both listed in the control DB', async () => {
    const idA = await h.provision('shop-a', 'owner-a');
    const idB = await h.provision('shop-b', 'owner-b');

    const list = await (await h.admin('GET', '/admin/tenants')).json();
    expect(list.tenants).toHaveLength(2);
    expect(new Set(list.tenants.map((t: { location: string }) => t.location)).size).toBe(2);
    for (const t of list.tenants) {
      expect(t.status).toBe('active');
      expect(t.state).toBe('ready');
      expect(t.schema_version).toBe(LATEST_TENANT_SCHEMA);
    }
    expect(fs.existsSync(path.join(h.dataDir, 'tenants', `${idA}.db`))).toBe(true);
    expect(fs.existsSync(path.join(h.dataDir, 'tenants', `${idB}.db`))).toBe(true);

    // The control DB has no tables for a tenant's business data.
    const tables = await h.control.db.execute("SELECT name FROM sqlite_master WHERE type = 'table'");
    const names = tables.rows.map((r) => String(r.name));
    for (const forbidden of ['orders', 'items', 'categories', 'payments', 'customers']) {
      expect(names).not.toContain(forbidden);
    }
  });

  it('finishes well under 30 seconds with every step reported done', async () => {
    const res = await provisionTenant(h.control, h.provider, signupBody('speedy', 'owner-s'));
    expect(res.ms).toBeLessThan(30_000);
    const status = await getProvisioningStatus(h.control, res.tenantId);
    expect(status?.percent).toBe(100);
    expect(status?.steps.every((s) => s.status === 'done')).toBe(true);
  });

  it('is safe to retry: the same slug returns the same tenant and no second database', async () => {
    const first = await h.admin('POST', '/admin/tenants', signupBody('retry-shop', 'owner-r'));
    const again = await h.admin('POST', '/admin/tenants', signupBody('retry-shop', 'owner-r'));
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect((await again.json()).tenantId).toBe((await first.json()).tenantId);
    const files = fs.readdirSync(path.join(h.dataDir, 'tenants')).filter((f) => f.endsWith('.db'));
    expect(files).toHaveLength(1);
  });

  it('two concurrent signups for one slug share a single run', async () => {
    const body = signupBody('double-click', 'owner-d');
    const [x, y] = await Promise.all([
      provisionTenant(h.control, h.provider, body),
      provisionTenant(h.control, h.provider, body),
    ]);
    expect(x.tenantId).toBe(y.tenantId);
  });

  it('resumes after a failure mid-way instead of starting over', async () => {
    const realCreate = h.provider.create.bind(h.provider);
    let calls = 0;
    h.provider.create = async (id: string) => {
      calls++;
      if (calls === 1) throw new Error('simulated network blip');
      return realCreate(id);
    };
    await expect(provisionTenant(h.control, h.provider, signupBody('flaky', 'owner-f'))).rejects.toThrow(
      /create_database/,
    );
    const tenant = await h.control.getTenantBySlug('flaky');
    expect(tenant?.status).toBe('provisioning');
    const mid = await getProvisioningStatus(h.control, tenant!.id);
    expect(mid?.steps.find((s) => s.id === 'create_database')?.status).toBe('failed');

    const retry = await provisionTenant(h.control, h.provider, signupBody('flaky', 'owner-f'));
    expect(retry.tenantId).toBe(tenant!.id);
    expect((await h.control.getTenant(tenant!.id))?.status).toBe('active');
  });

  it('seeds the sample menu with prices in centavos', async () => {
    await h.provision('sample-milk-tea', 'owner-m', { sampleMenu: true });
    const res = await h.asUser('owner-m', '/api/catalog');
    expect(res.status).toBe(200);
    const cat = await res.json();
    const classic = cat.items.find((i: { name: string }) => i.name === 'Classic Milk Tea');
    const prices = cat.variants
      .filter((v: { item_id: string }) => v.item_id === classic.id)
      .map((v: { name: string; price_centavos: number }) => [v.name, v.price_centavos]);
    expect(prices).toEqual([
      ['M', 9000],
      ['L', 11000],
    ]);
    expect(cat.modifiers.find((m: { name: string }) => m.name === 'Pearls').price_centavos).toBe(1500);
  });

  it('seeds tax defaults flagged as unconfirmed, with VAT off', async () => {
    const id = await h.provision('tax-check', 'owner-t');
    const db = await h.openTenant(id);
    const rs = await db.execute("SELECT value_json FROM settings WHERE key = 'tax'");
    const tax = JSON.parse(String(rs.rows[0]!.value_json));
    expect(tax).toMatchObject({ vat_registered: false, confirmed: false });
    db.close();
  });
});

describe('Acceptance 2: tenants cannot reach each other', () => {
  it("A's token asking for B is denied and B's database is never opened", async () => {
    const idA = await h.provision('shop-a', 'owner-a');
    const idB = await h.provision('shop-b', 'owner-b');
    h.provider.opened = [];

    const denied = await h.asUser('owner-a', '/api/orders', { headers: { 'x-tenant-id': idB } });
    expect(denied.status).toBe(403);
    expect(h.provider.opened.some((loc) => loc.includes(idB))).toBe(false);

    const own = await h.asUser('owner-a', '/api/orders');
    expect(own.status).toBe(200);
    expect(h.provider.opened.length).toBeGreaterThan(0);
    expect(h.provider.opened.every((loc) => loc.includes(idA))).toBe(true);
  });

  it('rejects missing, forged and unknown-user tokens', async () => {
    await h.provision('shop-a', 'owner-a');
    expect((await h.app.request('/api/orders')).status).toBe(401);
    expect((await h.app.request('/api/orders', { headers: { authorization: 'Bearer not.a.jwt' } })).status).toBe(401);
    expect((await h.asUser('stranger', '/api/orders')).status).toBe(403);
  });

  it('admin routes need the admin key', async () => {
    expect((await h.app.request('/admin/tenants')).status).toBe(401);
    expect((await h.app.request('/admin/tenants', { headers: { 'x-admin-key': 'wrong' } })).status).toBe(401);
  });

  it('a read-only (lapsed) tenant can still read but cannot write', async () => {
    // No subscription (comped), so only the status set here decides; billing lapses are in phase4.test.ts.
    const id = await h.provision('lapsed', 'owner-l', { planId: null });
    await h.control.db.execute({ sql: "UPDATE tenants SET status = 'read_only' WHERE id = ?", args: [id] });
    expect((await h.asUser('owner-l', '/api/orders')).status).toBe(200);
    expect((await h.asUser('owner-l', '/api/orders', { method: 'POST' })).status).toBe(403);
  });

  it('reuses one cached connection per tenant', async () => {
    await h.provision('cache-me', 'owner-c');
    h.provider.opened = [];
    for (let i = 0; i < 5; i++) await h.asUser('owner-c', '/api/me');
    expect(h.provider.opened).toHaveLength(1);
  });
});
