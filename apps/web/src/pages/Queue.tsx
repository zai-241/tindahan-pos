import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { choiceSummary } from '@/features/cart';
import { ORDER_TYPE_LABEL, timeOf, type Order, type QueueStatus } from '@/features/types';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';

const POLL_MS = 3000;

/**
 * Order queue for the prep counter, meant for a second screen signed in to the same
 * business. Preparing → Ready → Completed (picked up). Refreshes every 3 seconds.
 */
export function Queue() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOrders((await api<{ orders: Order[] }>('/api/orders')).orders.filter((o) => !o.void));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const move = async (order: Order, status: QueueStatus) => {
    setBusy(order.id);
    try {
      const updated = await api<Order>(`/api/orders/${order.id}/queue`, { method: 'POST', body: { status } });
      setOrders((list) => list?.map((o) => (o.id === updated.id ? updated : o)) ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const oldestFirst = (s: QueueStatus) => (orders ?? []).filter((o) => o.queueStatus === s).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const columns: { status: QueueStatus; title: string; list: Order[] }[] = [
    { status: 'preparing', title: 'Preparing', list: oldestFirst('preparing') },
    { status: 'ready', title: 'Ready for pickup', list: oldestFirst('ready') },
    { status: 'completed', title: 'Picked up', list: oldestFirst('completed').reverse().slice(0, 6) },
  ];

  return (
    <AppShell wide>
      <h1 className="mb-4 text-title2 text-fg">Order queue</h1>
      {error && <Banner tone="danger" title="Queue not updating" className="mb-4">{error}</Banner>}
      {!orders && !error && <StateView kind="loading" title="Loading the queue" />}
      {orders && (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          {columns.map((col) => (
            <section key={col.status} aria-labelledby={`q-${col.status}`} className="min-w-0">
              <h2 id={`q-${col.status}`} className="mb-3 flex items-center gap-2 text-headline text-fg">
                {col.title}
                <span className="tabular rounded-full bg-surface-2 px-2 text-footnote font-semibold text-fg">{col.list.length}</span>
              </h2>
              {col.list.length === 0 ? (
                <p className="rounded-md bg-surface-2 px-4 py-6 text-center text-footnote text-fg-muted">None</p>
              ) : (
                <ul className="space-y-3">
                  {col.list.map((o) => (
                    <li key={o.id} className={cn('rounded-md bg-surface p-4 shadow-1', col.status === 'ready' && 'ring-2 ring-success')}>
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="tabular text-title1 text-fg">#{o.orderNumber}</p>
                        <p className="text-footnote text-fg-muted">
                          {ORDER_TYPE_LABEL[o.orderType]} · {timeOf(o.createdAt)}
                        </p>
                      </div>
                      <ul className="mt-2 space-y-1">
                        {o.lines.map((l, i) => (
                          <li key={i} className="text-body text-fg">
                            <span className="font-semibold">
                              {l.quantity} × {l.itemName} {l.variantName}
                            </span>
                            {l.modifiers.length > 0 && <span className="block text-footnote text-fg-muted">{choiceSummary(l.modifiers)}</span>}
                          </li>
                        ))}
                      </ul>
                      {o.note && <p className="mt-2 rounded-sm bg-warning-soft px-3 py-2 text-footnote text-fg">Note: {o.note}</p>}
                      <div className="mt-3">
                        {col.status === 'preparing' && (
                          <Button block loading={busy === o.id} onClick={() => move(o, 'ready')}>
                            Mark #{o.orderNumber} ready
                          </Button>
                        )}
                        {col.status === 'ready' && (
                          <div className="flex gap-2">
                            <Button variant="secondary" loading={busy === o.id} onClick={() => move(o, 'preparing')}>
                              Back
                            </Button>
                            <Button block loading={busy === o.id} onClick={() => move(o, 'completed')}>
                              #{o.orderNumber} picked up
                            </Button>
                          </div>
                        )}
                        {col.status === 'completed' && (
                          <Button variant="plain" loading={busy === o.id} onClick={() => move(o, 'ready')}>
                            Undo: back to ready
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}
    </AppShell>
  );
}
