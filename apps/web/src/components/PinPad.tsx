import type { ReactNode } from 'react';
import { Banner } from './ui/Banner';

/**
 * PIN entry: a masked field (works with a hardware keyboard and screen readers) plus a big
 * on-screen keypad for touch. Used for manager approvals and for register login.
 */
export function PinPad({
  pin,
  onChange,
  onSubmit,
  label,
  error,
  autoFocus = true,
}: {
  pin: string;
  onChange: (pin: string) => void;
  onSubmit: () => void;
  label: string;
  error?: string | null;
  autoFocus?: boolean;
}) {
  const press = (k: string) => {
    if (k === 'del') onChange(pin.slice(0, -1));
    else if (k === 'clear') onChange('');
    else if (pin.length < 6) onChange(pin + k);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="space-y-3"
    >
      <label className="block">
        <span className="mb-2 block text-footnote font-semibold text-fg">{label}</span>
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          value={pin}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
          className="tabular h-16 w-full rounded-md border border-separator bg-surface px-4 text-center text-title1 tracking-[0.5em] text-fg"
          autoFocus={autoFocus}
        />
      </label>
      {error && <Banner tone="danger" title={error} />}
      <div className="grid grid-cols-3 gap-2" role="group" aria-label="PIN keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
          <PadKey key={k} onPress={() => press(k)}>
            {k}
          </PadKey>
        ))}
        <PadKey onPress={() => press('clear')} muted>
          Clear
        </PadKey>
        <PadKey onPress={() => press('0')}>0</PadKey>
        <PadKey onPress={() => press('del')} muted label="Delete last digit">
          ⌫
        </PadKey>
      </div>
    </form>
  );
}

function PadKey({ children, onPress, muted, label }: { children: ReactNode; onPress: () => void; muted?: boolean; label?: string }) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={label}
      className={`pressable tabular flex h-16 items-center justify-center rounded-sm text-title2 shadow-1 active:bg-surface-pressed ${muted ? 'bg-surface-2 text-body font-semibold text-fg' : 'border border-separator bg-surface text-fg'}`}
    >
      {children}
    </button>
  );
}
