import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, API_URL, ApiError } from '@/lib/api';
import { NO_BILLING, type BillingStatus } from './billing';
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
}

const Ctx = createContext<AppData | null>(null);

type State = { kind: 'loading' } | { kind: 'error'; error: ApiError } | { kind: 'ready'; me: Me; settings: Settings; menu: Menu; billing: BillingStatus };

/** Loads who is signed in, the business settings and the menu, once per session. */
export function AppDataProvider({ children, fallback }: { children: ReactNode; fallback: (s: Exclude<State, { kind: 'ready' }>, retry: () => void) => ReactNode }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const load = useCallback(async () => {
    try {
      const [me, settings, raw, billing] = await Promise.all([
        api<Me>('/api/me'),
        api<Settings>('/api/settings'),
        api<RawCatalog>('/api/catalog'),
        // An older API without billing must not stop the shop from opening.
        api<BillingStatus>('/api/billing/status').catch(() => NO_BILLING),
      ]);
      setState({ kind: 'ready', me, settings, menu: buildMenu(raw), billing });
    } catch (err) {
      setState({ kind: 'error', error: err instanceof ApiError ? err : new ApiError(500, String(err)) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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

/**
 * Online / offline, from the browser plus every API call's outcome, re-checked every 15 s
 * while offline. Selling offline comes with the device database in Phase 5.
 */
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
