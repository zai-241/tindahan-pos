import { useId, useRef, type KeyboardEvent } from 'react';
import { cn } from '@/lib/cn';

export interface Segment<T extends string> {
  value: T;
  label: string;
}

/**
 * iOS segmented control, sized for a POS: 56px track so each segment is a 48px target (iOS uses 32px). It is a radio group:
 * arrow keys move the selection, and screen readers hear "Take-out, 2 of 3, selected".
 * The sliding thumb is a solid surface, so the selected label is always high contrast.
 */
export function SegmentedControl<T extends string>({
  segments,
  value,
  onChange,
  label,
  size = 'md',
  className,
}: {
  segments: Segment<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Accessible name for the group, e.g. "Order type". */
  label: string;
  size?: 'md' | 'lg';
  className?: string;
}) {
  const name = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = Math.max(0, segments.findIndex((s) => s.value === value));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    const jump = e.key === 'Home' ? 0 : e.key === 'End' ? segments.length - 1 : null;
    if (!delta && jump === null) return;
    e.preventDefault();
    const next = jump ?? (index + delta + segments.length) % segments.length;
    onChange(segments[next]!.value);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn('relative grid rounded-sm bg-surface-2 p-1', size === 'lg' ? 'h-16' : 'h-14', className)}
      style={{ gridTemplateColumns: `repeat(${segments.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden="true"
        className="absolute top-1 bottom-1 left-1 rounded-[10px] bg-surface shadow-2 transition-transform duration-[var(--dur-base)] ease-spring"
        style={{
          width: `calc((100% - 8px) / ${segments.length})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {segments.map((s, i) => {
        const selected = i === index;
        return (
          <button
            key={s.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            name={name}
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(s.value)}
            className={cn(
              'pressable relative z-10 rounded-[10px] px-1 text-footnote sm:px-3 font-semibold',
              selected ? 'text-fg' : 'text-fg-muted',
            )}
          >
            {s.label}
          </button>
        );
      })}
    </div>
  );
}
