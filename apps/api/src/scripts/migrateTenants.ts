// Apply the latest tenant schema to every tenant database.
// Usage: npm run migrate:tenants
import { ControlRepo, openControlDb } from '../control/controlDb.js';
import { createProvider } from '../db/provider.js';
import { loadEnv } from '../env.js';
import { migrateAllTenants } from '../tenant/migrateAll.js';

const env = loadEnv();
const control = new ControlRepo(await openControlDb(env.DATA_DIR, { url: env.CONTROL_DB_URL, authToken: env.CONTROL_DB_AUTH_TOKEN }));
const report = await migrateAllTenants(control, await createProvider(env), { actor: 'cli' });

console.log(`Target schema v${report.targetVersion}: ${report.ok.length} ok, ${report.failed.length} failed`);
for (const r of report.ok) console.log(`  ok    ${r.slug.padEnd(24)} v${r.from} -> v${r.to} (${r.ms} ms)`);
for (const r of report.failed) console.log(`  FAIL  ${r.slug.padEnd(24)} stuck at v${r.to}: ${r.error}`);
control.db.close();
process.exit(report.failed.length ? 1 : 0);
