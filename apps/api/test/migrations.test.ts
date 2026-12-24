import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Migration } from '../src/db/migrate.js';
import { migrateAllTenants } from '../src/tenant/migrateAll.js';
import { LATEST_TENANT_SCHEMA, tenantMigrations } from '../src/tenant/migrations/index.js';
import { makeHarness } from './helpers.js';

let h: Awaited<ReturnType<typeof makeHarness>>;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(() => h.cleanup());

// A pretend next release: a new table plus a new column on an existing one.
const CUR = LATEST_TENANT_SCHEMA;
const NEXT = CUR + 1;
const v2: Migration = {
  version: NEXT,
  name: 'add_loyalty_cards',
  up: [
    'CREATE TABLE loyalty_cards (id TEXT PRIMARY KEY, phone TEXT NOT NULL, stamps INTEGER NOT NULL DEFAULT 0)',
    'ALTER TABLE orders ADD COLUMN loyalty_card_id TEXT',
  ],
};
const withV2 = [...tenantMigrations, v2];

describe('Acceptance 3: migration runner', () => {
  it('migrates every tenant, reports the broken one, and the rest still succeed', async () => {
    const ids: string[] = [];
    for (const slug of ['alpha', 'bravo', 'charlie', 'delta']) ids.push(await h.provision(slug, `owner-${slug}`));

    // Break "charlie": a table with the name v2 wants already exists.
    const broken = await h.openTenant(ids[2]!);
    await broken.execute('CREATE TABLE loyalty_cards (oops TEXT)');
    broken.close();

    const report = await migrateAllTenants(h.control, h.provider, { migrations: withV2 });
    expect(report.targetVersion).toBe(NEXT);
    expect(report.ok.map((r) => r.slug).sort()).toEqual(['alpha', 'bravo', 'delta']);
    expect(report.failed.map((r) => r.slug)).toEqual(['charlie']);
    expect(report.failed[0]!.error).toMatch(/already exists/);

    for (const id of [ids[0], ids[1], ids[3]]) {
      expect((await h.control.getTenantDatabase(id!))!.schema_version).toBe(NEXT);
    }
    const charlie = await h.control.getTenantDatabase(ids[2]!);
    expect(charlie!.schema_version).toBe(CUR);
    expect(charlie!.last_error).toMatch(new RegExp(`v${NEXT}`));

    // The failed migration rolled back as a whole: no half-added column.
    const db = await h.openTenant(ids[2]!);
    const cols = await db.execute("SELECT name FROM pragma_table_info('orders')");
    expect(cols.rows.map((r) => r.name)).not.toContain('loyalty_card_id');
    db.close();

    const run = await h.control.db.execute({
      sql: 'SELECT ok_count, failed_count FROM migration_runs WHERE id = ?',
      args: [report.runId],
    });
    expect(run.rows[0]).toMatchObject({ ok_count: 3, failed_count: 1 });
  });

  it('is safe to re-run, and a repaired tenant catches up on the next run', async () => {
    const id = await h.provision('echo', 'owner-e');
    const db = await h.openTenant(id);
    await db.execute('CREATE TABLE loyalty_cards (oops TEXT)');

    expect((await migrateAllTenants(h.control, h.provider, { migrations: withV2 })).failed).toHaveLength(1);

    await db.execute('DROP TABLE loyalty_cards'); // the repair
    db.close();
    const second = await migrateAllTenants(h.control, h.provider, { migrations: withV2 });
    expect(second.failed).toHaveLength(0);
    expect(second.ok[0]).toMatchObject({ from: CUR, to: NEXT });

    const third = await migrateAllTenants(h.control, h.provider, { migrations: withV2 });
    expect(third.ok[0]).toMatchObject({ from: NEXT, to: NEXT });
  });

  it('the admin endpoint runs the migration and returns the report', async () => {
    await h.provision('golf', 'owner-g');
    const res = await h.admin('POST', '/admin/migrations/run');
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toHaveLength(1);
  });
});
