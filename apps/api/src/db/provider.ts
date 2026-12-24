import fs from 'node:fs/promises';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';

/**
 * Creates, opens and removes tenant databases. One implementation per hosting choice.
 *
 * `location` is what the control database stores. It is never a credential: hosted
 * providers keep their auth tokens in environment variables, not in the control DB.
 */
export interface TenantDbProvider {
  readonly kind: string;
  /** Create the database for this tenant. Must be safe to call again for the same tenant. */
  create(tenantId: string): Promise<{ location: string }>;
  open(location: string): Client;
  exists(location: string): Promise<boolean>;
  remove(location: string): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function assertTenantId(tenantId: string): void {
  if (!UUID_RE.test(tenantId)) throw new Error(`Invalid tenant id: ${tenantId}`);
}

/** Local development: one SQLite file per tenant under DATA_DIR/tenants. */
export class LocalFileProvider implements TenantDbProvider {
  readonly kind = 'local';
  private readonly tenantsDir: string;

  constructor(dataDir: string) {
    this.tenantsDir = path.resolve(dataDir, 'tenants');
  }

  private fileFor(location: string): string {
    // location looks like "tenants/<uuid>.db"; rebuild the path from the id so a
    // tampered location can never point outside the tenants folder.
    const m = /^tenants\/([0-9a-f-]{36})\.db$/.exec(location);
    if (!m?.[1]) throw new Error(`Invalid local tenant location: ${location}`);
    assertTenantId(m[1]);
    return path.join(this.tenantsDir, `${m[1]}.db`);
  }

  async create(tenantId: string): Promise<{ location: string }> {
    assertTenantId(tenantId);
    await fs.mkdir(this.tenantsDir, { recursive: true });
    const location = `tenants/${tenantId}.db`;
    // Opening a libSQL file creates it if missing; running a statement forces it to disk.
    const client = this.open(location);
    try {
      await client.execute('PRAGMA user_version');
    } finally {
      client.close();
    }
    return { location };
  }

  open(location: string): Client {
    const file = this.fileFor(location);
    return createClient({ url: `file:${file.replace(/\\/g, '/')}` });
  }

  async exists(location: string): Promise<boolean> {
    try {
      await fs.access(this.fileFor(location));
      return true;
    } catch {
      return false;
    }
  }

  async remove(location: string): Promise<void> {
    const file = this.fileFor(location);
    // Windows keeps the file locked for a moment after close(); retry briefly.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rm(file, { force: true });
        await fs.rm(`${file}-wal`, { force: true });
        await fs.rm(`${file}-shm`, { force: true });
        return;
      } catch (err) {
        if (attempt >= 20) throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
}

/** Pick the tenant database host from the environment. */
export async function createProvider(env: {
  TENANT_DB_PROVIDER: 'local' | 'turso';
  DATA_DIR: string;
  TURSO_API_TOKEN?: string;
  TURSO_ORG?: string;
  TURSO_GROUP?: string;
  TURSO_DB_AUTH_TOKEN?: string;
}): Promise<TenantDbProvider> {
  if (env.TENANT_DB_PROVIDER === 'turso') {
    const { TursoProvider } = await import('./tursoProvider.js');
    return new TursoProvider({
      apiToken: env.TURSO_API_TOKEN!,
      org: env.TURSO_ORG!,
      group: env.TURSO_GROUP!,
      dbAuthToken: env.TURSO_DB_AUTH_TOKEN!,
    });
  }
  return new LocalFileProvider(env.DATA_DIR);
}
