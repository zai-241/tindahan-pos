import type { Client } from '@libsql/client';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { audienceOf, DEVICE_AUDIENCE, STAFF_AUDIENCE, type SessionTokens } from '../auth/sessionTokens.js';
import type { BillingService } from '../billing/service.js';
import type { ControlRepo, MemberRole, TenantRow, TenantStatus } from '../control/controlDb.js';
import { MIN_SUPPORTED_TENANT_SCHEMA } from '../tenant/migrations/index.js';
import type { TokenVerifier } from './auth.js';
import type { TenantConnectionCache } from './connectionCache.js';

export interface TenantMember {
  id: string;
  name: string;
  role: MemberRole;
  hasPin: boolean;
}

export interface TenantContext {
  /** "account": owner or manager signed in by email. "staff": PIN session on a registered register. */
  via: 'account' | 'staff';
  /** Control DB user (account sign-ins only). */
  userId: string | null;
  subject: string | null;
  tenantId: string;
  /** Role inside this business, from the business's own members table. */
  role: MemberRole;
  member: TenantMember;
  /** The registered register of a PIN session; null for email sign-ins. */
  deviceId: string | null;
  tenantStatus: TenantStatus;
  schemaVersion: number;
  db: Client;
}

export type TenantEnv = { Variables: { tenant: TenantContext } };

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** An HTTP error the web app can react to by code (e.g. drop a revoked register's token). */
export function apiError(status: 400 | 401 | 402 | 403 | 404 | 409 | 410 | 429 | 503, message: string, code?: string, extra?: Record<string, unknown>): HTTPException {
  return new HTTPException(status, { message, cause: code ? { code, ...extra } : undefined });
}

export interface RouterDeps {
  control: ControlRepo;
  verifier: TokenVerifier;
  connections: TenantConnectionCache;
  tokens: SessionTokens;
  /** Moves a business to grace, read-only or canceled when its paid time runs out. */
  billing?: BillingService;
}

/**
 * Paying (and seeing what to pay) must keep working while the business is read-only. So must sending
 * sales made offline before the plan ran out; that route checks their dates itself.
 */
const OPEN_WHEN_READ_ONLY = /^\/api\/(billing|offline-orders)(\/|$)/;

/**
 * Opens a business's database once the caller is known to belong to it. Refuses businesses
 * that are still being set up, deleted, unavailable or on a schema too old for this code, and
 * blocks writes while the plan is read-only. The location always comes from the control DB.
 */
export async function openTenant(deps: RouterDeps, tenantId: string, method: string, path = ''): Promise<{ tenant: TenantRow; db: Client; schemaVersion: number }> {
  await deps.billing?.refresh(tenantId);
  const tenant = await deps.control.getTenant(tenantId);
  const dbRow = await deps.control.getTenantDatabase(tenantId);
  if (!tenant || !dbRow) throw new HTTPException(404, { message: 'Business not found' });

  if (tenant.status === 'provisioning' || dbRow.state === 'pending') {
    throw apiError(409, 'Your business is still being set up', 'provisioning');
  }
  if (tenant.status === 'deleted' || dbRow.state === 'deleted') {
    throw new HTTPException(410, { message: 'This business has been deleted' });
  }
  if (dbRow.state !== 'ready' || !dbRow.location) {
    throw new HTTPException(503, { message: 'Business database is unavailable' });
  }
  if (Number(dbRow.schema_version) < MIN_SUPPORTED_TENANT_SCHEMA) {
    throw new HTTPException(503, { message: 'Your business is being upgraded. Try again in a minute.' });
  }
  // Lapsed or canceled plans keep reports and export, but nothing may be written.
  if ((tenant.status === 'read_only' || tenant.status === 'canceled') && !READ_METHODS.has(method) && !OPEN_WHEN_READ_ONLY.test(path)) {
    throw apiError(403, 'This business is read-only. Renew the plan to sell again.', 'read_only');
  }
  return { tenant, db: deps.connections.get(tenant.id, dbRow.location), schemaVersion: Number(dbRow.schema_version) };
}

/**
 * Resolves which tenant database a request may use. Two kinds of caller:
 *
 * Owner/manager email sign-in (identity provider token):
 *   1. verify the token → user; 2. memberships from the control DB; 3. the only membership,
 *   or X-Tenant-Id if and only if the user belongs to it (otherwise 403 before anything opens).
 *
 * Cashier PIN session (staff token this API issued on a registered register):
 *   1. verify the signature; 2. the register must still exist, belong to that business and not
 *   be removed; 3. the staff member must still be active.
 *
 * Either way the database location comes from the control DB, never from the request.
 */
export function tenantRouter(deps: RouterDeps) {
  return createMiddleware<TenantEnv>(async (c, next) => {
    const header = c.req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new HTTPException(401, { message: 'Sign in required' });

    const aud = audienceOf(token);

    if (aud === STAFF_AUDIENCE) {
      const claims = await deps.tokens.verifyStaff(token);
      if (!claims) throw apiError(401, 'Your register session ended. Sign in with your PIN.', 'staff_session');
      const device = await deps.control.getDevice(claims.deviceId);
      if (!device || device.tenant_id !== claims.tenantId || device.revoked_at) {
        throw apiError(401, 'This register was removed from the business.', 'device_revoked');
      }
      const { tenant, db, schemaVersion } = await openTenant(deps, claims.tenantId, c.req.method, c.req.path);
      const rs = await db.execute({
        sql: 'SELECT id, display_name, role, pin_hash IS NOT NULL AS has_pin FROM members WHERE id = ? AND active = 1',
        args: [claims.memberId],
      });
      const m = rs.rows[0];
      if (!m) throw apiError(401, 'This staff account was turned off.', 'staff_inactive');
      const member = toMember(m);
      c.set('tenant', {
        via: 'staff', userId: null, subject: null, tenantId: tenant.id, role: member.role, member,
        deviceId: device.id, tenantStatus: tenant.status, schemaVersion, db,
      });
      return next();
    }

    // Register tokens and manager approvals are never sign-ins.
    if (aud === DEVICE_AUDIENCE || aud?.startsWith('pos-')) {
      throw apiError(401, 'Sign in with your PIN first.', 'staff_session');
    }

    let subject: string;
    try {
      ({ subject } = await deps.verifier.verify(token));
    } catch {
      throw new HTTPException(401, { message: 'Invalid or expired sign-in' });
    }

    const user = await deps.control.findUserBySubject(subject);
    if (!user) throw apiError(403, 'No business is linked to this account', 'no_business');

    const memberships = await deps.control.membershipsForUser(user.id);
    const requested = c.req.header('x-tenant-id');
    const membership = requested
      ? memberships.find((m) => m.tenant_id === requested)
      : memberships.length === 1
        ? memberships[0]
        : undefined;
    if (!membership) {
      if (!requested && memberships.length === 0) throw apiError(403, 'No business is linked to this account', 'no_business');
      throw new HTTPException(requested ? 403 : 400, {
        message: requested ? 'You do not have access to that business' : 'Choose a business (X-Tenant-Id)',
      });
    }

    const { tenant, db, schemaVersion } = await openTenant(deps, membership.tenant_id, c.req.method, c.req.path);
    const rs = await db.execute({
      sql: 'SELECT id, display_name, role, pin_hash IS NOT NULL AS has_pin FROM members WHERE control_user_id = ? AND active = 1',
      args: [user.id],
    });
    const m = rs.rows[0];
    if (!m) throw new HTTPException(403, { message: 'Your account is not a member of this business' });
    const member = toMember(m);
    c.set('tenant', {
      via: 'account', userId: user.id, subject, tenantId: tenant.id, role: member.role, member,
      deviceId: null, tenantStatus: tenant.status, schemaVersion, db,
    });
    await next();
  });
}

function toMember(r: Record<string, unknown>): TenantMember {
  return { id: String(r.id), name: String(r.display_name), role: String(r.role) as MemberRole, hasPin: Boolean(Number(r.has_pin)) };
}

const RANK: Record<MemberRole, number> = { cashier: 0, manager: 1, owner: 2 };

/** Throws 403 unless the caller's role is at least `min`. */
export function requireRole(t: TenantContext, min: MemberRole): void {
  if (RANK[t.role] < RANK[min]) {
    throw apiError(403, min === 'owner' ? 'Only the owner can do this.' : 'A manager or the owner must do this.', 'role');
  }
}

export function outranks(a: MemberRole, b: MemberRole): boolean {
  return RANK[a] > RANK[b];
}
