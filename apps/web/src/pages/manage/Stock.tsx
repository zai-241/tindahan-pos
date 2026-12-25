import { useState } from 'react';
import { LoadState } from '@/components/LoadState';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription, CardTitle, GroupedList, ListRow } from '@/components/ui/Card';
import { SelectField, TextField } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ConfirmSheet, Sheet } from '@/components/ui/Sheet';
import { useAppData } from '@/features/appData';
import { dateTimeOf } from '@/features/types';
import { asApiError, useLoad } from '@/features/useLoad';
import { api } from '@/lib/api';

interface StockItem {
  id: string;
  name: string;
  unit: string;
  onHand: number;
  lowAt: number;
}
interface StockData {
  items: StockItem[];
  recipes: { kind: 'variant' | 'modifier'; sourceId: string; stockItemId: string; quantity: number }[];
}

const count = (n: number, unit: string) => `${n.toLocaleString('en-PH')} ${unit}`;
/** "12" → 12. Whole numbers only: count small units (g, ml, pcs) instead of parts of big ones. */
const whole = (text: string) => (/^\d{1,9}$/.test(text.replace(/,/g, '').trim()) ? Number(text.replace(/,/g, '')) : null);

/** Manage → Stock: what is on the shelf, and what each size or option uses when it is sold. */
export function Stock() {
  const { readOnly } = useAppData();
  const { data, setData, error, load } = useLoad<StockData>('/api/stock');
  const [open, setOpen] = useState<StockItem | 'new' | null>(null);
  if (!data) return <LoadState error={error} onRetry={() => void load()} what="stock" />;
  const low = data.items.filter((i) => i.onHand <= i.lowAt);

  return (
    <div className="space-y-6">
      {error && <Banner tone="warning" title="Couldn’t refresh">{error.message}</Banner>}
      {low.length > 0 && (
        <Banner tone="warning" title={`Running low: ${low.map((i) => i.name).join(', ')}`} live="off" />
      )}
      {data.items.length === 0 ? (
        <StateView
          kind="empty"
          title="Nothing counted yet"
          message="Add what you want to keep track of, like milk in ml or cups in pcs. Then say what each drink uses, and every sale takes it off by itself."
          action={readOnly ? undefined : <Button onClick={() => setOpen('new')}>Add a stock item</Button>}
        />
      ) : (
        <GroupedList header="On the shelf" footer="A low or wrong count never stops a sale. Count again any time to set it right.">
          {data.items.map((i) => (
            <ListRow
              key={i.id}
              title={i.name}
              detail={i.onHand <= i.lowAt ? <span className="font-semibold text-danger-text">Low (reorder at {count(i.lowAt, i.unit)})</span> : `Reorder at ${count(i.lowAt, i.unit)}`}
              trailing={
                <>
                  <span className="tabular text-body font-semibold text-fg">{count(i.onHand, i.unit)}</span>
                  <Button variant="secondary" onClick={() => setOpen(i)} aria-label={`Update ${i.name}`}>
                    Update
                  </Button>
                </>
              }
            />
          ))}
        </GroupedList>
      )}
      {data.items.length > 0 && !readOnly && (
        <>
          <Button variant="tinted" size="lg" onClick={() => setOpen('new')}>
            Add a stock item
          </Button>
          <Recipes data={data} onSaved={setData} />
        </>
      )}
      {open && <ItemSheet key={open === 'new' ? 'new' : open.id} item={open === 'new' ? null : open} readOnly={readOnly} onClose={() => setOpen(null)} onSaved={setData} />}
    </div>
  );
}

type Move = 'received' | 'waste' | 'count';

function ItemSheet({ item, readOnly, onClose, onSaved }: { item: StockItem | null; readOnly: boolean; onClose: () => void; onSaved: (d: StockData) => void }) {
  const [id] = useState(() => item?.id ?? crypto.randomUUID());
  const [kind, setKind] = useState<Move>('received');
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [name, setName] = useState(item?.name ?? '');
  const [unit, setUnit] = useState(item?.unit ?? 'pcs');
  const [lowAt, setLowAt] = useState(String(item?.lowAt ?? 0));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const save = async (work: () => Promise<StockData>) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await work());
      onClose();
    } catch (e) {
      setError(asApiError(e).message);
    } finally {
      setBusy(false);
    }
  };
  const saveDetails = () =>
    save(async () => {
      const saved = await api<StockData>(`/api/stock/${id}`, { method: 'PUT', body: { name, unit, lowAt: whole(lowAt) } });
      // A new item starts with what is on the shelf now
      const start = whole(quantity);
      return !item && start ? api<StockData>(`/api/stock/${id}/moves`, { method: 'POST', body: { kind: 'count', quantity: start } }) : saved;
    });
  const detailsOk = name.trim() && unit.trim() && whole(lowAt) !== null;

  return (
    <>
      <Sheet open={!removing} onOpenChange={(o) => !o && !removing && onClose()} title={item ? item.name : 'New stock item'} description={item ? `${count(item.onHand, item.unit)} on hand` : undefined}>
        <div className="space-y-4">
          {error && <Banner tone="danger" title={error} />}
          {item && !readOnly && (
            <div className="space-y-4 rounded-md bg-surface p-4 shadow-1">
              <SegmentedControl
                label="What happened"
                segments={[
                  { value: 'received', label: 'Received' },
                  { value: 'waste', label: 'Wasted' },
                  { value: 'count', label: 'Counted' },
                ]}
                value={kind}
                onChange={setKind}
              />
              <TextField
                label={kind === 'received' ? `How many arrived (${item.unit})` : kind === 'waste' ? `How many were lost (${item.unit})` : `How many are on the shelf (${item.unit})`}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                inputMode="numeric"
                error={quantity && whole(quantity) === null ? 'Enter a whole number' : null}
              />
              <TextField label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="e.g. Supplier, expired" />
              <Button
                size="lg"
                block
                loading={busy}
                disabled={whole(quantity) === null || (kind !== 'count' && whole(quantity) === 0)}
                onClick={() => void save(() => api<StockData>(`/api/stock/${id}/moves`, { method: 'POST', body: { kind, quantity: whole(quantity), note } }))}
              >
                Save
              </Button>
            </div>
          )}
          {!readOnly && (
            <div className="space-y-4 rounded-md bg-surface p-4 shadow-1">
              {item && <CardTitle>Details</CardTitle>}
              <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Fresh milk" />
              <TextField label="Counted in" value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={12} hint="Use a small unit like pcs, g or ml. Counts are whole numbers." />
              {!item && <TextField label={`On the shelf now (${unit})`} value={quantity} onChange={(e) => setQuantity(e.target.value)} inputMode="numeric" error={quantity && whole(quantity) === null ? 'Enter a whole number' : null} />}
              <TextField label={`Warn me at (${unit})`} value={lowAt} onChange={(e) => setLowAt(e.target.value)} inputMode="numeric" error={whole(lowAt) === null ? 'Enter a whole number' : null} />
              <Button variant={item ? 'tinted' : 'primary'} size="lg" block loading={busy} disabled={!detailsOk || (!item && quantity !== '' && whole(quantity) === null)} onClick={() => void saveDetails()}>
                {item ? 'Save details' : 'Add'}
              </Button>
              {item && (
                <Button variant="destructive-plain" block onClick={() => setRemoving(true)}>
                  Remove this item…
                </Button>
              )}
            </div>
          )}
          {item && <History item={item} />}
        </div>
      </Sheet>
      <ConfirmSheet
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${item?.name}?`}
        description="It leaves the list and every recipe that uses it. Its history is kept. The menu doesn’t change."
        confirmLabel="Remove item"
        onConfirm={() => save(() => api<StockData>(`/api/stock/${id}`, { method: 'DELETE' }))}
      />
    </>
  );
}

const REASON: Record<string, string> = { sale: 'Sold', void: 'Voided order', received: 'Received', waste: 'Wasted', count: 'Counted' };

function History({ item }: { item: StockItem }) {
  const { data } = useLoad<{ moves: { change: number; reason: string; note: string | null; at: string; by: string | null; orderNumber: number | null }[] }>(`/api/stock/${item.id}/moves`);
  if (!data?.moves.length) return null;
  return (
    <GroupedList header="Latest changes">
      {data.moves.slice(0, 30).map((m, i) => (
        <ListRow
          key={i}
          title={`${REASON[m.reason]}${m.orderNumber ? ` #${m.orderNumber}` : ''}`}
          detail={[dateTimeOf(m.at), m.by, m.note].filter(Boolean).join(' · ')}
          trailing={<span className="tabular text-body text-fg">{m.change > 0 ? '+' : ''}{count(m.change, item.unit)}</span>}
        />
      ))}
    </GroupedList>
  );
}

/** Pick a size or an option, then list what one of it uses. */
function Recipes({ data, onSaved }: { data: StockData; onSaved: (d: StockData) => void }) {
  const { menu } = useAppData();
  const [source, setSource] = useState('');
  const options = new Map(menu.items.flatMap((i) => i.groups.flatMap((g) => g.modifiers.map((m) => [m.id, `${g.name}: ${m.name}`] as const))));
  const has = (id: string) => (data.recipes.some((r) => r.sourceId === id) ? ' ✓' : '');
  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>What each sale uses</CardTitle>
        <CardDescription className="mt-1">Set it per size and per option. For example a medium uses 1 cup and 200 ml of milk, and Pearls uses 40 g.</CardDescription>
      </div>
      <SelectField label="Size or option" value={source} onChange={(e) => setSource(e.target.value)}>
        <option value="">Choose one</option>
        <optgroup label="Menu items">
          {menu.items.flatMap((i) =>
            i.variants.map((v) => (
              <option key={v.id} value={`variant/${v.id}`}>
                {`${i.name} ${v.name}`.trim()}
                {has(v.id)}
              </option>
            )),
          )}
        </optgroup>
        <optgroup label="Options">
          {[...options].map(([id, label]) => (
            <option key={id} value={`modifier/${id}`}>
              {label}
              {has(id)}
            </option>
          ))}
        </optgroup>
      </SelectField>
      {source && <RecipeEditor key={source} source={source} data={data} onSaved={onSaved} />}
    </Card>
  );
}

function RecipeEditor({ source, data, onSaved }: { source: string; data: StockData; onSaved: (d: StockData) => void }) {
  const sourceId = source.split('/')[1];
  const [lines, setLines] = useState(() => data.recipes.filter((r) => r.sourceId === sourceId).map((r) => ({ stockItemId: r.stockItemId, quantity: String(r.quantity) })));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const left = data.items.filter((i) => !lines.some((l) => l.stockItemId === i.id));
  const change = (next: typeof lines) => {
    setLines(next);
    setMessage(null);
  };
  return (
    <div className="space-y-3">
      {lines.length === 0 && <p className="text-footnote text-fg-muted">Uses nothing yet.</p>}
      {lines.map((l) => {
        const item = data.items.find((i) => i.id === l.stockItemId)!;
        return (
          <div key={l.stockItemId} className="flex items-end gap-2">
            <TextField
              className="min-w-0 flex-1"
              label={`${item.name} (${item.unit})`}
              value={l.quantity}
              inputMode="numeric"
              onChange={(e) => change(lines.map((x) => (x === l ? { ...x, quantity: e.target.value } : x)))}
              error={l.quantity && !whole(l.quantity) ? 'Enter a whole number' : null}
            />
            <Button variant="destructive-plain" onClick={() => change(lines.filter((x) => x !== l))} aria-label={`Remove ${item.name}`}>
              Remove
            </Button>
          </div>
        );
      })}
      {left.length > 0 && (
        <SelectField label="Add something it uses" value="" onChange={(e) => e.target.value && change([...lines, { stockItemId: e.target.value, quantity: '' }])}>
          <option value="">Choose a stock item</option>
          {left.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </SelectField>
      )}
      {message && <Banner tone={message.tone} title={message.text} />}
      <Button
        size="lg"
        loading={busy}
        disabled={lines.some((l) => !whole(l.quantity))}
        onClick={async () => {
          setBusy(true);
          try {
            onSaved(await api<StockData>(`/api/recipes/${source}`, { method: 'PUT', body: { lines: lines.map((l) => ({ stockItemId: l.stockItemId, quantity: whole(l.quantity) })) } }));
            setMessage({ tone: 'success', text: 'Saved. New sales use this.' });
          } catch (e) {
            setMessage({ tone: 'danger', text: asApiError(e).message });
          } finally {
            setBusy(false);
          }
        }}
      >
        Save what it uses
      </Button>
    </div>
  );
}
