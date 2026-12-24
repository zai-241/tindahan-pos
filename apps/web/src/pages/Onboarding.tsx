import { forwardRef, useEffect, useRef, useState } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription } from '@/components/ui/Card';
import { TextField } from '@/components/ui/Field';
import { RadioCards } from '@/components/ui/RadioCards';
import { APP_NAME } from '@/config';
import { featuresSummary, limitsSummary, priceLabel, type Plan } from '@/features/billing';
import { api, ApiError } from '@/lib/api';
import { weakPinReason } from '@/lib/pin';
import { session } from '@/lib/session';

type BusinessType = 'milk_tea' | 'cafe' | 'restaurant' | 'retail';
type YesNo = 'yes' | 'no';

export interface ProvisioningStatus {
  tenantId: string;
  status: string;
  percent: number;
  steps: { id: string; label: string; status: string; error: string | null }[];
}

const STEPS = ['Your business', 'You', 'Tax', 'Menu', 'Plan'] as const;

/**
 * First-run setup for a new owner: five short steps (the last picks the trial plan), then the business is created (its own
 * database) while a progress list shows each stage. Nothing is created until the last step.
 * `resume` shows the progress screen straight away for a signup that was interrupted.
 */
export function Onboarding({ email, resume, onDone }: { email: string | null; resume?: ProvisioningStatus | null; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [type, setType] = useState<BusinessType | null>(null);
  const [ownerName, setOwnerName] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [vat, setVat] = useState<YesNo>('no');
  const [inclusive, setInclusive] = useState<YesNo>('yes');
  const [menu, setMenu] = useState<'sample' | 'empty'>('sample');
  const [planId, setPlanId] = useState<string>('growth');
  const [plans, setPlans] = useState<{ plans: Plan[]; trialDays: number } | null>(null);
  const [plansError, setPlansError] = useState(false);

  useEffect(() => {
    if (resume) return;
    api<{ plans: Plan[]; trialDays: number }>('/account/plans').then(setPlans, () => setPlansError(true));
  }, [resume]);
  const [touched, setTouched] = useState(false);
  const [creating, setCreating] = useState(Boolean(resume));
  const heading = useRef<HTMLHeadingElement>(null);

  // Move focus to each step's heading so screen readers announce the new step.
  useEffect(() => {
    if (!creating) heading.current?.focus();
  }, [step, creating]);

  const pinProblem = pin ? weakPinReason(pin) : 'Choose a PIN';
  const errors: (string | null)[] = [
    name.trim().length < 2 ? 'Enter the business name' : !type ? 'Choose what kind of business it is' : null,
    !ownerName.trim() ? 'Enter your name' : pinProblem ? pinProblem : pin !== pin2 ? 'The two PINs don’t match' : null,
    null,
    null,
    plansError ? 'Couldn’t load the plans. Check the connection and try again.' : !plans ? 'Loading the plans…' : null,
  ];

  const next = () => {
    setTouched(true);
    if (errors[step]) return;
    setTouched(false);
    if (step < STEPS.length - 1) setStep(step + 1);
    else setCreating(true);
  };

  if (creating) {
    return (
      <Creating
        resume={resume ?? null}
        body={
          resume
            ? null
            : {
                businessName: name.trim(),
                businessType: type!,
                ownerName: ownerName.trim(),
                ownerPin: pin,
                tax: { vatRegistered: vat === 'yes', pricesIncludeVat: vat === 'no' || inclusive === 'yes' },
                sampleMenu: menu === 'sample',
                planId,
              }
        }
        onBack={() => setCreating(false)}
        onDone={onDone}
      />
    );
  }

  const error = touched ? errors[step] : null;

  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-xl flex-col px-4 py-8">
      <header className="mb-4 flex items-center justify-between gap-3">
        <p className="text-headline text-fg">{APP_NAME}</p>
        <Button variant="plain" onClick={() => session.signOut()}>
          Sign out
        </Button>
      </header>

      <div className="mb-4">
        <p className="text-footnote font-semibold text-fg-muted">
          Step {step + 1} of {STEPS.length}: {STEPS[step]}
        </p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>
      </div>

      <Card className="space-y-5 p-6">
        {step === 0 && (
          <>
            <StepTitle ref={heading} title="Set up your business" description={email ? `Signed in as ${email}.` : undefined} />
            <TextField label="Business name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Kape ni Juan" autoComplete="organization" />
            <div>
              <p className="mb-2 text-footnote font-semibold text-fg" id="type-label">
                What do you sell?
              </p>
              <RadioCards
                label="What do you sell?"
                columns={2}
                value={type}
                onChange={setType}
                options={[
                  { value: 'milk_tea', label: 'Milk tea & drinks' },
                  { value: 'cafe', label: 'Café' },
                  { value: 'restaurant', label: 'Restaurant' },
                  { value: 'retail', label: 'Store / retail' },
                ]}
              />
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <StepTitle
              ref={heading}
              title="About you"
              description="You’re the owner. Your PIN signs you in on a register and approves discounts and voids. Keep it to yourself."
            />
            <TextField label="Your name" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} maxLength={40} autoComplete="given-name" hint="Shown on receipts and the staff list." />
            <TextField
              label="Owner PIN (4 to 6 digits)"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              hint="Not 1111 or 1234."
            />
            <TextField
              label="Type the PIN again"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={6}
              value={pin2}
              onChange={(e) => setPin2(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
          </>
        )}

        {step === 2 && (
          <>
            <StepTitle ref={heading} title="Tax" description="This decides how totals and receipts show VAT. You can change it later in Manage → Business." />
            <div>
              <p className="mb-2 text-footnote font-semibold text-fg">Is the business VAT-registered?</p>
              <RadioCards
                label="Is the business VAT-registered?"
                value={vat}
                onChange={setVat}
                options={[
                  { value: 'no', label: 'No, not VAT-registered', description: 'Most small shops. No VAT lines on receipts.' },
                  { value: 'yes', label: 'Yes, VAT-registered', description: 'Receipts show VATable sales and VAT.' },
                ]}
              />
            </div>
            {vat === 'yes' && (
              <div>
                <p className="mb-2 text-footnote font-semibold text-fg">Do your menu prices already include VAT?</p>
                <RadioCards
                  label="Do your menu prices already include VAT?"
                  value={inclusive}
                  onChange={setInclusive}
                  options={[
                    { value: 'yes', label: 'Yes, prices include VAT', description: 'A ₱112.00 item is ₱100.00 + ₱12.00 VAT.' },
                    { value: 'no', label: 'No, add VAT on top', description: 'A ₱100.00 item costs ₱112.00 at checkout.' },
                  ]}
                />
              </div>
            )}
            <Banner tone="warning" title="Please check these with your accountant or BIR" live="off">
              The VAT rate (12%) and the Senior/PWD discount (20%, VAT removed first) are starting values, not advice. Receipts from this
              app are not official receipts.
            </Banner>
          </>
        )}

        {step === 3 && (
          <>
            <StepTitle ref={heading} title="Your menu" description="You can add, edit and remove items any time in Manage → Menu." />
            <RadioCards
              label="How do you want to start?"
              value={menu}
              onChange={setMenu}
              options={[
                { value: 'sample', label: 'Start with a sample menu', description: 'Milk tea with sizes, sugar and ice levels and add-ons. Edit or remove it later.' },
                { value: 'empty', label: 'Start empty', description: `A few empty categories for a ${typeLabel(type)}. Add your own items.` },
              ]}
            />
          </>
        )}

        {step === 4 && (
          <>
            <StepTitle
              ref={heading}
              title="Pick a plan to try"
              description={`${plans?.trialDays ?? 14} days free, no card needed. You can switch plans during the trial, and you choose how to pay before it ends.`}
            />
            {plans ? (
              <RadioCards
                label="Plan"
                value={planId}
                onChange={setPlanId}
                options={plans.plans.map((p) => ({
                  value: p.id,
                  label: `${p.name} · ${priceLabel(p, 'monthly')} after the trial`,
                  description: `${limitsSummary(p.limits)}. ${featuresSummary(p.features)}.`,
                }))}
              />
            ) : (
              !plansError && <p className="text-footnote text-fg-muted">Loading the plans…</p>
            )}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-sm bg-surface-2 p-4 text-footnote">
              <dt className="text-fg-muted">Business</dt>
              <dd className="text-fg">{name.trim()}</dd>
              <dt className="text-fg-muted">Owner</dt>
              <dd className="text-fg">{ownerName.trim()}</dd>
              <dt className="text-fg-muted">VAT</dt>
              <dd className="text-fg">{vat === 'yes' ? (inclusive === 'yes' ? 'Registered, prices include VAT' : 'Registered, VAT added on top') : 'Not registered'}</dd>
              <dt className="text-fg-muted">Menu</dt>
              <dd className="text-fg">{menu === 'sample' ? 'Sample menu' : 'Start empty'}</dd>
              <dt className="text-fg-muted">Trial</dt>
              <dd className="text-fg">{plans?.plans.find((p) => p.id === planId)?.name ?? 'Growth'}, free for {plans?.trialDays ?? 14} days</dd>
            </dl>
          </>
        )}

        {error && <Banner tone="danger" title={error} />}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          {step > 0 ? (
            <Button variant="secondary" size="lg" onClick={() => setStep(step - 1)}>
              Back
            </Button>
          ) : (
            <span />
          )}
          <Button size="lg" onClick={next}>
            {step === STEPS.length - 1 ? 'Create my business' : 'Next'}
          </Button>
        </div>
      </Card>
    </main>
  );
}

function typeLabel(t: BusinessType | null) {
  return t === 'cafe' ? 'café' : t === 'restaurant' ? 'restaurant' : t === 'retail' ? 'store' : 'drinks shop';
}

const StepTitle = forwardRef<HTMLHeadingElement, { title: string; description?: string }>(function StepTitle({ title, description }, ref) {
  return (
  <div>
    <h1 ref={ref} tabIndex={-1} className="text-title2 text-fg outline-none">
      {title}
    </h1>
    {description && <CardDescription className="mt-1">{description}</CardDescription>}
  </div>
  );
});

/** Creates the business and shows each stage while it runs (target: under 30 seconds). */
/** Wait until the server finishes a setup that is already running. */
function waitForSetup(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const check = setInterval(() => {
      api<ProvisioningStatus>('/account/provisioning').then(
        (s) => {
          if (s.status !== 'provisioning') clearInterval(check), resolve();
          else if (s.steps.some((x) => x.status === 'failed')) clearInterval(check), reject(new ApiError(500, 'Setup stopped part-way.'));
        },
        () => {},
      );
    }, 800);
  });
}

/** Ask for the business once. If one is already being set up for this account, wait for it. */
async function startRun(body: Record<string, unknown> | null): Promise<void> {
  if (!body) return waitForSetup();
  try {
    await api<{ tenantId: string }>('/account/businesses', { method: 'POST', body });
  } catch (e) {
    if (e instanceof ApiError && e.code === 'signup_in_progress') return waitForSetup();
    throw e;
  }
}

function Creating({
  body,
  resume,
  onBack,
  onDone,
}: {
  body: Record<string, unknown> | null;
  resume: ProvisioningStatus | null;
  onBack: () => void;
  onDone: () => void;
}) {
  const [status, setStatus] = useState<ProvisioningStatus | null>(resume);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The create request is sent once per attempt and shared, so re-running this effect
  // (React does that in development) never asks the server for a second business.
  const started = useRef<{ attempt: number; run: Promise<unknown> } | null>(null);

  useEffect(() => {
    let alive = true;
    const poll = setInterval(() => {
      api<ProvisioningStatus>('/account/provisioning').then((s) => alive && setStatus(s), () => {});
    }, 400);
    if (started.current?.attempt !== attempt) started.current = { attempt, run: startRun(body) };
    const run = started.current.run;
    Promise.resolve(run).then(
      async () => {
        const s = await api<ProvisioningStatus>('/account/provisioning').catch(() => null);
        if (!alive) return;
        if (s) setStatus(s);
        setDone(true);
      },
      (err) => {
        if (!alive) return;
        setError(err instanceof ApiError ? err.message : 'Setup stopped part-way.');
      },
    );
    return () => {
      alive = false;
      clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const steps = status?.steps ?? [];
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center px-4 py-8">
      <Card className="space-y-5 p-6">
        <div>
          <h1 className="text-title2 text-fg" tabIndex={-1}>
            {done ? 'Your business is ready' : error ? 'Setup stopped' : 'Setting up your business'}
          </h1>
          <CardDescription className="mt-1">
            {done ? 'Your own private database is ready. Next: add your staff and set up your registers.' : 'This takes a few seconds. Please keep this page open.'}
          </CardDescription>
        </div>
        <ol className="space-y-2" aria-live="polite">
          {(steps.length ? steps : PLACEHOLDER).map((s) => {
            const state = done ? 'done' : s.status;
            return (
              <li key={s.id} className="flex min-h-10 items-center gap-3">
                <StepMark state={state} />
                <span className={state === 'pending' ? 'text-body text-fg-muted' : 'text-body text-fg'}>{s.label}</span>
                <span className="sr-only">{state === 'done' ? '(done)' : state === 'running' ? '(in progress)' : state === 'failed' ? '(failed)' : '(waiting)'}</span>
              </li>
            );
          })}
        </ol>
        {error && (
          <Banner tone="danger" title={error}>
            Nothing is lost. Trying again continues where it stopped.
          </Banner>
        )}
        {done ? (
          <Button size="lg" block onClick={onDone}>
            Open my store
          </Button>
        ) : error ? (
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button size="lg" block onClick={() => (setError(null), setAttempt((a) => a + 1))}>
              Try again
            </Button>
            {body && (
              <Button variant="secondary" size="lg" block onClick={onBack}>
                Back to the answers
              </Button>
            )}
          </div>
        ) : null}
      </Card>
    </main>
  );
}

const PLACEHOLDER = [
  { id: 'register', label: 'Registering your business', status: 'running', error: null },
  { id: 'create_database', label: 'Creating your private database', status: 'pending', error: null },
  { id: 'migrate', label: 'Setting up tables', status: 'pending', error: null },
  { id: 'seed', label: 'Adding starter settings', status: 'pending', error: null },
  { id: 'link_owner', label: 'Linking your owner account', status: 'pending', error: null },
  { id: 'activate', label: 'Finishing up', status: 'pending', error: null },
];

function StepMark({ state }: { state: string }) {
  if (state === 'done')
    return (
      <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-full bg-success text-on-success">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
          <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  if (state === 'failed')
    return (
      <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-full bg-danger text-on-danger text-footnote font-bold">
        !
      </span>
    );
  if (state === 'running')
    return <span aria-hidden="true" className="h-7 w-7 animate-spin rounded-full border-[3px] border-accent border-t-transparent motion-reduce:animate-none" />;
  return <span aria-hidden="true" className="h-7 w-7 rounded-full border-2 border-separator" />;
}
