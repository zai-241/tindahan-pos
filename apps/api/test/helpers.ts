import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Client } from '@libsql/client';
import { createApp } from '../src/app.js';
import { FakeProvider } from '../src/billing/fakeProvider.js';
import { BillingService } from '../src/billing/service.js';
import { ControlRepo, openControlDb } from '../src/control/controlDb.js';
import { LocalFileProvider } from '../src/db/provider.js';
import { loadEnv } from '../src/env.js';
import { createTokenVerifier, mintDevToken } from '../src/routing/auth.js';
import type { ProvisionInput } from '../src/provisioning/provision.js';

/** LocalFileProvider that records every location it opens, so tests can prove isolation. */
export class SpyProvider extends LocalFileProvider {
  opened: string[] = [];
  override open(location: string): Client {
    this.opened.push(location);
    return super.open(location);
  }
}

export const SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789';
export const ADMIN_KEY = 'test-admin-key-0123456789abcdef';

export async function makeHarness() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-test-'));
  const env = loadEnv({
    NODE_ENV: 'test',
    DATA_DIR: dataDir,
    AUTH_JWT_SECRET: SECRET,
    ADMIN_API_KEY: ADMIN_KEY,
    AUTH_JWKS_URL: '',
    DEV_AUTH_FIXED_CODE: '135790', // test value
  });
  const control = new ControlRepo(await openControlDb(dataDir));
  const provider = new SpyProvider(dataDir);
  // A clock the tests can move forward, so trials and paid periods can end on demand.
  let offsetMs = 0;
  const clock = { now: () => new Date(Date.now() + offsetMs), advanceDays: (d: number) => void (offsetMs += d * 86_400_000) };
  const fake = new FakeProvider('http://api.test', 'fake-webhook-secret-for-tests');
  const billing = new BillingService(control, fake, { appUrl: 'http://app.test', clock: clock.now, refreshEveryMs: 0 });
  const { app, connections } = createApp({ env, control, provider, verifier: createTokenVerifier(env), billing });

  const admin = (method: string, url: string, body?: unknown) =>
    app.request(url, {
      method,
      headers: { 'x-admin-key': ADMIN_KEY, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const asUser = async (subject: string, url: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
    app.request(url, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${await mintDevToken(SECRET, subject)}`, ...init.headers },
    });

  /** JSON request as a signed-in user. */
  const call = async (subject: string, method: string, url: string, body?: unknown) =>
    app.request(url, {
      method,
      headers: { authorization: `Bearer ${await mintDevToken(SECRET, subject)}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  /** JSON request with any bearer token (register and PIN-session tokens). */
  const withToken = (token: string, method: string, url: string, body?: unknown) =>
    app.request(url, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const provision = async (slug: string, subject: string, extra: Partial<ProvisionInput> = {}) => {
    const res = await admin('POST', '/admin/tenants', signupBody(slug, subject, extra));
    if (res.status >= 300) throw new Error(`provision failed: ${res.status} ${await res.text()}`);
    return (await res.json()).tenantId as string;
  };

  const openTenant = async (tenantId: string) => {
    const row = await control.getTenantDatabase(tenantId);
    return provider.open(row!.location!);
  };

  const cleanup = () => {
    connections.closeAll();
    control.db.close();
    // Windows may hold SQLite files briefly; leaving a temp dir behind is harmless.
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };

  return { dataDir, env, control, provider, app, connections, admin, asUser, call, withToken, provision, openTenant, cleanup, billing, fake, clock };
}

export function signupBody(slug: string, subject: string, extra: Partial<ProvisionInput> = {}): ProvisionInput {
  return {
    slug,
    businessName: slug.replace(/-/g, ' '),
    businessType: 'milk_tea',
    owner: { subject, email: `${subject}@example.test`, displayName: subject },
    ...extra,
  };
}
