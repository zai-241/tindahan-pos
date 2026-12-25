import type { TaxSettings } from '@pos/core';

export type Role = 'owner' | 'manager' | 'cashier';

export interface Me {
  tenantId: string;
  businessName: string;
  role: Role;
  status: 'active' | 'read_only' | 'canceled' | 'provisioning' | 'deleted';
  /** "account": signed in by email. "staff": PIN session on a registered register. */
  via: 'account' | 'staff';
  device: { id: string; name: string } | null;
  member: { id: string; name: string; role: Role; hasPin: boolean };
}

const RANK: Record<Role, number> = { cashier: 0, manager: 1, owner: 2 };
/** Same rule as the API: is this role at least `min`? The server still checks every call. */
export const atLeast = (role: Role, min: Role) => RANK[role] >= RANK[min];
export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', manager: 'Manager', cashier: 'Cashier' };

export interface Settings {
  business: { name: string; address: string; tin: string };
  tax: TaxSettings & { confirmed: boolean };
  receipt: { header: string; footer: string; paperWidthMm: 58 | 80 };
}

export interface RawCatalog {
  categories: { id: string; name: string; sort_order: number }[];
  items: { id: string; category_id: string; name: string; sold_out: number; sort_order: number }[];
  variants: { id: string; item_id: string; name: string; price_centavos: number; sort_order: number }[];
  modifierGroups: { id: string; name: string; selection: 'single' | 'multiple'; required: number; sort_order: number }[];
  modifiers: { id: string; group_id: string; name: string; price_centavos: number; is_default: number; sort_order: number }[];
  itemModifierGroups: { item_id: string; group_id: string; sort_order: number }[];
}

export interface Modifier {
  id: string;
  name: string;
  priceCentavos: number;
  isDefault: boolean;
}

export interface ModifierGroup {
  id: string;
  name: string;
  selection: 'single' | 'multiple';
  required: boolean;
  modifiers: Modifier[];
}

export interface MenuItem {
  id: string;
  categoryId: string;
  name: string;
  soldOut: boolean;
  variants: { id: string; name: string; priceCentavos: number }[];
  groups: ModifierGroup[];
}

export interface Menu {
  categories: { id: string; name: string }[];
  items: MenuItem[];
}

export interface OrderLineView {
  itemName: string;
  variantName: string | null;
  unitPriceCentavos: number;
  modifiers: { group: string; name: string; priceCentavos: number }[];
  quantity: number;
  lineTotalCentavos: number;
  note: string | null;
}

export type OrderType = 'dine_in' | 'take_out' | 'delivery';
export type QueueStatus = 'preparing' | 'ready' | 'completed';

export interface Order {
  id: string;
  orderNumber: number;
  orderType: OrderType;
  queueStatus: QueueStatus;
  note: string | null;
  subtotalCentavos: number;
  discountCentavos: number;
  vatableCentavos: number;
  vatCentavos: number;
  vatExemptCentavos: number;
  totalCentavos: number;
  cashierName: string | null;
  createdAt: string;
  lines: OrderLineView[];
  discount: { kind: string; label: string; basisPoints: number | null; amountCentavos: number; idNumber: string | null; approvedBy: string | null } | null;
  payments: { method: string; amountCentavos: number; tenderedCentavos: number | null; changeCentavos: number | null; reference: string | null }[];
  void: { reason: string; at: string; approvedBy: string | null } | null;
  refunds: { amountCentavos: number; cashCentavos: number; reason: string; at: string; approvedBy: string | null }[];
  /** When a sale made without internet reached the server; null for a normal sale. */
  syncedAt: string | null;
  /** Something for a manager to check about an offline sale. */
  offlineNote: string | null;
  /** Only while the sale waits on this device: its real number comes from the server. */
  offlineCode?: string;
}

/** Short code on an offline receipt. It is part of the order id, so it can be matched later. */
export const offlineCode = (id: string) => id.slice(0, 5).toUpperCase();
/** "#12", or "Offline 3F2A9" while the sale waits to be sent. */
export const orderLabel = (o: Pick<Order, 'orderNumber' | 'offlineCode'>) => (o.offlineCode ? `Offline ${o.offlineCode}` : `#${o.orderNumber}`);

export const ORDER_TYPE_LABEL: Record<OrderType, string> = { dine_in: 'Dine-in', take_out: 'Take-out', delivery: 'Delivery' };
export const METHOD_LABEL: Record<string, string> = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', card: 'Card' };

export function buildMenu(raw: RawCatalog): Menu {
  const groups = new Map<string, ModifierGroup>(
    raw.modifierGroups.map((g) => [
      g.id,
      { id: g.id, name: g.name, selection: g.selection, required: Boolean(g.required), modifiers: [] },
    ]),
  );
  for (const m of raw.modifiers) {
    groups.get(m.group_id)?.modifiers.push({ id: m.id, name: m.name, priceCentavos: Number(m.price_centavos), isDefault: Boolean(m.is_default) });
  }
  return {
    categories: raw.categories.map((c) => ({ id: c.id, name: c.name })),
    items: raw.items.map((i) => ({
      id: i.id,
      categoryId: i.category_id,
      name: i.name,
      soldOut: Boolean(i.sold_out),
      variants: raw.variants
        .filter((v) => v.item_id === i.id)
        .map((v) => ({ id: v.id, name: v.name, priceCentavos: Number(v.price_centavos) })),
      groups: raw.itemModifierGroups
        .filter((l) => l.item_id === i.id)
        .map((l) => groups.get(l.group_id))
        .filter((g): g is ModifierGroup => Boolean(g)),
    })),
  };
}

/** Manila time, e.g. "2:31 PM". */
export function timeOf(iso: string): string {
  return new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

export function dateTimeOf(iso: string): string {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}
