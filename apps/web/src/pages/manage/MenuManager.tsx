import { useCallback, useEffect, useMemo, useState } from 'react';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { GroupedList, ListRow } from '@/components/ui/Card';
import { SelectField, TextField } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ConfirmSheet, Sheet } from '@/components/ui/Sheet';
import { Toggle } from '@/components/ui/Toggle';
import { isPlanLimit, PlanLimitBanner } from '@/components/PlanLimitBanner';
import { useAppData } from '@/features/appData';
import { atLeast } from '@/features/types';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatPeso, parsePeso, pesoInput } from '@/lib/money';

// ---- Data from GET /api/catalog/manage ----------------------------------------------------
interface Raw {
  categories: { id: string; name: string; sort_order: number; active: number }[];
  items: { id: string; category_id: string; name: string; sold_out: number; active: number; sort_order: number }[];
  variants: { id: string; item_id: string; name: string; price_centavos: number; sort_order: number }[];
  modifierGroups: { id: string; name: string; selection: 'single' | 'multiple'; required: number; max_select: number | null; sort_order: number; active: number }[];
  modifiers: { id: string; group_id: string; name: string; price_centavos: number; is_default: number; sort_order: number }[];
  itemModifierGroups: { item_id: string; group_id: string; sort_order: number }[];
}

type View = 'items' | 'categories' | 'groups';

/**
 * Manage → Menu. Everyone can mark items sold out. Managers and the owner add and edit items
 * (sizes and prices), categories and option groups. Nothing is deleted: archived things can be
 * restored, and past receipts keep the names and prices they were sold at.
 */
export function MenuManager() {
  const { me, reload: reloadApp } = useAppData();
  const canEdit = atLeast(me.role, 'manager');
  const [raw, setRaw] = useState<Raw | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [view, setView] = useState<View>('items');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [editItem, setEditItem] = useState<string | 'new' | null>(null);
  const [editCategory, setEditCategory] = useState<string | 'new' | null>(null);
  const [editGroup, setEditGroup] = useState<string | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRaw(await api<Raw>('/api/catalog/manage'));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(500, String(e)));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  /** After any change: refresh this screen and the sell screen's menu. */
  const saved = async (message: string) => {
    setNotice(message);
    await Promise.all([load(), reloadApp()]);
  };

  if (!raw) {
    return error ? (
      <StateView kind="error" title="Couldn’t load the menu" message={error.message} action={<Button onClick={() => void load()}>Try again</Button>} />
    ) : (
      <StateView kind="loading" title="Loading the menu" />
    );
  }

  const activeCategories = raw.categories.filter((c) => c.active);
  const shownCategory = categoryId && activeCategories.some((c) => c.id === categoryId) ? categoryId : activeCategories[0]?.id ?? null;

  return (
    <div className="space-y-4">
      {notice && (
        <Banner tone="success" title={notice} action={<Button variant="plain" onClick={() => setNotice(null)}>Dismiss</Button>} />
      )}
      {canEdit && (
        <SegmentedControl<View>
          label="Show"
          value={view}
          onChange={setView}
          className="max-w-lg"
          segments={[
            { value: 'items', label: 'Items' },
            { value: 'categories', label: 'Categories' },
            { value: 'groups', label: 'Option groups' },
          ]}
        />
      )}

      {view === 'items' && (
        <ItemsView
          raw={raw}
          canEdit={canEdit}
          categoryId={shownCategory}
          onCategory={setCategoryId}
          onEdit={setEditItem}
          onChanged={saved}
        />
      )}
      {view === 'categories' && canEdit && <CategoriesView raw={raw} onEdit={setEditCategory} onChanged={saved} />}
      {view === 'groups' && canEdit && <GroupsView raw={raw} onEdit={setEditGroup} onChanged={saved} />}

      {canEdit && (
        <>
          <ItemEditor
            key={`item-${editItem}`}
            raw={raw}
            itemId={editItem}
            defaultCategoryId={shownCategory}
            onClose={() => setEditItem(null)}
            onSaved={saved}
          />
          <CategoryEditor key={`cat-${editCategory}`} raw={raw} categoryId={editCategory} onClose={() => setEditCategory(null)} onSaved={saved} />
          <GroupEditor key={`grp-${editGroup}`} raw={raw} groupId={editGroup} onClose={() => setEditGroup(null)} onSaved={saved} />
        </>
      )}
    </div>
  );
}

const priceSummary = (raw: Raw, itemId: string) =>
  raw.variants
    .filter((v) => v.item_id === itemId)
    .map((v) => (v.name ? `${v.name} ${formatPeso(v.price_centavos)}` : formatPeso(v.price_centavos)))
    .join(' · ');

function errorText(e: unknown) {
  return e instanceof ApiError ? e.message : 'Something went wrong. Try again.';
}

// ---- Items ---------------------------------------------------------------------------------
function ItemsView({
  raw,
  canEdit,
  categoryId,
  onCategory,
  onEdit,
  onChanged,
}: {
  raw: Raw;
  canEdit: boolean;
  categoryId: string | null;
  onCategory: (id: string) => void;
  onEdit: (id: string | 'new') => void;
  onChanged: (msg: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const categories = raw.categories.filter((c) => c.active);
  const items = raw.items.filter((i) => i.active && i.category_id === categoryId);
  const archived = raw.items.filter((i) => !i.active);
  const [limitHit, setLimitHit] = useState(false);

  const setSoldOut = async (id: string, name: string, soldOut: boolean) => {
    setBusy(id);
    setError(null);
    try {
      await api(`/api/catalog/items/${id}/sold-out`, { method: 'POST', body: { soldOut } });
      await onChanged(soldOut ? `${name} is marked sold out.` : `${name} is back on the menu.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const restore = async (id: string) => {
    const item = raw.items.find((i) => i.id === id)!;
    setError(null);
    try {
      await saveItem(raw, id, { categoryId: activeCategoryFor(raw, item.category_id), name: item.name, active: true });
      await onChanged(`${item.name} is back on the menu.`);
    } catch (e) {
      setError(errorText(e));
      setLimitHit(isPlanLimit(e));
    }
  };

  return (
    <div className="space-y-4">
      {categories.length === 0 ? (
        <StateView kind="empty" title="No categories yet" message={canEdit ? 'Add a category first, then add items to it.' : 'A manager sets up the menu.'} />
      ) : (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label="Categories">
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === categoryId}
              onClick={() => onCategory(c.id)}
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
      {error && (limitHit ? <PlanLimitBanner message={error} /> : <Banner tone="danger" title={error} />)}
      {canEdit && categories.length > 0 && (
        <Button onClick={() => onEdit('new')} leadingIcon={<Plus />}>
          Add item
        </Button>
      )}
      {categoryId && (
        <GroupedList header={categories.find((c) => c.id === categoryId)?.name}>
          {items.length === 0 ? (
            <ListRow title={<span className="text-fg-muted">No items in this category yet.</span>} />
          ) : (
            items.map((i) => (
              <div key={i.id} className="flex flex-wrap items-center gap-x-2 py-1 pr-2 sm:flex-nowrap">
                <div className="min-w-0 flex-1 px-4 py-2">
                  <p className="text-body text-fg">
                    {i.name}
                    {i.sold_out ? <span className="ml-2 rounded-full bg-danger-soft px-2 py-0.5 text-caption font-semibold text-danger-text">Sold out</span> : null}
                  </p>
                  <p className="tabular text-footnote text-fg-muted">{priceSummary(raw, i.id)}</p>
                </div>
                <div className="flex items-center">
                  <div className="[&>div]:px-0">
                    <Toggle
                      label={`Sold out: ${i.name}`}
                      hideLabel
                      checked={Boolean(i.sold_out)}
                      disabled={busy === i.id}
                      onChange={(v) => void setSoldOut(i.id, i.name, v)}
                    />
                  </div>
                  <span aria-hidden="true" className="mr-2 text-footnote text-fg-muted">
                    Sold out
                  </span>
                  {canEdit && (
                    <Button variant="tinted" onClick={() => onEdit(i.id)} aria-label={`Edit ${i.name}`}>
                      Edit
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </GroupedList>
      )}
      {canEdit && archived.length > 0 && (
        <GroupedList header="Archived items" footer="Archived items are off the sell screen. Past receipts still show them.">
          {archived.map((i) => (
            <ListRow
              key={i.id}
              title={i.name}
              detail={priceSummary(raw, i.id)}
              trailing={
                <Button variant="plain" onClick={() => void restore(i.id)} aria-label={`Restore ${i.name}`}>
                  Restore
                </Button>
              }
            />
          ))}
        </GroupedList>
      )}
    </div>
  );
}

/** An archived item's category may be archived too; restore it into the first category in use. */
function activeCategoryFor(raw: Raw, categoryId: string) {
  return raw.categories.find((c) => c.id === categoryId && c.active)?.id ?? raw.categories.find((c) => c.active)?.id ?? categoryId;
}

interface SizeRow {
  id: string;
  name: string;
  price: string;
}

async function saveItem(raw: Raw, id: string, patch: { categoryId: string; name: string; active?: boolean; sizes?: SizeRow[]; groupIds?: string[]; soldOut?: boolean }) {
  const existing = raw.items.find((i) => i.id === id);
  const variants =
    patch.sizes?.map((s) => ({ id: s.id, name: s.name.trim(), priceCentavos: parsePeso(s.price)! })) ??
    raw.variants.filter((v) => v.item_id === id).map((v) => ({ id: v.id, name: v.name, priceCentavos: v.price_centavos }));
  const modifierGroupIds = patch.groupIds ?? raw.itemModifierGroups.filter((l) => l.item_id === id).map((l) => l.group_id);
  await api(`/api/catalog/items/${id}`, {
    method: 'PUT',
    body: {
      categoryId: patch.categoryId,
      name: patch.name,
      variants,
      modifierGroupIds,
      soldOut: patch.soldOut ?? Boolean(existing?.sold_out),
      active: patch.active ?? true,
    },
  });
}

function ItemEditor({
  raw,
  itemId,
  defaultCategoryId,
  onClose,
  onSaved,
}: {
  raw: Raw;
  itemId: string | 'new' | null;
  defaultCategoryId: string | null;
  onClose: () => void;
  onSaved: (msg: string) => Promise<void>;
}) {
  const isNew = itemId === 'new';
  const item = !isNew && itemId ? raw.items.find((i) => i.id === itemId) : undefined;
  const [id] = useState(() => item?.id ?? crypto.randomUUID());
  const [name, setName] = useState(item?.name ?? '');
  const [categoryId, setCategoryId] = useState(item?.category_id ?? defaultCategoryId ?? '');
  const [sizes, setSizes] = useState<SizeRow[]>(() => {
    const v = item ? raw.variants.filter((x) => x.item_id === item.id) : [];
    return v.length ? v.map((x) => ({ id: x.id, name: x.name, price: pesoInput(x.price_centavos) })) : [{ id: crypto.randomUUID(), name: '', price: '' }];
  });
  const [groupIds, setGroupIds] = useState<string[]>(() => (item ? raw.itemModifierGroups.filter((l) => l.item_id === item.id).map((l) => l.group_id) : []));
  const [soldOut, setSoldOut] = useState(Boolean(item?.sold_out));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [limitHit, setLimitHit] = useState(false);

  const groups = raw.modifierGroups.filter((g) => g.active);
  const sizeErrors = sizes.map((s) =>
    parsePeso(s.price) === null ? 'Enter a price like 90 or 90.50' : sizes.length > 1 && !s.name.trim() ? 'Name this size (for example M)' : null,
  );
  const dupNames = new Set(sizes.map((s) => s.name.trim().toLowerCase())).size !== sizes.length;
  const problem = !name.trim() ? 'Enter the item name' : !categoryId ? 'Pick a category' : sizeErrors.some(Boolean) ? 'Check the sizes and prices' : dupNames ? 'Two sizes have the same name' : null;

  const save = async (active = true) => {
    setTouched(true);
    if (problem && active) return;
    setBusy(true);
    setError(null);
    try {
      await saveItem(raw, id, { categoryId, name: name.trim(), sizes, groupIds, soldOut, active });
      await onSaved(active ? `${name.trim()} saved.` : `${name.trim()} archived. Restore it from Archived items.`);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setLimitHit(isPlanLimit(e));
    } finally {
      setBusy(false);
    }
  };

  const groupSummary = (g: Raw['modifierGroups'][number]) => {
    const n = raw.modifiers.filter((m) => m.group_id === g.id).length;
    return `${g.selection === 'single' ? 'Pick one' : 'Pick any'}${g.required ? ', required' : ''} · ${n} option${n === 1 ? '' : 's'}`;
  };

  return (
    <Sheet
      open={itemId !== null}
      onOpenChange={(o) => !o && onClose()}
      title={isNew ? 'New item' : `Edit ${item?.name ?? 'item'}`}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button size="lg" block loading={busy} onClick={() => void save(true)}>
            Save item
          </Button>
          {!isNew && (
            <Button variant="destructive-plain" size="lg" block onClick={() => setConfirmArchive(true)}>
              Archive item
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <div className="space-y-4 rounded-md bg-surface p-4 shadow-1">
          <TextField label="Item name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} error={touched && !name.trim() ? 'Enter the item name' : null} autoFocus={isNew} />
          <SelectField label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {raw.categories
              .filter((c) => c.active)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </SelectField>
        </div>

        <fieldset className="space-y-3 rounded-md bg-surface p-4 shadow-1">
          <legend className="sr-only">Sizes and prices</legend>
          <p className="text-headline text-fg" aria-hidden="true">
            Sizes and prices
          </p>
          <p className="text-footnote text-fg-muted">One price? Leave the size name empty. Changing a price only affects new orders.</p>
          {sizes.map((s, i) => (
            <div key={s.id} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
              <TextField
                label={`Size ${i + 1} name`}
                value={s.name}
                maxLength={30}
                placeholder={sizes.length > 1 ? 'e.g. M' : 'Optional'}
                onChange={(e) => setSizes(sizes.map((x) => (x.id === s.id ? { ...x, name: e.target.value } : x)))}
              />
              <TextField
                label={`Size ${i + 1} price (₱)`}
                value={s.price}
                inputMode="decimal"
                placeholder="0.00"
                className="[&_input]:tabular"
                onChange={(e) => setSizes(sizes.map((x) => (x.id === s.id ? { ...x, price: e.target.value } : x)))}
                error={touched ? sizeErrors[i] : null}
              />
              <Button
                variant="destructive-plain"
                size="icon"
                aria-label={`Remove size ${i + 1}${s.name ? ` (${s.name})` : ''}`}
                disabled={sizes.length === 1}
                onClick={() => setSizes(sizes.filter((x) => x.id !== s.id))}
                className={cn(touched && sizeErrors[i] ? 'mb-7' : '')}
              >
                <Trash />
              </Button>
            </div>
          ))}
          {sizes.length < 10 && (
            <Button variant="tinted" onClick={() => setSizes([...sizes, { id: crypto.randomUUID(), name: '', price: '' }])} leadingIcon={<Plus />}>
              Add a size
            </Button>
          )}
        </fieldset>

        <GroupedList header="Options for this item" footer={groups.length ? undefined : 'No option groups yet. Add them under Option groups.'}>
          {groups.map((g) => (
            <Toggle
              key={g.id}
              label={g.name}
              description={groupSummary(g)}
              checked={groupIds.includes(g.id)}
              onChange={(on) => setGroupIds(on ? [...groupIds, g.id] : groupIds.filter((x) => x !== g.id))}
            />
          ))}
        </GroupedList>

        <GroupedList>
          <Toggle label="Sold out" description="Shown on the sell screen but can’t be added." checked={soldOut} onChange={setSoldOut} />
        </GroupedList>

        {limitHit && error ? <PlanLimitBanner message={error} /> : (error || (touched && problem)) && <Banner tone="danger" title={error ?? problem!} />}
      </div>
      <ConfirmSheet
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        title={`Archive ${item?.name ?? 'this item'}?`}
        description="It comes off the sell screen. Past receipts keep it, and you can restore it from Archived items."
        confirmLabel="Archive item"
        onConfirm={() => save(false)}
      />
    </Sheet>
  );
}

// ---- Categories ----------------------------------------------------------------------------
function CategoriesView({ raw, onEdit, onChanged }: { raw: Raw; onEdit: (id: string | 'new') => void; onChanged: (m: string) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const active = raw.categories.filter((c) => c.active);
  const archived = raw.categories.filter((c) => !c.active);

  const move = async (index: number, delta: -1 | 1) => {
    const ids = active.map((c) => c.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + delta, 0, moved!);
    setError(null);
    try {
      await api('/api/catalog/categories/order', { method: 'POST', body: { ids } });
      await onChanged(`Moved ${active[index]!.name} ${delta < 0 ? 'up' : 'down'}.`);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const restore = async (c: Raw['categories'][number]) => {
    try {
      await api(`/api/catalog/categories/${c.id}`, { method: 'PUT', body: { name: c.name, active: true } });
      await onChanged(`${c.name} is back.`);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="space-y-4">
      {error && <Banner tone="danger" title={error} />}
      <Button onClick={() => onEdit('new')} leadingIcon={<Plus />}>
        Add category
      </Button>
      <GroupedList header="Categories" footer="The order here is the order on the sell screen.">
        {active.map((c, i) => {
          const n = raw.items.filter((x) => x.category_id === c.id && x.active).length;
          return (
            <ListRow
              key={c.id}
              title={c.name}
              detail={`${n} item${n === 1 ? '' : 's'}`}
              trailing={
                <div className="flex items-center gap-1">
                  <Button variant="secondary" size="icon" aria-label={`Move ${c.name} up`} disabled={i === 0} onClick={() => void move(i, -1)}>
                    <Chevron dir="up" />
                  </Button>
                  <Button variant="secondary" size="icon" aria-label={`Move ${c.name} down`} disabled={i === active.length - 1} onClick={() => void move(i, 1)}>
                    <Chevron dir="down" />
                  </Button>
                  <Button variant="tinted" onClick={() => onEdit(c.id)} aria-label={`Edit ${c.name}`}>
                    Edit
                  </Button>
                </div>
              }
            />
          );
        })}
      </GroupedList>
      {archived.length > 0 && (
        <GroupedList header="Archived categories">
          {archived.map((c) => (
            <ListRow
              key={c.id}
              title={c.name}
              trailing={
                <Button variant="plain" onClick={() => void restore(c)} aria-label={`Restore ${c.name}`}>
                  Restore
                </Button>
              }
            />
          ))}
        </GroupedList>
      )}
    </div>
  );
}

function CategoryEditor({ raw, categoryId, onClose, onSaved }: { raw: Raw; categoryId: string | 'new' | null; onClose: () => void; onSaved: (m: string) => Promise<void> }) {
  const cat = categoryId && categoryId !== 'new' ? raw.categories.find((c) => c.id === categoryId) : undefined;
  const [id] = useState(() => cat?.id ?? crypto.randomUUID());
  const [name, setName] = useState(cat?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const itemCount = cat ? raw.items.filter((i) => i.category_id === cat.id && i.active).length : 0;

  const save = async (active: boolean) => {
    if (!name.trim()) return setError('Enter a category name');
    setBusy(true);
    setError(null);
    try {
      await api(`/api/catalog/categories/${id}`, { method: 'PUT', body: { name: name.trim(), active } });
      await onSaved(active ? `${name.trim()} saved.` : `${name.trim()} archived.`);
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={categoryId !== null}
      onOpenChange={(o) => !o && onClose()}
      title={cat ? `Edit ${cat.name}` : 'New category'}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button size="lg" block loading={busy} onClick={() => void save(true)}>
            Save category
          </Button>
          {cat && (
            <Button variant="destructive-plain" size="lg" block disabled={itemCount > 0} onClick={() => setConfirmArchive(true)}>
              Archive category
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-3 rounded-md bg-surface p-4 shadow-1">
        <TextField label="Category name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus />
        {cat && itemCount > 0 && <p className="text-footnote text-fg-muted">To archive this category, first move or archive its {itemCount} item{itemCount === 1 ? '' : 's'}.</p>}
        {error && <Banner tone="danger" title={error} />}
      </div>
      <ConfirmSheet
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        title={`Archive ${cat?.name ?? 'category'}?`}
        description="It comes off the sell screen. You can restore it later."
        confirmLabel="Archive category"
        onConfirm={() => save(false)}
      />
    </Sheet>
  );
}

// ---- Option groups -------------------------------------------------------------------------
function GroupsView({ raw, onEdit, onChanged }: { raw: Raw; onEdit: (id: string | 'new') => void; onChanged: (m: string) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const active = raw.modifierGroups.filter((g) => g.active);
  const archived = raw.modifierGroups.filter((g) => !g.active);
  const usedBy = (id: string) => raw.itemModifierGroups.filter((l) => l.group_id === id).length;

  const restore = async (g: Raw['modifierGroups'][number]) => {
    setError(null);
    try {
      await saveGroup(raw, g.id, { active: true });
      await onChanged(`${g.name} is back. Turn it on for the items that need it.`);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="space-y-4">
      {error && <Banner tone="danger" title={error} />}
      <Button onClick={() => onEdit('new')} leadingIcon={<Plus />}>
        Add option group
      </Button>
      <GroupedList header="Option groups" footer="For example sugar level, ice level or add-ons. Turn a group on for an item in the item’s editor.">
        {active.length === 0 ? (
          <ListRow title={<span className="text-fg-muted">No option groups yet.</span>} />
        ) : (
          active.map((g) => {
            const opts = raw.modifiers.filter((m) => m.group_id === g.id);
            const n = usedBy(g.id);
            return (
              <ListRow
                key={g.id}
                title={g.name}
                detail={
                  <span className="tabular">
                    {g.selection === 'single' ? 'Pick one' : 'Pick any'}
                    {g.required ? ', required' : ''} · {opts.map((o) => (o.price_centavos ? `${o.name} +${formatPeso(o.price_centavos)}` : o.name)).join(', ')} · on {n} item
                    {n === 1 ? '' : 's'}
                  </span>
                }
                trailing={
                  <Button variant="tinted" onClick={() => onEdit(g.id)} aria-label={`Edit ${g.name}`}>
                    Edit
                  </Button>
                }
              />
            );
          })
        )}
      </GroupedList>
      {archived.length > 0 && (
        <GroupedList header="Archived option groups">
          {archived.map((g) => (
            <ListRow
              key={g.id}
              title={g.name}
              trailing={
                <Button variant="plain" onClick={() => void restore(g)} aria-label={`Restore ${g.name}`}>
                  Restore
                </Button>
              }
            />
          ))}
        </GroupedList>
      )}
    </div>
  );
}

interface OptionRow {
  id: string;
  name: string;
  price: string;
  isDefault: boolean;
}

async function saveGroup(
  raw: Raw,
  id: string,
  patch: { name?: string; selection?: 'single' | 'multiple'; required?: boolean; maxSelect?: number | null; options?: OptionRow[]; active?: boolean },
) {
  const g = raw.modifierGroups.find((x) => x.id === id);
  const options =
    patch.options?.map((o) => ({ id: o.id, name: o.name.trim(), priceCentavos: parsePeso(o.price || '0')!, isDefault: o.isDefault })) ??
    raw.modifiers.filter((m) => m.group_id === id).map((m) => ({ id: m.id, name: m.name, priceCentavos: m.price_centavos, isDefault: Boolean(m.is_default) }));
  await api(`/api/catalog/modifier-groups/${id}`, {
    method: 'PUT',
    body: {
      name: patch.name ?? g?.name,
      selection: patch.selection ?? g?.selection ?? 'single',
      required: patch.required ?? Boolean(g?.required),
      maxSelect: patch.maxSelect !== undefined ? patch.maxSelect : (g?.max_select ?? null),
      options,
      active: patch.active ?? true,
    },
  });
}

function GroupEditor({ raw, groupId, onClose, onSaved }: { raw: Raw; groupId: string | 'new' | null; onClose: () => void; onSaved: (m: string) => Promise<void> }) {
  const g = groupId && groupId !== 'new' ? raw.modifierGroups.find((x) => x.id === groupId) : undefined;
  const [id] = useState(() => g?.id ?? crypto.randomUUID());
  const [name, setName] = useState(g?.name ?? '');
  const [selection, setSelection] = useState<'single' | 'multiple'>(g?.selection ?? 'single');
  const [required, setRequired] = useState(Boolean(g?.required));
  const [maxText, setMaxText] = useState(g?.max_select ? String(g.max_select) : '');
  const [options, setOptions] = useState<OptionRow[]>(() => {
    const o = g ? raw.modifiers.filter((m) => m.group_id === g.id) : [];
    return o.length
      ? o.map((m) => ({ id: m.id, name: m.name, price: m.price_centavos ? pesoInput(m.price_centavos) : '', isDefault: Boolean(m.is_default) }))
      : [{ id: crypto.randomUUID(), name: '', price: '', isDefault: false }];
  });
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const usedBy = useMemo(() => (g ? raw.itemModifierGroups.filter((l) => l.group_id === g.id).length : 0), [raw, g]);

  const maxSelect = selection === 'multiple' && maxText.trim() ? Number(maxText) : null;
  const optionErrors = options.map((o) => (!o.name.trim() ? 'Name this option' : parsePeso(o.price || '0') === null ? 'Price like 15 or 15.50' : null));
  const problem = !name.trim()
    ? 'Enter a name for the group'
    : optionErrors.some(Boolean)
      ? 'Check the options'
      : new Set(options.map((o) => o.name.trim().toLowerCase())).size !== options.length
        ? 'Two options have the same name'
        : selection === 'single' && options.filter((o) => o.isDefault).length > 1
          ? 'A pick-one group can have only one default'
          : maxSelect !== null && (!Number.isInteger(maxSelect) || maxSelect < 1 || maxSelect > options.length)
            ? `The limit must be between 1 and ${options.length}`
            : null;

  const save = async (active: boolean) => {
    setTouched(true);
    if (problem && active) return;
    setBusy(true);
    setError(null);
    try {
      await saveGroup(raw, id, { name: name.trim(), selection, required, maxSelect, options, active });
      await onSaved(active ? `${name.trim()} saved.` : `${name.trim()} archived and taken off every item.`);
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const setOpt = (oid: string, patch: Partial<OptionRow>) =>
    setOptions(options.map((o) => (o.id === oid ? { ...o, ...patch } : patch.isDefault && selection === 'single' ? { ...o, isDefault: false } : o)));

  return (
    <Sheet
      open={groupId !== null}
      onOpenChange={(o) => !o && onClose()}
      title={g ? `Edit ${g.name}` : 'New option group'}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button size="lg" block loading={busy} onClick={() => void save(true)}>
            Save option group
          </Button>
          {g && (
            <Button variant="destructive-plain" size="lg" block onClick={() => setConfirmArchive(true)}>
              Archive option group
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <div className="space-y-4 rounded-md bg-surface p-4 shadow-1">
          <TextField label="Group name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="e.g. Sugar level" autoFocus={!g} />
          <SegmentedControl
            label="Customer picks"
            value={selection}
            onChange={setSelection}
            segments={[
              { value: 'single', label: 'One' },
              { value: 'multiple', label: 'Any number' },
            ]}
          />
          {selection === 'multiple' && (
            <TextField label="Most they can pick (optional)" inputMode="numeric" value={maxText} onChange={(e) => setMaxText(e.target.value.replace(/\D/g, '').slice(0, 2))} hint="Leave empty for no limit." />
          )}
        </div>
        <GroupedList>
          <Toggle label="Required" description="The cashier must choose before adding the item." checked={required} onChange={setRequired} />
        </GroupedList>

        <fieldset className="space-y-3 rounded-md bg-surface p-4 shadow-1">
          <legend className="sr-only">Options</legend>
          <p className="text-headline text-fg" aria-hidden="true">
            Options
          </p>
          {options.map((o, i) => (
            <div key={o.id} className="space-y-1 rounded-sm border border-separator p-3">
              <div className="grid grid-cols-[1fr_7rem_auto] items-end gap-2">
                <TextField label={`Option ${i + 1}`} value={o.name} maxLength={30} onChange={(e) => setOpt(o.id, { name: e.target.value })} error={touched ? optionErrors[i] : null} />
                <TextField label="Extra ₱" value={o.price} inputMode="decimal" placeholder="0" className="[&_input]:tabular" onChange={(e) => setOpt(o.id, { price: e.target.value })} />
                <Button
                  variant="destructive-plain"
                  size="icon"
                  aria-label={`Remove option ${i + 1}${o.name ? ` (${o.name})` : ''}`}
                  disabled={options.length === 1}
                  onClick={() => setOptions(options.filter((x) => x.id !== o.id))}
                >
                  <Trash />
                </Button>
              </div>
              <div className="-mx-4 [&>div]:min-h-12">
                <Toggle label={`Default: ${o.name || `option ${i + 1}`}`} description="Picked unless the cashier changes it." checked={o.isDefault} onChange={(v) => setOpt(o.id, { isDefault: v })} />
              </div>
            </div>
          ))}
          {options.length < 20 && (
            <Button variant="tinted" onClick={() => setOptions([...options, { id: crypto.randomUUID(), name: '', price: '', isDefault: false }])} leadingIcon={<Plus />}>
              Add an option
            </Button>
          )}
        </fieldset>
        {(error || (touched && problem)) && <Banner tone="danger" title={error ?? problem!} />}
      </div>
      <ConfirmSheet
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        title={`Archive ${g?.name ?? 'option group'}?`}
        description={`It is taken off ${usedBy} item${usedBy === 1 ? '' : 's'} and no longer offered. Past receipts keep their choices. Restoring it does not put it back on those items.`}
        confirmLabel="Archive option group"
        onConfirm={() => save(false)}
      />
    </Sheet>
  );
}

// ---- Icons -------------------------------------------------------------------------------
function Plus() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

function Trash() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Chevron({ dir }: { dir: 'up' | 'down' }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d={dir === 'up' ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
