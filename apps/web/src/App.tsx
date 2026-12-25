import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { StateView } from '@/components/ui/Banner';
import { APP_NAME } from '@/config';
import { AppDataProvider } from '@/features/appData';
import { CartProvider } from '@/features/cart';
import { PlatformAdminContext } from '@/features/platformAdmin';
import { api, ApiError } from '@/lib/api';
import { useLocation } from '@/lib/router';
import { savedCopy, session, useSessionMode } from '@/lib/session';
import { Checkout } from '@/pages/Checkout';
import { DesignKit } from '@/pages/DesignKit';
import { Manage, type Section } from '@/pages/Manage';
import { Onboarding, type ProvisioningStatus } from '@/pages/Onboarding';
import { OrderPage, OrdersList } from '@/pages/Orders';
import { PinLogin } from '@/pages/PinLogin';
import { Platform } from '@/pages/Platform';
import { Queue } from '@/pages/Queue';
import { Sell } from '@/pages/Sell';
import { Welcome } from '@/pages/Welcome';

export function App() {
  const mode = useSessionMode();
  const { path } = useLocation();

  useEffect(() => {
    document.title = APP_NAME;
  }, []);

  if (path === '/design') return <DesignKit />;
  if (mode === 'none') return <Welcome />;
  if (mode === 'register') return <PinLogin />;
  // The super-admin console: an email sign-in; the API decides who is a platform admin.
  if (mode === 'account' && path.startsWith('/platform')) return <Platform />;
  if (mode === 'account') {
    return (
      <AccountGate>
        <StoreApp key="account" />
      </AccountGate>
    );
  }
  // A PIN session: a fresh store per person, so nothing of the last cashier's view lingers.
  return <StoreApp key={session.staff()?.member.id ?? 'staff'} />;
}

function Centered({ children }: { children: ReactNode }) {
  return <main className="mx-auto max-w-md px-4 py-16">{children}</main>;
}

interface Account {
  email: string | null;
  businesses: { tenantId: string; businessName: string; role: string; status: string }[];
  pendingSignup: ProvisioningStatus | null;
  isPlatformAdmin?: boolean;
}

/** Signed in by email: open the business, or run the setup wizard when there is none yet. */
function AccountGate({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const load = useCallback(() => {
    setError(null);
    const key = savedCopy.key('who');
    api<Account>('/account').then(
      (a) => {
        savedCopy.write(key, a);
        setAccount(a);
      },
      (e) => {
        const error = e instanceof ApiError ? e : new ApiError(500, String(e));
        const saved = error.offline ? savedCopy.read<Account>(key) : null;
        if (saved?.businesses.length) setAccount(saved);
        else setError(error);
      },
    );
  }, []);
  useEffect(load, [load]);

  if (error) {
    return (
      <Centered>
        <StateView
          kind="error"
          title={error.offline ? 'Can’t reach the server' : 'Couldn’t sign you in'}
          message={error.message}
          action={
            <div className="flex gap-2">
              <Button onClick={load}>Try again</Button>
              <Button variant="secondary" onClick={() => session.signOut()}>
                Sign out
              </Button>
            </div>
          }
        />
      </Centered>
    );
  }
  if (!account) return <Centered><StateView kind="loading" title="Signing you in" /></Centered>;
  // A platform admin with no shop of their own goes to the console, not the signup wizard.
  if (account.businesses.length === 0 && account.isPlatformAdmin) return <Platform />;
  if (account.businesses.length === 0) {
    return <Onboarding email={account.email} resume={account.pendingSignup} onDone={load} />;
  }
  return <PlatformAdminContext.Provider value={account.isPlatformAdmin === true}>{children}</PlatformAdminContext.Provider>;
}

function StoreApp() {
  const { path, query } = useLocation();
  const orderMatch = /^\/orders\/([0-9a-f-]{36})$/.exec(path);
  const manageMatch = /^\/manage(?:\/(menu|reports|stock|shift|staff|registers|business|billing))?$/.exec(path);
  return (
    <AppDataProvider
      fallback={(s, retry) => (
        <Centered>
          {s.kind === 'loading' ? (
            <StateView kind="loading" title="Opening your store" />
          ) : (
            <StateView
              kind="error"
              title={s.error.offline ? 'Can’t reach the server' : 'Couldn’t open your store'}
              message={s.error.message}
              action={
                <div className="flex gap-2">
                  <Button onClick={retry}>Try again</Button>
                  <Button variant="secondary" onClick={() => (session.staff() ? session.lock() : session.signOut())}>
                    {session.staff() ? 'Lock' : 'Sign out'}
                  </Button>
                </div>
              }
            />
          )}
        </Centered>
      )}
    >
      <CartProvider>
        {path === '/checkout' ? (
          <Checkout />
        ) : path === '/queue' ? (
          <Queue />
        ) : path === '/orders' ? (
          <OrdersList />
        ) : orderMatch ? (
          <OrderPage key={orderMatch[1]} id={orderMatch[1]!} isNew={query.get('new') === '1'} />
        ) : manageMatch ? (
          <Manage section={(manageMatch[1] as Section | undefined) ?? 'menu'} />
        ) : (
          <Sell />
        )}
      </CartProvider>
    </AppDataProvider>
  );
}
