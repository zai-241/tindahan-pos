import { useRef, type KeyboardEvent } from 'react';
import { cn } from '@/lib/cn';

export interface RadioCardOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

/**
 * Big, solid choice cards for the setup wizard and settings: a radio group with arrow-key
 * movement, each option at least 64px tall, the choice shown by a check mark and a border,
 * never by color alone.
 */
export function RadioCards<T extends string>({
  options,
  value,
  onChange,
  label,
  columns = 1,
}: {
  options: RadioCardOption<T>[];
  value: T | null;
  onChange: (v: T) => void;
  label: string;
  columns?: 1 | 2;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = options.findIndex((o) => o.value === value);

  const onKeyDown = (e: KeyboardEvent) => {
    const delta = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = (Math.max(index, 0) + delta + options.length) % options.length;
    onChange(options[next]!.value);
    refs.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className={cn('grid gap-2', columns === 2 && 'sm:grid-cols-2')}>
      {options.map((o, i) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (index < 0 && i === 0) ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cn(
              'pressable flex min-h-16 items-center gap-3 rounded-md border-2 bg-surface px-4 py-3 text-left shadow-1',
              selected ? 'border-accent' : 'border-transparent',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2',
                selected ? 'border-accent bg-accent text-on-accent' : 'border-separator',
              )}
            >
              {selected && (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                  <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </span>
            <span className="min-w-0">
              <span className="block text-headline text-fg">{o.label}</span>
              {o.description && <span className="block text-footnote text-fg-muted">{o.description}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
