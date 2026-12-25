import type { Migration } from '../db/migrate.js';

/**
 * The control database belongs to the platform. It knows who the tenants are, what they pay
 * for and where their database lives. It never stores a tenant's sales, menu or customers.
 */
export const controlMigrations: Migration[] = [
  {
    version: 1,
    name: 'control_init',
    up: [
      `CREATE TABLE tenants (
         id TEXT PRIMARY KEY,
         slug TEXT NOT NULL UNIQUE,
         business_name TEXT NOT NULL,
         business_type TEXT NOT NULL CHECK (business_type IN ('milk_tea','cafe','restaurant','retail')),
         status TEXT NOT NULL CHECK (status IN ('provisioning','active','read_only','canceled','deleted')),
         support_access_allowed INTEGER NOT NULL DEFAULT 0 CHECK (support_access_allowed IN (0,1)),
         created_at TEXT NOT NULL,
         canceled_at TEXT,
         read_only_until TEXT,
         deleted_at TEXT
       )`,

      `CREATE TABLE users (
         id TEXT PRIMARY KEY,
         auth_subject TEXT NOT NULL UNIQUE,
         email TEXT,
         created_at TEXT NOT NULL
       )`,

      `CREATE TABLE tenant_members (
         tenant_id TEXT NOT NULL REFERENCES tenants(id),
         user_id TEXT NOT NULL REFERENCES users(id),
         role TEXT NOT NULL CHECK (role IN ('owner','manager','cashier')),
         created_at TEXT NOT NULL,
         PRIMARY KEY (tenant_id, user_id)
       )`,
      `CREATE INDEX tenant_members_user ON tenant_members(user_id)`,

      // Where each tenant's database lives and which schema version it is on.
      `CREATE TABLE tenant_databases (
         tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
         provider TEXT NOT NULL,
         location TEXT,
         schema_version INTEGER NOT NULL DEFAULT 0,
         state TEXT NOT NULL CHECK (state IN ('pending','ready','failed','deleted')),
         last_error TEXT,
         last_migrated_at TEXT,
         last_backup_at TEXT,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL
       )`,

      // Provisioning progress, one row per step, so signup can show progress and resume.
      `CREATE TABLE provisioning_steps (
         tenant_id TEXT NOT NULL REFERENCES tenants(id),
         step TEXT NOT NULL,
         position INTEGER NOT NULL,
         status TEXT NOT NULL CHECK (status IN ('pending','running','done','failed')),
         started_at TEXT,
         finished_at TEXT,
         error TEXT,
         PRIMARY KEY (tenant_id, step)
       )`,

      // Plans are data, edited by the super-admin (Phase 4). Prices in centavos.
      `CREATE TABLE plans (
         id TEXT PRIMARY KEY,
         name TEXT NOT NULL,
         price_monthly_centavos INTEGER NOT NULL CHECK (price_monthly_centavos >= 0),
         price_yearly_centavos INTEGER NOT NULL CHECK (price_yearly_centavos >= 0),
         limits_json TEXT NOT NULL,
         features_json TEXT NOT NULL,
         active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL
       )`,

      `CREATE TABLE subscriptions (
         id TEXT PRIMARY KEY,
         tenant_id TEXT NOT NULL REFERENCES tenants(id),
         plan_id TEXT NOT NULL REFERENCES plans(id),
         status TEXT NOT NULL CHECK (status IN ('trialing','active','past_due','canceled')),
         billing_interval TEXT NOT NULL CHECK (billing_interval IN ('monthly','yearly')),
         trial_ends_at TEXT,
         current_period_end TEXT,
         grace_ends_at TEXT,
         provider TEXT,
         provider_ref TEXT,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL
       )`,
      `CREATE INDEX subscriptions_tenant ON subscriptions(tenant_id)`,

      // provider_event_id is UNIQUE so a replayed webhook is a no-op (idempotency).
      `CREATE TABLE billing_events (
         id TEXT PRIMARY KEY,
         provider TEXT NOT NULL,
         provider_event_id TEXT NOT NULL,
         type TEXT NOT NULL,
         tenant_id TEXT REFERENCES tenants(id),
         payload_json TEXT NOT NULL,
         received_at TEXT NOT NULL,
         processed_at TEXT,
         UNIQUE (provider, provider_event_id)
       )`,

      `CREATE TABLE devices (
         id TEXT PRIMARY KEY,
         tenant_id TEXT NOT NULL REFERENCES tenants(id),
         name TEXT NOT NULL,
         registered_by TEXT REFERENCES users(id),
         registered_at TEXT NOT NULL,
         last_seen_at TEXT,
         revoked_at TEXT
       )`,
      `CREATE INDEX devices_tenant ON devices(tenant_id)`,

      // One row per tenant-migration run, with the per-tenant report.
      `CREATE TABLE migration_runs (
         id TEXT PRIMARY KEY,
         target_version INTEGER NOT NULL,
         started_at TEXT NOT NULL,
         finished_at TEXT,
         ok_count INTEGER NOT NULL DEFAULT 0,
         failed_count INTEGER NOT NULL DEFAULT 0,
         report_json TEXT
       )`,

      // Platform-level audit: provisioning, deletions, support access, plan changes.
      `CREATE TABLE control_audit (
         id TEXT PRIMARY KEY,
         at TEXT NOT NULL,
         actor TEXT NOT NULL,
         action TEXT NOT NULL,
         tenant_id TEXT,
         detail_json TEXT
       )`,
      `CREATE INDEX control_audit_tenant ON control_audit(tenant_id, at)`,
    ],
  },
  {
    version: 2,
    name: 'self_serve_signup',
    up: [
      // Who started the signup, so a retried or interrupted signup resumes the same business
      // instead of creating a second one.
      `ALTER TABLE tenants ADD COLUMN created_by_subject TEXT`,
      `CREATE INDEX tenants_created_by ON tenants(created_by_subject)`,
    ],
  },
  {
    version: 3,
    name: 'one_signup_per_account',
    up: [
      // A double tap or a retried request must never create a second business (and database)
      // for the same sign-up. Only the marker is cleared on any older duplicates; nothing is deleted.
      `UPDATE tenants SET created_by_subject = NULL
        WHERE created_by_subject IS NOT NULL
          AND rowid NOT IN (SELECT MIN(rowid) FROM tenants WHERE created_by_subject IS NOT NULL GROUP BY created_by_subject)`,
      `DROP INDEX tenants_created_by`,
      `CREATE UNIQUE INDEX tenants_created_by_unique ON tenants(created_by_subject) WHERE created_by_subject IS NOT NULL AND status <> 'deleted'`,
    ],
  },
  {
    version: 4,
    name: 'billing',
    up: [
      // One subscription row per business, updated in place; payments and events keep the history.
      `ALTER TABLE subscriptions ADD COLUMN trial_started_at TEXT`,
      `ALTER TABLE subscriptions ADD COLUMN current_period_start TEXT`,
      `ALTER TABLE subscriptions ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE subscriptions ADD COLUMN canceled_at TEXT`,
      `ALTER TABLE subscriptions ADD COLUMN pending_plan_id TEXT`,
      // 'manual': the owner pays each period on the hosted page. 'auto': Maya is charged each period.
      `ALTER TABLE subscriptions ADD COLUMN renewal TEXT NOT NULL DEFAULT 'manual'`,
      `ALTER TABLE subscriptions ADD COLUMN provider_customer_id TEXT`,
      // What this shop actually pays per period (for MRR); prices edited later do not rewrite it.
      `ALTER TABLE subscriptions ADD COLUMN price_centavos INTEGER`,
      `CREATE UNIQUE INDEX subscriptions_provider_ref ON subscriptions(provider, provider_ref) WHERE provider_ref IS NOT NULL`,

      `ALTER TABLE plans ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE plans ADD COLUMN description TEXT`,

      // Every payment attempt: a hosted checkout for one period, or an auto-renew charge.
      `CREATE TABLE billing_payments (
         id TEXT PRIMARY KEY,
         tenant_id TEXT NOT NULL REFERENCES tenants(id),
         subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
         plan_id TEXT NOT NULL REFERENCES plans(id),
         billing_interval TEXT NOT NULL CHECK (billing_interval IN ('monthly','yearly')),
         amount_centavos INTEGER NOT NULL CHECK (amount_centavos > 0),
         kind TEXT NOT NULL CHECK (kind IN ('checkout','auto_start','renewal')),
         status TEXT NOT NULL CHECK (status IN ('pending','paid','failed','expired','mismatch')),
         provider TEXT NOT NULL,
         provider_ref TEXT,
         checkout_url TEXT,
         method TEXT,
         credit_days INTEGER NOT NULL DEFAULT 0,
         period_start TEXT,
         period_end TEXT,
         note TEXT,
         created_by TEXT,
         created_at TEXT NOT NULL,
         paid_at TEXT
       )`,
      `CREATE UNIQUE INDEX billing_payments_ref ON billing_payments(provider, provider_ref) WHERE provider_ref IS NOT NULL`,
      `CREATE INDEX billing_payments_tenant ON billing_payments(tenant_id, created_at)`,

      // PayMongo plan ids for our plan at a given price (a price change makes a new one).
      `CREATE TABLE provider_plans (
         provider TEXT NOT NULL,
         plan_id TEXT NOT NULL,
         billing_interval TEXT NOT NULL,
         amount_centavos INTEGER NOT NULL,
         provider_plan_id TEXT NOT NULL,
         created_at TEXT NOT NULL,
         PRIMARY KEY (provider, plan_id, billing_interval, amount_centavos)
       )`,

      `CREATE TABLE platform_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `INSERT OR IGNORE INTO platform_settings (key, value, updated_at) VALUES ('trial_days', '14', datetime('now')), ('grace_days', '7', datetime('now'))`,

      // Super-admins sign in by email like everyone else; this table is what makes them admins.
      `CREATE TABLE platform_admins (
         user_id TEXT PRIMARY KEY REFERENCES users(id),
         granted_by TEXT NOT NULL,
         granted_at TEXT NOT NULL
       )`,

      // The three plans Zai confirmed (prices in centavos; yearly = 10 months). Data, not code:
      // the super-admin edits them. Limits: null = unlimited.
      `INSERT OR IGNORE INTO plans (id, name, price_monthly_centavos, price_yearly_centavos, limits_json, features_json, active, sort_order, description, created_at, updated_at) VALUES
        ('starter', 'Starter', 49900, 499000, '{"branches":1,"devices":1,"users":3,"items":200}', '["daily_report"]', 1, 1, 'One counter, daily sales report', datetime('now'), datetime('now')),
        ('growth', 'Growth', 99900, 999000, '{"branches":1,"devices":3,"users":10,"items":null}', '["daily_report","full_reports","csv_export","inventory","shifts"]', 1, 2, 'Up to 3 registers, inventory, shifts, full reports', datetime('now'), datetime('now')),
        ('pro', 'Pro', 199900, 1999000, '{"branches":null,"devices":null,"users":null,"items":null}', '["daily_report","full_reports","csv_export","inventory","shifts","multi_branch","loyalty"]', 1, 3, 'Unlimited branches, registers and staff, loyalty', datetime('now'), datetime('now'))`,
    ],
  },  {
    version: 5,
    name: 'pin_lockouts_and_reminders',
    up: [
      `CREATE TABLE pin_lockouts (
         key TEXT PRIMARY KEY,
         failures INTEGER NOT NULL DEFAULT 0,
         locked_until INTEGER NOT NULL DEFAULT 0,
         lockouts INTEGER NOT NULL DEFAULT 0
       )`,
      // One row per reminder email, so nobody gets the same one twice.
      `CREATE TABLE billing_reminders (
         subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
         ends_at TEXT NOT NULL,
         days INTEGER NOT NULL,
         email TEXT NOT NULL,
         sent_at TEXT NOT NULL,
         PRIMARY KEY (subscription_id, ends_at, days, email)
       )`,
    ],
  },
];
