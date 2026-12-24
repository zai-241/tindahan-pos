import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type BannerTone = 'info' | 'success' | 'warning' | 'danger' | 'neutral';

const tones: Record<BannerTone, string> = {
  info: 'bg-accent-soft text-fg',
  success: 'bg-success-soft text-fg',
  warning: 'bg-warning-soft text-fg',
  danger: 'bg-danger-soft text-fg',
  neutral: 'bg-surface-2 text-fg',
};
const dots: Record<BannerTone, string> = {
  info: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  neutral: 'bg-fg-muted',
};

/**
 * One solid strip for every app state the prompt lists: offline, pending sync, read-only
 * (lapsed plan), errors. State is never shown by color alone: there is always a text label.
 */
export function Banner({
  tone,
  title,
  children,
  action,
  live = 'polite',
  className,
}: {
  tone: BannerTone;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  live?: 'polite' | 'assertive' | 'off';
  className?: string;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      aria-live={live}
      className={cn('flex min-h-12 items-center gap-3 rounded-md px-4 py-3', tones[tone], className)}
    >
      <span aria-hidden="true" className={cn('h-2.5 w-2.5 shrink-0 rounded-full', dots[tone])} />
      <div className="min-w-0 flex-1">
        <p className="text-footnote font-semibold">{title}</p>
        {children && <p className="text-footnote">{children}</p>}
      </div>
      {action}
    </div>
  );
}

/** Empty, loading and error placeholders for lists and screens. */
export function StateView({
  kind,
  title,
  message,
  action,
}: {
  kind: 'empty' | 'loading' | 'error';
  title: string;
  message?: string;
  action?: ReactNode;
}) {
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      aria-busy={kind === 'loading' || undefined}
      className="flex flex-col items-center gap-2 rounded-md bg-surface px-6 py-10 text-center shadow-1"
    >
      {kind === 'loading' ? (
        <div className="w-full max-w-60 space-y-2" aria-hidden="true">
          <div className="h-4 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
        </div>
      ) : null}
      <p className={cn('text-headline', kind === 'error' ? 'text-danger-text' : 'text-fg')}>{title}</p>
      {message && <p className="max-w-sm text-footnote text-fg-muted">{message}</p>}
      {action}
    </div>
  );
}
