import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FEATURES, LIMIT_KEYS, LIMIT_NOUN, type FeatureKey, type LimitKey } from '@pos/core';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription, CardTitle, GroupedList, ListRow } from '@/components/ui/Card';
import { NavLink } from '@/components/AppShell';
import { SelectField, TextField } from '@/components/ui/Field';
import { GlassBar } from '@/components/ui/GlassBar';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Sheet } from '@/components/ui/Sheet';
import { Toggle } from '@/components/ui/Toggle';
import { APP_NAME } from '@/config';
import { FEATURE_LABELS, shortDate, UNBUILT, type Plan } from '@/features/billing';
import {
  matchesFilter,
  PAYMENT_STATUS_TEXT,
  PAYMENT_STATUSES,
  TENANT_FILTERS,
  type PaymentStatus,
  type PlatformPayment,
  type TenantFilter,
  type TenantRow,
} from '@/features/platform';
import { api, ApiError } from '@/lib/api';
import { formatPeso, parsePeso, pesoInput } from '@/lib/money';
import { session } from '@/lib/session';

type Tab = 'overview' | 'businesses' | 'payments' | 'plans';

interface Overview {
  mrrCentavos: number;
  paying: number;
  trialing: number;
  pastDue: number;
  readOnly: number;
  canceled: number;
  trialConversions: { ended: number; converted: number; stillTrialing: number };
  settings: { trialDays: number; graceDays: number };
  plans: Plan[];
  latestTenantSchema: number;
}

const SUB_TEXT: Record<string, string> = { trialing: 'Trial', active: 'Paying', past_due: 'Overdue', canceled: 'Canceled' };
const TENANT_TEXT: Record<string, string> = { active: 'Open', read_only: 'Read-only', canceled: 'Canceled', provisioning: 'Setting up', deleted: 'Deleted' };

/**
 * The super-admin console: every business, its plan and status, database health and schema
 * version, revenue (MRR) and trial conversions, and the plans themselves. It reads the
 * control database only; no business's sales or menu are visible here.
 */
export function Platform() {
  const [tab, setTab] = useState<Tab>('overview');
  const [denied, setDenied] = useState<string | null>(null);
  const account = useLoad<{ businesses: unknown[] }>('/account');

  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-sm focus:bg-surface focus:p-3">
        Skip to content
      </a>
      <GlassBar position="top">
        <div className="mx-auto flex max-w-[1400px] items-center gap-3 px-4 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-headline text-fg">Platform console</p>
            <p className="truncate text-caption text-fg-muted">{APP_NAME} · super-admin</p>
          </div>
          {Boolean(account.data?.businesses.length) && (
            <NavLink href="/" className="pressable flex h-12 items-center rounded-sm px-3 text-body font-semibold text-fg active:bg-surface-2">
              My shop
            </NavLink>
          )}
          <Button variant="secondary" onClick={() => session.signOut()}>
            Sign out
          </Button>
        </div>
      </GlassBar>
      <main id="main" className="mx-auto w-full max-w-[1400px] space-y-4 px-4 pt-4 pb-10">
        {denied ? (
          <StateView kind="error" title="This account can’t open the console" message={denied} />
        ) : (
          <>
            <SegmentedControl
              label="Section"
              value={tab}
              onChange={setTab}
              className="max-w-xl"
              segments={[
                { value: 'overview', label: 'Overview' },
                { value: 'businesses', label: 'Shops' },
                { value: 'payments', label: 'Payments' },
                { value: 'plans', label: 'Plans' },
              ]}
            />
            {tab === 'overview' ? <OverviewTab onDenied={setDenied} /> : tab === 'businesses' ? <BusinessesTab /> : tab === 'payments' ? <PaymentsTab /> : <PlansTab />}
          </>
        )}
      </main>
    </>
  );
}

function useLoad<T>(url: string, onDenied?: (m: string) => void) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<T>(url));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_admin') onDenied?.(e.message);
      setError(e instanceof ApiError ? e.message : 'Could not load.');
    }
  }, [url, onDenied]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, load };
}

function Stat({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <Card className="p-4">
      <p className="text-footnote font-semibold text-fg-muted">{label}</p>
      <p className="mt-1 text-title2 text-fg tabular">{value}</p>
      {note && <p className="mt-1 text-footnote text-fg-muted">{note}</p>}
    </Card>
  );
}

function OverviewTab({ onDenied }: { onDenied: (m: string) => void }) {
  const { data, error, load } = useLoad<Overview>('/platform/overview', onDenied);
  if (error) return <StateView kind="error" title="Couldn’t load the overview" message={error} action={<Button onClick={load}>Try again</Button>} />;
  if (!data) return <StateView kind="loading" title="Loading the overview" />;
  const tc = data.trialConversions;
  const rate = tc.ended ? Math.round((tc.converted / tc.ended) * 100) : null;
  return (
    <div className="space-y-4">
      <section aria-label="Numbers" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="MRR" value={formatPeso(data.mrrCentavos)} note="Paying shops; yearly counts as a twelfth" />
        <Stat label="Paying" value={data.paying} />
        <Stat label="On trial" value={data.trialing} />
        <Stat label="Overdue (grace)" value={data.pastDue} />
        <Stat label="Read-only" value={data.readOnly} />
        <Stat label="Canceled" value={data.canceled} />
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle>Trial conversions</CardTitle>
          <p className="mt-2 text-title3 text-fg tabular">{rate === null ? 'No ended trials yet' : `${rate}%`}</p>
          <CardDescription className="mt-1">
            {tc.converted} of {tc.ended} ended trial{tc.ended === 1 ? '' : 's'} paid. {tc.stillTrialing} still on trial.
          </CardDescription>
        </Card>
        <SettingsCard initial={data.settings} onSaved={load} />
      </div>
    </div>
  );
}

function SettingsCard({ initial, onSaved }: { initial: { trialDays: number; graceDays: number }; onSaved: () => Promise<void> }) {
  const [trial, setTrial] = useState(String(initial.trialDays));
  const [grace, setGrace] = useState(String(initial.graceDays));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const valid = (v: string, max: number) => /^\d{1,2}$/.test(v) && Number(v) <= max;
  const save = async () => {
    if (!valid(trial, 90) || !valid(grace, 60)) return setMsg({ ok: false, text: 'Trial 0 to 90 days, grace 0 to 60 days.' });
    setBusy(true);
    try {
      await api('/platform/settings', { method: 'PUT', body: { trialDays: Number(trial), graceDays: Number(grace) } });
      await onSaved();
      setMsg({ ok: true, text: 'Saved' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>Trial and grace</CardTitle>
        <CardDescription className="mt-1">Trial length applies to new sign-ups. Grace applies to every overdue shop from now on.</CardDescription>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Free trial (days)" inputMode="numeric" value={trial} onChange={(e) => setTrial(e.target.value.replace(/\D/g, '').slice(0, 2))} />
        <TextField label="Grace before read-only (days)" inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value.replace(/\D/g, '').slice(0, 2))} />
      </div>
      {msg && <Banner tone={msg.ok ? 'success' : 'danger'} title={msg.text} />}
      <Button size="lg" loading={busy} onClick={save}>
        Save
      </Button>
    </Card>
  );
}

function subLine(t: TenantRow): string {
  if (!t.sub_status) return 'No plan (comped)';
  const when =
    t.sub_status === 'trialing'
      ? `trial ends ${shortDate(t.trial_ends_at)}`
      : t.sub_status === 'past_due'
        ? `grace ends ${shortDate(t.grace_ends_at)}`
        : t.current_period_end
          ? `paid through ${shortDate(t.current_period_end)}`
          : '';
  return `${t.plan_name ?? '?'} · ${SUB_TEXT[t.sub_status] ?? t.sub_status}${when ? `, ${when}` : ''}${t.renewal === 'auto' ? ' · Maya auto-renew' : ''}`;
}

function BusinessesTab() {
  const { data, error, load } = useLoad<{ tenants: TenantRow[]; latestTenantSchema: number }>('/platform/tenants');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<TenantFilter>('all');
  const [open, setOpen] = useState<TenantRow | null>(null);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const now = Date.now();
    return (data?.tenants ?? []).filter(
      (t) => matchesFilter(t, filter, now) && (!needle || t.business_name.toLowerCase().includes(needle) || t.slug.includes(needle)),
    );
  }, [data, q, filter]);
  const counts = useMemo(() => {
    const now = Date.now();
    return new Map(TENANT_FILTERS.map((f) => [f.value, (data?.tenants ?? []).filter((t) => matchesFilter(t, f.value, now)).length]));
  }, [data]);

  if (error) return <StateView kind="error" title="Couldn’t load businesses" message={error} action={<Button onClick={load}>Try again</Button>} />;
  if (!data) return <StateView kind="loading" title="Loading businesses" />;
  return (
    <div className="space-y-4">
      <div className="grid max-w-3xl gap-3 sm:grid-cols-2">
        <TextField label="Find a business" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or id" />
        <SelectField label="Status" value={filter} onChange={(e) => setFilter(e.target.value as TenantFilter)}>
          {TENANT_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label} ({counts.get(f.value)})
            </option>
          ))}
        </SelectField>
      </div>
      {rows.length === 0 ? (
        <StateView kind="empty" title="No businesses match" />
      ) : (
        <GroupedList header={`${rows.length} business${rows.length === 1 ? '' : 'es'}`}>
          {rows.map((t) => {
            const behind = t.schema_version < data.latestTenantSchema;
            const dbProblem = t.db_state !== 'ready' || Boolean(t.last_error);
            return (
              <ListRow
                key={t.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    {t.business_name}
                    <Pill tone={t.status === 'active' ? 'neutral' : 'danger'}>{TENANT_TEXT[t.status] ?? t.status}</Pill>
                    {(dbProblem || behind) && <Pill tone="warning">{dbProblem ? 'Database problem' : 'Schema behind'}</Pill>}
                  </span>
                }
                detail={`${subLine(t)} · DB ${t.db_state}, schema v${t.schema_version} of ${data.latestTenantSchema} · ${t.devices} register${t.devices === 1 ? '' : 's'}`}
                trailing={
                  <Button variant="secondary" onClick={() => setOpen(t)} aria-label={`Open ${t.business_name}`}>
                    Open
                  </Button>
                }
              />
            );
          })}
        </GroupedList>
      )}
      {open && <TenantSheet row={open} latest={data.latestTenantSchema} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

interface PaymentPage {
  payments: PlatformPayment[];
  counts: Partial<Record<PaymentStatus, number>>;
  nextCursor: string | null;
}

const PAYMENT_KIND: Record<PlatformPayment['kind'], string> = { checkout: '', auto_start: ' · auto-renew setup', renewal: ' · auto-renew' };
const PAYMENT_METHOD: Record<string, string> = { gcash: 'GCash', paymaya: 'Maya', card: 'Card', qrph: 'QR Ph' };

/** Every shop's payments to the platform, newest first, a page at a time. */
function PaymentsTab() {
  const [status, setStatus] = useState<PaymentStatus | 'all'>('all');
  const [data, setData] = useState<PaymentPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Only the latest request may update the list, so switching filters quickly can't mix them.
  const latest = useRef(0);

  const load = useCallback(
    async (cursor: string | null) => {
      const mine = ++latest.current;
      setBusy(true);
      const query = new URLSearchParams();
      if (status !== 'all') query.set('status', status);
      if (cursor) query.set('before', cursor);
      try {
        const page = await api<PaymentPage>(`/platform/payments?${query}`);
        if (mine !== latest.current) return;
        setData((prev) => (cursor && prev ? { ...page, payments: [...prev.payments, ...page.payments] } : page));
        setError(null);
      } catch (e) {
        if (mine === latest.current) setError(e instanceof ApiError ? e.message : 'Could not load.');
      } finally {
        if (mine === latest.current) setBusy(false);
      }
    },
    [status],
  );
  useEffect(() => {
    setData(null);
    void load(null);
  }, [load]);

  const total = data ? PAYMENT_STATUSES.reduce((sum, s) => sum + (data.counts[s] ?? 0), 0) : null;
  const count = (n: number | null | undefined) => (data ? ` (${n ?? 0})` : '');
  const shown = data ? (status === 'all' ? total! : (data.counts[status] ?? 0)) : 0;
  return (
    <div className="space-y-4">
      <SelectField label="Payment status" className="max-w-md" value={status} onChange={(e) => setStatus(e.target.value as PaymentStatus | 'all')}>
        <option value="all">All payments{count(total)}</option>
        {PAYMENT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {PAYMENT_STATUS_TEXT[s]}
            {count(data?.counts[s])}
          </option>
        ))}
      </SelectField>
      {error && <Banner tone="danger" title={error} />}
      {!data ? (
        error ? <Button onClick={() => load(null)}>Try again</Button> : <StateView kind="loading" title="Loading payments" />
      ) : data.payments.length === 0 ? (
        <StateView kind="empty" title={status === 'all' ? 'No payments yet' : 'No payments with this status'} />
      ) : (
        <>
          <GroupedList header={`${shown} payment${shown === 1 ? '' : 's'}`}>
            {data.payments.map((p) => (
              <ListRow
                key={p.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    {p.business_name}
                    <Pill tone={p.status === 'failed' || p.status === 'mismatch' ? 'danger' : p.status === 'pending' ? 'warning' : 'neutral'}>{PAYMENT_STATUS_TEXT[p.status]}</Pill>
                  </span>
                }
                detail={`${p.plan_name}, ${p.billing_interval} · ${shortDate(p.paid_at ?? p.created_at)}${p.method ? ` · ${PAYMENT_METHOD[p.method] ?? p.method}` : ''}${PAYMENT_KIND[p.kind]}${p.note ? ` · ${p.note}` : ''}`}
                trailing={<span className="text-body font-semibold text-fg tabular">{formatPeso(Number(p.amount_centavos))}</span>}
              />
            ))}
          </GroupedList>
          {data.nextCursor && (
            <Button variant="secondary" loading={busy} onClick={() => load(data.nextCursor)}>
              Show more
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function Pill({ tone, children }: { tone: 'neutral' | 'warning' | 'danger'; children: ReactNode }) {
  const cls = tone === 'danger' ? 'bg-danger-soft text-fg' : tone === 'warning' ? 'bg-warning-soft text-fg' : 'bg-surface-2 text-fg';
  return <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${cls}`}>{children}</span>;
}

interface TenantDetail {
  payments: { id: string; plan_name: string; amount_centavos: number; status: string; created_at: string; paid_at: string | null; method: string | null }[];
  events: { provider_event_id: string; type: string; received_at: string; processed_at: string | null }[];
  audit: { at: string; actor: string; action: string }[];
}

function TenantSheet({ row, latest, onClose, onChanged }: { row: TenantRow; latest: number; onClose: () => void; onChanged: () => Promise<void> }) {
  const { data } = useLoad<TenantDetail>(`/platform/tenants/${row.id}`);
  const [health, setHealth] = useState<string | null>(null);
  const [busy, setBusy] = useState<'health' | 'trial' | 'delete' | null>(null);
  const [typed, setTyped] = useState('');
  const deletable = row.status === 'canceled' && row.read_only_until !== null && Date.parse(row.read_only_until) <= Date.now();
  const [msg, setMsg] = useState<string | null>(null);

  const check = async () => {
    setBusy('health');
    try {
      const r = await api<{ ok: boolean; schemaVersion?: number; ms?: number; error?: string }>(`/platform/tenants/${row.id}/health-check`, { method: 'POST' });
      setHealth(r.ok ? `Reachable in ${r.ms} ms · schema v${r.schemaVersion} of ${latest}` : `Not reachable: ${r.error}`);
    } catch (e) {
      setHealth(e instanceof ApiError ? e.message : 'Check failed');
    } finally {
      setBusy(null);
    }
  };
  const extend = async () => {
    setBusy('trial');
    try {
      const r = await api<{ trialEndsAt: string }>(`/platform/tenants/${row.id}/extend-trial`, { method: 'POST', body: { days: 7 } });
      setMsg(`Trial now ends ${shortDate(r.trialEndsAt)}.`);
      await onChanged();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'Could not extend the trial.');
    } finally {
      setBusy(null);
    }
  };

  const deleteData = async () => {
    setBusy('delete');
    try {
      await api(`/platform/tenants/${row.id}/delete-data`, { method: 'POST', body: { confirmSlug: typed } });
      await onChanged();
      onClose();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'Could not delete the data.');
      setBusy(null);
    }
  };

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={row.business_name} description={`${row.slug} · created ${shortDate(row.created_at)}`}>
      <div className="space-y-4">
        <GroupedList header="Plan">
          <ListRow title={subLine(row)} detail={`Business is ${TENANT_TEXT[row.status] ?? row.status}${row.last_paid_at ? ` · last paid ${shortDate(row.last_paid_at)}` : ''}`} />
        </GroupedList>
        <GroupedList header="Database" footer="The check reads only the schema version, never the shop’s data. It is logged.">
          <ListRow
            title={`${row.db_state}, schema v${row.schema_version} of ${latest}`}
            detail={health ?? row.last_error ?? 'No recorded errors'}
            trailing={
              <Button variant="secondary" loading={busy === 'health'} onClick={check}>
                Check
              </Button>
            }
          />
        </GroupedList>
        {row.sub_status === 'trialing' && (
          <Button variant="tinted" loading={busy === 'trial'} onClick={extend}>
            Extend the trial by 7 days
          </Button>
        )}
        {row.status === 'canceled' && (
          <div className="space-y-3 rounded-md bg-surface p-4 shadow-1">
            <p className="text-headline text-fg">Delete this shop’s data</p>
            <p className="text-footnote text-fg-muted">
              {deletable
                ? 'Its orders, menu, staff and stock are erased for good. Your payment records stay. This can’t be undone.'
                : `Possible from ${shortDate(row.read_only_until)}, 90 days after it was canceled. Nothing is deleted by itself.`}
            </p>
            {deletable && (
              <>
                <TextField label={`Type ${row.slug} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
                <Button variant="destructive" block loading={busy === 'delete'} disabled={typed.trim() !== row.slug} onClick={deleteData}>
                  Delete all data of {row.business_name}
                </Button>
              </>
            )}
          </div>
        )}
        {msg && <Banner tone="neutral" title={msg} />}
        {data && data.payments.length > 0 && (
          <GroupedList header="Payments">
            {data.payments.map((p) => (
              <ListRow key={p.id} title={`${p.plan_name} · ${formatPeso(Number(p.amount_centavos))}`} detail={`${p.status} · ${shortDate(p.paid_at ?? p.created_at)}${p.method ? ` · ${p.method}` : ''}`} />
            ))}
          </GroupedList>
        )}
        {data && data.audit.length > 0 && (
          <GroupedList header="Recent activity">
            {data.audit.slice(0, 12).map((a, i) => (
              <ListRow key={i} title={a.action.replace(/_/g, ' ')} detail={`${shortDate(a.at)} · ${a.actor}`} />
            ))}
          </GroupedList>
        )}
      </div>
    </Sheet>
  );
}

function PlansTab() {
  const { data, error, load } = useLoad<{ plans: Plan[] }>('/platform/plans');
  const [editing, setEditing] = useState<Plan | null>(null);
  if (error) return <StateView kind="error" title="Couldn’t load plans" message={error} action={<Button onClick={load}>Try again</Button>} />;
  if (!data) return <StateView kind="loading" title="Loading plans" />;
  const limitText = (k: LimitKey, n: number | null) => (n === null ? `unlimited ${LIMIT_NOUN[k][1]}` : `${n} ${LIMIT_NOUN[k][n === 1 ? 0 : 1]}`);
  return (
    <div className="space-y-4">
      <GroupedList header="Plans" footer="A price change applies to each shop’s next payment. Periods already paid keep their price.">
        {data.plans.map((p) => (
          <ListRow
            key={p.id}
            title={
              <span className="flex flex-wrap items-center gap-2">
                {p.name}
                {!p.active && <Pill tone="warning">Hidden</Pill>}
              </span>
            }
            detail={`${formatPeso(p.priceMonthlyCentavos)}/month · ${formatPeso(p.priceYearlyCentavos)}/year · ${(['devices', 'users', 'items'] as const).map((k) => limitText(k, p.limits[k])).join(', ')}`}
            trailing={
              <Button variant="secondary" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>
                Edit
              </Button>
            }
          />
        ))}
      </GroupedList>
      {editing && <PlanEditor plan={editing} onClose={() => setEditing(null)} onSaved={load} />}
    </div>
  );
}

function PlanEditor({ plan, onClose, onSaved }: { plan: Plan; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(plan.name);
  const [description, setDescription] = useState(plan.description);
  const [monthly, setMonthly] = useState(pesoInput(plan.priceMonthlyCentavos));
  const [yearly, setYearly] = useState(pesoInput(plan.priceYearlyCentavos));
  const [limits, setLimits] = useState<Record<LimitKey, string>>(
    Object.fromEntries(LIMIT_KEYS.map((k) => [k, plan.limits[k] === null ? '' : String(plan.limits[k])])) as Record<LimitKey, string>,
  );
  const [features, setFeatures] = useState<FeatureKey[]>(plan.features);
  const [active, setActive] = useState(plan.active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const m = parsePeso(monthly);
    const y = parsePeso(yearly);
    if (!name.trim()) return setError('Enter a name.');
    if (m === null || y === null) return setError('Enter both prices in pesos, e.g. 499 or 499.00.');
    const lim: Record<string, number | null> = {};
    for (const k of LIMIT_KEYS) {
      const v = limits[k].trim();
      if (v !== '' && !/^\d{1,5}$/.test(v)) return setError(`${LIMIT_NOUN[k][1]}: a whole number, or blank for unlimited.`);
      lim[k] = v === '' ? null : Number(v);
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/platform/plans/${plan.id}`, {
        method: 'PUT',
        body: { name: name.trim(), description: description.trim(), priceMonthlyCentavos: m, priceYearlyCentavos: y, limits: lim, features, active, sortOrder: plan.sortOrder },
      });
      await onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the plan.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit ${plan.name}`}
      description="Changes are logged. Prices apply to the next payment of each shop."
      footer={
        <Button size="lg" block loading={busy} onClick={save}>
          Save plan
        </Button>
      }
    >
      <div className="space-y-4">
        <TextField label="Plan name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        <TextField label="Short description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={120} />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Monthly price (₱)" inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} />
          <TextField label="Yearly price (₱)" inputMode="decimal" value={yearly} onChange={(e) => setYearly(e.target.value)} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {LIMIT_KEYS.map((k) => (
            <TextField
              key={k}
              label={`Max ${LIMIT_NOUN[k][1]}`}
              inputMode="numeric"
              value={limits[k]}
              onChange={(e) => setLimits({ ...limits, [k]: e.target.value.replace(/\D/g, '').slice(0, 5) })}
              hint="Blank = unlimited"
            />
          ))}
        </div>
        <GroupedList header="Features">
          {FEATURES.map((f) => (
            <Toggle key={f} label={UNBUILT.includes(f) ? `${FEATURE_LABELS[f]} (not built yet, hidden from shops)` : FEATURE_LABELS[f]} checked={features.includes(f)} onChange={(on) => setFeatures(on ? [...features, f] : features.filter((x) => x !== f))} />
          ))}
        </GroupedList>
        <GroupedList>
          <Toggle label="Offered to shops" description="Hidden plans stay on shops that have them." checked={active} onChange={setActive} />
        </GroupedList>
        {error && <Banner tone="danger" title={error} />}
      </div>
    </Sheet>
  );
}
