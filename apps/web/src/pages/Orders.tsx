import { useCallback, useEffect, useState } from 'react';
import { AppShell, NavLink } from '@/components/AppShell';
import { PinSheet } from '@/components/PinSheet';
import { printReceipt, Receipt, usePrintCleanup } from '@/components/Receipt';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { TextField } from '@/components/ui/Field';
import { ConfirmSheet, Sheet } from '@/components/ui/Sheet';
import { useAppData } from '@/features/appData';
import { sendWaitingSales, useWaitingSales } from '@/features/offline';
import { atLeast, dateTimeOf, offlineCode, ORDER_TYPE_LABEL, orderLabel, timeOf, type Order } from '@/features/types';
import { api, ApiError } from '@/lib/api';
import { formatPeso, parsePeso, pesoInput } from '@/lib/money';
import { outbox } from '@/lib/outbox';
import { navigate } from '@/lib/router';

function useOrders() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setOrders((await api<{ orders: Order[] }>('/api/orders')).orders);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, []);
  return { orders, error, load };
}

/** Today's orders (Manila business day), newest first. Tap one for its receipt. */
export function OrdersList() {
  const { me } = useAppData();
  const { orders, error, load } = useOrders();
  const waiting = useWaitingSales(me.tenantId);
  // Again when a waiting sale has been sent, so it shows up with its number
  useEffect(() => {
    void load();
  }, [load, waiting.length]);
  const rows = [...waiting].reverse().map((s) => ({ ...s.order, problem: s.problem }));

  return (
    <AppShell>
      <h1 className="mb-4 text-title2 text-fg">Today’s orders</h1>
      {rows.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-headline text-fg">Made offline, not sent yet</h2>
          <OrderRows orders={rows} />
        </section>
      )}
      {error && !orders && <StateView kind="error" title="Couldn’t load orders" message={error} action={<Button onClick={load}>Try again</Button>} />}
      {!orders && !error && <StateView kind="loading" title="Loading orders" />}
      {orders && orders.length === 0 && rows.length === 0 && <StateView kind="empty" title="No orders yet today" message="Completed sales show up here." />}
      {orders && orders.length > 0 && (
        <OrderRows orders={orders} />
      )}
    </AppShell>
  );
}

function OrderRows({ orders }: { orders: (Order & { problem?: string | null })[] }) {
  return (
    <ul className="divide-y divide-separator overflow-hidden rounded-md bg-surface shadow-1">
      {orders.map((o) => (
        <li key={o.id}>
          <NavLink href={`/orders/${o.id}`} className="pressable flex min-h-16 items-center gap-3 px-4 py-3 active:bg-surface-pressed">
            <span className="tabular min-w-14 text-title3 text-fg">{o.offlineCode ?? `#${o.orderNumber}`}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body text-fg">
                {o.lines.map((l) => `${l.quantity} × ${l.itemName}${l.variantName ? ` ${l.variantName}` : ''}`).join(', ')}
              </span>
              <span className="block text-footnote text-fg-muted">
                {o.offlineCode ? dateTimeOf(o.createdAt) : timeOf(o.createdAt)} · {ORDER_TYPE_LABEL[o.orderType]}
                {o.syncedAt && ` · sold offline (${offlineCode(o.id)})`}
                {o.refunds.length > 0 && ` · refunded ${formatPeso(o.refunds.reduce((n, r) => n + r.amountCentavos, 0))}`}
              </span>
              {(o.problem ?? o.offlineNote) && <span className="block text-footnote font-semibold text-danger-text">{o.problem ? `Not recorded: ${o.problem}` : `Check: ${o.offlineNote}`}</span>}
            </span>
            {o.void ? (
              <span className="rounded-full bg-danger-soft px-3 py-1 text-footnote font-semibold text-danger-text">Voided</span>
            ) : (
              <span className="tabular text-amount text-fg">{formatPeso(o.totalCentavos)}</span>
            )}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

/** One order: receipt on screen, print or reprint, void with reason and manager PIN. */
export function OrderPage({ id, isNew }: { id: string; isNew: boolean }) {
  const { me, settings, readOnly } = useAppData();
  const local = useWaitingSales(me.tenantId).find((x) => x.id === id);
  const [saved, setOrder] = useState<Order | null>(null);
  // Until it is sent, this device's own copy is the order
  const order = local?.order ?? saved;
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState<'58' | '80'>(String(settings.receipt.paperWidthMm) as '58' | '80');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [voidError, setVoidError] = useState<string | null>(null);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refund, setRefund] = useState<Refund | null>(null);
  const [dropOpen, setDropOpen] = useState(false);
  const refunded = order?.refunds.reduce((n, r) => n + r.amountCentavos, 0) ?? 0;
  usePrintCleanup();

  useEffect(() => {
    let live = true;
    // A sale just made offline isn't on the server yet, so look here first
    outbox.all().catch(() => []).then((all) => {
      const waiting = all.find((x) => x.id === id);
      if (!live) return;
      if (waiting) return setOrder(waiting.order);
      return api<Order>(`/api/orders/${id}`).then(
        (o) => live && setOrder(o),
        (err) => live && setError(err instanceof ApiError ? err.message : String(err)),
      );
    });
    return () => {
      live = false;
    };
  }, [id, Boolean(local)]);

  return (
    <AppShell>
      {error && !order && <StateView kind="error" title="Couldn’t load this order" message={error} />}
      {!order && !error && <StateView kind="loading" title="Loading receipt" />}
      {order && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
          <div className="min-w-0 space-y-4">
            {isNew ? (
              <div className="rounded-md bg-success-soft p-4" role="status">
                <p className="text-title2 text-fg">Sale complete · {order.offlineCode ? orderLabel(order) : `Order #${order.orderNumber}`}</p>
                {order.payments.some((p) => p.method === 'cash') && (
                  <p className="mt-1 flex flex-wrap items-baseline gap-x-3 text-fg">
                    <span className="text-title3">Change</span>
                    <span className="tabular text-total sm:text-hero">
                      {formatPeso(order.payments.find((p) => p.method === 'cash')?.changeCentavos ?? 0)}
                    </span>
                  </p>
                )}
              </div>
            ) : (
              <h1 className="text-title2 text-fg">{order.offlineCode ? orderLabel(order) : `Order #${order.orderNumber}`}</h1>
            )}

            {local?.problem ? (
              <Banner tone="danger" title="The server didn’t accept this sale" live="off">
                {local.problem} It is still saved on this device.
              </Banner>
            ) : local ? (
              <Banner tone="info" title="Saved on this device" live="off">
                It gets its order number when the internet is back. Until then it can’t be voided or refunded.
              </Banner>
            ) : null}
            {order.offlineNote && (
              <Banner tone="warning" title="Sold offline: please check" live="off">
                {order.offlineNote}.
              </Banner>
            )}
            {order.refunds.map((r) => (
              <Banner key={r.at} tone="neutral" title={`Refunded ${formatPeso(r.amountCentavos)}${r.cashCentavos ? ' in cash' : ' by e-wallet'}`} live="off">
                “{r.reason}” · approved by {r.approvedBy ?? 'a manager'} at {dateTimeOf(r.at)}.
              </Banner>
            ))}

            {order.void && (
              <Banner tone="danger" title="Voided" live="off">
                “{order.void.reason}” · approved by {order.void.approvedBy ?? 'a manager'} at {timeOf(order.void.at)}. Kept on record, left
                out of net sales.
              </Banner>
            )}

            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              {isNew && (
                <Button size="xl" onClick={() => navigate('/')}>
                  New order
                </Button>
              )}
              <Button size="xl" variant={isNew ? 'secondary' : 'primary'} onClick={() => printReceipt(Number(width) as 58 | 80)}>
                {isNew ? 'Print receipt' : 'Reprint receipt'}
              </Button>
            </div>
            <SegmentedControl
              label="Paper width"
              className="max-w-xs"
              segments={[
                { value: '58', label: '58 mm' },
                { value: '80', label: '80 mm' },
              ]}
              value={width}
              onChange={setWidth}
            />

            {local?.problem && (
              <div className="flex flex-wrap gap-2 pt-4">
                <Button variant="tinted" onClick={() => void sendWaitingSales(me.tenantId)}>
                  Try again
                </Button>
                {atLeast(me.role, 'manager') && (
                  <Button variant="destructive-plain" onClick={() => setDropOpen(true)}>
                    Remove from this device…
                  </Button>
                )}
              </div>
            )}
            {!order.void && !order.offlineCode && !readOnly && order.totalCentavos > 0 && (
              <div className="flex flex-wrap gap-2 pt-4">
                {refunded < order.totalCentavos && (
                  <Button variant="tinted" onClick={() => setRefundOpen(true)}>
                    Refund…
                  </Button>
                )}
                {refunded === 0 && (
                  <Button variant="destructive-plain" onClick={() => setConfirmOpen(true)}>
                    Void order…
                  </Button>
                )}
                {voidError && <Banner tone="danger" title={voidError} className="mt-2" />}
              </div>
            )}
          </div>

          <div className="min-w-0">
            <Receipt order={order} settings={settings} className="rounded-md shadow-2" />
          </div>
        </div>
      )}

      {order && (
        <>
          <RefundSheet
            key={refunded}
            open={refundOpen}
            onOpenChange={setRefundOpen}
            order={order}
            left={order.totalCentavos - refunded}
            onContinue={(r) => {
              setVoidError(null);
              setRefund(r);
            }}
          />
          <PinSheet
            open={refund !== null}
            onOpenChange={(o) => !o && setRefund(null)}
            action="refund"
            orderId={order.id}
            purpose={refund ? `Approve refunding ${formatPeso(refund.amountCentavos)} of order #${order.orderNumber}: “${refund.reason}”` : ''}
            onApproved={async (approvalToken) => {
              try {
                setOrder(await api<Order>(`/api/orders/${order.id}/refund`, { method: 'POST', body: { ...refund, approvalToken } }));
              } catch (err) {
                setVoidError(err instanceof ApiError ? err.message : String(err));
              }
            }}
          />
          <ConfirmSheet
            open={dropOpen}
            onOpenChange={setDropOpen}
            title="Remove this sale from the device?"
            description={`This is the only copy of a ${formatPeso(order.totalCentavos)} sale. It will not be in your orders or reports. This can’t be undone.`}
            confirmLabel="Remove sale"
            onConfirm={async () => {
              await outbox.remove(order.id);
              navigate('/orders', { replace: true });
            }}
          />
          <ConfirmSheet
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            title={`Void order #${order.orderNumber}?`}
            description={`${formatPeso(order.totalCentavos)} will be left out of net sales. The order stays on record. A manager PIN is needed next.`}
            confirmLabel="Void order"
            requireReason
            onConfirm={(r) => {
              setVoidError(null);
              setReason(r);
            }}
          />
          <PinSheet
            open={reason !== null}
            onOpenChange={(o) => !o && setReason(null)}
            action="void"
            orderId={order.id}
            purpose={`Approve voiding order #${order.orderNumber} (${formatPeso(order.totalCentavos)}): “${reason ?? ''}”`}
            onApproved={async (approvalToken) => {
              try {
                setOrder(await api<Order>(`/api/orders/${order.id}/void`, { method: 'POST', body: { reason, approvalToken } }));
              } catch (err) {
                setVoidError(err instanceof ApiError ? err.message : String(err));
              }
            }}
          />
        </>
      )}
    </AppShell>
  );
}

interface Refund {
  id: string;
  amountCentavos: number;
  method: 'cash' | 'e-wallet';
  reason: string;
}

/** How much goes back, how, and why. The manager's PIN comes next. */
function RefundSheet({ open, onOpenChange, order, left, onContinue }: { open: boolean; onOpenChange: (o: boolean) => void; order: Order; left: number; onContinue: (r: Refund) => void }) {
  const [amount, setAmount] = useState(pesoInput(left));
  const [method, setMethod] = useState<Refund['method']>(order.payments.some((p) => p.method === 'cash') ? 'cash' : 'e-wallet');
  // One id until it goes through, so trying again after a lost answer can't refund twice
  const [id] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState('');
  const centavos = parsePeso(amount);
  const problem = centavos === null || centavos === 0 ? 'Enter an amount like 90 or 90.50' : centavos > left ? `Up to ${formatPeso(left)} can be refunded` : null;
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Refund order #${order.orderNumber}`}
      description="The order stays on record. A manager PIN is needed next."
      footer={
        <Button
          size="lg"
          block
          disabled={problem !== null || !reason.trim()}
          onClick={() => {
            // Close this sheet first so only one is on screen while the PIN is entered
            onOpenChange(false);
            onContinue({ id, amountCentavos: centavos!, method, reason: reason.trim() });
          }}
        >
          Ask manager to approve
        </Button>
      }
    >
      <div className="space-y-4 rounded-md bg-surface p-4 shadow-1">
        <TextField label="Amount (₱)" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" error={amount ? problem : null} />
        <SegmentedControl
          label="How the money goes back"
          segments={[
            { value: 'cash', label: 'Cash' },
            { value: 'e-wallet', label: 'E-wallet' },
          ]}
          value={method}
          onChange={setMethod}
        />
        <p className="text-footnote text-fg-muted">
          {method === 'cash' ? 'Take the cash from this register’s drawer.' : 'Send it back in the GCash or Maya app yourself. This only records it.'}
        </p>
        <TextField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="e.g. Spilled drink" />
      </div>
    </Sheet>
  );
}
