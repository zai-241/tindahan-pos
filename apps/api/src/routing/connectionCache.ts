import type { Client } from '@libsql/client';
import type { TenantDbProvider } from '../db/provider.js';

/**
 * Keeps recently used tenant connections open. Least-recently-used entries are closed when
 * the cache is full. Keys are tenant ids; locations always come from the control DB.
 */
export class TenantConnectionCache {
  private readonly entries = new Map<string, { location: string; client: Client }>();

  constructor(
    private readonly provider: TenantDbProvider,
    private readonly maxSize: number,
  ) {}

  get(tenantId: string, location: string): Client {
    const hit = this.entries.get(tenantId);
    if (hit && hit.location === location) {
      // Refresh recency: Map keeps insertion order.
      this.entries.delete(tenantId);
      this.entries.set(tenantId, hit);
      return hit.client;
    }
    if (hit) this.evict(tenantId);
    const client = this.provider.open(location);
    this.entries.set(tenantId, { location, client });
    while (this.entries.size > this.maxSize) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.evict(oldest);
    }
    return client;
  }

  evict(tenantId: string): void {
    const entry = this.entries.get(tenantId);
    if (!entry) return;
    this.entries.delete(tenantId);
    entry.client.close();
  }

  closeAll(): void {
    for (const id of [...this.entries.keys()]) this.evict(id);
  }

  get size(): number {
    return this.entries.size;
  }
}
