import type { Client } from '@libsql/client';

export interface Migration {
  /** Strictly increasing, starting at 1. Never renumber or edit a shipped migration. */
  version: number;
  name: string;
  /** Statements run together in one transaction. */
  up: string[];
}

export function latestVersion(migrations: Migration[]): number {
  return migrations.reduce((max, m) => Math.max(max, m.version), 0);
}

export function validateMigrations(migrations: Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`Migration list must be 1..N in order; found version ${m.version} at position ${i + 1}`);
    }
  });
}

export async function currentVersion(db: Client): Promise<number> {
  await db.execute(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version INTEGER PRIMARY KEY,
       name TEXT NOT NULL,
       applied_at TEXT NOT NULL
     )`,
  );
  const rs = await db.execute('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations');
  return Number(rs.rows[0]?.v ?? 0);
}

/**
 * Apply every migration newer than the database's version. Each migration and its
 * schema_migrations row commit together, so a crash never leaves a half-applied version
 * and re-running is always safe.
 */
export async function applyMigrations(
  db: Client,
  migrations: Migration[],
): Promise<{ from: number; to: number }> {
  validateMigrations(migrations);
  const from = await currentVersion(db);
  let to = from;
  for (const m of migrations) {
    if (m.version <= to) continue;
    await db.batch(
      [
        ...m.up,
        {
          sql: 'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
          args: [m.version, m.name, new Date().toISOString()],
        },
      ],
      'write',
    );
    to = m.version;
  }
  return { from, to };
}
