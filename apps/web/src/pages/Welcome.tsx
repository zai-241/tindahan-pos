import { useState } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription } from '@/components/ui/Card';
import { TextField } from '@/components/ui/Field';
import { APP_NAME } from '@/config';
import { AuthError, isDevAuth, requestCode, verifyCode } from '@/lib/auth';

/**
 * Owner and manager sign-in by email code. The same screen signs in an existing owner and
 * starts a new business: after the code, someone without a business goes to the setup wizard.
 * Cashiers never see this; they use the PIN screen on a register.
 */
export function Welcome() {
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof AuthError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-10">
      <h1 className="text-title1 text-fg">{APP_NAME}</h1>
      <p className="mt-1 mb-6 text-body text-fg-muted">Point of sale for your shop. Sign in or start your business.</p>
      <Card className="space-y-4 p-6">
        {step === 'email' ? (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await requestCode(email.trim());
                setStep('code');
              });
            }}
          >
            <div>
              <h2 className="text-title3 text-fg">Sign in with email</h2>
              <CardDescription className="mt-1">For owners and managers. We’ll send you a 6-digit code. New here? This also starts your free setup.</CardDescription>
            </div>
            <TextField
              label="Email"
              type="email"
              autoComplete="email"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
            />
            {error && <Banner tone="danger" title={error} />}
            <Button type="submit" size="lg" block loading={busy} disabled={!/^\S+@\S+\.\S+$/.test(email.trim())}>
              Send code
            </Button>
          </form>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => verifyCode(email.trim(), code));
            }}
          >
            <div>
              <h2 className="text-title3 text-fg">Enter your code</h2>
              <CardDescription className="mt-1">
                We sent a 6-digit code to <strong className="text-fg">{email.trim()}</strong>.
                {isDevAuth && ' (Development: the code is printed in the API console.)'}
              </CardDescription>
            </div>
            <TextField
              label="6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="[&_input]:tabular [&_input]:text-center [&_input]:text-title2 [&_input]:tracking-[0.4em]"
              autoFocus
            />
            {error && <Banner tone="danger" title={error} />}
            <Button type="submit" size="lg" block loading={busy} disabled={code.length !== 6}>
              Sign in
            </Button>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="plain"
                onClick={() => {
                  setCode('');
                  setError(null);
                  setStep('email');
                }}
              >
                Use a different email
              </Button>
              <Button variant="plain" disabled={busy} onClick={() => void run(() => requestCode(email.trim()))}>
                Send a new code
              </Button>
            </div>
          </form>
        )}
      </Card>
    </main>
  );
}
