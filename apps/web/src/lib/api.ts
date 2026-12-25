import { ensureFreshSignIn } from './auth';
import { session } from './session';

export const API_URL: string = import.meta.env.VITE_API_URL || 'http://localhost:8787';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Machine-readable reason from the API, e.g. "plan_limit", "device_revoked". */
    readonly code?: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
  }
  /** No answer at all: the device or the server is offline. */
  get offline() {
    return this.status === 0;
  }
}

type Auth = 'session' | 'device' | 'none';

/**
 * Calls the API. The server works out which business from the token; we never send it.
 * `timeoutMs`: a connection that is there but doesn't answer counts as offline after this long.
 * `auth`: the staff/owner sign-in (default), this register's device token, or nothing.
 */
export async function api<T>(path: string, init: { method?: string; body?: unknown; auth?: Auth; timeoutMs?: number } = {}): Promise<T> {
  const auth = init.auth ?? 'session';
  if (auth === 'session' && !session.staff()) await ensureFreshSignIn();
  const token = auth === 'session' ? session.token() : auth === 'device' ? session.device()?.token : null;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      ...(init.timeoutMs && 'timeout' in AbortSignal ? { signal: AbortSignal.timeout(init.timeoutMs) } : {}),
    });
  } catch {
    window.dispatchEvent(new CustomEvent('pos:connection', { detail: false }));
    throw new ApiError(0, 'No connection. Check the internet and try again.');
  }
  window.dispatchEvent(new CustomEvent('pos:connection', { detail: true }));
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string } & Record<string, unknown>;
  if (res.status === 401 && auth !== 'none') signedOut(data.code);
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`, data.code, data);
  return data as T;
}

/** A 401 means this sign-in is over. Drop only what the server said is gone. */
function signedOut(code: string | undefined) {
  if (code === 'device_revoked') session.forgetRegister();
  else if (session.staff()) session.lock();
  else if (!session.device()) session.signOut();
}
