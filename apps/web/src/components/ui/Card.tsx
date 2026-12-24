import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { formatPeso } from '@/lib/money';

/** Solid surface for content a cashier reads: cart, totals, settings groups. Never glass. */
export const Card = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { inset?: boolean }>(function Card(
  { className, inset = true, ...props },
  ref,
) {
  return <div ref={ref} className={cn('rounded-md bg-surface text-fg shadow-1', inset && 'p-4', className)} {...props} />;
});

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn('text-headline text-fg', className)} {...props} />;
}

export function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-footnote text-fg-muted', className)} {...props} />;
}

/**
 * iOS grouped list: rows with hairline separators inside one solid card.
 * Use for settings and for the cart.
 */
export function GroupedList({
  header,
  footer,
  children,
  className,
}: {
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      {header && <h2 className="px-4 pb-2 text-footnote font-semibold uppercase tracking-wide text-fg-muted">{header}</h2>}
      <div className="divide-y divide-separator overflow-hidden rounded-md bg-surface shadow-1">{children}</div>
      {footer && <p className="px-4 pt-2 text-footnote text-fg-muted">{footer}</p>}
    </section>
  );
}

export function ListRow({
  title,
  detail,
  trailing,
  className,
}: {
  title: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex min-h-14 items-center gap-3 px-4 py-2', className)}>
      <div className="min-w-0 flex-1">
        <div className="text-body text-fg">{title}</div>
        {detail && <div className="text-footnote text-fg-muted">{detail}</div>}
      </div>
      {trailing}
    </div>
  );
}

/**
 * The big tappable item on the sell screen: a Card that is a button.
 * Solid, ≥ 88px tall, price in tabular numerals. Sold-out items stay visible but disabled.
 */
export function ItemTile({
  name,
  priceCentavos,
  priceSuffix,
  soldOut = false,
  className,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  name: string;
  priceCentavos: number;
  priceSuffix?: string;
  soldOut?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={soldOut || props.disabled}
      className={cn(
        'pressable flex min-h-[var(--touch-item)] w-full flex-col items-start justify-between gap-2 rounded-md bg-surface p-4 text-left shadow-1',
        'active:bg-surface-pressed disabled:cursor-not-allowed',
        className,
      )}
      {...props}
    >
      <span className={cn('text-headline', soldOut ? 'text-fg-muted' : 'text-fg')}>{name}</span>
      {soldOut ? (
        <span className="rounded-full bg-danger-soft px-2 py-0.5 text-caption font-semibold text-danger-text">Sold out</span>
      ) : (
        <span className="tabular text-amount text-fg">
          {formatPeso(priceCentavos)}
          {priceSuffix && <span className="ml-1 text-footnote font-normal text-fg-muted">{priceSuffix}</span>}
        </span>
      )}
    </button>
  );
}
