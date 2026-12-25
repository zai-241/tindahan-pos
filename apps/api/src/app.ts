import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { ControlRepo } from './control/controlDb.js';
import { FakeProvider } from './billing/fakeProvider.js';
import { PaymongoProvider } from './billing/paymongo.js';
import type { BillingProvider } from './billing/provider.js';
import { BillingService } from './billing/service.js';
import { fakePayRoutes, registerBillingRoutes, webhookRoutes } from './routes/billingApi.js';
import { platformRoutes } from './routes/platformApi.js';
import type { TenantDbProvider } from './db/provider.js';
import { DevAuthCodes } from './auth/devAuth.js';
import { SessionTokens } from './auth/sessionTokens.js';
import { apiPublicUrl, approvalSecret, devAuthEnabled, deviceSecret, fakeWebhookSecret, type Env } from './env.js';
import { accountRoutes } from './routes/accountApi.js';
import { deviceRoutes } from './routes/deviceApi.js';
import { registerManageRoutes } from './routes/manageApi.js';
import { registerTenantRoutes } from './routes/tenantApi.js';
import { mintDevToken } from './routing/auth.js';
import { Approvals } from './tenant/approvals.js';
import { registerStoreRoutes } from './routes/storeApi.js';
import { StoredPinLimiter, type PinLimiter } from './tenant/pins.js';
import { getProvisioningStatus, provisionTenant, ProvisioningError } from './provisioning/provision.js';
import { migrateAllTenants } from './tenant/migrateAll.js';
import { LATEST_TENANT_SCHEMA } from './tenant/migrations/index.js';
import type { TokenVerifier } from './routing/auth.js';
import { TenantConnectionCache } from './routing/connectionCache.js';
import { tenantRouter, type TenantEnv } from './routing/tenantRouter.js';

export interface AppDeps {
  env: Env;
  control: ControlRepo;
  provider: TenantDbProvider;
  verifier: TokenVerifier;
  connections?: TenantConnectionCache;
  approvals?: Approvals;
  pinLimiter?: PinLimiter;
  tokens?: SessionTokens;
  devAuth?: DevAuthCodes;
  billing?: BillingService;
}

/** PayMongo in production; the local stand-in in development and tests. */
export function createBillingProvider(env: Env, control: ControlRepo): BillingProvider {
  if (env.BILLING_PROVIDER === 'paymongo') {
    return new PaymongoProvider({
      secretKey: env.PAYMONGO_SECRET_KEY!,
      webhookSecret: env.PAYMONGO_WEBHOOK_SECRET!,
      methods: env.PAYMONGO_METHODS.split(',').map((m) => m.trim()).filter(Boolean),
      plans: {
        get: async (k) =>
          ((await control.db.execute({
            sql: "SELECT provider_plan_id FROM provider_plans WHERE provider = 'paymongo' AND plan_id = ? AND billing_interval = ? AND amount_centavos = ?",
            args: [k.planId, k.interval, k.amountCentavos],
          })).rows[0]?.provider_plan_id as string | undefined) ?? null,
        set: async (k, id) => {
          await control.db.execute({
            sql: "INSERT OR REPLACE INTO provider_plans (provider, plan_id, billing_interval, amount_centavos, provider_plan_id, created_at) VALUES ('paymongo', ?, ?, ?, ?, ?)",
            args: [k.planId, k.interval, k.amountCentavos, id, new Date().toISOString()],
          });
        },
      },
    });
  }
  if (env.NODE_ENV === 'production') throw new Error('The fake billing provider is not allowed in production');
  return new FakeProvider(apiPublicUrl(env), fakeWebhookSecret(env));
}

const ProvisionBody = z.object({
  slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, 'lowercase letters, numbers and dashes'),
  businessName: z.string().min(1).max(120),
  businessType: z.enum(['milk_tea', 'cafe', 'restaurant', 'retail']),
  /** Trial plan; null = no subscription (comped, no limits). Defaults to Growth. */
  planId: z.string().min(1).max(40).nullable().optional(),
  owner: z.object({
    subject: z.string().min(1),
    email: z.string().email().nullable().default(null),
    displayName: z.string().min(1).max(80),
  }),
  sampleMenu: z.boolean().optional(),
});

export function createApp(deps: AppDeps) {
  const { env, control, provider } = deps;
  const connections = deps.connections ?? new TenantConnectionCache(provider, env.TENANT_CONNECTION_CACHE_SIZE);
  const tokens = deps.tokens ?? new SessionTokens(deviceSecret(env));
  const pinLimiter = deps.pinLimiter ?? new StoredPinLimiter(control.db);
  const billing = deps.billing ?? new BillingService(control, createBillingProvider(env, control), { appUrl: env.APP_URL });
  const routerDeps = { control, verifier: deps.verifier, connections, tokens, billing };
  const app = new Hono();

  app.use('*', cors({ origin: (origin) => origin ?? '', allowHeaders: ['Authorization', 'Content-Type', 'X-Tenant-Id'] }));

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      const cause = err.cause && typeof err.cause === 'object' ? (err.cause as Record<string, unknown>) : {};
      return c.json({ error: err.message, ...cause }, err.status);
    }
    if (err instanceof z.ZodError) return c.json({ error: 'Invalid request', issues: err.issues }, 400);
    if (err instanceof ProvisioningError) {
      return c.json({ error: err.message, tenantId: err.tenantId, step: err.step, retryable: true }, 500);
    }
    console.error(err);
    return c.json({ error: 'Something went wrong' }, 500);
  });

  app.get('/health', (c) => c.json({ ok: true, latestTenantSchema: LATEST_TENANT_SCHEMA }));

  // ---- Platform admin (API key until the super-admin console lands in Phase 4) ----------
  const admin = new Hono();
  admin.use('*', async (c, next) => {
    const given = c.req.header('x-admin-key') ?? '';
    const expected = env.ADMIN_API_KEY ?? '';
    const ok =
      expected.length > 0 &&
      given.length === expected.length &&
      timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) throw new HTTPException(401, { message: 'Admin key required' });
    await next();
  });

  admin.get('/tenants', async (c) => c.json({ tenants: await control.listTenants() }));

  // Safe to retry with the same body: resumes or returns the existing tenant.
  admin.post('/tenants', async (c) => {
    const body = ProvisionBody.parse(await c.req.json());
    const result = await provisionTenant(control, provider, body);
    return c.json(result, result.alreadyActive ? 200 : 201);
  });

  admin.get('/tenants/:id/provisioning', async (c) => {
    const status = await getProvisioningStatus(control, c.req.param('id'));
    if (!status) throw new HTTPException(404, { message: 'Tenant not found' });
    return c.json(status);
  });

  admin.post('/migrations/run', async (c) => {
    const report = await migrateAllTenants(control, provider, { actor: 'admin-api' });
    // Reconnect next time so nobody keeps a handle opened against the old schema.
    connections.closeAll();
    return c.json(report, report.failed.length ? 207 : 200);
  });

  app.route('/admin', admin);

  // ---- Sign-in (development stand-in for the identity provider's email codes) -----------
  if (devAuthEnabled(env)) {
    const codes = deps.devAuth ?? new DevAuthCodes(env.NODE_ENV === 'test' ? env.DEV_AUTH_FIXED_CODE || undefined : undefined);
    const Email = z.object({ email: z.string().trim().toLowerCase().email('Enter a valid email') });
    app.post('/dev-auth/code', async (c) => {
      const { email } = Email.parse(await c.req.json());
      const code = codes.request(email);
      if (env.NODE_ENV !== 'test') console.log(`[dev-auth] sign-in code for ${email}: ${code}`);
      return c.json({ sent: true });
    });
    app.post('/dev-auth/verify', async (c) => {
      const { email, code } = Email.extend({ code: z.string().regex(/^\d{6}$/, 'The code is 6 digits') }).parse(await c.req.json());
      if (!codes.verify(email, code)) throw new HTTPException(403, { message: 'That code is wrong or expired' });
      return c.json({ token: await mintDevToken(env.AUTH_JWT_SECRET!, `dev:${email}`, email), expiresInSeconds: 12 * 3600 });
    });
  }

  // ---- Account (signed in by email, maybe no business yet): signup lives here -----------
  app.route('/account', accountRoutes({ control, provider, verifier: deps.verifier, billing }));

  // ---- Billing: provider webhooks, and the test payment page in development ------------
  app.route('/webhooks', webhookRoutes(billing));
  if (billing.provider instanceof FakeProvider && env.NODE_ENV !== 'production') {
    app.route('/fake-pay', fakePayRoutes(billing, billing.provider, billing.appUrl));
  }

  // ---- Super-admin console --------------------------------------------------------------
  app.route('/platform', platformRoutes({ control, billing, verifier: deps.verifier, connections, provider }));

  // ---- Registered registers: staff list and PIN login -----------------------------------
  app.route('/device', deviceRoutes({ ...routerDeps, pinLimiter }));

  // ---- Tenant API: every route below runs against the caller's own database ------------
  const api = new Hono<TenantEnv>();
  api.use('*', tenantRouter(routerDeps));

  api.get('/me', async (c) => {
    const t = c.get('tenant');
    const tenant = await control.getTenant(t.tenantId);
    const device = t.deviceId ? await control.getDevice(t.deviceId) : null;
    return c.json({
      tenantId: t.tenantId,
      businessName: tenant?.business_name ?? '',
      role: t.role,
      status: t.tenantStatus,
      schemaVersion: t.schemaVersion,
      via: t.via,
      device: device ? { id: device.id, name: device.name } : null,
      member: t.member,
    });
  });

  api.get('/catalog', async (c) => {
    const { db, schemaVersion } = c.get('tenant');
    const groupFilter = schemaVersion >= 2 ? 'WHERE active = 1' : '';
    const [categories, items, variants, groups, modifiers, links] = await Promise.all([
      db.execute('SELECT id, name, sort_order FROM categories WHERE active = 1 ORDER BY sort_order'),
      db.execute(
        'SELECT i.id, i.category_id, i.name, i.sold_out, i.sort_order FROM items i JOIN categories c ON c.id = i.category_id WHERE i.active = 1 AND c.active = 1 ORDER BY i.sort_order',
      ),
      db.execute('SELECT id, item_id, name, price_centavos, sort_order FROM item_variants WHERE active = 1 ORDER BY sort_order'),
      db.execute(`SELECT id, name, selection, required, max_select, sort_order FROM modifier_groups ${groupFilter} ORDER BY sort_order`),
      db.execute('SELECT id, group_id, name, price_centavos, is_default, sort_order FROM modifiers WHERE active = 1 ORDER BY sort_order'),
      db.execute('SELECT item_id, group_id, sort_order FROM item_modifier_groups ORDER BY sort_order'),
    ]);
    return c.json({
      categories: categories.rows,
      items: items.rows,
      variants: variants.rows,
      modifierGroups: groups.rows,
      modifiers: modifiers.rows,
      itemModifierGroups: links.rows,
    });
  });

  registerTenantRoutes(api, { approvals: deps.approvals ?? new Approvals(approvalSecret(env)), pinLimiter, control, billing });
  registerStoreRoutes(api, { billing });
  registerManageRoutes(api, { control, tokens, billing });
  registerBillingRoutes(api, { control, billing });

  app.route('/api', api);

  return { app, connections, billing };
}
