import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

/**
 * Solid, high-contrast buttons. Never glass. Every size is at least 48px tall.
 * `destructive` is visually distinct and must be paired with a confirmation step
 * (see ConfirmSheet) for void, refund and delete.
 */
export const buttonVariants = cva(
  [
    'pressable inline-flex items-center justify-center gap-2 font-semibold select-none',
    'min-h-12 min-w-12 rounded-sm px-5',
    'disabled:cursor-not-allowed aria-disabled:cursor-not-allowed',
  ],
  {
    variants: {
      variant: {
        primary:
          'bg-accent text-on-accent active:bg-accent-pressed disabled:bg-surface-2 disabled:text-fg-disabled shadow-1',
        secondary:
          'bg-surface-2 text-fg active:bg-surface-pressed disabled:text-fg-disabled',
        tinted:
          'bg-accent-soft text-accent-text active:bg-surface-pressed disabled:bg-surface-2 disabled:text-fg-disabled',
        plain: 'bg-transparent text-accent-text active:bg-surface-2 disabled:text-fg-disabled',
        destructive:
          'bg-danger text-on-danger active:bg-danger-pressed disabled:bg-surface-2 disabled:text-fg-disabled shadow-1',
        'destructive-plain':
          'bg-transparent text-danger-text active:bg-danger-soft disabled:text-fg-disabled',
      },
      size: {
        md: 'h-12 text-body',
        lg: 'h-14 text-headline',
        xl: 'h-16 text-title3 rounded-md px-6',
        icon: 'h-12 w-12 px-0',
      },
      block: { true: 'w-full', false: '' },
    },
    defaultVariants: { variant: 'primary', size: 'md', block: false },
  },
);

type Base = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> &
  VariantProps<typeof buttonVariants> & {
    loading?: boolean;
    leadingIcon?: ReactNode;
  };

/** Icon-only buttons must carry an accessible name. */
export type ButtonProps =
  | (Base & { size?: 'md' | 'lg' | 'xl' | null; children: ReactNode })
  | (Base & { size: 'icon'; 'aria-label': string; children: ReactNode });

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, block, loading = false, leadingIcon, disabled, children, type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size, block }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Spinner /> : leadingIcon}
      {size === 'icon' && loading ? null : children}
    </button>
  );
});

export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cn('h-5 w-5 animate-spin motion-reduce:animate-none', className)}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
