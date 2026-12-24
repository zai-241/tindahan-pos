import { useCallback, useEffect, useState } from 'react';
import { AppShell, NavLink } from '@/components/AppShell';
import { PinSheet } from '@/components/PinSheet';
import { printReceipt, Receipt, usePrintCleanup } from '@/components/Receipt';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ConfirmSheet } from '@/components/ui/Sheet';
import { useAppData } from '@/features/appData';
import { ORDER_TYPE_LABEL, timeOf, type Order } from '@/features/types';
import { api, ApiError } from '@/lib/api';
import { formatPeso } from '@/lib/money';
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
  const { orders, error, load } = useOrders();
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AppShell>
      <h1 className="mb-4 text-title2 text-fg">Today’s orders</h1>
      {error && !orders && <StateView kind="error" title="Couldn’t load orders" message={error} action={<Button onClick={load}>Try again</Button>} />}
      {!orders && !error && <StateView kind="loading" title="Loading orders" />}
      {orders && orders.length === 0 && <StateView kind="empty" title="No orders yet today" message="Completed sales show up here." />}
      {orders && orders.length > 0 && (
        <ul className="divide-y divide-separator overflow-hidden rounded-md bg-surface shadow-1">
          {orders.map((o) => (
            <li key={o.id}>
              <NavLink href={`/orders/${o.id}`} className="pressable flex min-h-16 items-center gap-3 px-4 py-3 active:bg-surface-pressed">
                <span className="tabular w-14 text-title3 text-fg">#{o.orderNumber}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-fg">
                    {o.lines.map((l) => `${l.quantity} × ${l.itemName}${l.variantName ? ` ${l.variantName}` : ''}`).join(', ')}
                  </span>
                  <span className="block text-footnote text-fg-muted">
                    {timeOf(o.createdAt)} · {ORDER_TYPE_LABEL[o.orderType]}
                  </span>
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
      )}
    </AppShell>
  );
}

/** One order: receipt on screen, print or reprint, void with reason and manager PIN. */
export function OrderPage({ id, isNew }: { id: string; isNew: boolean }) {
  const { settings } = useAppData();
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState<'58' | '80'>(String(settings.receipt.paperWidthMm) as '58' | '80');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [voidError, setVoidError] = useState<string | null>(null);
  usePrintCleanup();

  useEffect(() => {
    api<Order>(`/api/orders/${id}`).then(setOrder, (err) => setError(err instanceof ApiError ? err.message : String(err)));
  }, [id]);

  return (
    <AppShell>
      {error && <StateView kind="error" title="Couldn’t load this order" message={error} />}
      {!order && !error && <StateView kind="loading" title="Loading receipt" />}
      {order && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
          <div className="min-w-0 space-y-4">
            {isNew ? (
              <div className="rounded-md bg-success-soft p-4" role="status">
                <p className="text-title2 text-fg">Sale complete · Order #{order.orderNumber}</p>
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
              <h1 className="text-title2 text-fg">Order #{order.orderNumber}</h1>
            )}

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

            {!order.void && (
              <div className="pt-4">
                <Button variant="destructive-plain" onClick={() => setConfirmOpen(true)}>
                  Void order…
                </Button>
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
