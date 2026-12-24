import { createContext, useContext, useEffect, useReducer, type ReactNode } from 'react';
import { computeTotals, type DiscountInput, type OrderTotals, type PaymentInput, type TaxSettings } from '@pos/core';
import { storage } from '@/lib/storage';
import type { OrderType } from './types';

export interface CartLine {
  key: string;
  itemId: string;
  variantId: string;
  itemName: string;
  variantName: string;
  unitPriceCentavos: number;
  modifiers: { id: string; group: string; name: string; priceCentavos: number }[];
  quantity: number;
}

export type CartDiscount =
  | { kind: 'percent'; basisPoints: number; approvalToken: string; approverName: string }
  | { kind: 'fixed'; amountCentavos: number; approvalToken: string; approverName: string }
  | { kind: 'senior' | 'pwd'; lineKeys: string[]; idNumber: string };

export interface Cart {
  /** Client-generated id. Retrying a save with it can never create a second order. */
  orderId: string;
  orderType: OrderType;
  note: string;
  lines: CartLine[];
  discount: CartDiscount | null;
}

type Action =
  | { type: 'add'; line: Omit<CartLine, 'key'> }
  | { type: 'quantity'; key: string; quantity: number }
  | { type: 'orderType'; orderType: OrderType }
  | { type: 'note'; note: string }
  | { type: 'discount'; discount: CartDiscount | null }
  | { type: 'clear' };

const STORAGE_KEY = 'pos.cart';

function emptyCart(orderType: OrderType = 'take_out'): Cart {
  return { orderId: crypto.randomUUID(), orderType, note: '', lines: [], discount: null };
}

/** Same item, size and options → one line with a bigger quantity. */
function sameChoice(a: Omit<CartLine, 'key'>, b: Omit<CartLine, 'key'>) {
  const ids = (l: Omit<CartLine, 'key'>) => l.modifiers.map((m) => m.id).sort().join(',');
  return a.variantId === b.variantId && ids(a) === ids(b);
}

function reducer(cart: Cart, action: Action): Cart {
  switch (action.type) {
    case 'add': {
      const existing = cart.lines.find((l) => sameChoice(l, action.line));
      if (existing) {
        return { ...cart, lines: cart.lines.map((l) => (l === existing ? { ...l, quantity: l.quantity + action.line.quantity } : l)) };
      }
      return { ...cart, lines: [...cart.lines, { ...action.line, key: crypto.randomUUID() }] };
    }
    case 'quantity': {
      const lines = action.quantity <= 0
        ? cart.lines.filter((l) => l.key !== action.key)
        : cart.lines.map((l) => (l.key === action.key ? { ...l, quantity: Math.min(999, action.quantity) } : l));
      let discount = cart.discount;
      // A Senior/PWD discount only covers lines still on the order.
      if (discount && (discount.kind === 'senior' || discount.kind === 'pwd')) {
        const keys = discount.lineKeys.filter((k) => lines.some((l) => l.key === k));
        discount = keys.length ? { ...discount, lineKeys: keys } : null;
      }
      return { ...cart, lines, discount: lines.length ? discount : null };
    }
    case 'orderType':
      return { ...cart, orderType: action.orderType };
    case 'note':
      return { ...cart, note: action.note.slice(0, 200) };
    case 'discount':
      return { ...cart, discount: action.discount };
    case 'clear':
      return emptyCart(cart.orderType);
  }
}

function load(): Cart {
  try {
    const raw = storage.get(STORAGE_KEY);
    if (raw) {
      const c = JSON.parse(raw) as Cart;
      if (c.orderId && Array.isArray(c.lines)) return c;
    }
  } catch {
    /* start fresh */
  }
  return emptyCart();
}

const CartContext = createContext<{ cart: Cart; dispatch: (a: Action) => void } | null>(null);

/** The order being built. Kept in local storage so a reload or a crash never loses it. */
export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, dispatch] = useReducer(reducer, undefined, load);
  useEffect(() => storage.set(STORAGE_KEY, JSON.stringify(cart)), [cart]);
  return <CartContext.Provider value={{ cart, dispatch }}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart outside CartProvider');
  return ctx;
}

export function itemCount(cart: Cart) {
  return cart.lines.reduce((n, l) => n + l.quantity, 0);
}

export function discountInput(cart: Cart): DiscountInput | null {
  const d = cart.discount;
  if (!d) return null;
  if (d.kind === 'percent') return { kind: 'percent', basisPoints: d.basisPoints };
  if (d.kind === 'fixed') return { kind: 'fixed', amountCentavos: d.amountCentavos };
  return { kind: d.kind, lineIndexes: d.lineKeys.map((k) => cart.lines.findIndex((l) => l.key === k)).filter((i) => i >= 0) };
}

/** Every figure shown on screen comes from the same function the server uses. */
export function cartTotals(cart: Cart, tax: TaxSettings, payments?: PaymentInput[]): OrderTotals {
  return computeTotals({
    lines: cart.lines.map((l) => ({
      unitPriceCentavos: l.unitPriceCentavos,
      modifierPricesCentavos: l.modifiers.map((m) => m.priceCentavos),
      quantity: l.quantity,
    })),
    discount: discountInput(cart),
    tax,
    payments,
  });
}

/** "Less ice · Pearls": the choices worth reading back, without the defaults' group names. */
export function choiceSummary(modifiers: { group?: string; name: string }[]): string {
  return modifiers.map((m) => (m.group === 'Sugar level' ? `${m.name} sugar` : m.name)).join(' · ');
}
