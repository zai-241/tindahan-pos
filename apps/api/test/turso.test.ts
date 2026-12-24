import { describe, expect, it } from 'vitest';
import { TursoProvider } from '../src/db/tursoProvider.js';
import { loadEnv } from '../src/env.js';

const TENANT = '0f8fad5b-d9cb-469f-a165-70867728950e';
const HOST = `t-${TENANT}-acme.aws-ap-northeast-1.turso.io`;

/** Fake Turso Platform API that records every call. No network. */
function fakeTurso(existing = new Set<string>()) {
  const calls: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, auth: new Headers(init.headers).get('authorization'), body });
    const name = /databases\/?([^/]*)$/.exec(url)?.[1] || (body as { name?: string })?.name || '';
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    if (method === 'POST') {
      if (existing.has(name)) return json(409, { error: `database with name ${name} already exists` });
      existing.add(name);
      return json(200, { database: { DbId: 'x', Hostname: `${name}-acme.aws-ap-northeast-1.turso.io`, Name: name } });
    }
    if (!existing.has(name)) return json(404, { error: `could not find database with name ${name}` });
    if (method === 'GET') return json(200, { database: { Name: name, Hostname: `${name}-acme.aws-ap-northeast-1.turso.io` } });
    existing.delete(name);
    return json(200, { database: name });
  }) as typeof fetch;
  const provider = new TursoProvider({ apiToken: 'platform-token', org: 'acme', group: 'tenants', dbAuthToken: 'group-token', fetch: fetchImpl });
  return { provider, calls, existing };
}

describe('Turso tenant database provider', () => {
  it('creates t-<tenant id> in the configured group and stores only the hostname', async () => {
    const { provider, calls } = fakeTurso();
    const { location } = await provider.create(TENANT);
    expect(location).toBe(HOST);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://api.turso.tech/v1/organizations/acme/databases',
      auth: 'Bearer platform-token',
      body: { name: `t-${TENANT}`, group: 'tenants' },
    });
    expect(location).not.toContain('token');
  });

  it('is safe to retry: a 409 looks the existing database up instead of failing', async () => {
    const { provider, calls } = fakeTurso(new Set([`t-${TENANT}`]));
    expect((await provider.create(TENANT)).location).toBe(HOST);
    expect(calls.map((c) => c.method)).toEqual(['POST', 'GET']);
  });

  it('exists() and remove() use the database name, and a missing database is not an error', async () => {
    const { provider } = fakeTurso();
    const { location } = await provider.create(TENANT);
    expect(await provider.exists(location)).toBe(true);
    await provider.remove(location);
    expect(await provider.exists(location)).toBe(false);
    await expect(provider.remove(location)).resolves.toBeUndefined();
  });

  it('refuses locations that are not this org’s tenant databases', () => {
    const { provider } = fakeTurso();
    for (const bad of [
      'evil.example.com',
      `t-${TENANT}-otherorg.turso.io`,
      `t-${TENANT}-acme.turso.io.evil.com`,
      'tenants/0f8fad5b-d9cb-469f-a165-70867728950e.db',
      `libsql://t-${TENANT}-acme.turso.io`,
    ]) {
      expect(() => provider.open(bad), bad).toThrow(/Invalid Turso tenant location/);
    }
    expect(() => provider.open(HOST).close()).not.toThrow();
  });

  it('TENANT_DB_PROVIDER=turso refuses to start without all four settings', () => {
    expect(() => loadEnv({ NODE_ENV: 'test', TENANT_DB_PROVIDER: 'turso', TURSO_ORG: 'acme' })).toThrow(
      /TURSO_API_TOKEN, TURSO_GROUP, TURSO_DB_AUTH_TOKEN/,
    );
  });
});
