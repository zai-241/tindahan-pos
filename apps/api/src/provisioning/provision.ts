import { randomUUID } from 'node:crypto';
import { now, type BusinessType, type ControlRepo } from '../control/controlDb.js';
import type { TenantDbProvider } from '../db/provider.js';
import { applyMigrations } from '../db/migrate.js';
import { tenantMigrations } from '../tenant/migrations/index.js';
import { seedTenant } from '../tenant/seed.js';
import { startTrial } from '../billing/service.js';

export const PROVISION_STEPS = [
  { id: 'register', label: 'Registering your business' },
  { id: 'create_database', label: 'Creating your private database' },
  { id: 'migrate', label: 'Setting up tables' },
  { id: 'seed', label: 'Adding starter settings' },
  { id: 'link_owner', label: 'Linking your owner account' },
  { id: 'activate', label: 'Finishing up' },
] as const;
export type ProvisionStepId = (typeof PROVISION_STEPS)[number]['id'];

export interface ProvisionInput {
  slug: string;
  businessName: string;
  businessType: BusinessType;
  owner: { subject: string; email: string | null; displayName: string };
  sampleMenu?: boolean;
  /** scrypt hash of the owner PIN chosen in the signup wizard (never the digits). */
  ownerPinHash?: string;
  /** The owner answers to the tax questions in the signup wizard. Still flagged unconfirmed. */
  tax?: { vatRegistered: boolean; pricesIncludeVat: boolean };
  /**
   * True for a business the owner creates through the signup wizard. Marks it as theirs so a
   * retried signup resumes it; the database allows one per account. Businesses set up by an
   * admin are not marked, so one person can still own several.
   */
  selfServe?: boolean;
  /**
   * Plan for the free trial (the one picked at signup). Defaults to Growth. null = no
   * subscription at all: an admin-comped business with no limits.
   */
  planId?: string | null;
}

export interface ProvisionResult {
  tenantId: string;
  alreadyActive: boolean;
  ms: number;
}

// Concurrent requests for the same slug share one run instead of racing.
const inFlight = new Map<string, Promise<ProvisionResult>>();

/**
 * Create a tenant end to end: control rows, its own database, schema, defaults, owner link.
 * Every step is idempotent and its progress is stored, so calling this again after a crash
 * or timeout resumes where it stopped. Calling it for an active tenant is a no-op.
 */
export function provisionTenant(
  control: ControlRepo,
  provider: TenantDbProvider,
  input: ProvisionInput,
): Promise<ProvisionResult> {
  const existing = inFlight.get(input.slug);
  if (existing) return existing;
  const run = runProvisioning(control, provider, input).finally(() => inFlight.delete(input.slug));
  inFlight.set(input.slug, run);
  return run;
}

async function runProvisioning(
  control: ControlRepo,
  provider: TenantDbProvider,
  input: ProvisionInput,
): Promise<ProvisionResult> {
  const started = Date.now();
  const prior = await control.getTenantBySlug(input.slug);
  if (prior?.status === 'deleted') throw new Error(`Slug "${input.slug}" belonged to a deleted tenant`);
  if (prior && prior.status !== 'provisioning') {
    return { tenantId: prior.id, alreadyActive: true, ms: Date.now() - started };
  }
  const tenantId = prior?.id ?? randomUUID();

  const done = new Set<string>();
  if (prior) {
    const rs = await control.db.execute({
      sql: "SELECT step FROM provisioning_steps WHERE tenant_id = ? AND status = 'done'",
      args: [tenantId],
    });
    rs.rows.forEach((r) => done.add(String(r.step)));
  }

  const step = async (id: ProvisionStepId, fn: () => Promise<void>) => {
    if (done.has(id)) return;
    await setStep(control, tenantId, id, 'running');
    try {
      await fn();
      await setStep(control, tenantId, id, 'done');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await setStep(control, tenantId, id, 'failed', message).catch(() => {});
      await control.db
        .execute({
          sql: "UPDATE tenant_databases SET state = 'failed', last_error = ?, updated_at = ? WHERE tenant_id = ?",
          args: [`${id}: ${message}`.slice(0, 2000), now(), tenantId],
        })
        .catch(() => {});
      throw new ProvisioningError(tenantId, id, message);
    }
  };

  // 1. Control rows and the step list. One transaction, safe to repeat.
  if (!done.has('register')) {
    const t = now();
    await control.db.batch(
      [
        {
          sql: `INSERT INTO tenants (id, slug, business_name, business_type, status, created_at, created_by_subject)
                VALUES (?, ?, ?, ?, 'provisioning', ?, ?) ON CONFLICT(id) DO NOTHING`,
          args: [tenantId, input.slug, input.businessName, input.businessType, t, input.selfServe ? input.owner.subject : null],
        },
        {
          sql: `INSERT INTO tenant_databases (tenant_id, provider, state, created_at, updated_at)
                VALUES (?, ?, 'pending', ?, ?) ON CONFLICT(tenant_id) DO NOTHING`,
          args: [tenantId, provider.kind, t, t],
        },
        ...PROVISION_STEPS.map((s, i) => ({
          sql: `INSERT INTO provisioning_steps (tenant_id, step, position, status)
                VALUES (?, ?, ?, ?) ON CONFLICT(tenant_id, step) DO NOTHING`,
          args: [tenantId, s.id, i, s.id === 'register' ? 'done' : 'pending'],
        })),
      ],
      'write',
    );
    await setStep(control, tenantId, 'register', 'done');
  }

  // 2. The tenant's own database.
  await step('create_database', async () => {
    const { location } = await provider.create(tenantId);
    await control.db.execute({
      sql: 'UPDATE tenant_databases SET location = ?, last_error = NULL, updated_at = ? WHERE tenant_id = ?',
      args: [location, now(), tenantId],
    });
  });

  const dbRow = await control.getTenantDatabase(tenantId);
  if (!dbRow?.location) throw new ProvisioningError(tenantId, 'create_database', 'no database location recorded');
  const db = provider.open(dbRow.location);

  try {
    // 3. Schema.
    await step('migrate', async () => {
      const { to } = await applyMigrations(db, tenantMigrations);
      await control.setSchemaVersion(tenantId, to);
    });

    // 4. Defaults (and the sample menu for demo tenants).
    await step('seed', async () => {
      await seedTenant(db, {
        businessName: input.businessName,
        businessType: input.businessType,
        sampleMenu: input.sampleMenu,
        tax: input.tax,
      });
    });

    // 5. Owner account in both databases.
    await step('link_owner', async () => {
      const userId = await control.upsertUser(input.owner.subject, input.owner.email);
      await control.db.execute({
        sql: `INSERT INTO tenant_members (tenant_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)
              ON CONFLICT(tenant_id, user_id) DO NOTHING`,
        args: [tenantId, userId, now()],
      });
      await db.execute({
        sql: `INSERT INTO members (id, control_user_id, display_name, role, pin_hash, active, created_at)
              VALUES (?, ?, ?, 'owner', ?, 1, ?) ON CONFLICT(control_user_id) DO NOTHING`,
        args: [randomUUID(), userId, input.owner.displayName, input.ownerPinHash ?? null, now()],
      });
    });
  } finally {
    db.close();
  }

  // 6. Open for business, with the free trial running.
  await step('activate', async () => {
    if (input.planId !== null) await startTrial(control, tenantId, input.planId ?? 'growth');
    const t = now();
    await control.db.batch(
      [
        {
          sql: "UPDATE tenants SET status = 'active' WHERE id = ? AND status = 'provisioning'",
          args: [tenantId],
        },
        {
          sql: "UPDATE tenant_databases SET state = 'ready', last_error = NULL, updated_at = ? WHERE tenant_id = ?",
          args: [t, tenantId],
        },
      ],
      'write',
    );
    await control.audit('system', 'tenant_provisioned', tenantId, {
      slug: input.slug,
      provider: provider.kind,
      ms: Date.now() - started,
    });
  });

  return { tenantId, alreadyActive: false, ms: Date.now() - started };
}

async function setStep(
  control: ControlRepo,
  tenantId: string,
  step: ProvisionStepId,
  status: 'running' | 'done' | 'failed',
  error?: string,
): Promise<void> {
  const t = now();
  await control.db.execute({
    sql: `UPDATE provisioning_steps
             SET status = ?,
                 started_at = CASE WHEN ? = 'running' THEN ? ELSE COALESCE(started_at, ?) END,
                 finished_at = CASE WHEN ? = 'running' THEN NULL ELSE ? END,
                 error = ?
           WHERE tenant_id = ? AND step = ?`,
    args: [status, status, t, t, status, t, error ?? null, tenantId, step],
  });
}

export interface ProvisioningStatus {
  tenantId: string;
  status: string;
  percent: number;
  steps: { id: string; label: string; status: string; error: string | null }[];
}

/** What the signup screen polls to draw its progress bar. */
export async function getProvisioningStatus(control: ControlRepo, tenantId: string): Promise<ProvisioningStatus | null> {
  const tenant = await control.getTenant(tenantId);
  if (!tenant) return null;
  const rs = await control.db.execute({
    sql: 'SELECT step, status, error FROM provisioning_steps WHERE tenant_id = ? ORDER BY position',
    args: [tenantId],
  });
  const byId = new Map(rs.rows.map((r) => [String(r.step), r]));
  const steps = PROVISION_STEPS.map((s) => {
    const row = byId.get(s.id);
    return {
      id: s.id,
      label: s.label,
      status: row ? String(row.status) : 'pending',
      error: row?.error ? String(row.error) : null,
    };
  });
  const finished = steps.filter((s) => s.status === 'done').length;
  return {
    tenantId,
    status: tenant.status,
    percent: Math.round((finished / steps.length) * 100),
    steps,
  };
}

export class ProvisioningError extends Error {
  constructor(
    readonly tenantId: string,
    readonly step: ProvisionStepId,
    message: string,
  ) {
    super(`Provisioning step "${step}" failed: ${message}`);
  }
}
