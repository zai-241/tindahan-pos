// Browser tests only: wipe DATA_DIR (must be a folder named data-e2e), provision a fresh
// "Sample Milk Tea" and set a known test PIN. The Playwright config runs this before the API.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ControlRepo, openControlDb } from '../control/controlDb.js';
import { LocalFileProvider } from '../db/provider.js';
import { loadEnv } from '../env.js';
import { provisionTenant } from '../provisioning/provision.js';
import { setMemberPin } from '../tenant/pins.js';

const env = loadEnv();
const dir = path.resolve(env.DATA_DIR);
if (path.basename(dir) !== 'data-e2e' || env.NODE_ENV === 'production') {
  throw new Error(`seedE2e only wipes a folder named data-e2e, got ${dir}`);
}
fs.rmSync(dir, { recursive: true, force: true });

const control = new ControlRepo(await openControlDb(dir));
const provider = new LocalFileProvider(dir);
const { tenantId } = await provisionTenant(control, provider, {
  slug: 'sample-milk-tea',
  businessName: 'Sample Milk Tea',
  businessType: 'milk_tea',
  owner: { subject: 'e2e-owner', email: 'e2e@example.test', displayName: 'E2E Manager' },
  sampleMenu: true,
});
const db = provider.open((await control.getTenantDatabase(tenantId))!.location!);
const owner = (await db.execute("SELECT id FROM members WHERE role = 'owner'")).rows[0]!;
await setMemberPin(db, String(owner.id), process.env.E2E_MANAGER_PIN ?? '2580');
db.close();

// A Starter business whose one register is already in use (acceptance #9).
const starter = await provisionTenant(control, provider, {
  slug: 'starter-cafe',
  businessName: 'Starter Cafe',
  businessType: 'cafe',
  owner: { subject: 'e2e-starter', email: 'starter@example.test', displayName: 'Starter Owner' },
  planId: 'starter',
});
await control.registerDevice({ id: randomUUID(), tenantId: starter.tenantId, name: 'Front counter', registeredBy: null, limit: null });

// Businesses whose trial ended 3 weeks ago: past the 7-day grace, so read-only (acceptance #10).
// "e2e-lapsed" stays lapsed for screenshots; each browser project pays for its own copy, so a
// payment in one test never reopens the shop another test expects to be read-only.
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const lapsedIds: string[] = [];
for (const [slug, subject] of [
  ['lapsed-tea', 'e2e-lapsed'],
  ['lapsed-pay-phone', 'e2e-lapsed-pay-phone'],
  ['lapsed-pay-tablet', 'e2e-lapsed-pay-tablet'],
] as const) {
  const lapsed = await provisionTenant(control, provider, {
    slug,
    businessName: 'Lapsed Tea',
    businessType: 'milk_tea',
    owner: { subject, email: `${slug}@example.test`, displayName: 'Lapsed Owner' },
    planId: 'starter',
    sampleMenu: true,
  });
  await control.db.execute({
    sql: 'UPDATE subscriptions SET trial_started_at = ?, trial_ends_at = ? WHERE tenant_id = ?',
    args: [daysAgo(35), daysAgo(21), lapsed.tenantId],
  });
  const lapsedDb = provider.open((await control.getTenantDatabase(lapsed.tenantId))!.location!);
  await setMemberPin(lapsedDb, String((await lapsedDb.execute("SELECT id FROM members WHERE role = 'owner'")).rows[0]!.id), '2580');
  lapsedDb.close();
  lapsedIds.push(lapsed.tenantId);
}

// Shops of their own for the stock test, so other tests' sales don't move the counts, and shops
// canceled long ago for the "delete this shop's data" test. One of each per browser project.
for (const project of ['phone', 'tablet']) {
  await provisionTenant(control, provider, {
    slug: `stock-${project}`,
    businessName: 'Stock Tea',
    businessType: 'milk_tea',
    owner: { subject: `e2e-stock-${project}`, email: `stock-${project}@example.test`, displayName: 'Stock Owner' },
    sampleMenu: true,
  });
  const gone = await provisionTenant(control, provider, {
    slug: `closed-${project}`,
    businessName: `Closed ${project}`,
    businessType: 'cafe',
    owner: { subject: `e2e-closed-${project}`, email: `closed-${project}@example.test`, displayName: 'Closed Owner' },
  });
  await control.db.execute({
    sql: "UPDATE subscriptions SET status = 'active', trial_ends_at = NULL, cancel_at_period_end = 1, current_period_end = ? WHERE tenant_id = ?",
    args: [daysAgo(100), gone.tenantId],
  });
  await control.db.execute({
    sql: "UPDATE tenants SET status = 'canceled', canceled_at = ?, read_only_until = ? WHERE id = ?",
    args: [daysAgo(100), daysAgo(10), gone.tenantId],
  });
}

// A platform admin for the super-admin console.
const adminId = await control.upsertUser('e2e-admin', 'admin@example.test');
await control.db.execute({ sql: "INSERT OR IGNORE INTO platform_admins (user_id, granted_by, granted_at) VALUES (?, 'seed', datetime('now'))", args: [adminId] });

// An admin who also owns a shop: the only kind of person who sees the Admin link.
const both = await provisionTenant(control, provider, {
  slug: 'admin-shop',
  businessName: 'Admin Shop',
  businessType: 'cafe',
  owner: { subject: 'e2e-admin-owner', email: 'admin-owner@example.test', displayName: 'Admin Owner' },
  sampleMenu: true,
});
const bothId = await control.upsertUser('e2e-admin-owner', 'admin-owner@example.test');
await control.db.execute({ sql: "INSERT OR IGNORE INTO platform_admins (user_id, granted_by, granted_at) VALUES (?, 'seed', datetime('now'))", args: [bothId] });
// One failed renewal, for the console's Payments tab.
await control.db.execute({
  sql: `INSERT INTO billing_payments (id, tenant_id, subscription_id, plan_id, billing_interval, amount_centavos, kind, status, provider, provider_ref, method, note, created_by, created_at)
        SELECT ?, tenant_id, id, 'growth', 'monthly', 99900, 'renewal', 'failed', 'fake', 'in_seed_failed', 'paymaya', 'Maya could not collect this payment', 'provider', ? FROM subscriptions WHERE tenant_id = ?`,
  args: [randomUUID(), daysAgo(1), both.tenantId],
});

control.db.close();
console.log(`e2e tenants ready: ${tenantId}, ${starter.tenantId}, ${lapsedIds.join(', ')}`);
