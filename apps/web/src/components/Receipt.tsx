import { useEffect } from 'react';
import { choiceSummary } from '@/features/cart';
import { dateTimeOf, METHOD_LABEL, ORDER_TYPE_LABEL, orderLabel, type Order, type Settings } from '@/features/types';
import { cn } from '@/lib/cn';
import { formatPeso } from '@/lib/money';

/**
 * The receipt, drawn once and used twice: on screen (a white paper card) and on a 58 mm or
 * 80 mm thermal printer through the browser's print dialog. Always black on white.
 * "This is not an official receipt" is fixed text until BIR accreditation.
 */
export function Receipt({ order, settings, className }: { order: Order; settings: Settings; className?: string }) {
  const vatRemoved = order.subtotalCentavos - order.discountCentavos - order.totalCentavos +
    (settings.tax.vatRegistered && !settings.tax.pricesIncludeVat ? order.vatCentavos : 0);
  const header = settings.receipt.header || settings.business.name;
  return (
    <article
      aria-label={`Receipt for order ${order.offlineCode ?? order.orderNumber}`}
      className={cn('receipt-paper mx-auto w-full max-w-[360px] bg-[#fff] px-4 py-5 font-mono text-[13px] leading-snug text-[#000]', className)}
    >
      <header className="text-center">
        <p className="text-[15px] font-bold">{header}</p>
        {settings.business.address && <p>{settings.business.address}</p>}
        {settings.business.tin && <p>TIN {settings.business.tin}</p>}
      </header>

      <Rule />
      <p className="text-center text-[22px] font-bold">{order.offlineCode ? orderLabel(order).toUpperCase() : `ORDER #${order.orderNumber}`}</p>
      <p className="text-center">{ORDER_TYPE_LABEL[order.orderType]}</p>
      <Row left={dateTimeOf(order.createdAt)} />
      {order.cashierName && <Row left={`Cashier: ${order.cashierName}`} />}
      {order.void && <p className="my-2 border-2 border-[#000] py-1 text-center text-[16px] font-bold">VOIDED</p>}
      <Rule />

      <ul>
        {order.lines.map((l, i) => (
          <li key={i} className="py-0.5">
            <Row left={`${l.quantity} × ${l.itemName}${l.variantName ? ` ${l.variantName}` : ''}`} right={formatPeso(l.lineTotalCentavos)} />
            {l.modifiers.length > 0 && <p className="pl-4">{choiceSummary(l.modifiers)}</p>}
            {l.note && <p className="pl-4">Note: {l.note}</p>}
          </li>
        ))}
      </ul>
      <Rule />

      <Row left="Subtotal" right={formatPeso(order.subtotalCentavos)} />
      {vatRemoved > 0 && <Row left="Less VAT (exempt)" right={`−${formatPeso(vatRemoved)}`} />}
      {order.discount && order.discountCentavos > 0 && (
        <Row left={`Less ${order.discount.label}`} right={`−${formatPeso(order.discountCentavos)}`} />
      )}
      <Row left="TOTAL" right={formatPeso(order.totalCentavos)} strong />

      {order.payments.map((p, i) => (
        <div key={i}>
          {p.method === 'cash' ? (
            <>
              <Row left="Cash" right={formatPeso(p.tenderedCentavos ?? p.amountCentavos)} />
              <Row left="Change" right={formatPeso(p.changeCentavos ?? 0)} strong />
            </>
          ) : (
            <>
              <Row left={METHOD_LABEL[p.method] ?? p.method} right={formatPeso(p.amountCentavos)} />
              {p.reference && <Row left={`  Ref ${p.reference}`} />}
            </>
          )}
        </div>
      ))}

      {order.refunds.map((r, i) => (
        <Row key={i} left="REFUNDED" right={`−${formatPeso(r.amountCentavos)}`} strong />
      ))}

      {settings.tax.vatRegistered && (
        <>
          <Rule />
          <Row left="VATable sales" right={formatPeso(order.vatableCentavos)} />
          <Row left={`VAT ${settings.tax.vatRateBasisPoints / 100}%`} right={formatPeso(order.vatCentavos)} />
          <Row left="VAT-exempt sales" right={formatPeso(order.vatExemptCentavos)} />
        </>
      )}
      {order.discount?.idNumber && (
        <>
          <Rule />
          <Row left={`${order.discount.label} ID: ${order.discount.idNumber}`} />
          <Row left="Signature: ____________" />
        </>
      )}

      <Rule />
      {settings.receipt.footer && <p className="text-center">{settings.receipt.footer.replace(/\s*This is not an official receipt\.?/i, '')}</p>}
      <p className="mt-1 text-center font-bold">THIS IS NOT AN OFFICIAL RECEIPT</p>
    </article>
  );
}

function Rule() {
  return <hr aria-hidden="true" className="my-2 border-0 border-t border-dashed border-[#000]" />;
}

function Row({ left, right, strong }: { left: string; right?: string; strong?: boolean }) {
  return (
    <p className={cn('flex justify-between gap-3', strong && 'text-[15px] font-bold')}>
      <span className="min-w-0 break-words">{left}</span>
      {right && <span className="shrink-0 tabular-nums">{right}</span>}
    </p>
  );
}

/**
 * Print just the receipt at the chosen paper width. Adds a print stylesheet for the
 * duration of the dialog and removes it afterwards.
 */
export function printReceipt(widthMm: 58 | 80) {
  const style = document.createElement('style');
  style.textContent = `@page { size: ${widthMm}mm auto; margin: 0 }
    @media print {
      body * { visibility: hidden !important; }
      .receipt-paper, .receipt-paper * { visibility: visible !important; }
      .receipt-paper { position: absolute; left: 0; top: 0; width: ${widthMm}mm !important; max-width: none !important;
        padding: 2mm !important; font-size: ${widthMm === 58 ? 10 : 12}px !important; box-shadow: none !important; }
    }`;
  document.head.appendChild(style);
  const cleanup = () => {
    style.remove();
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

/** Remove any leftover print styles if a page unmounts mid-print. */
export function usePrintCleanup() {
  useEffect(() => () => {
    window.dispatchEvent(new Event('afterprint'));
  }, []);
}
