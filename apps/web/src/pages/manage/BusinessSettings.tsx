import { useEffect, useState, type ReactNode } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription, CardTitle, GroupedList } from '@/components/ui/Card';
import { TextField } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Toggle } from '@/components/ui/Toggle';
import { useAppData } from '@/features/appData';
import { api, ApiError } from '@/lib/api';
import { formatPeso, parsePercent, percentInput } from '@/lib/money';
import { navigate } from '@/lib/router';
import { computeTotals } from '@pos/core';

/** Manage → Business (owner only): business details, receipt, tax, plan. */
export function BusinessSettings() {
  const { settings, me, reload } = useAppData();
  const [plan, setPlan] = useState<{ planName: string | null; limit: number | null; used: number } | null>(null);

  useEffect(() => {
    api<{ planName: string | null; limit: number | null; devices: unknown[] }>('/api/devices').then(
      (d) => setPlan({ planName: d.planName, limit: d.limit, used: d.devices.length }),
      () => {},
    );
  }, []);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <BusinessCard initial={{ name: me.businessName || settings.business.name, address: settings.business.address, tin: settings.business.tin }} onSaved={reload} />
        <ReceiptCard initial={settings.receipt} onSaved={reload} />
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <CardTitle>Plan</CardTitle>
            <CardDescription className="mt-1">
              {plan === null
                ? 'Loading…'
                : plan.planName
                  ? `${plan.planName} plan · ${plan.limit === null ? 'unlimited registers' : `${plan.used} of ${plan.limit} register${plan.limit === 1 ? '' : 's'} in use`}.`
                  : 'No plan limits.'}
            </CardDescription>
          </div>
          <Button variant="secondary" onClick={() => navigate('/manage/billing')}>
            Plan and payments
          </Button>
        </Card>
      </div>
      <TaxCard initial={settings.tax} onSaved={reload} />
    </div>
  );
}

function SaveRow({ busy, error, saved, onSave, label }: { busy: boolean; error: string | null; saved: boolean; onSave: () => void; label: string }) {
  return (
    <div className="space-y-2">
      {error && <Banner tone="danger" title={error} />}
      {saved && !error && <Banner tone="success" title="Saved" />}
      <Button size="lg" loading={busy} onClick={onSave}>
        {label}
      </Button>
    </div>
  );
}

function useSaver(onSaved: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await fn();
      await onSaved();
      setSaved(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, saved, save, setError, touch: () => setSaved(false) };
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription className="mt-1">{description}</CardDescription>}
      </div>
      {children}
    </Card>
  );
}

function BusinessCard({ initial, onSaved }: { initial: { name: string; address: string; tin: string }; onSaved: () => Promise<void> }) {
  const [v, setV] = useState(initial);
  const s = useSaver(onSaved);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => (s.touch(), setV({ ...v, [k]: e.target.value }));
  return (
    <Section title="Business" description="Shown at the top of receipts.">
      <TextField label="Business name" value={v.name} onChange={set('name')} maxLength={80} />
      <TextField label="Address" value={v.address} onChange={set('address')} maxLength={200} autoComplete="street-address" />
      <TextField label="TIN (optional)" value={v.tin} onChange={set('tin')} maxLength={30} />
      <SaveRow
        label="Save business"
        {...s}
        onSave={() => (v.name.trim() ? void s.save(() => api('/api/settings/business', { method: 'PUT', body: v })) : s.setError('Enter the business name'))}
      />
    </Section>
  );
}

function ReceiptCard({ initial, onSaved }: { initial: { header: string; footer: string; paperWidthMm: 58 | 80 }; onSaved: () => Promise<void> }) {
  const [v, setV] = useState(initial);
  const s = useSaver(onSaved);
  return (
    <Section title="Receipt" description="Every receipt also ends with “THIS IS NOT AN OFFICIAL RECEIPT”. That line can’t be changed.">
      <TextField label="Header" value={v.header} onChange={(e) => (s.touch(), setV({ ...v, header: e.target.value }))} maxLength={120} />
      <TextField label="Footer" value={v.footer} onChange={(e) => (s.touch(), setV({ ...v, footer: e.target.value }))} maxLength={200} />
      <SegmentedControl
        label="Paper width"
        value={String(v.paperWidthMm) as '58' | '80'}
        onChange={(w) => (s.touch(), setV({ ...v, paperWidthMm: Number(w) as 58 | 80 }))}
        segments={[
          { value: '58', label: '58 mm' },
          { value: '80', label: '80 mm' },
        ]}
      />
      <SaveRow label="Save receipt" {...s} onSave={() => void s.save(() => api('/api/settings/receipt', { method: 'PUT', body: v }))} />
    </Section>
  );
}

type Tax = { vatRegistered: boolean; vatRateBasisPoints: number; pricesIncludeVat: boolean; seniorPwdDiscountBasisPoints: number; seniorPwdVatExempt: boolean; confirmed: boolean };

/**
 * Tax settings change every total from the next sale on, so the screen shows a worked example
 * of what a ₱112.00 item will come to before the owner saves.
 */
function TaxCard({ initial, onSaved }: { initial: Tax; onSaved: () => Promise<void> }) {
  const [v, setV] = useState(initial);
  const [rate, setRate] = useState(percentInput(initial.vatRateBasisPoints));
  const [sc, setSc] = useState(percentInput(initial.seniorPwdDiscountBasisPoints));
  const s = useSaver(onSaved);
  const rateBp = parsePercent(rate);
  const scBp = parsePercent(sc);
  const valid = rateBp !== null && rateBp <= 5000 && scBp !== null;
  const tax = { ...v, vatRateBasisPoints: rateBp ?? 0, seniorPwdDiscountBasisPoints: scBp ?? 0 };
  const change = (patch: Partial<Tax>) => (s.touch(), setV({ ...v, ...patch }));

  let example: string | null = null;
  if (valid) {
    const line = [{ unitPriceCentavos: 11200, quantity: 1 }];
    const plain = computeTotals({ lines: line, tax, payments: [] });
    const senior = computeTotals({ lines: line, tax, discount: { kind: 'senior', lineIndexes: [0] }, payments: [] });
    example = v.vatRegistered
      ? `A ₱112.00 item: total ${formatPeso(plain.totalCentavos)} (VATable ${formatPeso(plain.vatableCentavos)}, VAT ${formatPeso(plain.vatCentavos)}). With a Senior/PWD discount: ${formatPeso(senior.totalCentavos)}.`
      : `A ₱112.00 item: total ${formatPeso(plain.totalCentavos)}, no VAT shown. With a Senior/PWD discount: ${formatPeso(senior.totalCentavos)}.`;
  }

  return (
    <Section title="Tax" description="These change totals from the next sale on. Past sales keep the amounts they were sold at.">
      <Banner tone={v.confirmed ? 'neutral' : 'warning'} title={v.confirmed ? 'You marked these as checked' : 'Not yet checked with your accountant or BIR'} live="off">
        The starting values (12% VAT, 20% Senior/PWD with VAT removed first) are placeholders, not advice.
      </Banner>
      <GroupedList>
        <Toggle label="VAT-registered" description="Receipts show VATable sales and VAT." checked={v.vatRegistered} onChange={(x) => change({ vatRegistered: x })} />
        {v.vatRegistered && (
          <Toggle label="Menu prices include VAT" description="Off: VAT is added on top at checkout." checked={v.pricesIncludeVat} onChange={(x) => change({ pricesIncludeVat: x })} />
        )}
        <Toggle label="Senior/PWD sales are VAT-exempt" description="When VAT-registered: VAT is removed before the discount." checked={v.seniorPwdVatExempt} onChange={(x) => change({ seniorPwdVatExempt: x })} />
      </GroupedList>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="VAT rate (%)" inputMode="decimal" value={rate} onChange={(e) => (s.touch(), setRate(e.target.value))} error={rateBp === null || rateBp > 5000 ? 'Enter a rate from 0 to 50' : null} />
        <TextField label="Senior/PWD discount (%)" inputMode="decimal" value={sc} onChange={(e) => (s.touch(), setSc(e.target.value))} error={scBp === null ? 'Enter 0 to 100' : null} />
      </div>
      {example && (
        <p className="tabular rounded-sm bg-surface-2 p-3 text-footnote text-fg" aria-live="polite">
          {example}
        </p>
      )}
      <GroupedList>
        <Toggle label="I’ve checked these with my accountant or BIR" checked={v.confirmed} onChange={(x) => change({ confirmed: x })} />
      </GroupedList>
      <SaveRow label="Save tax settings" {...s} onSave={() => (valid ? void s.save(() => api('/api/settings/tax', { method: 'PUT', body: tax })) : s.setError('Fix the rates first'))} />
    </Section>
  );
}
