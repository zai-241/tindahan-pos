import { createClient, type Client } from '@libsql/client';
import { assertTenantId, type TenantDbProvider } from './provider.js';

export interface TursoConfig {
  /** Platform API token (creates and deletes databases). Never sent to devices. */
  apiToken: string;
  /** Organization slug. */
  org: string;
  /** Existing Turso group every tenant database is created in. */
  group: string;
  /** Group auth token: one token that opens every database in the group. */
  dbAuthToken: string;
  apiBase?: string;
  fetch?: typeof fetch;
}

/**
 * Production tenant databases on Turso (libSQL). One database per tenant, named
 * `t-<tenant uuid>`, created through the Platform API. The control database stores only the
 * database hostname; both tokens stay in environment variables.
 *
 * API reference: docs.turso.tech/api-reference (databases: create, retrieve, delete).
 */
export class TursoProvider implements TenantDbProvider {
  readonly kind = 'turso';
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly cfg: TursoConfig) {
    if (!/^[a-z0-9-]+$/.test(cfg.org)) throw new Error('TURSO_ORG must be the organization slug');
    if (!/^[a-z0-9-]+$/.test(cfg.group)) throw new Error('TURSO_GROUP must be a group name');
    this.base = (cfg.apiBase ?? 'https://api.turso.tech').replace(/\/$/, '');
    this.fetchImpl = cfg.fetch ?? fetch;
  }

  static databaseName(tenantId: string): string {
    assertTenantId(tenantId);
    return `t-${tenantId}`; // 38 chars: lowercase letters, digits and dashes, under Turso's 64 limit
  }

  /**
   * A location is the database hostname, e.g. `t-<uuid>-<org>.turso.io` (newer hosts add a
   * region label before `turso.io`). Anything else is rejected, so a tampered control-DB row
   * can never point a tenant at some other server.
   */
  private hostFor(location: string): string {
    const re = /^t-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([a-z0-9-]+)((?:\.[a-z0-9-]+)*)\.turso\.io$/;
    const m = re.exec(location);
    if (!m || !location.includes(`-${this.cfg.org}.`)) throw new Error(`Invalid Turso tenant location: ${location}`);
    return location;
  }

  private nameFromLocation(location: string): string {
    const host = this.hostFor(location);
    return host.slice(0, 38);
  }

  private async api(method: string, path: string, body?: unknown): Promise<Response> {
    return this.fetchImpl(`${this.base}/v1/organizations/${this.cfg.org}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.cfg.apiToken}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private async hostname(res: Response, action: string): Promise<string> {
    const json = (await res.json()) as { database?: { Hostname?: string } };
    const host = json.database?.Hostname;
    if (!host) throw new Error(`Turso ${action} returned no hostname`);
    return this.hostFor(host);
  }

  async create(tenantId: string): Promise<{ location: string }> {
    const name = TursoProvider.databaseName(tenantId);
    const res = await this.api('POST', '/databases', { name, group: this.cfg.group });
    if (res.ok) return { location: await this.hostname(res, 'create') };
    // 409 = it already exists (a retried provisioning step): look it up instead.
    if (res.status === 409) {
      const got = await this.api('GET', `/databases/${name}`);
      if (got.ok) return { location: await this.hostname(got, 'lookup') };
      throw new Error(`Turso lookup after 409 failed: ${got.status}`);
    }
    throw new Error(`Turso create failed: ${res.status} ${await safeText(res)}`);
  }

  open(location: string): Client {
    return createClient({ url: `libsql://${this.hostFor(location)}`, authToken: this.cfg.dbAuthToken });
  }

  async exists(location: string): Promise<boolean> {
    const res = await this.api('GET', `/databases/${this.nameFromLocation(location)}`);
    if (res.ok) return true;
    if (res.status === 404) return false;
    throw new Error(`Turso lookup failed: ${res.status}`);
  }

  /** Permanent. Only the cancellation flow (Phase 4+, after the owner's export window) may call it. */
  async remove(location: string): Promise<void> {
    const res = await this.api('DELETE', `/databases/${this.nameFromLocation(location)}`);
    if (!res.ok && res.status !== 404) throw new Error(`Turso delete failed: ${res.status}`);
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 200);
  } catch {
    return '';
  }
}
