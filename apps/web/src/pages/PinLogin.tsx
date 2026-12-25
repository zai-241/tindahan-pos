import { useCallback, useEffect, useState } from 'react';
import { PinPad } from '@/components/PinPad';
import { StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmSheet } from '@/components/ui/Sheet';
import { useWaitingSales } from '@/features/offline';
import { api, ApiError } from '@/lib/api';
import { session, type StaffSession } from '@/lib/session';

interface DeviceScreen {
  businessName: string;
  device: { id: string; name: string };
  staff: { id: string; name: string; role: 'owner' | 'manager' | 'cashier' }[];
}

const ROLE: Record<string, string> = { owner: 'Owner', manager: 'Manager', cashier: 'Cashier' };

/** A registered register with nobody signed in: tap your name, enter your PIN. */
export function PinLogin() {
  const waiting = useWaitingSales();
  const [screen, setScreen] = useState<DeviceScreen | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [who, setWho] = useState<DeviceScreen['staff'][number] | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const load = useCallback(() => {
    setLoadError(null);
    api<DeviceScreen>('/device', { auth: 'device' }).then(setScreen, (e) => setLoadError(e instanceof ApiError ? e : new ApiError(500, String(e))));
  }, []);
  useEffect(load, [load]);

  const submit = async () => {
    if (!who || pin.length < 4 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<StaffSession>('/device/login', { method: 'POST', body: { memberId: who.id, pin }, auth: 'device' });
      session.startStaff(res);
    } catch (err) {
      setPin('');
      setError(err instanceof ApiError ? err.message : 'Could not check the PIN');
    } finally {
      setBusy(false);
    }
  };

  if (!screen) {
    return (
      <main id="main" className="mx-auto max-w-md px-4 py-16">
        {loadError ? (
          <StateView
            kind="error"
            title={loadError.offline ? 'Can’t reach the server' : 'Couldn’t open this register'}
            message={loadError.offline ? 'Signing in with a PIN needs the internet. Sales already made are safe on this device.' : loadError.message}
            action={<Button onClick={load}>Try again</Button>}
          />
        ) : (
          <StateView kind="loading" title="Opening the register" />
        )}
      </main>
    );
  }

  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-3xl flex-col px-4 py-8">
      <header className={who ? 'mx-auto mb-6 w-full max-w-sm' : 'mb-6'}>
        <p className="text-title2 text-fg">{screen.businessName}</p>
        <p className="text-footnote text-fg-muted">Register: {screen.device.name}</p>
        {waiting.length > 0 && (
          <p className="mt-1 text-footnote text-fg">
            {waiting.length === 1 ? '1 sale' : `${waiting.length} sales`} made offline will be sent when someone signs in.
          </p>
        )}
      </header>

      {who ? (
        <Card className="mx-auto w-full max-w-sm space-y-4 p-6">
          <div>
            <h1 className="text-title3 text-fg">Hi, {who.name}</h1>
            <p className="text-footnote text-fg-muted">Enter your PIN to start selling.</p>
          </div>
          <PinPad
            label="Your PIN"
            pin={pin}
            onChange={(p) => {
              setError(null);
              setPin(p);
            }}
            onSubmit={() => void submit()}
            error={error}
          />
          <div className="flex flex-col gap-2">
            <Button size="lg" block onClick={() => void submit()} disabled={pin.length < 4} loading={busy}>
              Sign in
            </Button>
            <Button
              variant="secondary"
              size="lg"
              block
              onClick={() => {
                setWho(null);
                setPin('');
                setError(null);
              }}
            >
              Not {who.name}
            </Button>
          </div>
        </Card>
      ) : (
        <section aria-labelledby="who-title">
          <h1 id="who-title" className="mb-3 text-title3 text-fg">
            Who’s selling?
          </h1>
          {screen.staff.length === 0 ? (
            <StateView kind="empty" title="No one can sign in yet" message="The owner adds staff and their PINs in Manage → Staff, from their own phone." action={<Button onClick={load}>Check again</Button>} />
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {screen.staff.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => setWho(s)}
                    className="pressable flex min-h-[var(--touch-item)] w-full items-center gap-3 rounded-md bg-surface p-4 text-left shadow-1 active:bg-surface-pressed"
                  >
                    <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent-soft text-headline text-accent-text">
                      {initials(s.name)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-headline text-fg">{s.name}</span>
                      <span className="block text-footnote text-fg-muted">{ROLE[s.role]}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <div className="mt-auto pt-10">
        <Button variant="destructive-plain" onClick={() => setConfirmReset(true)}>
          Stop using this device as a register
        </Button>
      </div>
      <ConfirmSheet
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="Stop using this device as a register?"
        description={`${waiting.length ? `Sign in first to send the ${waiting.length === 1 ? 'sale' : `${waiting.length} sales`} made offline: after this, only an owner or manager signing in here by email can send them. ` : ''}This device forgets the business and goes back to the email sign-in. Sales already made stay saved. To remove it from the business too, the owner removes it in Manage → Registers.`}
        confirmLabel="Stop using as register"
        onConfirm={() => session.forgetRegister()}
      />
    </main>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}
