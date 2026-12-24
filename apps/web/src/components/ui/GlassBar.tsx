import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

/**
 * Translucent chrome: the top bar, the bottom tab bar, and the floating cart summary.
 * Content scrolls underneath and shows through the blur. Anything that carries money
 * inside a GlassBar (the cart total on the floating summary) must sit on a solid child,
 * such as a primary Button, never directly on the glass.
 *
 * Falls back to a solid tinted surface automatically: see `.glass` in index.css.
 */
export function GlassBar({
  position,
  as: Tag = position === 'bottom' ? 'nav' : position === 'top' ? 'header' : 'div',
  className,
  ...props
}: HTMLAttributes<HTMLElement> & {
  position: 'top' | 'bottom' | 'floating';
  as?: 'header' | 'nav' | 'div' | 'footer';
}) {
  return (
    <Tag
      data-glass-layer=""
      className={cn(
        'glass z-30',
        position === 'top' &&
          'sticky top-0 border-x-0 border-t-0 pt-[env(safe-area-inset-top)] [box-shadow:inset_0_-1px_0_var(--separator)]',
        position === 'bottom' &&
          'fixed inset-x-0 bottom-0 border-x-0 border-b-0 pb-[env(safe-area-inset-bottom)]',
        position === 'floating' && 'fixed inset-x-4 bottom-4 mx-auto max-w-[560px] rounded-lg p-2 shadow-3',
        className,
      )}
      {...props}
    />
  );
}
