import { useId } from 'react';
import { cn } from '@/lib/cn';

/** iOS switch. role="switch", 48px hit area, label always visible (or given to screen readers). */
export function Toggle({
  checked,
  onChange,
  label,
  description,
  hideLabel = false,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  hideLabel?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-2">
      <div className={cn('min-w-0 flex-1', hideLabel && 'sr-only')}>
        <label htmlFor={id} className="block text-body text-fg">
          {label}
        </label>
        {description && <p className="text-footnote text-fg-muted">{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={hideLabel ? label : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="pressable flex h-12 w-16 shrink-0 items-center justify-center disabled:opacity-50"
      >
        <span
          className={cn(
            'relative h-8 w-[52px] rounded-full transition-colors duration-[var(--dur-base)]',
            checked ? 'bg-success' : 'bg-surface-pressed',
          )}
        >
          <span
            className={cn(
              'absolute top-0.5 left-0.5 h-7 w-7 rounded-full bg-white shadow-2 transition-transform duration-[var(--dur-base)] ease-spring',
              checked && 'translate-x-5',
            )}
          />
        </span>
      </button>
    </div>
  );
}
