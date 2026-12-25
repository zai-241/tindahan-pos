import { useState, type ReactNode } from 'react';
import { useAppData, useOnline } from '@/features/appData';
import { useWaitingSales } from '@/features/offline';
import { useIsPlatformAdmin } from '@/features/platformAdmin';
import { ROLE_LABEL } from '@/features/types';
import { cn } from '@/lib/cn';
import { navigate, useLocation } from '@/lib/router';
import { session } from '@/lib/session';
import { Button } from './ui/Button';
import { GlassBar } from './ui/GlassBar';
import { Banner } from './ui/Banner';
import { ConfirmSheet } from './ui/Sheet';
import { PlanBanner } from './PlanBanner';

const NAV = [
  { href: '/', label: 'Sell', match: (p: string) => p === '/' || p === '/checkout' },
  { href: '/queue', label: 'Queue', match: (p: string) => p === '/queue' },
  { href: '/orders', label: 'Orders', match: (p: string) => p.startsWith('/orders') },
  { href: '/manage', label: 'Manage', match: (p: string) => p.startsWith('/manage') },
];

/** Only for platform admins signed in by email; staff PIN sessions never get it. */
const ADMIN_NAV = { href: '/platform', label: 'Admin', match: (p: string) => p.startsWith('/platform') };

export function NavLink({ href, className, children, ...rest }: { href: string; className?: string; children: ReactNode; 'aria-current'?: 'page' }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(href);
      }}
      className={className}
      {...rest}
    >
      {children}
    </a>
  );
}

const salesWord = (n: number) => `${n} sale${n === 1 ? '' : 's'}`;

/** Top bar (glass chrome) + state banners + page content. */
export function AppShell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const { me, readOnly, mustConnect } = useAppData();
  const online = useOnline();
  const waiting = useWaitingSales(me.tenantId);
  const refused = waiting.filter((s) => s.problem).length;
  const [leaving, setLeaving] = useState(false);
  const leave = () => (me.via === 'staff' ? session.lock() : session.signOut());
  // Signing in needs the server, so leaving while offline would close the shop
  const askToLeave = () => (online && waiting.length === 0 ? leave() : setLeaving(true));
  const { path } = useLocation();
  const nav = useIsPlatformAdmin() ? [...NAV, ADMIN_NAV] : NAV;

  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-sm focus:bg-surface focus:p-3">
        Skip to content
      </a>
      <GlassBar position="top">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-headline text-fg">{me.businessName}</p>
            <p className="truncate text-caption text-fg-muted">
              {me.member.name} · {ROLE_LABEL[me.member.role]}
              {me.device ? ` · ${me.device.name}` : ''}
            </p>
          </div>
          <span
            className={cn(
              'order-2 flex h-8 items-center gap-2 rounded-full px-3 text-footnote font-semibold sm:order-3',
              online ? 'bg-surface text-fg' : 'bg-warning-soft text-fg',
            )}
          >
            <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', online ? 'bg-success' : 'bg-warning')} />
            {online ? 'Online' : 'Offline'}
          </span>
          {me.via === 'staff' ? (
            <Button variant="secondary" className="order-2 px-3 sm:order-4 sm:px-5" onClick={askToLeave} aria-label={`Lock the register (signed in as ${me.member.name})`}>
              Lock
            </Button>
          ) : (
            <Button variant="secondary" className="order-2 px-3 sm:order-4 sm:px-5" onClick={askToLeave}>
              Sign out
            </Button>
          )}
          <nav aria-label="Main" className="order-3 flex w-full gap-1 sm:order-2 sm:w-auto">
            {nav.map((n) => {
              const active = n.match(path);
              return (
                <NavLink
                  key={n.href}
                  href={n.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'pressable flex h-12 min-w-0 flex-1 items-center justify-center rounded-sm px-1 text-footnote font-semibold sm:flex-none sm:px-5 sm:text-body',
                    active ? 'bg-surface text-fg shadow-1' : 'text-fg-muted active:bg-surface-2',
                  )}
                >
                  {n.label}
                </NavLink>
              );
            })}
          </nav>
        </div>
      </GlassBar>
      <main id="main" className={cn('mx-auto w-full max-w-[1400px] px-4 pt-4', wide ? 'pb-8' : 'pb-32')}>
        <div className="space-y-2 empty:hidden [&:not(:empty)]:mb-4">
          {!online && (
            <Banner tone="warning" title={mustConnect ? 'Offline for over a week' : 'Offline: you can keep selling'}>
              {mustConnect
                ? 'Connect once to keep selling. Sales already made are safe on this device.'
                : readOnly
                  ? 'Showing the last saved copy.'
                  : `Sales are kept on this device and sent by themselves when the internet is back.${waiting.length ? ` ${salesWord(waiting.length)} waiting.` : ''}`}
            </Banner>
          )}
          {online && waiting.length > refused && (
            <Banner tone="info" title={`Sending ${salesWord(waiting.length - refused)} made offline`} />
          )}
          {refused > 0 && !path.startsWith('/orders') && (
            <Banner tone="danger" title={`${salesWord(refused)} made offline couldn’t be recorded`} action={<Button variant="secondary" onClick={() => navigate('/orders')}>See orders</Button>} />
          )}
          <PlanBanner />
        </div>
        {children}
      </main>
      <ConfirmSheet
        open={leaving}
        onOpenChange={setLeaving}
        title={me.via === 'staff' ? 'Lock the register?' : 'Sign out?'}
        description={[
          online ? '' : 'You’re offline, and signing back in needs the internet. Nobody can sell here until the connection is back.',
          waiting.length ? `${salesWord(waiting.length)} made offline will stay on this device until someone from ${me.businessName} signs in here again.` : '',
        ].filter(Boolean).join(' ')}
        confirmLabel={me.via === 'staff' ? 'Lock anyway' : 'Sign out anyway'}
        onConfirm={leave}
      />
    </>
  );
}
