import { useMemo, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { Stepper } from '@/components/Stepper';
import { Button } from '@/components/ui/Button';
import { Card, ItemTile } from '@/components/ui/Card';
import { GlassBar } from '@/components/ui/GlassBar';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Sheet } from '@/components/ui/Sheet';
import { StateView } from '@/components/ui/Banner';
import { Toggle } from '@/components/ui/Toggle';
import { useAppData } from '@/features/appData';
import { cartTotals, choiceSummary, itemCount, useCart } from '@/features/cart';
import type { MenuItem, OrderType } from '@/features/types';
import { cn } from '@/lib/cn';
import { formatPeso } from '@/lib/money';
import { navigate } from '@/lib/router';

const ORDER_TYPES: { value: OrderType; label: string }[] = [
  { value: 'dine_in', label: 'Dine-in' },
  { value: 'take_out', label: 'Take-out' },
  { value: 'delivery', label: 'Delivery' },
];

/**
 * Sell screen. Tablet: menu on the left, the order on a solid panel on the right.
 * Phone: menu full width, a floating cart bar opens the order in a sheet.
 * Most common order: item → Add → Charge (3 taps).
 */
export function Sell() {
  const { menu } = useAppData();
  const { cart } = useCart();
  const [categoryId, setCategoryId] = useState(menu.categories[0]?.id ?? '');
  // `seq` keeps a fast second tap from being closed by the first sheet's close animation.
  const [picked, setPicked] = useState<{ item: MenuItem; seq: number } | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const items = menu.items.filter((i) => i.categoryId === categoryId);
  const count = itemCount(cart);

  return (
    <AppShell>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        <section aria-labelledby="menu-heading" className="min-w-0">
          <h1 id="menu-heading" className="sr-only">
            Menu
          </h1>
          {menu.categories.length > 1 && (
            <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label="Categories">
              {menu.categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={c.id === categoryId}
                  onClick={() => setCategoryId(c.id)}
                  className={cn(
                    'pressable h-12 shrink-0 rounded-full px-5 text-body font-semibold',
                    c.id === categoryId ? 'bg-fg text-bg' : 'bg-surface text-fg shadow-1 active:bg-surface-pressed',
                  )}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
          {menu.categories.length === 1 && <h2 className="mb-3 text-title3 text-fg">{menu.categories[0]!.name}</h2>}

          {items.length === 0 ? (
            <StateView kind="empty" title="Nothing in this category yet" message="A manager adds items in Manage → Menu." />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              {items.map((item) => {
                const cheapest = item.variants.reduce((a, b) => (b.priceCentavos < a.priceCentavos ? b : a), item.variants[0]!);
                return (
                  <ItemTile
                    key={item.id}
                    name={item.name}
                    priceCentavos={cheapest?.priceCentavos ?? 0}
                    priceSuffix={item.variants.length > 1 ? cheapest?.name : undefined}
                    soldOut={item.soldOut || !cheapest}
                    onClick={() => setPicked((p) => ({ item, seq: (p?.seq ?? 0) + 1 }))}
                  />
                );
              })}
            </div>
          )}
        </section>

        <aside aria-label="Current order" className="hidden lg:block">
          <Card className="sticky top-24 flex max-h-[calc(100dvh-7rem)] flex-col gap-4">
            <CartContents />
          </Card>
        </aside>
      </div>

      {/* Phone and small tablets: floating cart summary (glass chrome, money on a solid button). */}
      {count > 0 && (
        <GlassBar position="floating" className="flex items-center gap-3 lg:hidden">
          <span className="pl-2 text-footnote font-semibold text-fg">
            {count} {count === 1 ? 'item' : 'items'}
          </span>
          <FloatingCartButton onClick={() => setCartOpen(true)} />
        </GlassBar>
      )}

      <Sheet open={cartOpen} onOpenChange={setCartOpen} title="Current order">
        {/* The sheet frame is glass; the order itself sits on a solid card. */}
        <Card className="flex flex-col gap-4">
          <CartContents onCharge={() => setCartOpen(false)} />
        </Card>
      </Sheet>

      {picked && (
        <ItemSheet
          key={picked.seq}
          item={picked.item}
          onClose={() => setPicked((p) => (p?.seq === picked.seq ? null : p))}
        />
      )}
    </AppShell>
  );
}

function FloatingCartButton({ onClick }: { onClick: () => void }) {
  const { cart } = useCart();
  const { settings } = useAppData();
  const total = cartTotals(cart, settings.tax).totalCentavos;
  return (
    <Button size="lg" className="ml-auto" onClick={onClick}>
      View order <span className="tabular">{formatPeso(total)}</span>
    </Button>
  );
}

/** The order being built: type, lines, total and Charge. Solid surfaces only. */
function CartContents({ onCharge }: { onCharge?: () => void }) {
  const { cart, dispatch } = useCart();
  const { settings, readOnly } = useAppData();
  const totals = cartTotals(cart, settings.tax);

  return (
    <>
      <SegmentedControl
        label="Order type"
        segments={ORDER_TYPES}
        value={cart.orderType}
        onChange={(orderType) => dispatch({ type: 'orderType', orderType })}
      />
      {cart.lines.length === 0 ? (
        <p className="rounded-md bg-surface-2 px-4 py-8 text-center text-body text-fg-muted">No items yet. Tap a drink to add it.</p>
      ) : (
        <ul className="-mx-4 min-h-0 flex-1 divide-y divide-separator overflow-y-auto px-4" aria-label="Items in this order">
          {cart.lines.map((l) => {
            const name = `${l.itemName} ${l.variantName}`;
            return (
              <li key={l.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-headline text-fg">{name}</p>
                  {l.modifiers.length > 0 && <p className="text-footnote text-fg-muted">{choiceSummary(l.modifiers)}</p>}
                </div>
                <p className="tabular text-amount text-fg">
                  {formatPeso((l.unitPriceCentavos + l.modifiers.reduce((s, m) => s + m.priceCentavos, 0)) * l.quantity)}
                </p>
                <div className="flex w-full justify-end">
                  <Stepper
                    label={name}
                    value={l.quantity}
                    removable
                    min={1}
                    onChange={(quantity) => dispatch({ type: 'quantity', key: l.key, quantity })}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <label className="block">
        <span className="mb-1 block text-footnote font-semibold text-fg">Order note</span>
        <input
          value={cart.note}
          onChange={(e) => dispatch({ type: 'note', note: e.target.value })}
          placeholder="e.g. for Ana, extra straw"
          className="h-12 w-full rounded-sm border border-separator bg-surface px-4 text-body text-fg placeholder:text-fg-muted"
        />
      </label>
      <div className="flex items-baseline justify-between border-t border-separator pt-3">
        <span className="text-headline text-fg">Total</span>
        <span className="tabular text-total text-fg">{formatPeso(totals.totalCentavos)}</span>
      </div>
      <Button
        size="xl"
        block
        disabled={cart.lines.length === 0 || readOnly}
        onClick={() => {
          onCharge?.();
          navigate('/checkout');
        }}
      >
        Charge <span className="tabular">{formatPeso(totals.totalCentavos)}</span>
      </Button>
    </>
  );
}

/** Size, sugar, ice, add-ons and quantity for one item. Defaults are pre-selected. */
function ItemSheet({ item, onClose }: { item: MenuItem; onClose: () => void }) {
  const { dispatch } = useCart();
  const [open, setOpen] = useState(true);
  const [variantId, setVariantId] = useState(item.variants[0]?.id ?? '');
  const [quantity, setQuantity] = useState(1);
  const [chosen, setChosen] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(item.groups.map((g) => [g.id, g.modifiers.filter((m) => m.isDefault).map((m) => m.id)])),
  );
  const variant = item.variants.find((v) => v.id === variantId) ?? item.variants[0]!;

  const picked = useMemo(
    () =>
      item.groups.flatMap((g) =>
        g.modifiers.filter((m) => chosen[g.id]?.includes(m.id)).map((m) => ({ id: m.id, group: g.name, name: m.name, priceCentavos: m.priceCentavos })),
      ),
    [chosen, item.groups],
  );
  const missing = item.groups.filter((g) => g.required && !(chosen[g.id]?.length));
  const lineTotal = (variant.priceCentavos + picked.reduce((s, m) => s + m.priceCentavos, 0)) * quantity;

  const finish = (o: boolean) => {
    setOpen(o);
    if (!o) setTimeout(onClose, 250); // let the close animation play
  };

  return (
    <Sheet
      open={open}
      onOpenChange={finish}
      title={item.name}
      footer={
        <Button
          size="xl"
          block
          disabled={missing.length > 0}
          onClick={() => {
            dispatch({
              type: 'add',
              line: {
                itemId: item.id,
                variantId: variant.id,
                itemName: item.name,
                variantName: variant.name,
                unitPriceCentavos: variant.priceCentavos,
                modifiers: picked,
                quantity,
              },
            });
            finish(false);
          }}
        >
          Add {quantity > 1 ? `${quantity} ` : ''}to order <span className="tabular">{formatPeso(lineTotal)}</span>
        </Button>
      }
    >
      <div className="space-y-5">
        {item.variants.length > 1 && (
          <fieldset>
            <legend className="mb-2 text-footnote font-semibold text-fg">Size</legend>
            <SegmentedControl
              label="Size"
              size="lg"
              segments={item.variants.map((v) => ({ value: v.id, label: `${v.name} · ${formatPeso(v.priceCentavos)}` }))}
              value={variant.id}
              onChange={setVariantId}
            />
          </fieldset>
        )}

        {item.groups.map((g) =>
          g.selection === 'single' ? (
            <fieldset key={g.id}>
              <legend className="mb-2 text-footnote font-semibold text-fg">
                {g.name}
                {g.required && <span className="font-normal text-fg-muted"> (pick one)</span>}
              </legend>
              <SegmentedControl
                label={g.name}
                segments={g.modifiers.map((m) => ({
                  value: m.id,
                  label: m.priceCentavos ? `${m.name} +${formatPeso(m.priceCentavos)}` : m.name,
                }))}
                value={chosen[g.id]?.[0] ?? ''}
                onChange={(id) => setChosen((c) => ({ ...c, [g.id]: [id] }))}
              />
            </fieldset>
          ) : (
            <fieldset key={g.id}>
              <legend className="mb-2 text-footnote font-semibold text-fg">{g.name}</legend>
              <div className="divide-y divide-separator overflow-hidden rounded-md bg-surface shadow-1">
                {g.modifiers.map((m) => (
                  <Toggle
                    key={m.id}
                    label={m.name}
                    description={m.priceCentavos ? `+${formatPeso(m.priceCentavos)}` : 'Free'}
                    checked={Boolean(chosen[g.id]?.includes(m.id))}
                    onChange={(on) =>
                      setChosen((c) => ({
                        ...c,
                        [g.id]: on ? [...(c[g.id] ?? []), m.id] : (c[g.id] ?? []).filter((x) => x !== m.id),
                      }))
                    }
                  />
                ))}
              </div>
            </fieldset>
          ),
        )}

        <div className="flex items-center justify-between rounded-md bg-surface px-4 py-2 shadow-1">
          <span className="text-body text-fg">Quantity</span>
          <Stepper label={item.name} value={quantity} onChange={setQuantity} />
        </div>
      </div>
    </Sheet>
  );
}
