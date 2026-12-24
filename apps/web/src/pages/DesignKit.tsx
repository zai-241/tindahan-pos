import { useState } from 'react';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription, CardTitle, GroupedList, ItemTile, ListRow } from '@/components/ui/Card';
import { GlassBar } from '@/components/ui/GlassBar';
import { NumberPad } from '@/components/ui/NumberPad';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ConfirmSheet, Sheet } from '@/components/ui/Sheet';
import { Toggle } from '@/components/ui/Toggle';
import { light } from '@/design/tokens';
import { APP_NAME } from '@/config';
import { applyGlass, getGlassPref, type GlassPref } from '@/lib/glass';
import { formatPeso } from '@/lib/money';
import { applyTheme, getThemePref, type ThemePref } from '@/lib/theme';
import { cn } from '@/lib/cn';

// Sample data from the build prompt (prices in centavos).
const SUGAR = ['0%', '25%', '50%', '75%', '100%'] as const;
const ADD_ONS = [
  { name: 'Pearls', price: 1500 },
  { name: 'Nata', price: 1500 },
  { name: 'Cream Cheese', price: 2500 },
];
const TEST_4_TOTAL = 21000; // 2 × Classic Milk Tea M + Pearls

/**
 * Phase 1 deliverable: every token and base component on one screen, in the layout the
 * sell and checkout screens will use. Not the real sell screen (that is Phase 2).
 */
export function DesignKit() {
  const [theme, setTheme] = useState<ThemePref>(getThemePref());
  const [glass, setGlass] = useState<GlassPref>(getGlassPref());
  const [orderType, setOrderType] = useState<'dine_in' | 'take_out' | 'delivery'>('take_out');
  const [modOpen, setModOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [voided, setVoided] = useState<string | null>(null);
  const [size, setSize] = useState<'M' | 'L'>('M');
  const [sugar, setSugar] = useState<(typeof SUGAR)[number]>('100%');
  const [ice, setIce] = useState<'less' | 'normal'>('normal');
  const [addOns, setAddOns] = useState<Record<string, boolean>>({ Pearls: true });
  const [tendered, setTendered] = useState(50000);

  const base = size === 'M' ? 9000 : 11000;
  const lineTotal = base + ADD_ONS.filter((a) => addOns[a.name]).reduce((s, a) => s + a.price, 0);
  const change = tendered - TEST_4_TOTAL;

  return (
    <div className="min-h-dvh bg-bg pb-36">
      <GlassBar position="top">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4">
          <div className="min-w-0 flex-1">
            <p className="truncate text-headline text-fg">{APP_NAME}</p>
            <p className="truncate text-caption text-fg-muted">Sample Milk Tea · Design kit (Phase 1)</p>
          </div>
          <span className="rounded-full bg-success-soft px-3 py-1 text-caption font-semibold text-success-text">Online</span>
        </div>
      </GlassBar>

      <main className="mx-auto max-w-6xl space-y-8 px-4 pt-4">
        <section aria-labelledby="states" className="space-y-3">
          <h2 id="states" className="text-title2 text-fg">
            States
          </h2>
          <div className="grid gap-3 md:grid-cols-2">
            <Banner tone="warning" title="Offline: selling continues" live="off">
              Orders are saved on this tablet and will sync when you're back online.
            </Banner>
            <Banner tone="info" title="3 orders waiting to sync" live="off" action={<Button size="md" variant="tinted">Sync now</Button>} />
            <Banner tone="danger" title="Plan lapsed: read-only" live="off" action={<Button size="md" variant="primary">Renew</Button>}>
              Reports and export still work. Renew to sell again.
            </Banner>
            <Banner tone="neutral" title="Updating your menu…" live="off" />
          </div>
        </section>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_400px]">
          <section aria-labelledby="sell" className="space-y-4">
            <h2 id="sell" className="text-title2 text-fg">
              Sell screen pieces
            </h2>
            <SegmentedControl
              label="Order type"
              value={orderType}
              onChange={setOrderType}
              segments={[
                { value: 'dine_in', label: 'Dine-in' },
                { value: 'take_out', label: 'Take-out' },
                { value: 'delivery', label: 'Delivery' },
              ]}
            />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <ItemTile name="Classic Milk Tea" priceCentavos={9000} priceSuffix="M" onClick={() => setModOpen(true)} />
              <ItemTile name="Taro" priceCentavos={10000} priceSuffix="M" onClick={() => setModOpen(true)} />
              <ItemTile name="Taro L (sold-out state)" priceCentavos={12000} soldOut />
            </div>

            <h3 className="pt-2 text-headline text-fg">Buttons</h3>
            <div className="flex flex-wrap gap-3">
              <Button>Primary</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="tinted">Tinted</Button>
              <Button variant="plain">Plain</Button>
              <Button loading>Saving</Button>
              <Button disabled>Disabled</Button>
              <Button size="icon" variant="secondary" aria-label="Search menu">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2.5" />
                  <path d="m20 20-4-4" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
                </svg>
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="destructive" onClick={() => setVoidOpen(true)}>
                Void order…
              </Button>
              <Button variant="destructive-plain">Remove item</Button>
              {voided && <span className="text-footnote text-fg-muted">Voided (demo): “{voided}”</span>}
            </div>

            <h3 className="pt-2 text-headline text-fg">Settings (grouped list)</h3>
            <GroupedList header="Appearance" footer="Glass turns solid automatically if this device drops frames or asks for less transparency.">
              <div className="px-4 py-3">
                <SegmentedControl
                  label="Theme"
                  value={theme}
                  onChange={(t) => {
                    setTheme(t);
                    applyTheme(t);
                  }}
                  segments={[
                    { value: 'system', label: 'Auto' },
                    { value: 'light', label: 'Light' },
                    { value: 'dark', label: 'Dark' },
                  ]}
                />
              </div>
              <Toggle
                label="Glass effects"
                description={glass === 'auto' ? 'Auto' : glass === 'on' ? 'Always on' : 'Off (solid bars)'}
                checked={glass !== 'off'}
                onChange={(on) => {
                  const next: GlassPref = on ? 'auto' : 'off';
                  setGlass(next);
                  applyGlass(next);
                }}
              />
              <ListRow title="Receipt printer" detail="58 mm · not connected" trailing={<span className="text-footnote text-fg-muted">Later</span>} />
            </GroupedList>

            <h3 className="pt-2 text-headline text-fg">Empty, loading, error</h3>
            <div className="grid gap-3 md:grid-cols-3">
              <StateView kind="empty" title="No orders yet" message="Orders you ring up today will show here." />
              <StateView kind="loading" title="Loading menu…" />
              <StateView kind="error" title="Couldn't load reports" message="Check the connection and try again." action={<Button variant="secondary">Try again</Button>} />
            </div>
          </section>

          <section aria-labelledby="checkout" className="space-y-4">
            <h2 id="checkout" className="text-title2 text-fg">
              Checkout pieces
            </h2>
            <Card className="space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className="text-headline text-fg-muted">Total</span>
                <span className="tabular text-total text-fg sm:text-hero">
                  {formatPeso(TEST_4_TOTAL)}
                </span>
              </div>
              <CardDescription>2 × Classic Milk Tea M + Pearls (test #4)</CardDescription>
            </Card>
            <NumberPad valueCentavos={tendered} onChange={setTendered} exactCentavos={TEST_4_TOTAL} label="Cash tendered" />
            <Card
              className={cn('flex flex-wrap items-baseline justify-between gap-x-4', change >= 0 ? 'bg-success-soft' : 'bg-danger-soft')}
              aria-live="polite"
            >
              <span className="text-headline text-fg">{change >= 0 ? 'Change' : 'Short by'}</span>
              <span className={cn('tabular text-total sm:text-hero', change >= 0 ? 'text-success-text' : 'text-danger-text')}>
                {formatPeso(Math.abs(change))}
              </span>
            </Card>
            <Button size="xl" block disabled={change < 0}>
              Complete sale
            </Button>
          </section>
        </div>

        <section aria-labelledby="tokens" className="space-y-3">
          <h2 id="tokens" className="text-title2 text-fg">
            Tokens
          </h2>
          <Card>
            <CardTitle>Color (current theme)</CardTitle>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              {(Object.keys(light) as (keyof typeof light)[])
                .filter((k) => !['glassAlpha', 'glassTint', 'glassBorder', 'glassHighlight', 'scrim'].includes(k))
                .map((k) => (
                  <div key={k} className="flex items-center gap-2">
                    <span
                      className="h-8 w-8 shrink-0 rounded-sm border border-separator"
                      style={{ background: `var(--${k.replace(/[A-Z0-9]/g, (m) => `-${m.toLowerCase()}`)})` }}
                    />
                    <span className="truncate text-caption text-fg-muted">{k}</span>
                  </div>
                ))}
            </div>
          </Card>
          <Card className="space-y-1">
            <CardTitle>Type scale</CardTitle>
            <p className="text-large-title">Large title 34</p>
            <p className="text-title1">Title 1 28</p>
            <p className="text-title2">Title 2 24</p>
            <p className="text-title3">Title 3 20</p>
            <p className="text-headline">Headline 17</p>
            <p className="text-body">Body 17: the quick brown fox orders a Taro L.</p>
            <p className="text-footnote text-fg-muted">Footnote 15, secondary</p>
            <p className="text-caption text-fg-muted">Caption 13, secondary</p>
            <p className="tabular text-total">₱1,234.50 total 44</p>
          </Card>
        </section>
      </main>

      {/* Floating cart summary: glass frame, money on a solid button. */}
      <GlassBar position="floating" aria-label="Cart summary">
        <div className="flex items-center gap-3">
          <div className="pl-2">
            <p className="text-headline text-fg">2 items</p>
            <p className="text-caption text-fg-muted">Take-out</p>
          </div>
          <Button size="lg" className="ml-auto min-w-48 justify-between">
            <span>View cart</span>
            <span className="tabular">{formatPeso(TEST_4_TOTAL)}</span>
          </Button>
        </div>
      </GlassBar>

      <Sheet
        open={modOpen}
        onOpenChange={setModOpen}
        title="Classic Milk Tea"
        description="Choose size, sugar, ice and add-ons"
        footer={
          <Button size="xl" block onClick={() => setModOpen(false)}>
            <span>Add to order</span>
            <span className="tabular ml-auto">{formatPeso(lineTotal)}</span>
          </Button>
        }
      >
        <div className="space-y-5">
          <Field label="Size">
            <SegmentedControl
              label="Size"
              size="lg"
              value={size}
              onChange={setSize}
              segments={[
                { value: 'M', label: 'M · ₱90' },
                { value: 'L', label: 'L · ₱110' },
              ]}
            />
          </Field>
          <Field label="Sugar level">
            <SegmentedControl label="Sugar level" value={sugar} onChange={setSugar} segments={SUGAR.map((s) => ({ value: s, label: s }))} />
          </Field>
          <Field label="Ice">
            <SegmentedControl
              label="Ice level"
              value={ice}
              onChange={setIce}
              segments={[
                { value: 'less', label: 'Less ice' },
                { value: 'normal', label: 'Normal' },
              ]}
            />
          </Field>
          <Field label="Add-ons">
            <div className="divide-y divide-separator overflow-hidden rounded-md bg-surface">
              {ADD_ONS.map((a) => (
                <Toggle
                  key={a.name}
                  label={`${a.name}  +${formatPeso(a.price)}`}
                  checked={!!addOns[a.name]}
                  onChange={(on) => setAddOns((s) => ({ ...s, [a.name]: on }))}
                />
              ))}
            </div>
          </Field>
        </div>
      </Sheet>

      <ConfirmSheet
        open={voidOpen}
        onOpenChange={setVoidOpen}
        title="Void order #0142?"
        description="The original order is kept. Net sales will exclude it. A manager PIN is required (Phase 2)."
        confirmLabel="Void order"
        requireReason
        onConfirm={(reason) => setVoided(reason)}
      />
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-footnote font-semibold text-fg">{label}</p>
      {children}
    </div>
  );
}
