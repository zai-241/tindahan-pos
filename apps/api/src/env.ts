import path from 'node:path';
import { z } from 'zod';

// Load apps/api/.env when present (Node 20.12+). Real deployments set variables directly.
try {
  process.loadEnvFile(path.resolve(process.cwd(), '.env'));
} catch {
  /* no .env file: rely on the process environment */
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8787),
  DATA_DIR: z.string().default('./data'),
  TENANT_DB_PROVIDER: z.enum(['local', 'turso']).default('local'),
  // Turso (production). Tokens stay here, never in the control database.
  TURSO_API_TOKEN: z.string().optional(),
  TURSO_ORG: z.string().optional(),
  TURSO_GROUP: z.string().optional(),
  TURSO_DB_AUTH_TOKEN: z.string().optional(),
  // Control database: a local file under DATA_DIR unless a libSQL URL is given.
  CONTROL_DB_URL: z.string().optional().or(z.literal('')),
  CONTROL_DB_AUTH_TOKEN: z.string().optional(),
  // Signs short-lived manager approvals (discounts, voids). Dev falls back to AUTH_JWT_SECRET.
  APPROVAL_TOKEN_SECRET: z.string().optional(),
  // Signs register (device) tokens and cashier PIN sessions. Dev falls back to AUTH_JWT_SECRET.
  // Changing it signs out every register, so each one must be set up again.
  DEVICE_TOKEN_SECRET: z.string().optional(),
  // Development email sign-in: the API prints a 6-digit code instead of sending an email.
  // Never available in production. Tests may pin the code with DEV_AUTH_FIXED_CODE.
  DEV_AUTH_FIXED_CODE: z.string().regex(/^\d{6}$/).optional().or(z.literal('')),
  AUTH_JWT_SECRET: z.string().optional(),
  AUTH_JWKS_URL: z.string().url().optional().or(z.literal('')),
  AUTH_ISSUER: z.string().optional(),
  AUTH_AUDIENCE: z.string().optional(),
  ADMIN_API_KEY: z.string().optional(),
  TENANT_CONNECTION_CACHE_SIZE: z.coerce.number().int().positive().default(200),
  // Billing. "fake" is a local stand-in for development and tests; production uses PayMongo.
  BILLING_PROVIDER: z.enum(['fake', 'paymongo']).default('fake'),
  PAYMONGO_SECRET_KEY: z.string().optional(),
  // The secret of the webhook endpoint registered in PayMongo (one per test/live mode).
  PAYMONGO_WEBHOOK_SECRET: z.string().optional(),
  // Payment methods offered on PayMongo's hosted checkout page.
  PAYMONGO_METHODS: z.string().default('gcash,paymaya,card,qrph'),
  BILLING_FAKE_WEBHOOK_SECRET: z.string().optional(),
  // The web app's address (where the payment page sends the owner back) and this API's own.
  APP_URL: z.string().url().default('http://localhost:5173'),
  API_PUBLIC_URL: z.string().url().optional().or(z.literal('')),
  // Reminder emails before a trial or paid period ends. Without SMTP_URL none are sent.
  SMTP_URL: z.string().optional().or(z.literal('')),
  EMAIL_FROM: z.string().optional().or(z.literal('')),
  // How often every business is re-checked for trial/period ends (seconds; 0 = off).
  BILLING_SWEEP_SECONDS: z.coerce.number().int().min(0).default(600),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(overrides: Partial<Record<keyof Env, unknown>> = {}): Env {
  const env = EnvSchema.parse({ ...process.env, ...overrides });
  if (env.NODE_ENV === 'production') {
    if (!env.AUTH_JWKS_URL && (!env.AUTH_JWT_SECRET || env.AUTH_JWT_SECRET.length < 32)) {
      throw new Error('Production needs AUTH_JWKS_URL, or an AUTH_JWT_SECRET of at least 32 characters.');
    }
    if (!env.ADMIN_API_KEY || env.ADMIN_API_KEY.length < 24) {
      throw new Error('Production needs an ADMIN_API_KEY of at least 24 characters.');
    }
    if (!env.APPROVAL_TOKEN_SECRET || env.APPROVAL_TOKEN_SECRET.length < 32) {
      throw new Error('Production needs an APPROVAL_TOKEN_SECRET of at least 32 characters.');
    }
    if (!env.DEVICE_TOKEN_SECRET || env.DEVICE_TOKEN_SECRET.length < 32) {
      throw new Error('Production needs a DEVICE_TOKEN_SECRET of at least 32 characters.');
    }
    if (env.DEVICE_TOKEN_SECRET === env.APPROVAL_TOKEN_SECRET) {
      throw new Error('DEVICE_TOKEN_SECRET and APPROVAL_TOKEN_SECRET must be different.');
    }
  }
  if (env.NODE_ENV === 'production') {
    if (env.BILLING_PROVIDER !== 'paymongo') throw new Error('Production needs BILLING_PROVIDER=paymongo.');
    if (!env.APP_URL.startsWith('https://')) throw new Error('Production needs APP_URL on https.');
  }
  if (env.BILLING_PROVIDER === 'paymongo') {
    if (!env.PAYMONGO_SECRET_KEY?.startsWith('sk_')) throw new Error('BILLING_PROVIDER=paymongo needs PAYMONGO_SECRET_KEY (sk_test_... or sk_live_...).');
    if (!env.PAYMONGO_WEBHOOK_SECRET) throw new Error('BILLING_PROVIDER=paymongo needs PAYMONGO_WEBHOOK_SECRET from the webhook you registered.');
    if (env.NODE_ENV === 'production' && env.PAYMONGO_SECRET_KEY.startsWith('sk_test_')) {
      console.warn('[billing] PayMongo is in TEST mode: no real money is collected.');
    }
  }
  if (env.SMTP_URL && !env.EMAIL_FROM) throw new Error('SMTP_URL needs EMAIL_FROM, the address reminders come from.');
  if (env.DEV_AUTH_FIXED_CODE && env.NODE_ENV !== 'test') {
    throw new Error('DEV_AUTH_FIXED_CODE is for automated tests only.');
  }
  if (env.TENANT_DB_PROVIDER === 'turso') {
    const missing = (['TURSO_API_TOKEN', 'TURSO_ORG', 'TURSO_GROUP', 'TURSO_DB_AUTH_TOKEN'] as const).filter((k) => !env[k]);
    if (missing.length) throw new Error(`TENANT_DB_PROVIDER=turso needs ${missing.join(', ')}`);
  }
  return env;
}

/** The key that signs manager approvals. Production requires its own secret (checked above). */
export function approvalSecret(env: Env): string {
  const s = env.APPROVAL_TOKEN_SECRET || env.AUTH_JWT_SECRET;
  if (!s || s.length < 32) throw new Error('Set APPROVAL_TOKEN_SECRET (32+ characters) in apps/api/.env');
  return s;
}

/** The key that signs register and PIN-session tokens. Production requires its own secret. */
export function deviceSecret(env: Env): string {
  const s = env.DEVICE_TOKEN_SECRET || env.AUTH_JWT_SECRET;
  if (!s || s.length < 32) throw new Error('Set DEVICE_TOKEN_SECRET (32+ characters) in apps/api/.env');
  return s;
}

/** Email codes printed by the API instead of sent: development and tests only. */
export function devAuthEnabled(env: Env): boolean {
  return env.NODE_ENV !== 'production' && Boolean(env.AUTH_JWT_SECRET) && !env.AUTH_JWKS_URL;
}

/** The secret that signs the fake provider's webhooks (development and tests only). */
export function fakeWebhookSecret(env: Env): string {
  return env.BILLING_FAKE_WEBHOOK_SECRET || `fake-${env.AUTH_JWT_SECRET ?? 'dev'}`;
}

export function apiPublicUrl(env: Env): string {
  return env.API_PUBLIC_URL || `http://localhost:${env.PORT}`;
}
