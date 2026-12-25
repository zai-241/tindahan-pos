import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, API_URL, ApiError } from '@/lib/api';
import { savedCopy } from '@/lib/session';
import { NO_BILLING, type BillingStatus } from './billing';
import { savedCopyExpired, sendWaitingSales } from './offline';
import { buildMenu, type Me, type Menu, type RawCatalog, type Settings } from './types';

interface AppData {
  me: Me;
  settings: Settings;
  menu: Menu;
  reload: () => Promise<void>;
  /** The plan: trial, paid time, grace, limits. Drives the plan banner and upgrade prompts. */
  billing: BillingStatus;
  /** Plan lapsed or canceled: reports and receipts work, selling does not. */
  readOnly: boolean;
  /** Too long since this device last reached the server to keep selling on its saved copy. */
  mustConnect: boolean;
}

const Ctx = createContext<AppData | null>(null);

interface Loaded {
  me: Me;
  settings: Settings;
  raw: RawCatalog;
  billing: BillingStatus;
  savedAt: string;
}
type State = { kind: 'loading' } | { kind: 'error'; error: ApiError } | (Omit<Loaded, 'raw'> & { kind: 'ready'; menu: Menu });
const ready = ({ raw, ...rest }: Loaded): State => ({ kind: 'ready', ...rest, menu: buildMenu(raw) });

/**
 * Loads who is signed in, the business settings and the menu. The last good copy stays on the device,
 * so the shop also opens without internet. It is refreshed when the connection comes back and every
 * hour, and sales made offline are sent.
 */
export function AppDataProvider({ children, fallback }: { children: ReactNode; fallback: (s: Exclude<State, { kind: 'ready' }>, retry: () => void) => ReactNode }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const online = useOnline();

  const load = useCallback(async () => {
    // Taken before the answer arrives, so it can't be stored under the next person's name
    const key = savedCopy.key('store');
    try {
      const [me, settings, raw, billing] = await Promise.all([
        api<Me>('/api/me'),
        api<Settings>('/api/settings'),
        api<RawCatalog>('/api/catalog'),
        // An older API without billing must not stop the shop from opening.
        api<BillingStatus>('/api/billing/status').catch(() => NO_BILLING),
      ]);
      const loaded: Loaded = { me, settings, raw, billing, savedAt: new Date().toISOString() };
      savedCopy.write(key, loaded);
      setState(ready(loaded));
    } catch (err) {
      const error = err instanceof ApiError ? err : new ApiError(500, String(err));
      const saved = error.offline || error.status >= 500 ? savedCopy.read<Loaded>(key) : null;
      // A shop that is already open stays open when a refresh doesn't get through
      setState((now) => (now.kind === 'ready' && (error.offline || error.status >= 500) ? now : saved ? ready(saved) : { kind: 'error', error }));
    }
  }, []);

  useEffect(() => {
    if (!online) return;
    const id = setInterval(() => void load(), 60 * 60_000);
    return () => clearInterval(id);
  }, [load, online]);
  useEffect(() => {
    void load();
  }, [load, online]);

  const tenantId = state.kind === 'ready' ? state.me.tenantId : null;
  useEffect(() => {
    if (!tenantId || !online) return;
    const send = () => void sendWaitingSales(tenantId).catch(() => {});
    send();
    const id = setInterval(send, 30_000);
    return () => clearInterval(id);
  }, [tenantId, online]);

  if (state.kind !== 'ready') return <>{fallback(state, () => void load())}</>;
  return (
    <Ctx.Provider
      value={{
        me: state.me,
        settings: state.settings,
        menu: state.menu,
        reload: load,
        billing: state.billing,
        readOnly: state.me.status === 'read_only' || state.me.status === 'canceled' || state.billing.access !== 'full',
        mustConnect: savedCopyExpired(state.savedAt),
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useAppData(): AppData {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAppData outside AppDataProvider');
  return ctx;
}

/** Online / offline, from the browser plus every API call's outcome, re-checked every 15 s while offline. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    const fromApi = (e: Event) => setOnline(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    window.addEventListener('pos:connection', fromApi);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
      window.removeEventListener('pos:connection', fromApi);
    };
  }, []);
  useEffect(() => {
    if (online) return;
    const id = setInterval(() => {
      fetch(`${API_URL}/health`).then(
        () => setOnline(true),
        () => setOnline(false),
      );
    }, 15_000);
    return () => clearInterval(id);
  }, [online]);
  return online;
}
