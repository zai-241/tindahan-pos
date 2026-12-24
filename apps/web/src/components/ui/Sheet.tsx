import { useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { cn } from '@/lib/cn';
import { Button } from './Button';

/**
 * iOS-style bottom sheet for modifiers and checkout. The sheet frame is glass (it is chrome);
 * put money and cart lines inside on solid Cards. Radix handles focus trap, Escape and
 * screen-reader labelling; `title` is required so every sheet is announced.
 */
export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  hideTitle = false,
  footer,
  children,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  hideTitle?: boolean;
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  // Sheets open from code (no Radix Trigger), so remember what had focus and put it back on close.
  const returnTo = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== 'undefined') {
    returnTo.current = document.activeElement as HTMLElement | null;
  }
  wasOpen.current = open;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="sheet-overlay fixed inset-0 z-40 bg-scrim" />
        <Dialog.Content
          className={cn(
            'sheet-content glass glass-sheet fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[92dvh] w-full max-w-[640px] flex-col',
            'rounded-t-lg border-b-0 pb-[env(safe-area-inset-bottom)] outline-none',
            className,
          )}
          onCloseAutoFocus={(e) => {
            if (returnTo.current?.isConnected) {
              e.preventDefault();
              returnTo.current.focus();
            }
          }}
          // Radix warns when there is no description unless this is explicitly undefined.
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="flex justify-center pt-2" aria-hidden="true">
            <div className="h-1.5 w-10 rounded-full bg-separator" />
          </div>
          <div className={cn('flex items-start gap-3 px-4 pt-2 pb-3', hideTitle && 'sr-only')}>
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-title3 text-fg">{title}</Dialog.Title>
              {description && (
                <Dialog.Description className="mt-0.5 text-footnote text-fg-muted">{description}</Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <Button variant="secondary" size="icon" aria-label="Close" className="rounded-full">
                <CloseIcon />
              </Button>
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">{children}</div>
          {footer && <div className="border-t border-separator px-4 py-3">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The confirmation step every destructive action goes through (void, refund, delete).
 * The confirm button is destructive red, the safe choice is the easy one to hit.
 * `requireReason` makes the cashier type why, which voids and refunds must record.
 */
export function ConfirmSheet({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  requireReason = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  requireReason?: boolean;
  onConfirm: (reason: string) => void | Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const blocked = requireReason && reason.trim().length === 0;

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) setReason('');
        onOpenChange(o);
      }}
      title={title}
      description={description}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button
            variant="destructive"
            size="lg"
            block
            disabled={blocked}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(reason.trim());
                setReason('');
                onOpenChange(false);
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
          <Button variant="secondary" size="lg" block onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
        </div>
      }
    >
      {requireReason && (
        <label className="block">
          <span className="mb-2 block text-footnote font-semibold text-fg">Reason (required)</span>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="h-12 w-full rounded-sm border border-separator bg-surface px-4 text-body text-fg placeholder:text-fg-muted"
            placeholder="e.g. Wrong flavor"
            autoFocus
          />
        </label>
      )}
    </Sheet>
  );
}
