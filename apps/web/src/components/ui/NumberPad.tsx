import { useEffect, useRef } from 'react';
import { cn } from '@/lib/cn';
import { formatPeso, pesoLabel } from '@/lib/money';

const MAX_PESO_DIGITS = 7; // up to ₱9,999,999

/**
 * Cash-tendered keypad. The cashier types whole pesos ("5", "0", "0" → ₱500.00); the value
 * is always reported in integer centavos. Quick-cash buttons cover the common bills.
 * Solid keys, 64px tall, never glass. Works with a hardware keyboard too
 * (digits, Backspace, Escape to clear) while the pad has focus.
 */
export function NumberPad({
  valueCentavos,
  onChange,
  quickAmountsCentavos = [10000, 20000, 50000, 100000],
  exactCentavos,
  label = 'Amount tendered',
  className,
}: {
  valueCentavos: number;
  onChange: (centavos: number) => void;
  quickAmountsCentavos?: number[];
  /** When set, shows an "Exact" quick button for this amount. */
  exactCentavos?: number;
  label?: string;
  className?: string;
}) {
  const pesos = Math.floor(valueCentavos / 100);
  const digits = pesos === 0 ? '' : String(pesos);
  const rootRef = useRef<HTMLDivElement>(null);

  const setDigits = (next: string) => {
    const trimmed = next.replace(/^0+/, '').slice(0, MAX_PESO_DIGITS);
    onChange(trimmed ? Number(trimmed) * 100 : 0);
  };
  const press = (key: string) => {
    if (key === 'back') setDigits(digits.slice(0, -1));
    else if (key === 'clear') setDigits('');
    else setDigits(digits + key);
  };

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('back');
      else if (e.key === 'Escape' && digits) press('clear');
      else return;
      e.preventDefault();
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  });

  const quick = [...(exactCentavos ? [exactCentavos] : []), ...quickAmountsCentavos.filter((q) => q !== exactCentavos)];

  return (
    <div ref={rootRef} className={cn('flex flex-col gap-3', className)} role="group" aria-label={label}>
      <output
        className="flex min-h-20 items-center justify-end rounded-md bg-surface px-4 shadow-1"
        aria-live="polite"
        aria-label={`${label}: ${pesoLabel(valueCentavos)}`}
      >
        <span className={cn('tabular text-total', valueCentavos ? 'text-fg' : 'text-fg-muted')}>{formatPeso(valueCentavos)}</span>
      </output>

      {quick.length > 0 && (
        <div className="grid grid-cols-4 gap-2">
          {quick.slice(0, 4).map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => onChange(q)}
              className="pressable tabular h-12 rounded-sm bg-accent-soft text-footnote font-semibold text-accent-text active:bg-surface-pressed"
            >
              {q === exactCentavos ? 'Exact' : formatPeso(q).replace('.00', '')}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0'].map((k) => (
          <Key key={k} onPress={() => press(k)}>
            {k}
          </Key>
        ))}
        <Key onPress={() => press('back')} label="Delete last digit" muted>
          <svg width="26" height="20" viewBox="0 0 26 20" fill="none" aria-hidden="true">
            <path d="M8 1h15a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8L1 10l7-9Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
            <path d="M12 6l8 8M20 6l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </Key>
      </div>
    </div>
  );
}

function Key({
  children,
  onPress,
  label,
  muted = false,
}: {
  children: React.ReactNode;
  onPress: () => void;
  label?: string;
  muted?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={label}
      className={cn(
        'pressable tabular flex h-16 items-center justify-center rounded-sm text-title2 shadow-1',
        muted ? 'bg-surface-2 text-fg' : 'bg-surface text-fg',
        'active:bg-surface-pressed',
      )}
    >
      {children}
    </button>
  );
}
