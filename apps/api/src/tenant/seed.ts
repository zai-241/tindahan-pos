import { randomUUID } from 'node:crypto';
import type { Client, InStatement } from '@libsql/client';
import type { BusinessType } from '../control/controlDb.js';

const now = () => new Date().toISOString();

/**
 * Tax defaults are placeholders, not legal advice. `confirmed: false` keeps them flagged in
 * Settings until the owner checks them with an accountant or BIR. VAT stays off by default.
 */
export const DEFAULT_TAX_SETTINGS = {
  vat_registered: false,
  vat_rate_basis_points: 1200, // [12%: confirm]
  prices_include_vat: true,
  senior_pwd_discount_basis_points: 2000, // [20%: confirm with accountant/BIR]
  senior_pwd_vat_exempt: true, // [confirm]
  confirmed: false,
} as const;

const SAMPLE_CATEGORIES: Record<BusinessType, string[]> = {
  milk_tea: ['Milk Tea', 'Fruit Tea', 'Snacks'],
  cafe: ['Coffee', 'Non-Coffee', 'Pastries'],
  restaurant: ['Rice Meals', 'Noodles', 'Drinks'],
  retail: ['Beverages', 'Snacks', 'Household'],
};

export interface SeedOptions {
  businessName: string;
  businessType: BusinessType;
  /** Also load the "Sample Milk Tea" menu from the build prompt. */
  sampleMenu?: boolean;
  /** Answers from the signup wizard; everything else keeps the placeholder defaults. */
  tax?: { vatRegistered: boolean; pricesIncludeVat: boolean };
}

/**
 * Seed a new tenant database. Runs as one transaction whose first statement inserts the
 * `seeded_at` marker, so a retry or a concurrent second run fails on that key and changes
 * nothing. Returns false when the tenant was already seeded.
 */
export async function seedTenant(db: Client, opts: SeedOptions): Promise<boolean> {
  const marker = await db.execute("SELECT 1 FROM settings WHERE key = 'seeded_at'");
  if (marker.rows.length > 0) return false;

  const t = now();
  const stmts: InStatement[] = [
    { sql: 'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)', args: ['seeded_at', JSON.stringify(t), t] },
    setting('business', {
      name: opts.businessName,
      type: opts.businessType,
      address: '',
      tin: '',
      currency: 'PHP',
      timezone: 'Asia/Manila',
    }),
    setting('tax', {
      ...DEFAULT_TAX_SETTINGS,
      ...(opts.tax ? { vat_registered: opts.tax.vatRegistered, prices_include_vat: opts.tax.pricesIncludeVat } : {}),
    }),
    setting('receipt', {
      header: opts.businessName,
      footer: 'Thank you! This is not an official receipt.',
      paper_width_mm: 58,
    }),
  ];

  if (opts.sampleMenu) {
    stmts.push(...sampleMilkTeaMenu(t));
  } else {
    SAMPLE_CATEGORIES[opts.businessType].forEach((name, i) => {
      stmts.push({
        sql: 'INSERT INTO categories (id, name, sort_order, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
        args: [randomUUID(), name, i, t, t],
      });
    });
  }

  try {
    await db.batch(stmts, 'write');
    return true;
  } catch (err) {
    if (String(err).includes('UNIQUE constraint failed: settings.key')) return false;
    throw err;
  }

  function setting(key: string, value: unknown): InStatement {
    return {
      sql: 'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
      args: [key, JSON.stringify(value), t],
    };
  }
}

/** The SAMPLE DATA block from the build prompt. Prices in centavos. */
function sampleMilkTeaMenu(t: string): InStatement[] {
  const s: InStatement[] = [];
  const cat = (id: string, name: string, order: number) =>
    s.push({
      sql: 'INSERT INTO categories (id, name, sort_order, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      args: [id, name, order, t, t],
    });
  const item = (id: string, categoryId: string, name: string, order: number) =>
    s.push({
      sql: 'INSERT INTO items (id, category_id, name, sold_out, active, sort_order, created_at, updated_at) VALUES (?, ?, ?, 0, 1, ?, ?, ?)',
      args: [id, categoryId, name, order, t, t],
    });
  const variant = (itemId: string, name: string, price: number, order: number) =>
    s.push({
      sql: 'INSERT INTO item_variants (id, item_id, name, price_centavos, sort_order, active) VALUES (?, ?, ?, ?, ?, 1)',
      args: [randomUUID(), itemId, name, price, order],
    });
  const group = (id: string, name: string, selection: 'single' | 'multiple', required: boolean, order: number) =>
    s.push({
      sql: 'INSERT INTO modifier_groups (id, name, selection, required, sort_order) VALUES (?, ?, ?, ?, ?)',
      args: [id, name, selection, required ? 1 : 0, order],
    });
  const mod = (groupId: string, name: string, price: number, isDefault: boolean, order: number) =>
    s.push({
      sql: 'INSERT INTO modifiers (id, group_id, name, price_centavos, is_default, sort_order, active) VALUES (?, ?, ?, ?, ?, ?, 1)',
      args: [randomUUID(), groupId, name, price, isDefault ? 1 : 0, order],
    });
  const link = (itemId: string, groupId: string, order: number) =>
    s.push({
      sql: 'INSERT INTO item_modifier_groups (item_id, group_id, sort_order) VALUES (?, ?, ?)',
      args: [itemId, groupId, order],
    });

  const milkTea = randomUUID();
  cat(milkTea, 'Milk Tea', 0);

  const classic = randomUUID();
  const taro = randomUUID();
  item(classic, milkTea, 'Classic Milk Tea', 0);
  variant(classic, 'M', 9000, 0);
  variant(classic, 'L', 11000, 1);
  item(taro, milkTea, 'Taro', 1);
  variant(taro, 'M', 10000, 0);
  variant(taro, 'L', 12000, 1);

  const sugar = randomUUID();
  const ice = randomUUID();
  const addOns = randomUUID();
  group(sugar, 'Sugar level', 'single', true, 0);
  ['0%', '25%', '50%', '75%', '100%'].forEach((n, i) => mod(sugar, n, 0, n === '100%', i));
  group(ice, 'Ice level', 'single', true, 1);
  mod(ice, 'Less ice', 0, false, 0);
  mod(ice, 'Normal ice', 0, true, 1);
  group(addOns, 'Add-ons', 'multiple', false, 2);
  mod(addOns, 'Pearls', 1500, false, 0);
  mod(addOns, 'Nata', 1500, false, 1);
  mod(addOns, 'Cream Cheese', 2500, false, 2);

  for (const itemId of [classic, taro]) {
    link(itemId, sugar, 0);
    link(itemId, ice, 1);
    link(itemId, addOns, 2);
  }
  return s;
}
