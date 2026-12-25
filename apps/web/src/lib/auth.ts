import { session } from './session';

/**
 * Email sign-in with a 6-digit code. Two backends, picked by VITE_AUTH_PROVIDER:
 *  - "dev" (default): the API prints the code in its console. Development and tests only.
 *  - "supabase": Supabase Auth email OTP. Needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
 *    (the anon key is public by design). The API verifies Supabase's tokens with its JWKS.
 * The rest of the app only calls these functions.
 */
const PROVIDER = (import.meta.env.VITE_AUTH_PROVIDER as string | undefined) || 'dev';
const API_URL: string = import.meta.env.VITE_API_URL || 'http://localhost:8787';
const SB_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';
const SB_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '';

export const isDevAuth = PROVIDER !== 'supabase';

export class AuthError extends Error {}
class NoConnection extends AuthError {}

async function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  } catch {
    throw new NoConnection('No connection. Check the internet and try again.');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg = (data.error as string) || (data.msg as string) || (data.error_description as string) || 'Sign-in failed';
    throw new AuthError(res.status === 429 ? 'Too many tries. Wait a minute and try again.' : msg);
  }
  return data;
}

export async function requestCode(email: string): Promise<void> {
  if (isDevAuth) {
    await post(`${API_URL}/dev-auth/code`, { email });
  } else {
    await post(`${SB_URL}/auth/v1/otp`, { email, create_user: true }, { apikey: SB_KEY });
  }
}

/** Checks the code and signs in. */
export async function verifyCode(email: string, code: string): Promise<void> {
  if (isDevAuth) {
    const data = await post(`${API_URL}/dev-auth/verify`, { email, code });
    session.signIn(String(data.token));
  } else {
    const data = await post(`${SB_URL}/auth/v1/verify`, { type: 'email', email, token: code }, { apikey: SB_KEY });
    session.signIn(String(data.access_token), String(data.refresh_token ?? ''));
  }
}

/** Seconds until a JWT expires (0 if unreadable or past). */
function secondsLeft(token: string): number {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return payload.exp ? payload.exp - Date.now() / 1000 : Infinity;
  } catch {
    return 0;
  }
}

let refreshing: Promise<void> | null = null;

/** Supabase access tokens last an hour; swap one for a fresh one shortly before it runs out. */
export async function ensureFreshSignIn(): Promise<void> {
  const token = session.account();
  const refresh = session.refreshToken();
  if (isDevAuth || !token || !refresh || secondsLeft(token) > 60) return;
  refreshing ??= post(`${SB_URL}/auth/v1/token?grant_type=refresh_token`, { refresh_token: refresh }, { apikey: SB_KEY })
    .then((d) => session.signIn(String(d.access_token), String(d.refresh_token ?? refresh)))
    .catch((e) => {
      // Being offline doesn't end a sign-in; only the sign-in service refusing it does.
      if (!(e instanceof NoConnection)) session.signOut();
    })
    .finally(() => {
      refreshing = null;
    });
  await refreshing;
}
