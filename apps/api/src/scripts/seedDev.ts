// Create the "Sample Milk Tea" demo business for development and give its owner a PIN.
// Sign in at http://localhost:5173 with owner@example.test; the API console prints the code.
// Usage: npm run seed:dev            (safe to run again; keeps an existing PIN)
//        npm run seed:dev -- --reset-pin
import { randomInt } from 'node:crypto';
import { ControlRepo, now, openControlDb } from '../control/controlDb.js';
import { createProvider } from '../db/provider.js';
import { loadEnv } from '../env.js';
import { getProvisioningStatus, provisionTenant } from '../provisioning/provision.js';
import { setMemberPin, weakPinReason } from '../tenant/pins.js';

const env = loadEnv();
if (env.NODE_ENV === 'production') throw new Error('seed:dev is for development only');
if (!env.AUTH_JWT_SECRET) throw new Error('Set AUTH_JWT_SECRET in apps/api/.env first');

const EMAIL = 'owner@example.test';
// Same subject the development email sign-in gives this address.
const subject = `dev:${EMAIL}`;

const control = new ControlRepo(await openControlDb(env.DATA_DIR, { url: env.CONTROL_DB_URL, authToken: env.CONTROL_DB_AUTH_TOKEN }));
const provider = await createProvider(env);

const result = await provisionTenant(control, provider, {
  slug: 'sample-milk-tea',
  businessName: 'Sample Milk Tea',
  businessType: 'milk_tea',
  owner: { subject, email: EMAIL, displayName: 'Sample Owner' },
  sampleMenu: true,
});
const status = await getProvisioningStatus(control, result.tenantId);
console.log(result.alreadyActive ? 'Sample Milk Tea already exists.' : `Provisioned Sample Milk Tea in ${result.ms} ms.`);
for (const s of status?.steps ?? []) console.log(`  ${s.status.padEnd(7)} ${s.label}`);

const dbRow = await control.getTenantDatabase(result.tenantId);
const db = provider.open(dbRow!.location!);

// A business seeded by the Phase 2 script was linked to a different dev subject. Point the
// owner at the email sign-in so owner@example.test opens it.
const userId = await control.upsertUser(subject, EMAIL);
await control.db.execute({
  sql: "INSERT INTO tenant_members (tenant_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?) ON CONFLICT(tenant_id, user_id) DO NOTHING",
  args: [result.tenantId, userId, now()],
});
const owner = (await db.execute("SELECT id, pin_hash, control_user_id FROM members WHERE role = 'owner' LIMIT 1")).rows[0]!;
if (String(owner.control_user_id) !== userId) {
  await db.execute({ sql: 'UPDATE members SET control_user_id = ? WHERE id = ?', args: [userId, String(owner.id)] });
}

if (!owner.pin_hash || process.argv.includes('--reset-pin')) {
  let pin = '';
  do pin = String(randomInt(0, 10000)).padStart(4, '0');
  while (weakPinReason(pin));
  await setMemberPin(db, String(owner.id), pin);
  console.log(`\nOwner PIN (register login, discounts and voids; dev only): ${pin}`);
} else {
  console.log('\nOwner PIN unchanged. Run with --reset-pin to get a new one.');
}
db.close();

// A platform admin for the super-admin console (sign in as admin@example.test, open /platform).
const adminId = await control.upsertUser('dev:admin@example.test', 'admin@example.test');
await control.db.execute({ sql: "INSERT OR IGNORE INTO platform_admins (user_id, granted_by, granted_at) VALUES (?, 'seed:dev', ?)", args: [adminId, now()] });
console.log('\nPlatform admin: admin@example.test (open http://localhost:5173/platform after signing in).');

console.log(`\nTenant id: ${result.tenantId}`);
console.log(`Sign in at http://localhost:5173 with ${EMAIL}. The API console (npm run dev:api) prints the 6-digit code.`);
control.db.close();
