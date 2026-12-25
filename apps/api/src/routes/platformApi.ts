import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { FEATURES, LIMIT_KEYS } from '@pos/core';
import { audienceOf } from '../auth/sessionTokens.js';
import type { BillingService } from '../billing/service.js';
import { addDays } from '../billing/lifecycle.js';
import { now, type ControlRepo } from '../control/controlDb.js';
import { currentVersion } from '../db/migrate.js';
import type { TokenVerifier } from '../routing/auth.js';
import type { TenantDbProvider } from '../db/provider.js';
import { deleteTenantData } from '../provisioning/remove.js';
import type { TenantConnectionCache } from '../routing/connectionCache.js';
import { apiError } from '../routing/tenantRouter.js';
import { LATEST_TENANT_SCHEMA } from '../tenant/migrations/index.js';

type PlatformEnv = { Variables: { admin: { userId: string; email: string | null } } };

const Centavos = z.number().int().min(0).max(100_000_000);
const PlanBody = z.object({
  name: z.string().trim().min(1).max(40),
  description: z.string().trim().max(120).default(''),
  priceMonthlyCentavos: Centavos,
  priceYearlyCentavos: Centavos,
  limits: z.object(Object.fromEntries(LIMIT_KEYS.map((k) => [k, z.number().int().min(0).max(100_000).nullable()])) as Record<(typeof LIMIT_KEYS)[number], z.ZodNullable<z.ZodNumber>>),
  features: z.array(z.enum(FEATURES)),
  active: z.boolean(),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});

/**
 * The super-admin console's API. Super-admins sign in by email like everyone else; the
 * platform_admins table is what lets them in. It reads the control database only: a tenant's
 * sales, menu and staff stay closed (support access with the owner's consent comes later).
 */
export function platformRoutes(deps: { control: ControlRepo; billing: BillingService; verifier: TokenVerifier; connections: TenantConnectionCache; provider: TenantDbProvider }) {
  const { control, billing } = deps;
  const app = new Hono<PlatformEnv>();

  app.use(
    '*',
    createMiddleware<PlatformEnv>(async (c, next) => {
      const header = c.req.header('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!token || audienceOf(token)?.startsWith('pos-')) throw new HTTPException(401, { message: 'Sign in with your email first' });
      let subject: string;
      let email: string | null;
      try {
        ({ subject, email } = await deps.verifier.verify(token));
      } catch {
        throw new HTTPException(401, { message: 'Invalid or expired sign-in' });
      }
      const rs = await control.db.execute({
        sql: 'SELECT u.id FROM users u JOIN platform_admins a ON a.user_id = u.id WHERE u.auth_subject = ?',
        args: [subject],
      });
      if (!rs.rows[0]) throw apiError(403, 'This account is not a platform admin.', 'not_admin');
      c.set('admin', { userId: String(rs.rows[0].id), email });
      await next();
    }),
  );
  const actor = (c: { get(k: 'admin'): { userId: string } }) => `admin:${c.get('admin').userId}`;

  app.get('/overview', async (c) => {
    await billing.sweep();
    const [numbers, settings, plans] = await Promise.all([billing.overview(), billing.settings(), billing.plans(true)]);
    return c.json({ ...numbers, settings, plans, latestTenantSchema: LATEST_TENANT_SCHEMA });
  });

  app.get('/tenants', async (c) => {
    const rs = await control.db.execute(
      `SELECT t.id, t.slug, t.business_name, t.business_type, t.status, t.created_at, t.read_only_until,
              d.provider, d.state AS db_state, d.schema_version, d.last_error, d.last_migrated_at,
              s.status AS sub_status, s.plan_id, p.name AS plan_name, s.billing_interval, s.renewal,
              s.trial_ends_at, s.current_period_end, s.grace_ends_at, s.cancel_at_period_end, s.price_centavos,
              (SELECT COUNT(*) FROM devices v WHERE v.tenant_id = t.id AND v.revoked_at IS NULL) AS devices,
              (SELECT MAX(paid_at) FROM billing_payments bp WHERE bp.tenant_id = t.id AND bp.status = 'paid') AS last_paid_at
         FROM tenants t
         JOIN tenant_databases d ON d.tenant_id = t.id
         LEFT JOIN subscriptions s ON s.id = (SELECT id FROM subscriptions WHERE tenant_id = t.id ORDER BY created_at DESC LIMIT 1)
         LEFT JOIN plans p ON p.id = s.plan_id
        WHERE d.state <> 'deleted'
        ORDER BY t.created_at DESC`,
    );
    return c.json({ tenants: rs.rows, latestTenantSchema: LATEST_TENANT_SCHEMA });
  });

  /** Payments from every business, newest first: 50 at a time, optionally one status. */
  app.get('/payments', async (c) => {
    const { status, before } = z
      .object({ status: z.enum(['pending', 'paid', 'failed', 'expired', 'mismatch']).optional(), before: z.string().min(1).max(64).optional() })
      .parse(c.req.query());
    return c.json(await billing.allPayments({ status, before, limit: 50 }));
  });

  app.get('/tenants/:id', async (c) => {
    const id = c.req.param('id');
    const tenant = await control.getTenant(id);
    if (!tenant) throw new HTTPException(404, { message: 'Business not found' });
    const [database, status, payments, events, audit, devices] = await Promise.all([
      control.getTenantDatabase(id),
      billing.status(id),
      billing.payments(id, 50),
      control.db.execute({ sql: 'SELECT provider_event_id, type, received_at, processed_at FROM billing_events WHERE tenant_id = ? ORDER BY received_at DESC LIMIT 30', args: [id] }),
      control.db.execute({ sql: 'SELECT at, actor, action, detail_json FROM control_audit WHERE tenant_id = ? ORDER BY at DESC LIMIT 50', args: [id] }),
      control.listDevices(id),
    ]);
    return c.json({ tenant, database, billing: status, payments, events: events.rows, audit: audit.rows, devices: devices.length, latestTenantSchema: LATEST_TENANT_SCHEMA });
  });

  /** Opens the business's database and reads only its schema version: no business data. */
  app.post('/tenants/:id/health-check', async (c) => {
    const id = c.req.param('id');
    const row = await control.getTenantDatabase(id);
    if (!row?.location || row.state !== 'ready') {
      return c.json({ ok: false, state: row?.state ?? 'missing', error: row?.last_error ?? 'No database location' });
    }
    const started = Date.now();
    try {
      const db = deps.connections.get(id, row.location);
      const version = await currentVersion(db);
      const ms = Date.now() - started;
      await control.audit(actor(c), 'db_health_check', id, { ok: true, version, ms });
      return c.json({ ok: true, schemaVersion: version, recordedVersion: Number(row.schema_version), latest: LATEST_TENANT_SCHEMA, ms });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await control.recordDatabaseError(id, `health check: ${message}`);
      await control.audit(actor(c), 'db_health_check', id, { ok: false, error: message.slice(0, 300) });
      return c.json({ ok: false, error: message });
    }
  });

  /** Support action: give a trial more days (e.g. after an outage). Logged. */
  app.post('/tenants/:id/extend-trial', async (c) => {
    const id = c.req.param('id');
    const { days } = z.object({ days: z.number().int().min(1).max(60) }).parse(await c.req.json());
    const sub = await billing.subscription(id);
    if (!sub || sub.status !== 'trialing' || !sub.trial_ends_at) throw apiError(409, 'Only a running trial can be extended.', 'not_trialing');
    const until = addDays(sub.trial_ends_at, days);
    await control.db.execute({ sql: 'UPDATE subscriptions SET trial_ends_at = ?, updated_at = ? WHERE id = ?', args: [until, now(), sub.id] });
    await control.audit(actor(c), 'trial_extended', id, { days, from: sub.trial_ends_at, to: until });
    await billing.refresh(id, true);
    return c.json({ trialEndsAt: until });
  });

  /** Deletes a canceled business's database for good, 90 days after it was canceled. Never automatic. */
  app.post('/tenants/:id/delete-data', async (c) => {
    const { confirmSlug } = z.object({ confirmSlug: z.string().max(60) }).parse(await c.req.json());
    await billing.refresh(c.req.param('id'), true);
    await deleteTenantData({ ...deps, clock: billing.now }, c.req.param('id'), confirmSlug.trim(), actor(c));
    return c.json({ deleted: true });
  });

  app.get('/plans', async (c) => c.json({ plans: await billing.plans(true), features: FEATURES, limitKeys: LIMIT_KEYS }));

  /**
   * Create or edit a plan. A price change applies to the next payment; periods already paid
   * keep what was paid (each subscription stores its own price). Logged with before and after.
   */
  app.put('/plans/:id', async (c) => {
    const id = z.string().regex(/^[a-z0-9-]{2,30}$/, 'lowercase letters, numbers and dashes').parse(c.req.param('id'));
    const body = PlanBody.parse(await c.req.json());
    const before = await billing.plan(id);
    const t = now();
    await control.db.execute({
      sql: `INSERT INTO plans (id, name, description, price_monthly_centavos, price_yearly_centavos, limits_json, features_json, active, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
              price_monthly_centavos = excluded.price_monthly_centavos, price_yearly_centavos = excluded.price_yearly_centavos,
              limits_json = excluded.limits_json, features_json = excluded.features_json, active = excluded.active,
              sort_order = excluded.sort_order, updated_at = excluded.updated_at`,
      args: [id, body.name, body.description, body.priceMonthlyCentavos, body.priceYearlyCentavos, JSON.stringify(body.limits), JSON.stringify(body.features), body.active ? 1 : 0, body.sortOrder, t, t],
    });
    await control.audit(actor(c), before ? 'plan_updated' : 'plan_created', null, { planId: id, before, after: body });
    return c.json({ plan: await billing.plan(id) }, before ? 200 : 201);
  });

  app.put('/settings', async (c) => {
    const body = z.object({ trialDays: z.number().int().min(0).max(90), graceDays: z.number().int().min(0).max(60) }).parse(await c.req.json());
    const before = await billing.settings();
    const t = now();
    await control.db.batch(
      [
        { sql: "UPDATE platform_settings SET value = ?, updated_at = ? WHERE key = 'trial_days'", args: [String(body.trialDays), t] },
        { sql: "UPDATE platform_settings SET value = ?, updated_at = ? WHERE key = 'grace_days'", args: [String(body.graceDays), t] },
      ],
      'write',
    );
    await control.audit(actor(c), 'platform_settings_updated', null, { before, after: body });
    return c.json(body);
  });

  return app;
}
