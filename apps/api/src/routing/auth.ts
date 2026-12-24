import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import type { Env } from '../env.js';

export interface TokenVerifier {
  /** Returns the auth subject (user id at the identity provider) or throws. */
  verify(token: string): Promise<{ subject: string; email: string | null }>;
}

/**
 * Production: verify against the identity provider's JWKS (Supabase Auth or Clerk).
 * Development and tests: a shared HS256 secret, so tokens can be minted locally.
 * The token only carries the user. The tenant is always resolved on the server.
 */
export function createTokenVerifier(env: Env): TokenVerifier {
  const options = {
    issuer: env.AUTH_ISSUER || undefined,
    audience: env.AUTH_AUDIENCE || undefined,
  };
  if (env.AUTH_JWKS_URL) {
    const jwks = createRemoteJWKSet(new URL(env.AUTH_JWKS_URL));
    return { verify: async (token) => toIdentity((await jwtVerify(token, jwks, options)).payload) };
  }
  if (!env.AUTH_JWT_SECRET) throw new Error('Set AUTH_JWKS_URL or AUTH_JWT_SECRET');
  const secret = new TextEncoder().encode(env.AUTH_JWT_SECRET);
  return {
    verify: async (token) =>
      toIdentity((await jwtVerify(token, secret, { ...options, algorithms: ['HS256'] })).payload),
  };
}

function toIdentity(payload: JWTPayload): { subject: string; email: string | null } {
  if (!payload.sub) throw new Error('token has no subject');
  const email = typeof payload.email === 'string' ? payload.email : null;
  return { subject: payload.sub, email };
}

/** Dev/test only: mint an HS256 token for a subject. */
export async function mintDevToken(secret: string, subject: string, email?: string, ttl = '12h'): Promise<string> {
  return new SignJWT(email ? { email } : {})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(new TextEncoder().encode(secret));
}
