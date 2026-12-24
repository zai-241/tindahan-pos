import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

const inputClass =
  'h-12 w-full rounded-sm border border-separator bg-surface px-4 text-body text-fg placeholder:text-fg-muted aria-invalid:border-danger';

/** A labelled text input. The label is always visible; hint and error are read with the field. */
export const TextField = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string | null; trailing?: ReactNode }
>(function TextField({ label, hint, error, trailing, className, id, ...props }, ref) {
  const auto = useId();
  const fieldId = id ?? auto;
  const hintId = `${fieldId}-hint`;
  const errId = `${fieldId}-err`;
  return (
    <div className={className}>
      <label htmlFor={fieldId} className="mb-2 block text-footnote font-semibold text-fg">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          ref={ref}
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hint ? hintId : null, error ? errId : null].filter(Boolean).join(' ') || undefined}
          className={inputClass}
          {...props}
        />
        {trailing}
      </div>
      {hint && (
        <p id={hintId} className="mt-1 text-footnote text-fg-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errId} className="mt-1 text-footnote font-semibold text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
});

export function SelectField({
  label,
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-2 block text-footnote font-semibold text-fg">
        {label}
      </label>
      <select id={id} className={cn(inputClass, 'appearance-auto')} {...props}>
        {children}
      </select>
    </div>
  );
}
