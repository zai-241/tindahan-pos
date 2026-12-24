import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { audienceOf } from '../auth/sessionTokens.js';
import type { BillingService } from '../billing/service.js';
import type { ControlRepo } from '../control/controlDb.js';
import type { TenantDbProvider } from '../db/provider.js';
import { getProvisioningStatus, provisionTenant } from '../provisioning/provision.js';
import type { TokenVerifier } from '../routing/auth.js';
import { apiError } from '../routing/tenantRouter.js';
import { hashPin, weakPinReason } from '../tenant/pins.js';

type AccountEnv = { Variables: { identity: { subject: string; email: string | null } } };

export const SignupBody = z.object({
  businessName: z.string().trim().min(2, 'Enter the business name').max(80),
  businessType: z.enum(['milk_tea', 'cafe', 'restaurant', 'retail']),
  ownerName: z.string().trim().min(1, 'Enter your name').max(40),
  ownerPin: z.string(),
  tax: z.object({ vatRegistered: z.boolean(), pricesIncludeVat: z.boolean() }),
  sampleMenu: z.boolean(),
  /** The plan the free trial runs on. */
  planId: z.string().min(1).max(40).default('growth'),
});

/** "Juan's Milk Tea!" → "juans-milk-tea-k3f9". The suffix keeps two same-named shops apart. */
export function slugFor(name: string): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30)
      .replace(/-+$/, '') || 'shop';
  const suffix = randomBytes(3).toString('hex').slice(0, 4);
  return `${base.length < 2 ? 'shop' : base}-${suffix}`;
}

/**
 * Self-serve signup for owners signed in by email. These routes need a sign-in but no business
 * yet, so they sit outside the tenant router.
 */
export function accountRoutes(deps: { control: ControlRepo; provider: TenantDbProvider; verifier: TokenVerifier; billing: BillingService }) {
  const { control, provider } = deps;
  const app = new Hono<AccountEnv>();

  app.use(
    '*',
    createMiddleware<AccountEnv>(async (c, next) => {
      const header = c.req.header('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!token || audienceOf(token)?.startsWith('pos-')) throw new HTTPException(401, { message: 'Sign in with your email first' });
      try {
        c.set('identity', await deps.verifier.verify(token));
      } catch {
        throw new HTTPException(401, { message: 'Invalid or expired sign-in' });
      }
      await next();
    }),
  );

  /** Who is signed in, their businesses, and a signup still being set up (if any). */
  app.get('/', async (c) => {
    const { subject, email } = c.get('identity');
    // Every sign-in gets a user row, so a super-admin can be granted before owning a business.
    const user = { id: await control.upsertUser(subject, email) };
    const businesses = user
      ? (
          await control.db.execute({
            sql: `SELECT t.id, t.business_name, t.status, m.role FROM tenant_members m JOIN tenants t ON t.id = m.tenant_id
                   WHERE m.user_id = ? AND t.status <> 'deleted' ORDER BY t.created_at`,
            args: [user.id],
          })
        ).rows.map((r) => ({ tenantId: String(r.id), businessName: String(r.business_name), status: String(r.status), role: String(r.role) }))
      : [];
    const started = await control.tenantCreatedBy(subject);
    const pending = started?.status === 'provisioning' ? await getProvisioningStatus(control, started.id) : null;
    const isPlatformAdmin = (await control.db.execute({ sql: 'SELECT 1 FROM platform_admins WHERE user_id = ?', args: [user.id] })).rows.length > 0;
    return c.json({ email, businesses, pendingSignup: pending, isPlatformAdmin });
  });

  /** The plans on offer, for the plan step of the signup wizard. */
  app.get('/plans', async (c) => {
    const [plans, settings] = await Promise.all([deps.billing.plans(), deps.billing.settings()]);
    return c.json({ plans, trialDays: settings.trialDays });
  });

  /**
   * Create the business: its own database, schema, starter settings, and the owner with PIN.
   * Safe to send again after a timeout or a crash: it resumes the same business instead of
   * making a second one. One business per account for now.
   */
  app.post('/businesses', async (c) => {
    const { subject, email } = c.get('identity');
    const body = SignupBody.parse(await c.req.json());
    const weak = weakPinReason(body.ownerPin);
    if (weak) throw apiError(400, weak, 'weak_pin');
    const plan = await deps.billing.plan(body.planId);
    if (!plan?.active) throw apiError(400, 'Pick one of the plans on offer.', 'unknown_plan');

    const started = await control.tenantCreatedBy(subject);
    if (started && started.status !== 'provisioning') {
      return c.json({ tenantId: started.id, alreadyActive: true }, 200);
    }
    if (!started) {
      const user = await control.findUserBySubject(subject);
      if (user && (await control.membershipsForUser(user.id)).length > 0) {
        throw apiError(409, 'This account already belongs to a business.', 'has_business');
      }
    }

    let slug = started?.slug;
    for (let i = 0; !slug && i < 5; i++) {
      const candidate = slugFor(body.businessName);
      if (!(await control.getTenantBySlug(candidate))) slug = candidate;
    }
    if (!slug) throw new HTTPException(503, { message: 'Could not pick a business id. Try again.' });

    let result: Awaited<ReturnType<typeof provisionTenant>>;
    try {
      result = await provisionTenant(control, provider, {
        slug,
        businessName: body.businessName,
        businessType: body.businessType,
        owner: { subject, email, displayName: body.ownerName },
        ownerPinHash: await hashPin(body.ownerPin),
        tax: body.tax,
        sampleMenu: body.sampleMenu,
        selfServe: true,
        planId: body.planId,
      });
    } catch (e) {
      // Another request for this account got there first (a double tap, a retry, a second tab).
      // The database refuses a second business; tell the app to wait for the first one.
      const other = await control.tenantCreatedBy(subject);
      if (other && other.slug !== slug) {
        throw apiError(409, 'Your business is already being set up.', 'signup_in_progress', { tenantId: other.id });
      }
      throw e;
    }
    // Belt and braces: never hand someone a business they did not start.
    const tenant = await control.getTenant(result.tenantId);
    if (!tenant || (tenant as { created_by_subject?: string | null }).created_by_subject !== subject) {
      throw new HTTPException(409, { message: 'Could not create the business. Try again.' });
    }
    return c.json({ tenantId: result.tenantId, ms: result.ms, alreadyActive: result.alreadyActive }, result.alreadyActive ? 200 : 201);
  });

  /** What the signup progress screen polls. */
  app.get('/provisioning', async (c) => {
    const started = await control.tenantCreatedBy(c.get('identity').subject);
    if (!started) throw new HTTPException(404, { message: 'No signup in progress' });
    return c.json(await getProvisioningStatus(control, started.id));
  });

  return app;
}
