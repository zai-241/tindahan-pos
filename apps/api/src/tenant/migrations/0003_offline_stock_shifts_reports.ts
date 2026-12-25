import type { Migration } from '../../db/migrate.js';

const Whole = (col: string) => `CHECK (typeof(${col}) = 'integer')`;
const appendOnly = (table: string, what: string) =>
  ['UPDATE', 'DELETE'].map(
    (op) => `CREATE TRIGGER ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT, '${what} are append-only'); END`,
  );

/**
 * Offline sales, stock and recipes, shifts, refunds (Phases 5 to 7). Additive only, so code that
 * still runs against schema 2 during a rollout keeps working.
 */
export const m0003_offline_stock_shifts_reports: Migration = {
  version: 3,
  name: 'offline_stock_shifts_reports',
  up: [
    // What a manager should look at: the menu changed while a register was offline, for example.
    `ALTER TABLE orders ADD COLUMN offline_note TEXT`,

    // Where a void or refund happened and how much cash left that drawer.
    `ALTER TABLE order_adjustments ADD COLUMN device_id TEXT`,
    `ALTER TABLE order_adjustments ADD COLUMN cash_centavos INTEGER NOT NULL DEFAULT 0`,
    `CREATE INDEX order_adjustments_created ON order_adjustments(created_at)`,

    // Things that are counted: a can of soda (pcs), milk (ml), tea leaves (g). Whole units only.
    `CREATE TABLE stock_items (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       unit TEXT NOT NULL,
       on_hand INTEGER NOT NULL DEFAULT 0 ${Whole('on_hand')},
       low_at INTEGER NOT NULL DEFAULT 0 CHECK (low_at >= 0),
       active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
       created_at TEXT NOT NULL
     )`,
    // What selling one of a size (variant) or an option (modifier) uses up.
    `CREATE TABLE recipe_lines (
       source_kind TEXT NOT NULL CHECK (source_kind IN ('variant','modifier')),
       source_id TEXT NOT NULL,
       stock_item_id TEXT NOT NULL REFERENCES stock_items(id),
       quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity > 0),
       PRIMARY KEY (source_kind, source_id, stock_item_id)
     )`,
    // Every change to a count. on_hand is always the sum of these.
    `CREATE TABLE stock_movements (
       id TEXT PRIMARY KEY,
       stock_item_id TEXT NOT NULL REFERENCES stock_items(id),
       change INTEGER NOT NULL ${Whole('change')},
       reason TEXT NOT NULL CHECK (reason IN ('sale','void','received','waste','count')),
       order_id TEXT,
       note TEXT,
       member_id TEXT,
       at TEXT NOT NULL
     )`,
    `CREATE INDEX stock_movements_item ON stock_movements(stock_item_id, at)`,
    `CREATE INDEX stock_movements_order ON stock_movements(order_id) WHERE order_id IS NOT NULL`,
    ...appendOnly('stock_movements', 'stock movements'),

    // One person's drawer: starting cash in, counted cash out. At most one open per register.
    `CREATE TABLE shifts (
       id TEXT PRIMARY KEY,
       device_id TEXT NOT NULL,
       opened_by TEXT NOT NULL REFERENCES members(id),
       opened_at TEXT NOT NULL,
       opening_centavos INTEGER NOT NULL CHECK (opening_centavos >= 0),
       closed_by TEXT REFERENCES members(id),
       closed_at TEXT,
       counted_centavos INTEGER CHECK (counted_centavos >= 0),
       note TEXT
     )`,
    `CREATE UNIQUE INDEX shifts_one_open ON shifts(device_id) WHERE closed_at IS NULL`,
    `CREATE INDEX shifts_opened ON shifts(opened_at)`,
    `CREATE TRIGGER shifts_closed_immutable BEFORE UPDATE ON shifts WHEN OLD.closed_at IS NOT NULL
     BEGIN SELECT RAISE(ABORT, 'closed shifts are immutable'); END`,
    `CREATE TABLE cash_movements (
       id TEXT PRIMARY KEY,
       shift_id TEXT NOT NULL REFERENCES shifts(id),
       change_centavos INTEGER NOT NULL CHECK (typeof(change_centavos) = 'integer' AND change_centavos <> 0),
       reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
       member_id TEXT NOT NULL REFERENCES members(id),
       at TEXT NOT NULL
     )`,
    `CREATE INDEX cash_movements_shift ON cash_movements(shift_id)`,
    ...appendOnly('cash_movements', 'cash movements'),
  ],
};
