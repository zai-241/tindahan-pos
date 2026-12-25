import { useState } from 'react';
import { hasFeature } from '@pos/core';
import { LoadState } from '@/components/LoadState';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, GroupedList, ListRow } from '@/components/ui/Card';
import { SelectField, TextField } from '@/components/ui/Field';
import { useAppData } from '@/features/appData';
import { useWaitingSales } from '@/features/offline';
import { METHOD_LABEL } from '@/features/types';
import { asApiError, useLoad } from '@/features/useLoad';
import { api } from '@/lib/api';
import { formatPeso } from '@/lib/money';
import { addDays, dayLabel, hourLabel, manilaToday, rangeOf, type RangeKey } from '@/features/reportDates';

interface Report {
  from: string;
  to: string;
  totals: Record<'orders' | 'voidedOrders' | 'salesCentavos' | 'voidedCentavos' | 'refundedCentavos' | 'netCentavos' | 'discountCentavos' | 'vatableCentavos' | 'vatCentavos' | 'vatExemptCentavos', number>;
  days: { day: string; orders: number; netCentavos: number }[];
  methods: { method: string; payments: number; amountCentavos: number }[];
  discounts: { kind: string; orders: number; amountCentavos: number }[];
  cashiers: { name: string; orders: number; salesCentavos: number }[];
  items: { itemName: string; variantName: string; quantity: number; salesCentavos: number }[];
  hours: { hour: number; orders: number; salesCentavos: number }[];
}

const DISCOUNT: Record<string, string> = { percent: 'Promo %', fixed: 'Promo ₱', senior: 'Senior Citizen', pwd: 'PWD' };
const orders = (n: number) => `${n} order${n === 1 ? '' : 's'}`;

/** Manage → Reports. One day on every plan; longer ranges and spreadsheets depend on the plan. */
export function Reports() {
  const { me, billing } = useAppData();
  const full = !billing.hasPlan || hasFeature(billing.entitlements, 'full_reports');
  const canExport = !billing.hasPlan || hasFeature(billing.entitlements, 'csv_export') || me.status === 'canceled';
  const waiting = useWaitingSales(me.tenantId).length;
  const [key, setKey] = useState<RangeKey>('today');
  const [custom, setCustom] = useState({ from: addDays(manilaToday(), -6), to: manilaToday() });
  const { from, to } = rangeOf(key, custom);
  const valid = Boolean(from && to && from <= to);
  const query = `from=${from}&to=${to}`;
  const { data, error, load } = useLoad<Report>(valid ? `/api/reports/sales?${query}` : `/api/reports/sales?from=${manilaToday()}&to=${manilaToday()}`);
  const [failure, setFailure] = useState<string | null>(null);
  const shown = data && valid && data.from === from && data.to === to ? data : null;

  const download = async (kind: 'orders' | 'items') => {
    setFailure(null);
    try {
      const file = await api<{ name: string; csv: string }>(`/api/reports/export?kind=${kind}&${query}`);
      const url = URL.createObjectURL(new Blob([file.csv], { type: 'text/csv;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setFailure(asApiError(e).message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid max-w-3xl gap-3 sm:grid-cols-3">
        <SelectField label="Show" value={key} onChange={(e) => setKey(e.target.value as RangeKey)}>
          <option value="today">Today</option>
          <option value="yesterday">Yesterday</option>
          <option value="day">Another day</option>
          {full && (
            <>
              <option value="week">Last 7 days</option>
              <option value="month">This month</option>
              <option value="lastMonth">Last month</option>
              <option value="custom">From … to …</option>
            </>
          )}
        </SelectField>
        {(key === 'custom' || key === 'day') && (
          <TextField label={key === 'day' ? 'Day' : 'From'} type="date" max={manilaToday()} value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
        )}
        {key === 'custom' && <TextField label="To" type="date" max={manilaToday()} value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} error={valid ? null : 'Must be on or after the first day'} />}
      </div>
      {waiting > 0 && <Banner tone="warning" title="Sales waiting on this device aren’t in these numbers yet" live="off" />}
      {failure && <Banner tone="danger" title={failure} />}

      {!shown ? (
        <LoadState error={valid ? error : null} onRetry={() => void load()} what="the report" />
      ) : (
        <>
          <Card>
            <h2 className="text-footnote font-semibold text-fg-muted">
              Net sales, {dayLabel(shown.from)}
              {shown.to !== shown.from && ` to ${dayLabel(shown.to)}`}
            </h2>
            <p className="tabular text-total text-fg sm:text-hero" data-testid="net-sales">
              {formatPeso(shown.totals.netCentavos)}
            </p>
            <p className="text-footnote text-fg-muted">
              {orders(shown.totals.orders)}
              {shown.totals.orders > 0 && ` · ${formatPeso(Math.round((shown.totals.salesCentavos - shown.totals.voidedCentavos) / shown.totals.orders))} each on average`}
            </p>
          </Card>
          {shown.totals.salesCentavos === 0 && shown.totals.refundedCentavos === 0 ? (
            <StateView kind="empty" title="No sales in this period" />
          ) : (
            <div className="grid items-start gap-4 lg:grid-cols-2">
              <GroupedList header="How it adds up" footer="Voided orders count on the day they were sold. Refunds count on the day the money went back.">
                <Row label="Sales after discounts" value={shown.totals.salesCentavos} />
                {shown.totals.voidedCentavos > 0 && <Row label="Voided" detail={orders(shown.totals.voidedOrders)} value={-shown.totals.voidedCentavos} />}
                {shown.totals.refundedCentavos > 0 && <Row label="Refunded" value={-shown.totals.refundedCentavos} />}
                <Row label="Net sales" value={shown.totals.netCentavos} />
              </GroupedList>
              <GroupedList header="Paid by" footer="Before refunds.">
                {shown.methods.map((m) => (
                  <Row key={m.method} label={METHOD_LABEL[m.method] ?? m.method} detail={`${m.payments} payment${m.payments === 1 ? '' : 's'}`} value={m.amountCentavos} />
                ))}
              </GroupedList>
              <GroupedList header="Best sellers" footer="Amounts are menu prices, before discounts.">
                {shown.items.slice(0, 10).map((i) => (
                  <Row key={`${i.itemName}|${i.variantName}`} label={`${i.itemName} ${i.variantName}`.trim()} detail={`${i.quantity} sold`} value={i.salesCentavos} />
                ))}
              </GroupedList>
              {shown.days.length > 1 ? (
                <Bars header="By day" rows={shown.days.map((d) => ({ key: d.day, label: dayLabel(d.day), detail: orders(d.orders), value: d.netCentavos }))} />
              ) : (
                <Bars header="By hour" rows={shown.hours.map((h) => ({ key: String(h.hour), label: hourLabel(h.hour), detail: orders(h.orders), value: h.salesCentavos }))} />
              )}
              <GroupedList header="By cashier">
                {shown.cashiers.map((c, i) => (
                  <Row key={i} label={c.name} detail={orders(c.orders)} value={c.salesCentavos} />
                ))}
              </GroupedList>
              {shown.discounts.length > 0 && (
                <GroupedList header="Discounts given">
                  {shown.discounts.map((d) => (
                    <Row key={d.kind} label={DISCOUNT[d.kind] ?? d.kind} detail={orders(d.orders)} value={d.amountCentavos} />
                  ))}
                </GroupedList>
              )}
              {shown.totals.vatCentavos + shown.totals.vatExemptCentavos > 0 && (
                <GroupedList header="VAT" footer="Voided orders are left out; refunds are not taken off. Check with your accountant before filing.">
                  <Row label="VATable sales" value={shown.totals.vatableCentavos} />
                  <Row label="VAT" value={shown.totals.vatCentavos} />
                  <Row label="VAT-exempt sales" value={shown.totals.vatExemptCentavos} />
                </GroupedList>
              )}
            </div>
          )}
          {canExport ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="tinted" size="lg" onClick={() => void download('orders')}>
                Download orders (CSV)
              </Button>
              <Button variant="tinted" size="lg" onClick={() => void download('items')}>
                Download items (CSV)
              </Button>
            </div>
          ) : (
            <p className="text-footnote text-fg-muted">Longer reports and spreadsheet downloads come with a bigger plan.</p>
          )}
        </>
      )}
    </div>
  );
}

function Row({ label, detail, value }: { label: string; detail?: string; value: number }) {
  return <ListRow title={label} detail={detail} trailing={<span className="tabular text-body font-semibold text-fg">{formatPeso(value)}</span>} />;
}

/** A list whose bars compare the amounts. The numbers are always written out. */
function Bars({ header, rows }: { header: string; rows: { key: string; label: string; detail: string; value: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <GroupedList header={header}>
      {rows.map((r) => (
        <ListRow
          key={r.key}
          title={r.label}
          detail={
            <>
              {r.detail}
              <span aria-hidden="true" className="mt-1 block h-2 rounded-full bg-accent" style={{ width: `${Math.max(1, (Math.max(0, r.value) / max) * 100)}%` }} />
            </>
          }
          trailing={<span className="tabular w-28 text-right text-body font-semibold text-fg">{formatPeso(r.value)}</span>}
        />
      ))}
    </GroupedList>
  );
}
