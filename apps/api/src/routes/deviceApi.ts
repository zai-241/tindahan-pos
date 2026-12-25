import { randomUUID } from 'node:crypto';
import type { Client } from '@libsql/client';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import type { SessionTokens } from '../auth/sessionTokens.js';
import type { DeviceRow, TenantRow } from '../control/controlDb.js';
import { apiError, openTenant, type RouterDeps } from '../routing/tenantRouter.js';
import { verifyPin, type PinLimiter } from '../tenant/pins.js';

type DeviceEnv = { Variables: { device: DeviceRow; tenant: TenantRow; db: Client } };

const LoginBody = z.object({ memberId: z.string().min(1).max(64), pin: z.string().regex(/^\d{4,6}$/, 'PIN is 4 to 6 digits') });

/**
 * What a registered register can do before anyone signs in: show the staff list and log a
 * person in with their PIN. Everything else needs the staff session this returns.
 */
export function deviceRoutes(deps: RouterDeps & { tokens: SessionTokens; pinLimiter: PinLimiter }) {
  const app = new Hono<DeviceEnv>();

  app.use(
    '*',
    createMiddleware<DeviceEnv>(async (c, next) => {
      const header = c.req.header('authorization') ?? '';
      const claims = header.startsWith('Bearer ') ? await deps.tokens.verifyDevice(header.slice(7)) : null;
      if (!claims) throw apiError(401, 'This device is not set up as a register.', 'device_revoked');
      const device = await deps.control.getDevice(claims.deviceId);
      if (!device || device.tenant_id !== claims.tenantId || device.revoked_at) {
        throw apiError(401, 'This register was removed from the business.', 'device_revoked');
      }
      // Logging in writes nothing to the business, so it also works while the plan is read-only.
      const { tenant, db } = await openTenant(deps, claims.tenantId, 'GET');
      c.set('device', device);
      c.set('tenant', tenant);
      c.set('db', db);
      await next();
    }),
  );

  /** The PIN screen: business, this register, and who can sign in on it. */
  app.get('/', async (c) => {
    const device = c.get('device');
    const rs = await c.get('db').execute(
      `SELECT id, display_name, role FROM members WHERE active = 1 AND pin_hash IS NOT NULL
        ORDER BY CASE role WHEN 'cashier' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, display_name COLLATE NOCASE`,
    );
    await deps.control.touchDevice(device.id);
    return c.json({
      businessName: c.get('tenant').business_name,
      device: { id: device.id, name: device.name },
      staff: rs.rows.map((r) => ({ id: String(r.id), name: String(r.display_name), role: String(r.role) })),
    });
  });

  /** PIN login. Five wrong PINs lock that person on this register (5 min, doubling). */
  app.post('/login', async (c) => {
    const device = c.get('device');
    const db = c.get('db');
    const body = LoginBody.parse(await c.req.json());
    const key = `login:${device.id}:${body.memberId}`;
    const wait = await deps.pinLimiter.lockedFor(key);
    if (wait) throw apiError(429, `Too many wrong PINs. Try again in ${Math.ceil(wait / 60)} min.`, 'locked', { retryAfterSeconds: wait });

    const rs = await db.execute({
      sql: 'SELECT id, display_name, role, pin_hash FROM members WHERE id = ? AND active = 1 AND pin_hash IS NOT NULL',
      args: [body.memberId],
    });
    const m = rs.rows[0];
    const ok = m ? await verifyPin(body.pin, String(m.pin_hash)) : false;
    await db.execute({
      sql: 'INSERT INTO audit_log (id, at, member_id, action, entity, entity_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [randomUUID(), new Date().toISOString(), m ? String(m.id) : null, ok ? 'staff_login' : 'staff_login_failed', 'device', device.id, JSON.stringify({ device: device.name })],
    });
    if (!m || !ok) {
      await deps.pinLimiter.fail(key);
      throw apiError(403, 'Wrong PIN', 'wrong_pin');
    }
    await deps.pinLimiter.succeed(key);
    await deps.control.touchDevice(device.id);
    const token = await deps.tokens.signStaff({ tenantId: device.tenant_id, deviceId: device.id, memberId: String(m.id) });
    return c.json({ token, member: { id: String(m.id), name: String(m.display_name), role: String(m.role) } });
  });

  return app;
}
