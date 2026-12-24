import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient, type Client } from '@libsql/client';
import { applyMigrations } from '../db/migrate.js';
import { controlMigrations } from './migrations.js';

export type TenantStatus = 'provisioning' | 'active' | 'read_only' | 'canceled' | 'deleted';
export type MemberRole = 'owner' | 'manager' | 'cashier';
export type BusinessType = 'milk_tea' | 'cafe' | 'restaurant' | 'retail';

export interface TenantRow {
  id: string;
  slug: string;
  business_name: string;
  business_type: BusinessType;
  status: TenantStatus;
  support_access_allowed: number;
}

export interface TenantDatabaseRow {
  tenant_id: string;
  provider: string;
  location: string | null;
  schema_version: number;
  state: 'pending' | 'ready' | 'failed' | 'deleted';
  last_error: string | null;
}

export const now = () => new Date().toISOString();

/** Opens the control DB: a libSQL URL when given (Turso in production), else DATA_DIR/control.db. */
export async function openControlDb(dataDir: string, remote?: { url?: string; authToken?: string }): Promise<Client> {
  let db: Client;
  if (remote?.url) {
    db = createClient({ url: remote.url, authToken: remote.authToken });
  } else {
    fs.mkdirSync(path.resolve(dataDir), { recursive: true });
    const file = path.resolve(dataDir, 'control.db').replace(/\\/g, '/');
    db = createClient({ url: `file:${file}` });
  }
  await db.execute('PRAGMA foreign_keys = ON');
  await applyMigrations(db, controlMigrations);
  return db;
}

/** Thin, typed access to the control database. */
export class ControlRepo {
  constructor(readonly db: Client) {}

  async getTenant(id: string): Promise<TenantRow | null> {
    const rs = await this.db.execute({ sql: 'SELECT * FROM tenants WHERE id = ?', args: [id] });
    return (rs.rows[0] as unknown as TenantRow) ?? null;
  }

  async getTenantBySlug(slug: string): Promise<TenantRow | null> {
    const rs = await this.db.execute({ sql: 'SELECT * FROM tenants WHERE slug = ?', args: [slug] });
    return (rs.rows[0] as unknown as TenantRow) ?? null;
  }

  async listTenants(): Promise<(TenantRow & Omit<TenantDatabaseRow, 'tenant_id'>)[]> {
    const rs = await this.db.execute(
      `SELECT t.*, d.provider, d.location, d.schema_version, d.state, d.last_error
         FROM tenants t JOIN tenant_databases d ON d.tenant_id = t.id
        ORDER BY t.created_at`,
    );
    return rs.rows as unknown as (TenantRow & Omit<TenantDatabaseRow, 'tenant_id'>)[];
  }

  async getTenantDatabase(tenantId: string): Promise<TenantDatabaseRow | null> {
    const rs = await this.db.execute({
      sql: 'SELECT * FROM tenant_databases WHERE tenant_id = ?',
      args: [tenantId],
    });
    return (rs.rows[0] as unknown as TenantDatabaseRow) ?? null;
  }

  async findUserBySubject(subject: string): Promise<{ id: string } | null> {
    const rs = await this.db.execute({ sql: 'SELECT id FROM users WHERE auth_subject = ?', args: [subject] });
    return (rs.rows[0] as unknown as { id: string }) ?? null;
  }

  /** Create the user row if missing and return its id. */
  async upsertUser(subject: string, email: string | null): Promise<string> {
    await this.db.execute({
      sql: `INSERT INTO users (id, auth_subject, email, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(auth_subject) DO UPDATE SET email = COALESCE(excluded.email, users.email)`,
      args: [randomUUID(), subject, email, now()],
    });
    const user = await this.findUserBySubject(subject);
    if (!user) throw new Error('user upsert failed');
    return user.id;
  }

  async membershipsForUser(userId: string): Promise<{ tenant_id: string; role: MemberRole }[]> {
    const rs = await this.db.execute({
      sql: 'SELECT tenant_id, role FROM tenant_members WHERE user_id = ?',
      args: [userId],
    });
    return rs.rows as unknown as { tenant_id: string; role: MemberRole }[];
  }

  async setSchemaVersion(tenantId: string, version: number): Promise<void> {
    await this.db.execute({
      sql: `UPDATE tenant_databases SET schema_version = ?, last_migrated_at = ?, last_error = NULL, updated_at = ?
             WHERE tenant_id = ?`,
      args: [version, now(), now(), tenantId],
    });
  }

  async recordDatabaseError(tenantId: string, error: string): Promise<void> {
    await this.db.execute({
      sql: 'UPDATE tenant_databases SET last_error = ?, updated_at = ? WHERE tenant_id = ?',
      args: [error.slice(0, 2000), now(), tenantId],
    });
  }

  async audit(actor: string, action: string, tenantId: string | null, detail?: unknown): Promise<void> {
    await this.db.execute({
      sql: 'INSERT INTO control_audit (id, at, actor, action, tenant_id, detail_json) VALUES (?, ?, ?, ?, ?, ?)',
      args: [randomUUID(), now(), actor, action, tenantId, detail === undefined ? null : JSON.stringify(detail)],
    });
  }

  /** The business this sign-in started through self-serve signup, if any (newest first). */
  async tenantCreatedBy(subject: string): Promise<TenantRow | null> {
    const rs = await this.db.execute({
      sql: "SELECT * FROM tenants WHERE created_by_subject = ? AND status <> 'deleted' ORDER BY created_at DESC LIMIT 1",
      args: [subject],
    });
    return (rs.rows[0] as unknown as TenantRow) ?? null;
  }

  // ---- Registers (devices) ----------------------------------------------------------------
  async getDevice(id: string): Promise<DeviceRow | null> {
    const rs = await this.db.execute({ sql: 'SELECT * FROM devices WHERE id = ?', args: [id] });
    return (rs.rows[0] as unknown as DeviceRow) ?? null;
  }

  async listDevices(tenantId: string): Promise<DeviceRow[]> {
    const rs = await this.db.execute({
      sql: 'SELECT * FROM devices WHERE tenant_id = ? AND revoked_at IS NULL ORDER BY registered_at',
      args: [tenantId],
    });
    return rs.rows as unknown as DeviceRow[];
  }

  /**
   * Adds a register only while the business is under its plan's limit. The count and the
   * insert are one statement, so two registrations at once cannot both slip past the limit.
   * Returns false when the limit is reached.
   */
  async registerDevice(d: { id: string; tenantId: string; name: string; registeredBy: string | null; limit: number | null }): Promise<boolean> {
    const rs = await this.db.execute({
      sql: `INSERT INTO devices (id, tenant_id, name, registered_by, registered_at)
            SELECT ?, ?, ?, ?, ?
             WHERE ? IS NULL OR (SELECT COUNT(*) FROM devices WHERE tenant_id = ? AND revoked_at IS NULL) < ?`,
      args: [d.id, d.tenantId, d.name, d.registeredBy, now(), d.limit, d.tenantId, d.limit],
    });
    return rs.rowsAffected === 1;
  }

  async renameDevice(id: string, tenantId: string, name: string): Promise<boolean> {
    const rs = await this.db.execute({
      sql: 'UPDATE devices SET name = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL',
      args: [name, id, tenantId],
    });
    return rs.rowsAffected === 1;
  }

  async revokeDevice(id: string, tenantId: string): Promise<boolean> {
    const rs = await this.db.execute({
      sql: 'UPDATE devices SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL',
      args: [now(), id, tenantId],
    });
    return rs.rowsAffected === 1;
  }

  async touchDevice(id: string): Promise<void> {
    await this.db.execute({ sql: 'UPDATE devices SET last_seen_at = ? WHERE id = ?', args: [now(), id] });
  }
}

export interface DeviceRow {
  id: string;
  tenant_id: string;
  name: string;
  registered_by: string | null;
  registered_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}
