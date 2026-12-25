import type { Order } from '@/features/types';

/** A sale made without internet, waiting on this device until the server has it. */
export interface WaitingSale {
  /** The order id. Sending it twice can never make a second order. */
  id: string;
  tenantId: string;
  soldAt: string;
  /** What gets sent. */
  body: Record<string, unknown>;
  /** What the receipt shows until then. */
  order: Order;
  /** Why the server refused it, if it did. The sale stays here until someone deals with it. */
  problem: string | null;
}

const STORE = 'sales';
let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('tindahan-pos', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  opening.catch(() => (opening = null));
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    // "strict": the sale is on the disk before we say so, even if the power goes a second later.
    const tx = db.transaction(STORE, mode, { durability: mode === 'readwrite' ? 'strict' : 'default' });
    const req = work(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = tx.onerror = () => reject(tx.error ?? req.error);
  });
}

const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('pos-outbox');
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
if (channel) channel.onmessage = tell;
const changed = () => {
  tell();
  channel?.postMessage(1);
};

export const outbox = {
  /** Oldest first. */
  all: async (): Promise<WaitingSale[]> => (await run<WaitingSale[]>('readonly', (s) => s.getAll())).sort((a, b) => a.soldAt.localeCompare(b.soldAt)),
  save: async (sale: WaitingSale) => {
    await run('readwrite', (s) => s.put(sale));
    changed();
  },
  remove: async (id: string) => {
    await run('readwrite', (s) => s.delete(id));
    changed();
  },
  /** Called after any change, in this tab or another one. */
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
