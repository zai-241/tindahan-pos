import { randomUUID } from 'node:crypto';
import { applyMigrations, latestVersion, type Migration } from '../db/migrate.js';
import { now, type ControlRepo } from '../control/controlDb.js';
import type { TenantDbProvider } from '../db/provider.js';
import { tenantMigrations } from './migrations/index.js';

export interface TenantMigrationResult {
  tenantId: string;
  slug: string;
  ok: boolean;
  from: number;
  to: number;
  error?: string;
  ms: number;
}

export interface MigrationReport {
  runId: string;
  targetVersion: number;
  ok: TenantMigrationResult[];
  failed: TenantMigrationResult[];
}

/**
 * Bring every live tenant database up to the latest schema.
 * - One tenant failing never stops the others; failures are listed in the report.
 * - Each tenant's version is recorded in the control DB as soon as it succeeds.
 * - Safe to re-run: already-applied versions are skipped.
 */
export async function migrateAllTenants(
  control: ControlRepo,
  provider: TenantDbProvider,
  opts: { migrations?: Migration[]; concurrency?: number; actor?: string } = {},
): Promise<MigrationReport> {
  const migrations = opts.migrations ?? tenantMigrations;
  const targetVersion = latestVersion(migrations);
  const runId = randomUUID();
  await control.db.execute({
    sql: 'INSERT INTO migration_runs (id, target_version, started_at) VALUES (?, ?, ?)',
    args: [runId, targetVersion, now()],
  });

  const tenants = (await control.listTenants()).filter(
    (t) => t.state !== 'deleted' && t.status !== 'deleted' && t.location,
  );

  const results: TenantMigrationResult[] = [];
  const queue = [...tenants];
  const workers = Array.from({ length: Math.max(1, opts.concurrency ?? 8) }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const started = Date.now();
      const db = provider.open(t.location!);
      try {
        const { from, to } = await applyMigrations(db, migrations);
        await control.setSchemaVersion(t.id, to);
        results.push({ tenantId: t.id, slug: t.slug, ok: true, from, to, ms: Date.now() - started });
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        // Record how far it got; the failed migration's transaction rolled back.
        let reached = t.schema_version;
        try {
          const rs = await db.execute('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations');
          reached = Number(rs.rows[0]?.v ?? reached);
          await control.setSchemaVersion(t.id, reached);
        } catch {
          /* leave the recorded version as it was */
        }
        await control.recordDatabaseError(t.id, `migration to v${targetVersion} failed: ${error}`);
        results.push({ tenantId: t.id, slug: t.slug, ok: false, from: t.schema_version, to: reached, error, ms: Date.now() - started });
      } finally {
        db.close();
      }
    }
  });
  await Promise.all(workers);

  const ok = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  await control.db.execute({
    sql: 'UPDATE migration_runs SET finished_at = ?, ok_count = ?, failed_count = ?, report_json = ? WHERE id = ?',
    args: [now(), ok.length, failed.length, JSON.stringify({ ok, failed }), runId],
  });
  await control.audit(opts.actor ?? 'system', 'tenant_migration_run', null, {
    runId,
    targetVersion,
    ok: ok.length,
    failed: failed.map((f) => ({ tenantId: f.tenantId, error: f.error })),
  });
  return { runId, targetVersion, ok, failed };
}
