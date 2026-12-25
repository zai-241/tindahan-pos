import { useState } from 'react';
import { LoadState } from '@/components/LoadState';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription, CardTitle, GroupedList, ListRow } from '@/components/ui/Card';
import { TextField } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useAppData } from '@/features/appData';
import { useWaitingSales } from '@/features/offline';
import { dateTimeOf } from '@/features/types';
import { asApiError, useLoad } from '@/features/useLoad';
import { api } from '@/lib/api';
import { formatPeso, parsePeso } from '@/lib/money';
import { deviceId } from '@/lib/session';

interface ShiftView {
  id: string;
  deviceId: string;
  openedBy: string;
  openedAt: string;
  openingCentavos: number;
  closedBy: string | null;
  closedAt: string | null;
  countedCentavos: number | null;
  note: string | null;
  movements: { changeCentavos: number; reason: string; by: string; at: string }[];
  /** Hidden from a cashier until they have counted the drawer. */
  cashSalesCentavos: number | null;
  cashReturnedCentavos: number | null;
  expectedCentavos: number | null;
  differenceCentavos: number | null;
}

const moneyError = (text: string) => (text && parsePeso(text) === null ? 'Enter an amount like 500 or 500.50' : null);
const signed = (n: number) => `${n > 0 ? '+' : ''}${formatPeso(n)}`;
const difference = (n: number) => (n === 0 ? 'Drawer is exact' : n < 0 ? `Short by ${formatPeso(-n)}` : `Over by ${formatPeso(n)}`);

/** Manage → Shift: starting cash, cash in and out, and the count at the end, for this register. */
export function Shift() {
  const { me, readOnly } = useAppData();
  const waiting = useWaitingSales(me.tenantId).length;
  const { data, error, load } = useLoad<{ open: ShiftView | null; recent: ShiftView[] }>(`/api/shifts?deviceId=${deviceId()}`);
  const [closed, setClosed] = useState<ShiftView | null>(null);
  if (!data) return <LoadState error={error} onRetry={() => void load()} what="the shift" />;

  return (
    <div className="space-y-4">
      {error && <Banner tone="warning" title="Couldn’t refresh">{error.message}</Banner>}
      {closed && (
        <Banner tone={closed.differenceCentavos === 0 ? 'success' : 'warning'} title={`Shift closed. ${difference(closed.differenceCentavos!)}`}>
          Counted {formatPeso(closed.countedCentavos!)}, expected {formatPeso(closed.expectedCentavos!)}.
        </Banner>
      )}
      {data.open ? (
        <OpenShift
          key={data.open.id}
          shift={data.open}
          waiting={waiting}
          onChanged={load}
          onClosed={async (s) => {
            setClosed(s);
            await load();
          }}
        />
      ) : readOnly ? null : (
        <StartShift
          onStarted={async () => {
            setClosed(null);
            await load();
          }}
        />
      )}
      {data.recent.length > 0 && (
        <GroupedList header="Past shifts, every register" footer="Expected cash is worked out from the orders, so a sale made offline still counts in the shift it was sold in.">
          {data.recent.map((s) => (
            <ListRow
              key={s.id}
              title={`${s.openedBy} · ${dateTimeOf(s.openedAt)}`}
              detail={
                <>
                  Closed {dateTimeOf(s.closedAt!)} by {s.closedBy}. Expected {formatPeso(s.expectedCentavos!)}, counted {formatPeso(s.countedCentavos!)}
                  {s.note ? `. “${s.note}”` : ''}
                </>
              }
              trailing={
                <span className={`text-right text-footnote font-semibold ${s.differenceCentavos! < 0 ? 'text-danger-text' : 'text-fg'}`}>{difference(s.differenceCentavos!)}</span>
              }
            />
          ))}
        </GroupedList>
      )}
    </div>
  );
}

function StartShift({ onStarted }: { onStarted: () => Promise<void> }) {
  const [id] = useState(() => crypto.randomUUID());
  const [cash, setCash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card className="max-w-xl space-y-4">
      <div>
        <CardTitle>Start a shift</CardTitle>
        <CardDescription className="mt-1">Count the cash in the drawer before the first sale. At the end, the app works out what should be there.</CardDescription>
      </div>
      <TextField label="Cash in the drawer now (₱)" value={cash} onChange={(e) => setCash(e.target.value)} inputMode="decimal" placeholder="e.g. 500" error={moneyError(cash)} />
      {error && <Banner tone="danger" title={error} />}
      <Button
        size="lg"
        loading={busy}
        disabled={parsePeso(cash) === null}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await api(`/api/shifts/${id}`, { method: 'PUT', body: { deviceId: deviceId(), openingCentavos: parsePeso(cash) } });
            await onStarted();
          } catch (e) {
            setError(asApiError(e).message);
            setBusy(false);
          }
        }}
      >
        Start shift
      </Button>
    </Card>
  );
}

function OpenShift({ shift, waiting, onChanged, onClosed }: { shift: ShiftView; waiting: number; onChanged: () => Promise<void>; onClosed: (s: ShiftView) => Promise<void> }) {
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <GroupedList header="Open shift">
        <ListRow title={`Started by ${shift.openedBy}`} detail={dateTimeOf(shift.openedAt)} />
        <Money label="Starting cash" value={formatPeso(shift.openingCentavos)} />
        {shift.cashSalesCentavos !== null && <Money label="Cash sales" value={signed(shift.cashSalesCentavos)} />}
        {!!shift.cashReturnedCentavos && <Money label="Cash returned (voids, refunds)" value={signed(-shift.cashReturnedCentavos)} />}
        {shift.movements.map((m) => (
          <Money key={m.at} label={m.reason} detail={`${m.by} · ${dateTimeOf(m.at)}`} value={signed(m.changeCentavos)} />
        ))}
        {shift.expectedCentavos !== null && <Money label="Should be in the drawer" value={formatPeso(shift.expectedCentavos)} />}
      </GroupedList>
      <div className="grid gap-4 lg:grid-cols-2">
        <CashInOut key={shift.movements.length} shiftId={shift.id} onSaved={onChanged} />
        <Card className="space-y-4">
          <div>
            <CardTitle>Close the shift</CardTitle>
            <CardDescription className="mt-1">Count all the cash in the drawer, coins too, and enter the total.</CardDescription>
          </div>
          {waiting > 0 && <Banner tone="warning" title="Some offline sales aren’t sent yet" live="off">They’ll be added to this shift later, so what’s expected can still change.</Banner>}
          <TextField label="Cash counted (₱)" value={counted} onChange={(e) => setCounted(e.target.value)} inputMode="decimal" error={moneyError(counted)} />
          <TextField label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
          {error && <Banner tone="danger" title={error} />}
          <Button
            size="lg"
            loading={busy}
            disabled={parsePeso(counted) === null}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onClosed(await api<ShiftView>(`/api/shifts/${shift.id}/close`, { method: 'POST', body: { countedCentavos: parsePeso(counted), note } }));
              } catch (e) {
                setError(asApiError(e).message);
                setBusy(false);
              }
            }}
          >
            Close shift
          </Button>
        </Card>
      </div>
    </>
  );
}

function CashInOut({ shiftId, onSaved }: { shiftId: string; onSaved: () => Promise<void> }) {
  const [id] = useState(() => crypto.randomUUID());
  const [way, setWay] = useState<'out' | 'in'>('out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const centavos = parsePeso(amount);
  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>Cash in or out</CardTitle>
        <CardDescription className="mt-1">For cash that isn’t a sale, like paying for ice or adding change.</CardDescription>
      </div>
      <SegmentedControl
        label="Direction"
        segments={[
          { value: 'out', label: 'Taken out' },
          { value: 'in', label: 'Put in' },
        ]}
        value={way}
        onChange={setWay}
      />
      <TextField label="Amount (₱)" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" error={moneyError(amount)} />
      <TextField label="What for" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} placeholder="e.g. Ice delivery" />
      {error && <Banner tone="danger" title={error} />}
      <Button
        variant="tinted"
        size="lg"
        loading={busy}
        disabled={!centavos || !reason.trim()}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await api(`/api/shifts/${shiftId}/cash`, { method: 'POST', body: { id, changeCentavos: way === 'out' ? -centavos! : centavos!, reason } });
            await onSaved();
          } catch (e) {
            setError(asApiError(e).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        Record
      </Button>
    </Card>
  );
}

function Money({ label, detail, value }: { label: string; detail?: string; value: string }) {
  return <ListRow title={label} detail={detail} trailing={<span className="tabular text-body font-semibold text-fg">{value}</span>} />;
}
