import { useEffect, useState } from 'react';
import type { PaymentInput, PaymentIssue } from '@pos/core';
import { AppShell } from '@/components/AppShell';
import { PinSheet } from '@/components/PinSheet';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { NumberPad } from '@/components/ui/NumberPad';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Sheet } from '@/components/ui/Sheet';
import { Toggle } from '@/components/ui/Toggle';
import { useAppData, useOnline } from '@/features/appData';
import { cartTotals, choiceSummary, useCart, type CartDiscount } from '@/features/cart';
import { offlineSale, saleBody } from '@/features/offline';
import type { Order } from '@/features/types';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatPeso } from '@/lib/money';
import { outbox } from '@/lib/outbox';
import { navigate } from '@/lib/router';
import { deviceId } from '@/lib/session';

type Mode = 'cash' | 'gcash' | 'maya' | 'split';
type Wallet = 'gcash' | 'maya';

const ISSUE_TEXT: Record<PaymentIssue, string> = {
  reference_required: 'Enter the e-wallet reference number from the customer’s screen.',
  non_cash_exceeds_total: 'The e-wallet amount is more than the total.',
  cash_not_needed: 'The e-wallet already covers the total. Switch to GCash or Maya only.',
  more_than_one_cash: 'Only one cash payment per order.',
  empty_payment: 'Enter an amount.',
};

/** Checkout: total, discount, payment, change. Total, tendered and change are the biggest text. */
export function Checkout() {
  const { cart, dispatch } = useCart();
  const { me, settings, readOnly, mustConnect, reload } = useAppData();
  const online = useOnline();
  const [mode, setMode] = useState<Mode>('cash');
  const [cash, setCash] = useState(0);
  const [wallet, setWallet] = useState<Wallet>('gcash');
  const [reference, setReference] = useState('');
  const [discountOpen, setDiscountOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cart.lines.length === 0) navigate('/', { replace: true });
  }, [cart.lines.length]);

  const before = cartTotals(cart, settings.tax);
  const total = before.totalCentavos;
  const payments: PaymentInput[] =
    mode === 'cash'
      ? cash > 0 ? [{ method: 'cash', tenderedCentavos: cash }] : []
      : mode === 'split'
        ? [
            ...(cash > 0 ? [{ method: 'cash' as const, tenderedCentavos: cash }] : []),
            { method: wallet, amountCentavos: Math.max(0, total - cash), reference },
          ]
        : [{ method: mode, amountCentavos: total, reference }];
  const totals = cartTotals(cart, settings.tax, payments);
  const walletName = (mode === 'split' ? wallet : mode) === 'maya' ? 'Maya' : 'GCash';

  if (cart.lines.length === 0) return null;

  /** Keeps the sale on this device. It is sent by itself once there is internet. */
  const completeOffline = async () => {
    try {
      await outbox.save(offlineSale(cart, payments, deviceId(), me, settings));
    } catch {
      setError('This device couldn’t save the sale. Free some space, or wait for the internet.');
      return;
    }
    void navigator.storage?.persist?.();
    dispatch({ type: 'clear' });
    navigate(`/orders/${cart.orderId}?new=1`, { replace: true });
  };

  const complete = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!online) return await completeOffline();
      const order = await api<Order>(`/api/orders/${cart.orderId}`, {
        method: 'PUT',
        body: saleBody(cart, payments, totals.totalCentavos, deviceId()),
        timeoutMs: 12_000,
      });
      dispatch({ type: 'clear' });
      navigate(`/orders/${order.id}?new=1`, { replace: true });
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError(500, String(err));
      // The order id is the same, so if the first try did get through this can't sell it twice
      if (e.offline && !mustConnect) return await completeOffline();
      setError(e.message);
      if (e.status === 409) void reload();
    } finally {
      setBusy(false);
    }
  };

  const vatRemoved = totals.vatRemovedCentavos;
  const shortBy = totals.balanceDueCentavos;

  return (
    <AppShell>
      <div className="mb-4 flex items-center gap-3">
        <Button variant="plain" onClick={() => navigate('/')} className="-ml-3">
          ‹ Back to order
        </Button>
        <h1 className="text-title2 text-fg">Checkout</h1>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)]">
        {/* Left: what is being paid for */}
        <div className="min-w-0 space-y-4">
          <Card>
            <ul className="divide-y divide-separator" aria-label="Order lines">
              {cart.lines.map((l, i) => (
                <li key={l.key} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="text-body text-fg">
                      {l.quantity} × {l.itemName} {l.variantName}
                      {totals.lines[i]?.vatExempt && <span className="ml-2 rounded-full bg-surface-2 px-2 text-caption font-semibold text-fg">SC/PWD</span>}
                    </p>
                    {l.modifiers.length > 0 && <p className="text-footnote text-fg-muted">{choiceSummary(l.modifiers)}</p>}
                  </div>
                  <span className="tabular text-body text-fg">{formatPeso(totals.lines[i]?.grossCentavos ?? 0)}</span>
                </li>
              ))}
            </ul>
            <dl className="mt-3 space-y-1 border-t border-separator pt-3 text-body">
              <Line label="Subtotal" value={formatPeso(totals.subtotalCentavos)} />
              {vatRemoved > 0 && <Line label="Less VAT (Senior/PWD exempt)" value={`−${formatPeso(vatRemoved)}`} />}
              {cart.discount && <Line label={discountLabel(cart.discount, settings.tax.seniorPwdDiscountBasisPoints)} value={`−${formatPeso(totals.discountCentavos)}`} />}
              {settings.tax.vatRegistered && (
                <>
                  <Line muted label="VATable sales" value={formatPeso(totals.vatableCentavos)} />
                  <Line muted label={`VAT ${settings.tax.vatRateBasisPoints / 100}%`} value={formatPeso(totals.vatCentavos)} />
                  {totals.vatExemptCentavos > 0 && <Line muted label="VAT-exempt sales" value={formatPeso(totals.vatExemptCentavos)} />}
                </>
              )}
            </dl>
            <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-separator pt-3">
              <span className="text-title3 text-fg">Total</span>
              <span className="tabular text-total text-fg sm:text-hero" data-testid="checkout-total">
                {formatPeso(totals.totalCentavos)}
              </span>
            </div>
          </Card>

          <div className="flex flex-wrap gap-2">
            <Button variant="tinted" size="lg" onClick={() => setDiscountOpen(true)}>
              {cart.discount ? 'Change discount' : 'Add discount'}
            </Button>
            {cart.discount && (
              <Button variant="destructive-plain" size="lg" onClick={() => dispatch({ type: 'discount', discount: null })}>
                Remove discount
              </Button>
            )}
          </div>
          {cart.discount && 'approverName' in cart.discount && (
            <p className="text-footnote text-fg-muted">Approved by {cart.discount.approverName}</p>
          )}
        </div>

        {/* Right: how it is being paid */}
        <div className="min-w-0 space-y-4">
          <SegmentedControl
            label="Payment method"
            size="lg"
            segments={[
              { value: 'cash', label: 'Cash' },
              { value: 'gcash', label: 'GCash' },
              { value: 'maya', label: 'Maya' },
              { value: 'split', label: 'Split' },
            ]}
            value={mode}
            onChange={(m) => {
              setMode(m);
              setError(null);
            }}
          />

          {mode === 'split' && (
            <SegmentedControl
              label="E-wallet for the rest"
              segments={[
                { value: 'gcash', label: 'Rest by GCash' },
                { value: 'maya', label: 'Rest by Maya' },
              ]}
              value={wallet}
              onChange={setWallet}
            />
          )}

          {(mode === 'cash' || mode === 'split') && (
            <NumberPad
              label={mode === 'split' ? 'Cash part' : 'Cash tendered'}
              valueCentavos={cash}
              onChange={setCash}
              exactCentavos={mode === 'cash' ? total : undefined}
              quickAmountsCentavos={mode === 'cash' ? [10000, 20000, 50000, 100000] : [5000, 10000, 20000, 50000]}
            />
          )}

          {mode !== 'cash' && (
            <Card className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-headline text-fg">{walletName}</span>
                <span className="tabular text-amount text-fg">{formatPeso(Math.max(0, total - (mode === 'split' ? cash : 0)))}</span>
              </div>
              <label className="block">
                <span className="mb-2 block text-footnote font-semibold text-fg">{walletName} reference number (required)</span>
                <input
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="From the customer’s confirmation screen"
                  className="tabular h-14 w-full rounded-sm border border-separator bg-surface px-4 text-headline text-fg placeholder:text-body placeholder:font-normal placeholder:text-fg-muted"
                />
              </label>
            </Card>
          )}

          <Card className="flex flex-wrap items-baseline justify-between gap-2" aria-live="polite">
            {shortBy > 0 && payments.length > 0 ? (
              <>
                <span className="text-title3 text-danger-text">Short by</span>
                <span className="tabular text-total text-danger-text sm:text-hero">{formatPeso(shortBy)}</span>
              </>
            ) : (
              <>
                <span className="text-title3 text-fg">Change</span>
                <span className="tabular text-total text-fg sm:text-hero">{formatPeso(totals.changeCentavos)}</span>
              </>
            )}
          </Card>

          {totals.issues.map((i) => (
            <p key={i} className="text-footnote text-fg-muted">
              {ISSUE_TEXT[i]}
            </p>
          ))}
          {error && <Banner tone="danger" title={error} />}

          {/* On a phone the button stays in reach while scrolling */}
          <div className="sticky bottom-0 -mx-4 bg-bg px-4 py-3 lg:static lg:m-0 lg:p-0">
          <Button
            size="xl"
            block
            disabled={!totals.canComplete || readOnly || (!online && mustConnect)}
            loading={busy}
            onClick={complete}
          >
            Complete sale
          </Button>
          </div>
          {!online && mustConnect && (
            <p className="text-footnote text-fg-muted">This device has been offline for over a week. Connect once to keep selling. The order stays on this screen.</p>
          )}
        </div>
      </div>

      <DiscountSheet open={discountOpen} onOpenChange={setDiscountOpen} />
    </AppShell>
  );
}

function Line({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className={cn('flex justify-between gap-3', muted ? 'text-footnote text-fg-muted' : 'text-fg')}>
      <dt>{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}

function discountLabel(d: CartDiscount, seniorBp: number): string {
  if (d.kind === 'percent') return `Promo ${d.basisPoints / 100}%`;
  if (d.kind === 'fixed') return 'Promo';
  return `${d.kind === 'senior' ? 'Senior Citizen' : 'PWD'} ${seniorBp / 100}%`;
}

type Kind = 'percent' | 'fixed' | 'senior' | 'pwd';

/** Promo (%, ₱) needs a manager PIN. Senior/PWD needs the ID number and which lines are theirs. */
function DiscountSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { cart, dispatch } = useCart();
  const { settings } = useAppData();
  const [kind, setKind] = useState<Kind>('percent');
  const [percent, setPercent] = useState('10');
  const [pesos, setPesos] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [lineKeys, setLineKeys] = useState<string[]>([]);
  const [pinFor, setPinFor] = useState<{ kind: 'percent'; basisPoints: number } | { kind: 'fixed'; amountCentavos: number } | null>(null);

  useEffect(() => {
    if (open) setLineKeys(cart.lines.map((l) => l.key));
  }, [open, cart.lines]);

  const pct = Number(percent);
  const fixed = Number(pesos);
  const valid =
    kind === 'percent' ? Number.isInteger(pct) && pct >= 1 && pct <= 100
    : kind === 'fixed' ? Number.isInteger(fixed) && fixed >= 1
    : idNumber.trim().length >= 3 && lineKeys.length > 0;

  const apply = () => {
    if (kind === 'senior' || kind === 'pwd') {
      dispatch({ type: 'discount', discount: { kind, idNumber: idNumber.trim(), lineKeys } });
      onOpenChange(false);
      return;
    }
    // Close this sheet first so only one sheet is on screen while the PIN is entered.
    onOpenChange(false);
    setPinFor(kind === 'percent' ? { kind, basisPoints: pct * 100 } : { kind, amountCentavos: fixed * 100 });
  };

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title="Discount"
        description="One discount per order."
        footer={
          <Button size="lg" block disabled={!valid} onClick={apply}>
            {kind === 'senior' || kind === 'pwd' ? 'Apply discount' : 'Ask manager to approve'}
          </Button>
        }
      >
        <div className="space-y-4">
          <SegmentedControl
            label="Discount type"
            segments={[
              { value: 'percent', label: 'Promo %' },
              { value: 'fixed', label: 'Promo ₱' },
              { value: 'senior', label: 'Senior' },
              { value: 'pwd', label: 'PWD' },
            ]}
            value={kind}
            onChange={setKind}
          />
          {kind === 'percent' && (
            <div className="space-y-3">
              <div className="grid grid-cols-4 gap-2">
                {['5', '10', '15', '20'].map((p) => (
                  <Button key={p} variant={percent === p ? 'primary' : 'secondary'} onClick={() => setPercent(p)} aria-pressed={percent === p}>
                    {p}%
                  </Button>
                ))}
              </div>
              <label className="block">
                <span className="mb-2 block text-footnote font-semibold text-fg">Percent off (1–100)</span>
                <input
                  value={percent}
                  onChange={(e) => setPercent(e.target.value.replace(/\D/g, '').slice(0, 3))}
                  inputMode="numeric"
                  className="tabular h-14 w-full rounded-sm border border-separator bg-surface px-4 text-headline text-fg"
                />
              </label>
            </div>
          )}
          {kind === 'fixed' && (
            <label className="block">
              <span className="mb-2 block text-footnote font-semibold text-fg">Pesos off (whole pesos)</span>
              <input
                value={pesos}
                onChange={(e) => setPesos(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                placeholder="e.g. 20"
                className="tabular h-14 w-full rounded-sm border border-separator bg-surface px-4 text-headline text-fg placeholder:text-fg-muted"
              />
            </label>
          )}
          {(kind === 'senior' || kind === 'pwd') && (
            <div className="space-y-3">
              <p className="text-footnote text-fg-muted">
                {settings.tax.seniorPwdDiscountBasisPoints / 100}% off
                {settings.tax.vatRegistered && settings.tax.seniorPwdVatExempt ? ', VAT-exempt' : ''}, on the items for this customer only.
                {!settings.tax.confirmed && ' These rules are placeholders until the owner confirms them with an accountant or BIR.'}
              </p>
              <label className="block">
                <span className="mb-2 block text-footnote font-semibold text-fg">{kind === 'senior' ? 'Senior Citizen' : 'PWD'} ID number (required)</span>
                <input
                  value={idNumber}
                  onChange={(e) => setIdNumber(e.target.value)}
                  autoComplete="off"
                  className="h-14 w-full rounded-sm border border-separator bg-surface px-4 text-headline text-fg"
                />
              </label>
              <fieldset>
                <legend className="mb-2 text-footnote font-semibold text-fg">Items for this customer</legend>
                <div className="divide-y divide-separator overflow-hidden rounded-md bg-surface shadow-1">
                  {cart.lines.map((l) => (
                    <Toggle
                      key={l.key}
                      label={`${l.quantity} × ${l.itemName} ${l.variantName}`}
                      checked={lineKeys.includes(l.key)}
                      onChange={(on) => setLineKeys((ks) => (on ? [...ks, l.key] : ks.filter((k) => k !== l.key)))}
                    />
                  ))}
                </div>
              </fieldset>
            </div>
          )}
        </div>
      </Sheet>

      <PinSheet
        open={pinFor !== null}
        onOpenChange={(o) => !o && setPinFor(null)}
        action="discount"
        orderId={cart.orderId}
        purpose={
          pinFor?.kind === 'percent'
            ? `Approve ${pinFor.basisPoints / 100}% off this order.`
            : pinFor
              ? `Approve ${formatPeso(pinFor.amountCentavos)} off this order.`
              : ''
        }
        onApproved={(approvalToken, approverName) => {
          if (!pinFor) return;
          dispatch({ type: 'discount', discount: { ...pinFor, approvalToken, approverName } });
        }}
      />
    </>
  );
}
