import { Button } from './ui/Button';

/** − 2 + with 48px buttons. At 1, minus becomes "Remove" when `removable`. */
export function Stepper({
  value,
  onChange,
  label,
  min = 1,
  removable = false,
}: {
  value: number;
  onChange: (n: number) => void;
  /** e.g. "Classic Milk Tea M": used in the button names ("Fewer Classic Milk Tea M"). */
  label: string;
  min?: number;
  removable?: boolean;
}) {
  const atMin = value <= min;
  return (
    <div className="flex items-center gap-1" role="group" aria-label={`Quantity of ${label}`}>
      <Button
        size="icon"
        variant={atMin && removable ? 'destructive-plain' : 'secondary'}
        aria-label={atMin && removable ? `Remove ${label}` : `Fewer ${label}`}
        disabled={atMin && !removable}
        onClick={() => onChange(value - 1)}
        className="rounded-full"
      >
        {atMin && removable ? <TrashIcon /> : <span aria-hidden="true" className="text-title2 leading-none">−</span>}
      </Button>
      <output className="tabular w-10 text-center text-headline text-fg" aria-live="polite">
        {value}
      </output>
      <Button size="icon" variant="secondary" aria-label={`More ${label}`} onClick={() => onChange(value + 1)} className="rounded-full">
        <span aria-hidden="true" className="text-title2 leading-none">+</span>
      </Button>
    </div>
  );
}

function TrashIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
