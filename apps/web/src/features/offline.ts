import { useEffect, useState } from 'react';
import type { PaymentInput } from '@pos/core';
import { api, ApiError } from '@/lib/api';
import { outbox, type WaitingSale } from '@/lib/outbox';
import { cartTotals, discountInput, type Cart } from './cart';
import { offlineCode, type Me, type Settings } from './types';

/** How long a device may keep selling on its saved menu and plan before it has to connect once. */
export const OFFLINE_DAYS = 7;
export const savedCopyExpired = (savedAt: string) => Date.now() - Date.parse(savedAt) > OFFLINE_DAYS * 86_400_000;

/** The parts of a sale that are the same whether it goes to the server now or later. */
export function saleBody(cart: Cart, payments: PaymentInput[], totalCentavos: number, deviceId: string) {
  const d = cart.discount;
  return {
    deviceId,
    orderType: cart.orderType,
    note: cart.note || null,
    lines: cart.lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, quantity: l.quantity, modifierIds: l.modifiers.map((m) => m.id) })),
    discount: d && { ...discountInput(cart)!, ...('idNumber' in d ? { idNumber: d.idNumber } : {}) },
    approvalToken: d && 'approvalToken' in d ? d.approvalToken : undefined,
    payments,
    expectedTotalCentavos: totalCentavos,
  };
}

/** Everything the server needs to record this sale later, plus the receipt to show now. */
export function offlineSale(cart: Cart, payments: PaymentInput[], deviceId: string, me: Me, settings: Settings, soldAt = new Date().toISOString()): WaitingSale {
  const t = cartTotals(cart, settings.tax, payments);
  const { confirmed: _, ...tax } = settings.tax;
  const d = cart.discount;
  return {
    id: cart.orderId,
    tenantId: me.tenantId,
    soldAt,
    problem: null,
    body: {
      ...saleBody(cart, payments, t.totalCentavos, deviceId),
      offline: {
        soldAt,
        cashierMemberId: me.member.id,
        tax,
        lines: cart.lines.map(({ itemName, variantName, unitPriceCentavos, modifiers }) => ({ itemName, variantName, unitPriceCentavos, modifiers })),
      },
    },
    order: {
      id: cart.orderId,
      orderNumber: 0,
      offlineCode: offlineCode(cart.orderId),
      orderType: cart.orderType,
      queueStatus: 'preparing',
      note: cart.note || null,
      subtotalCentavos: t.subtotalCentavos,
      discountCentavos: t.discountCentavos,
      vatableCentavos: t.vatableCentavos,
      vatCentavos: t.vatCentavos,
      vatExemptCentavos: t.vatExemptCentavos,
      totalCentavos: t.totalCentavos,
      cashierName: me.member.name,
      createdAt: soldAt,
      lines: cart.lines.map((l, i) => ({
        itemName: l.itemName,
        variantName: l.variantName,
        unitPriceCentavos: l.unitPriceCentavos,
        modifiers: l.modifiers,
        quantity: l.quantity,
        lineTotalCentavos: t.lines[i]!.grossCentavos,
        note: null,
      })),
      discount: d && {
        kind: d.kind,
        label: d.kind === 'senior' ? 'Senior Citizen' : d.kind === 'pwd' ? 'PWD' : 'Promo',
        basisPoints: d.kind === 'percent' ? d.basisPoints : null,
        amountCentavos: t.discountCentavos,
        idNumber: 'idNumber' in d ? d.idNumber : null,
        approvedBy: 'approverName' in d ? d.approverName : null,
      },
      payments: t.payments,
      void: null,
      refunds: [],
      syncedAt: null,
      offlineNote: null,
    },
  };
}

let sending: Promise<void> | null = null;

/**
 * Sends waiting sales, oldest first. No answer, a server fault or an ended sign-in stops the round and
 * keeps everything for the next one. A sale the server refuses is kept too, with the reason.
 */
export function sendWaitingSales(tenantId: string): Promise<void> {
  sending ??= (async () => {
    for (const sale of await outbox.all()) {
      if (sale.tenantId !== tenantId) continue;
      try {
        await api(`/api/offline-orders/${sale.id}`, { method: 'PUT', body: sale.body, timeoutMs: 20_000 });
        await outbox.remove(sale.id);
      } catch (e) {
        if (!(e instanceof ApiError) || e.offline || e.status >= 500 || e.status === 401 || e.status === 429) return;
        if (sale.problem !== e.message) await outbox.save({ ...sale, problem: e.message });
      }
    }
  })().finally(() => {
    sending = null;
  });
  return sending;
}

/** The sales waiting on this device, for one business or (on the PIN screen) all of them. */
export function useWaitingSales(tenantId?: string): WaitingSale[] {
  const [sales, setSales] = useState<WaitingSale[]>([]);
  useEffect(() => {
    let live = true;
    const load = () => void outbox.all().then((all) => live && setSales(all.filter((s) => !tenantId || s.tenantId === tenantId)), () => {});
    load();
    const stop = outbox.subscribe(load);
    return () => {
      live = false;
      stop();
    };
  }, [tenantId]);
  return sales;
}

