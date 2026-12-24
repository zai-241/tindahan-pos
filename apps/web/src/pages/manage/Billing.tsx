import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription, CardTitle, GroupedList, ListRow } from '@/components/ui/Card';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ConfirmSheet } from '@/components/ui/Sheet';
import { useAppData } from '@/features/appData';
import {
  daysWord,
  featuresSummary,
  limitsSummary,
  overSummary,
  priceLabel,
  priceOf,
  shortDate,
  type BillingInterval,
  type BillingStatus,
  type Plan,
} from '@/features/billing';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatPeso } from '@/lib/money';
import { navigate, useLocation } from '@/lib/router';

interface Payment {
  id: string;
  plan_id: string;
  plan_name: string;
  billing_interval: BillingInterval;
  amount_centavos: number;
  kind: 'checkout' | 'auto_start' | 'renewal';
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'mismatch';
  method: string | null;
  credit_days: number;
  period_start: string | null;
  period_end: string | null;
  created_at: string;
  paid_at: string | null;
}

interface BillingPage extends BillingStatus {
  plans: Plan[];
  payments: Payment[];
  settings: { trialDays: number; graceDays: number };
  provider: 'fake' | 'paymongo';
}

interface Quote {
  amountCentavos: number;
  kind: 'new_period' | 'extend' | 'upgrade' | 'after_trial';
  periodStart: string;
  periodEnd: string;
  creditDays: number;
  creditCentavos: number;
}

const METHOD: Record<string, string> = { gcash: 'GCash', paymaya: 'Maya', maya: 'Maya', card: 'Card', qrph: 'QR Ph' };
const STATUS_TEXT: Record<Payment['status'], string> = { pending: 'Waiting', paid: 'Paid', failed: 'Failed', expired: 'Expired', mismatch: 'Needs checking' };

/** Manage → Plan (owner only): the plan, paying for it, changing or canceling it, past payments. */
export function Billing() {
  const { reload } = useAppData();
  const { query } = useLocation();
  const [page, setPage] = useState<BillingPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'neutral' | 'info' | 'danger'; title: string; body?: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setPage(await api<BillingPage>('/api/billing'));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load your plan.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Back from the payment page: wait for the provider's confirmation (a webhook) to land.
  const paymentId = query.get('payment');
  const canceled = query.get('canceled') === '1';
  // Latest loaders in a ref, so the poll below depends only on the payment it is watching.
  const loaders = useRef({ load, reload });
  loaders.current = { load, reload };
  useEffect(() => {
    if (!paymentId) return;
    if (canceled) {
      setNotice({ tone: 'neutral', title: 'Payment canceled', body: 'Nothing was charged.' });
      navigate('/manage/billing', { replace: true });
      return;
    }
    setNotice({ tone: 'info', title: 'Checking your payment…', body: 'This takes a few seconds.' });
    let tries = 0;
    const timer = setInterval(async () => {
      tries++;
      try {
        const { payment } = await api<{ payment: Payment }>(`/api/billing/payments/${paymentId}`);
        if (payment.status === 'paid') {
          clearInterval(timer);
          setNotice({
            tone: 'success',
            title: 'Payment received',
            body: `${formatPeso(payment.amount_centavos)} for ${payment.billing_interval === 'yearly' ? 'a year' : 'a month'}. Paid through ${shortDate(payment.period_end)}.`,
          });
          await Promise.all([loaders.current.load(), loaders.current.reload()]);
          navigate('/manage/billing', { replace: true });
        } else if (payment.status !== 'pending' || tries >= 15) {
          clearInterval(timer);
          setNotice(
            payment.status === 'mismatch'
              ? { tone: 'danger', title: 'We couldn’t match this payment', body: 'The amount didn’t match. Nothing changed; contact support.' }
              : { tone: 'info', title: 'Still waiting for the payment provider', body: 'If you paid, this page updates once they confirm. You won’t be charged twice.' },
          );
          navigate('/manage/billing', { replace: true });
        }
      } catch {
        if (tries >= 15) clearInterval(timer);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [paymentId, canceled]);

  const refresh = async (msg?: { tone: 'success' | 'neutral'; title: string; body?: string }) => {
    if (msg) setNotice(msg);
    await Promise.all([load(), reload()]);
  };

  if (error) return <StateView kind="error" title="Couldn’t load your plan" message={error} action={<Button onClick={load}>Try again</Button>} />;
  if (!page) return <StateView kind="loading" title="Loading your plan" />;

  if (!page.hasPlan) {
    return (
      <Card>
        <CardTitle>Plan</CardTitle>
        <CardDescription className="mt-1">This business was set up by the platform team and has no plan to pay for. Nothing is limited.</CardDescription>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {notice && (
        <Banner tone={notice.tone} title={notice.title}>
          {notice.body}
        </Banner>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="space-y-4">
          <CurrentPlan page={page} onChanged={refresh} />
          <History payments={page.payments} />
        </div>
        <ChoosePlan page={page} onChanged={refresh} />
      </div>
    </div>
  );
}

function CurrentPlan({ page, onChanged }: { page: BillingPage; onChanged: (m?: { tone: 'success' | 'neutral'; title: string; body?: string }) => Promise<void> }) {
  const [confirm, setConfirm] = useState<'cancel' | 'auto' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, msg: { tone: 'success' | 'neutral'; title: string; body?: string }) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged(msg);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const plan = page.plan!;
  const days = page.daysLeft ?? 0;
  const line =
    page.access === 'read_only'
      ? `Read-only since ${shortDate(page.graceEndsAt)}. Pay to sell again.`
      : page.access === 'canceled'
        ? `Canceled. Ended on ${shortDate(page.paidThrough)}.`
        : page.status === 'trialing'
          ? `Free trial until ${shortDate(page.trialEndsAt)} (${daysWord(Math.max(days, 0))} left).`
          : page.status === 'past_due'
            ? `Payment overdue. Selling stops on ${shortDate(page.graceEndsAt)}.`
            : `Paid through ${shortDate(page.paidThrough)} (${daysWord(Math.max(days, 0))} left).`;

  return (
    <Card className="space-y-4">
      <div>
        <p className="text-footnote font-semibold uppercase tracking-wide text-fg-muted">Your plan</p>
        <h2 className="text-title2 text-fg">{plan.name}</h2>
        <p className="mt-1 text-body text-fg">{line}</p>
        <p className="mt-1 text-footnote text-fg-muted">
          {page.renewal === 'auto'
            ? `Renews automatically with Maya, ${priceLabel(plan, page.interval ?? 'monthly')}.`
            : page.status === 'trialing'
              ? 'No card needed for the trial.'
              : 'You pay each period on PayMongo’s page.'}
        </p>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-sm bg-surface-2 p-4 text-footnote">
        <dt className="text-fg-muted">Registers</dt>
        <dd className="text-fg">{usageText(page.usage.devices, plan.limits.devices)}</dd>
        <dt className="text-fg-muted">Staff</dt>
        <dd className="text-fg">{usageText(page.usage.users, plan.limits.users)}</dd>
        <dt className="text-fg-muted">Menu items</dt>
        <dd className="text-fg">{usageText(page.usage.items, plan.limits.items)}</dd>
      </dl>

      {page.over.length > 0 && (
        <Banner tone="warning" title={`Over the ${plan.name} plan`} live="off">
          {overSummary(page.over)}. Nothing was removed and everything keeps working, but you can’t add more until you’re under the limit or upgrade.
        </Banner>
      )}

      {page.pendingPlan && (
        <Banner
          tone="neutral"
          title={`Moving to ${page.pendingPlan.name} on ${shortDate(page.paidThrough)}`}
          live="off"
          action={
            <Button variant="secondary" loading={busy} onClick={() => run(() => api('/api/billing/change-plan', { method: 'POST', body: { planId: plan.id } }), { tone: 'success', title: `You’ll stay on ${plan.name}` })}>
              Keep {plan.name}
            </Button>
          }
        />
      )}

      {page.cancelAtPeriodEnd && page.access === 'full' && (
        <Banner
          tone="neutral"
          title={`Canceled: ends on ${shortDate(page.paidThrough)}`}
          live="off"
          action={
            <Button variant="secondary" loading={busy} onClick={() => run(() => api('/api/billing/resume', { method: 'POST' }), { tone: 'success', title: 'Your plan continues' })}>
              Undo
            </Button>
          }
        />
      )}

      {error && <Banner tone="danger" title={error} />}

      <div className="flex flex-wrap gap-2">
        {page.renewal === 'auto' && (
          <Button variant="secondary" onClick={() => setConfirm('auto')}>
            Turn off auto-renew
          </Button>
        )}
        {!page.cancelAtPeriodEnd && page.access === 'full' && (
          <Button variant="destructive-plain" onClick={() => setConfirm('cancel')}>
            Cancel plan
          </Button>
        )}
      </div>

      <ConfirmSheet
        open={confirm === 'cancel'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Cancel your plan?"
        description={`Everything keeps working until ${shortDate(page.paidThrough)}. After that the business becomes read-only: no selling, but orders and receipts stay. Nothing is refunded or deleted, and you can pay again any time.`}
        confirmLabel="Cancel plan"
        onConfirm={() => run(() => api('/api/billing/cancel', { method: 'POST' }), { tone: 'neutral', title: 'Plan canceled', body: `It ends on ${shortDate(page.paidThrough)}.` })}
      />
      <ConfirmSheet
        open={confirm === 'auto'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Turn off Maya auto-renew?"
        description={`Your plan stays as it is until ${shortDate(page.paidThrough)}. After that you pay each period on PayMongo’s page.`}
        confirmLabel="Turn off auto-renew"
        onConfirm={() => run(() => api('/api/billing/auto-renew', { method: 'DELETE' }), { tone: 'neutral', title: 'Auto-renew is off' })}
      />
    </Card>
  );
}

const usageText = (used: number, limit: number | null) => (limit === null ? `${used} (no limit)` : `${used} of ${limit}`);

function ChoosePlan({ page, onChanged }: { page: BillingPage; onChanged: (m?: { tone: 'success' | 'neutral'; title: string; body?: string }) => Promise<void> }) {
  const current = page.plan!;
  const [interval, setInterval_] = useState<BillingInterval>(page.interval ?? 'monthly');
  const [selected, setSelected] = useState<string>(current.id);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<{ code?: string; message: string } | null>(null);
  const [busy, setBusy] = useState<'pay' | 'auto' | 'switch' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const plan = page.plans.find((p) => p.id === selected) ?? current;

  useEffect(() => {
    let live = true;
    setQuote(null);
    setQuoteError(null);
    api<Quote>(`/api/billing/quote?planId=${encodeURIComponent(selected)}&interval=${interval}`).then(
      (q) => live && setQuote(q),
      (e) => live && setQuoteError(e instanceof ApiError ? { code: e.code, message: e.message } : { message: 'Could not price this plan.' }),
    );
    return () => {
      live = false;
    };
  }, [selected, interval, page.paidThrough, page.plan?.id]);

  const go = async (kind: 'pay' | 'auto') => {
    setBusy(kind);
    setError(null);
    try {
      const { url } = await api<{ url: string }>(kind === 'pay' ? '/api/billing/checkout' : '/api/billing/auto-renew', { method: 'POST', body: { planId: plan.id, interval } });
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not open the payment page. Try again.');
      setBusy(null);
    }
  };

  const switchPlan = async () => {
    setBusy('switch');
    setError(null);
    try {
      const r = await api<{ applied: 'now' | 'at_period_end' }>('/api/billing/change-plan', { method: 'POST', body: { planId: plan.id } });
      await onChanged(
        r.applied === 'now'
          ? { tone: 'success', title: `You’re now on ${plan.name}`, body: page.status === 'trialing' ? 'Still free until the trial ends.' : undefined }
          : { tone: 'success', title: `${plan.name} starts on ${shortDate(page.paidThrough)}`, body: 'You keep your current plan until then.' },
      );
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not change the plan.');
    } finally {
      setBusy(null);
    }
  };

  const trialing = page.status === 'trialing';
  const downgradeLater = quoteError?.code === 'downgrade_at_period_end';
  const autoOn = page.renewal === 'auto' && page.status !== 'past_due';
  const yearlySaving = (p: Plan) => p.priceMonthlyCentavos * 12 - p.priceYearlyCentavos;

  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>{page.access === 'full' ? 'Change or pay for a plan' : 'Pay to sell again'}</CardTitle>
        <CardDescription className="mt-1">Prices in pesos. Yearly costs 10 months: 2 months free.</CardDescription>
      </div>
      <SegmentedControl
        label="Billing period"
        value={interval}
        onChange={setInterval_}
        segments={[
          { value: 'monthly', label: 'Monthly' },
          { value: 'yearly', label: 'Yearly' },
        ]}
      />

      <div role="radiogroup" aria-label="Plans" className="grid gap-2">
        {page.plans.map((p) => {
          const on = p.id === selected;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setSelected(p.id)}
              className={cn('pressable flex min-h-20 items-start gap-3 rounded-md border-2 bg-surface px-4 py-3 text-left shadow-1', on ? 'border-accent' : 'border-separator')}
            >
              <span aria-hidden="true" className={cn('mt-1 grid h-6 w-6 shrink-0 place-items-center rounded-full border-2', on ? 'border-accent bg-accent text-on-accent' : 'border-fg-muted')}>
                {on && '✓'}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="text-headline text-fg">
                    {p.name}
                    {p.id === current.id && <span className="ml-2 rounded-full bg-surface-2 px-2 py-0.5 text-caption font-semibold text-fg">Current</span>}
                  </span>
                  <span className="text-headline text-fg tabular">{priceLabel(p, interval)}</span>
                </span>
                <span className="mt-1 block text-footnote text-fg">{limitsSummary(p.limits)}</span>
                <span className="block text-footnote text-fg-muted">{featuresSummary(p.features)}</span>
                {interval === 'yearly' && yearlySaving(p) > 0 && <span className="block text-footnote text-success-text">You save {formatPeso(yearlySaving(p))} a year</span>}
              </span>
            </button>
          );
        })}
      </div>

      <div className="rounded-sm bg-surface-2 p-4 text-body text-fg" aria-live="polite">
        {downgradeLater ? (
          <p>
            {plan.name} is cheaper, so it starts when your paid time ends on {shortDate(page.paidThrough)}. Your registers, staff and menu stay as they are.
          </p>
        ) : quoteError ? (
          <p>{quoteError.message}</p>
        ) : !quote ? (
          <p className="text-fg-muted">Working out the price…</p>
        ) : (
          <>
            <p className="text-title3 tabular">{formatPeso(quote.amountCentavos)}</p>
            <p className="mt-1">
              {quote.kind === 'after_trial'
                ? `Your trial continues. Paid time runs ${shortDate(quote.periodStart)} to ${shortDate(quote.periodEnd)}.`
                : quote.kind === 'extend'
                  ? `Added after your current paid time: ${shortDate(quote.periodStart)} to ${shortDate(quote.periodEnd)}.`
                  : quote.kind === 'upgrade'
                    ? `${plan.name} starts now, until ${shortDate(quote.periodEnd)}.`
                    : `${plan.name} from now until ${shortDate(quote.periodEnd)}.`}
            </p>
            {quote.creditDays > 0 && (
              <p className="mt-1 text-footnote text-fg-muted">
                Includes {daysWord(quote.creditDays)} for the unused {formatPeso(quote.creditCentavos)} of your {current.name} time.
              </p>
            )}
          </>
        )}
      </div>

      {error && <Banner tone="danger" title={error} />}

      <div className="flex flex-col gap-2">
        {trialing && plan.id !== current.id && (
          <Button size="lg" variant="tinted" loading={busy === 'switch'} onClick={switchPlan}>
            Switch to {plan.name} (free during the trial)
          </Button>
        )}
        {downgradeLater ? (
          page.pendingPlan?.id === plan.id ? null : (
            <Button size="lg" loading={busy === 'switch'} onClick={switchPlan}>
              Switch to {plan.name} on {shortDate(page.paidThrough)}
            </Button>
          )
        ) : (
          <>
            <Button size="lg" disabled={!quote || autoOn} loading={busy === 'pay'} onClick={() => go('pay')}>
              {quote ? `Pay ${formatPeso(priceOf(plan, interval))} with GCash, Maya or card` : 'Pay'}
            </Button>
            {page.renewal !== 'auto' && (
              <Button size="lg" variant="secondary" disabled={!quote} loading={busy === 'auto'} onClick={() => go('auto')}>
                Pay with Maya and auto-renew
              </Button>
            )}
          </>
        )}
      </div>
      <p className="text-footnote text-fg-muted">
        {autoOn
          ? 'Auto-renew is on, so Maya is charged each period. Turn it off to pay another way.'
          : 'You pay on PayMongo’s secure page; this app never sees your card or wallet details. Auto-renew works with Maya only; GCash and cards pay one period at a time.'}
        {page.provider === 'fake' && ' Test mode: no real money moves.'}
      </p>
    </Card>
  );
}

function History({ payments }: { payments: Payment[] }) {
  if (payments.length === 0) return null;
  return (
    <GroupedList header="Payments">
      {payments.map((p) => (
        <ListRow
          key={p.id}
          title={
            <span className="flex justify-between gap-3">
              <span>
                {p.plan_name}, {p.billing_interval === 'yearly' ? '1 year' : '1 month'}
              </span>
              <span className="tabular">{formatPeso(p.amount_centavos)}</span>
            </span>
          }
          detail={`${STATUS_TEXT[p.status]} · ${shortDate(p.paid_at ?? p.created_at)}${p.method ? ` · ${METHOD[p.method] ?? p.method}` : ''}${p.kind === 'renewal' ? ' · auto-renew' : ''}${p.credit_days ? ` · +${daysWord(p.credit_days)} credit` : ''}`}
        />
      ))}
    </GroupedList>
  );
}
