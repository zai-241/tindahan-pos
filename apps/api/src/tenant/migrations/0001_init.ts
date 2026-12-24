import type { Migration } from '../../db/migrate.js';

/**
 * Initial tenant schema. One copy of this lives in every tenant's own database, so there is
 * no tenant_id column anywhere: the database itself is the boundary.
 *
 * Money is INTEGER centavos everywhere. Order lines snapshot names and prices. Completed
 * orders, their lines and payments are protected by triggers: corrections are new rows in
 * order_adjustments, never edits.
 */
export const m0001_init: Migration = {
  version: 1,
  name: 'tenant_init',
  up: [
    `CREATE TABLE settings (
       key TEXT PRIMARY KEY,
       value_json TEXT NOT NULL,
       updated_at TEXT NOT NULL
     )`,

    // control_user_id links an owner/manager email login to the control DB user;
    // cashiers who only use a PIN have none.
    `CREATE TABLE members (
       id TEXT PRIMARY KEY,
       control_user_id TEXT UNIQUE,
       display_name TEXT NOT NULL,
       role TEXT NOT NULL CHECK (role IN ('owner','manager','cashier')),
       pin_hash TEXT,
       active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
       created_at TEXT NOT NULL
     )`,

    `CREATE TABLE categories (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       sort_order INTEGER NOT NULL DEFAULT 0,
       active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL
     )`,

    `CREATE TABLE items (
       id TEXT PRIMARY KEY,
       category_id TEXT NOT NULL REFERENCES categories(id),
       name TEXT NOT NULL,
       sku TEXT,
       barcode TEXT,
       sold_out INTEGER NOT NULL DEFAULT 0 CHECK (sold_out IN (0,1)),
       active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
       sort_order INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL
     )`,
    `CREATE INDEX items_category ON items(category_id, sort_order)`,
    `CREATE UNIQUE INDEX items_barcode ON items(barcode) WHERE barcode IS NOT NULL`,

    `CREATE TABLE item_variants (
       id TEXT PRIMARY KEY,
       item_id TEXT NOT NULL REFERENCES items(id),
       name TEXT NOT NULL,
       price_centavos INTEGER NOT NULL CHECK (typeof(price_centavos) = 'integer' AND price_centavos >= 0),
       sort_order INTEGER NOT NULL DEFAULT 0,
       active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
     )`,
    `CREATE INDEX item_variants_item ON item_variants(item_id, sort_order)`,

    `CREATE TABLE modifier_groups (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       selection TEXT NOT NULL CHECK (selection IN ('single','multiple')),
       required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0,1)),
       max_select INTEGER,
       sort_order INTEGER NOT NULL DEFAULT 0
     )`,

    `CREATE TABLE modifiers (
       id TEXT PRIMARY KEY,
       group_id TEXT NOT NULL REFERENCES modifier_groups(id),
       name TEXT NOT NULL,
       price_centavos INTEGER NOT NULL DEFAULT 0 CHECK (typeof(price_centavos) = 'integer' AND price_centavos >= 0),
       is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
       sort_order INTEGER NOT NULL DEFAULT 0,
       active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
     )`,
    `CREATE INDEX modifiers_group ON modifiers(group_id, sort_order)`,

    `CREATE TABLE item_modifier_groups (
       item_id TEXT NOT NULL REFERENCES items(id),
       group_id TEXT NOT NULL REFERENCES modifier_groups(id),
       sort_order INTEGER NOT NULL DEFAULT 0,
       PRIMARY KEY (item_id, group_id)
     )`,

    // id is the client-generated UUID, so a retried sync can never create a duplicate.
    `CREATE TABLE orders (
       id TEXT PRIMARY KEY,
       device_id TEXT NOT NULL,
       order_number INTEGER,
       order_type TEXT NOT NULL CHECK (order_type IN ('dine_in','take_out','delivery')),
       status TEXT NOT NULL CHECK (status IN ('open','completed')),
       queue_status TEXT NOT NULL DEFAULT 'preparing' CHECK (queue_status IN ('preparing','ready','completed')),
       note TEXT,
       subtotal_centavos INTEGER NOT NULL CHECK (typeof(subtotal_centavos) = 'integer' AND subtotal_centavos >= 0),
       discount_centavos INTEGER NOT NULL DEFAULT 0 CHECK (typeof(discount_centavos) = 'integer' AND discount_centavos >= 0),
       vatable_centavos INTEGER NOT NULL DEFAULT 0 CHECK (typeof(vatable_centavos) = 'integer' AND vatable_centavos >= 0),
       vat_centavos INTEGER NOT NULL DEFAULT 0 CHECK (typeof(vat_centavos) = 'integer' AND vat_centavos >= 0),
       vat_exempt_centavos INTEGER NOT NULL DEFAULT 0 CHECK (typeof(vat_exempt_centavos) = 'integer' AND vat_exempt_centavos >= 0),
       total_centavos INTEGER NOT NULL CHECK (typeof(total_centavos) = 'integer' AND total_centavos >= 0),
       cashier_member_id TEXT REFERENCES members(id),
       created_at TEXT NOT NULL,
       completed_at TEXT,
       synced_at TEXT
     )`,
    `CREATE INDEX orders_created ON orders(created_at)`,

    `CREATE TABLE order_lines (
       id TEXT PRIMARY KEY,
       order_id TEXT NOT NULL REFERENCES orders(id),
       item_id TEXT,
       item_name TEXT NOT NULL,
       variant_name TEXT,
       unit_price_centavos INTEGER NOT NULL CHECK (typeof(unit_price_centavos) = 'integer' AND unit_price_centavos >= 0),
       modifiers_json TEXT NOT NULL DEFAULT '[]',
       modifiers_total_centavos INTEGER NOT NULL DEFAULT 0 CHECK (typeof(modifiers_total_centavos) = 'integer' AND modifiers_total_centavos >= 0),
       quantity INTEGER NOT NULL CHECK (quantity > 0),
       line_total_centavos INTEGER NOT NULL CHECK (typeof(line_total_centavos) = 'integer' AND line_total_centavos >= 0),
       note TEXT
     )`,
    `CREATE INDEX order_lines_order ON order_lines(order_id)`,

    `CREATE TABLE order_discounts (
       id TEXT PRIMARY KEY,
       order_id TEXT NOT NULL REFERENCES orders(id),
       kind TEXT NOT NULL CHECK (kind IN ('percent','fixed','senior','pwd')),
       label TEXT NOT NULL,
       basis_points INTEGER CHECK (basis_points BETWEEN 0 AND 10000),
       amount_centavos INTEGER NOT NULL CHECK (typeof(amount_centavos) = 'integer' AND amount_centavos >= 0),
       approved_by_member_id TEXT REFERENCES members(id),
       id_number TEXT,
       created_at TEXT NOT NULL
     )`,

    `CREATE TABLE payments (
       id TEXT PRIMARY KEY,
       order_id TEXT NOT NULL REFERENCES orders(id),
       method TEXT NOT NULL CHECK (method IN ('cash','gcash','maya','card')),
       amount_centavos INTEGER NOT NULL CHECK (typeof(amount_centavos) = 'integer' AND amount_centavos > 0),
       tendered_centavos INTEGER CHECK (tendered_centavos IS NULL OR typeof(tendered_centavos) = 'integer' AND tendered_centavos >= 0),
       change_centavos INTEGER CHECK (change_centavos IS NULL OR typeof(change_centavos) = 'integer' AND change_centavos >= 0),
       reference TEXT,
       created_at TEXT NOT NULL,
       CHECK (method NOT IN ('gcash','maya') OR (reference IS NOT NULL AND length(trim(reference)) > 0))
     )`,
    `CREATE INDEX payments_order ON payments(order_id)`,

    // Voids and refunds: new records, never edits. Approver is required.
    `CREATE TABLE order_adjustments (
       id TEXT PRIMARY KEY,
       order_id TEXT NOT NULL REFERENCES orders(id),
       kind TEXT NOT NULL CHECK (kind IN ('void','refund')),
       amount_centavos INTEGER NOT NULL CHECK (typeof(amount_centavos) = 'integer' AND amount_centavos > 0),
       reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
       performed_by_member_id TEXT NOT NULL REFERENCES members(id),
       approved_by_member_id TEXT NOT NULL REFERENCES members(id),
       created_at TEXT NOT NULL
     )`,
    `CREATE INDEX order_adjustments_order ON order_adjustments(order_id)`,

    `CREATE TABLE audit_log (
       id TEXT PRIMARY KEY,
       at TEXT NOT NULL,
       member_id TEXT,
       action TEXT NOT NULL,
       entity TEXT,
       entity_id TEXT,
       detail_json TEXT
     )`,
    `CREATE INDEX audit_log_at ON audit_log(at)`,

    // --- Immutability guards -------------------------------------------------------------
    // A completed order may only change its queue status and sync timestamp.
    `CREATE TRIGGER orders_completed_immutable
     BEFORE UPDATE ON orders
     WHEN OLD.status = 'completed' AND (
          NEW.id IS NOT OLD.id OR NEW.status IS NOT OLD.status
       OR NEW.device_id IS NOT OLD.device_id OR NEW.order_number IS NOT OLD.order_number
       OR NEW.order_type IS NOT OLD.order_type OR NEW.note IS NOT OLD.note
       OR NEW.subtotal_centavos IS NOT OLD.subtotal_centavos
       OR NEW.discount_centavos IS NOT OLD.discount_centavos
       OR NEW.vatable_centavos IS NOT OLD.vatable_centavos
       OR NEW.vat_centavos IS NOT OLD.vat_centavos
       OR NEW.vat_exempt_centavos IS NOT OLD.vat_exempt_centavos
       OR NEW.total_centavos IS NOT OLD.total_centavos
       OR NEW.cashier_member_id IS NOT OLD.cashier_member_id
       OR NEW.created_at IS NOT OLD.created_at OR NEW.completed_at IS NOT OLD.completed_at)
     BEGIN SELECT RAISE(ABORT, 'completed orders are immutable; record a void or refund instead'); END`,

    `CREATE TRIGGER orders_completed_no_delete
     BEFORE DELETE ON orders WHEN OLD.status = 'completed'
     BEGIN SELECT RAISE(ABORT, 'completed orders cannot be deleted'); END`,

    `CREATE TRIGGER order_lines_locked_update
     BEFORE UPDATE ON order_lines
     WHEN (SELECT status FROM orders WHERE id = OLD.order_id) = 'completed'
     BEGIN SELECT RAISE(ABORT, 'lines of a completed order are immutable'); END`,

    `CREATE TRIGGER order_lines_locked_delete
     BEFORE DELETE ON order_lines
     WHEN (SELECT status FROM orders WHERE id = OLD.order_id) = 'completed'
     BEGIN SELECT RAISE(ABORT, 'lines of a completed order are immutable'); END`,

    `CREATE TRIGGER payments_no_update
     BEFORE UPDATE ON payments
     BEGIN SELECT RAISE(ABORT, 'payments are immutable'); END`,

    `CREATE TRIGGER payments_no_delete
     BEFORE DELETE ON payments
     BEGIN SELECT RAISE(ABORT, 'payments are immutable'); END`,

    `CREATE TRIGGER order_adjustments_no_update
     BEFORE UPDATE ON order_adjustments
     BEGIN SELECT RAISE(ABORT, 'voids and refunds are immutable'); END`,

    `CREATE TRIGGER order_adjustments_no_delete
     BEFORE DELETE ON order_adjustments
     BEGIN SELECT RAISE(ABORT, 'voids and refunds are immutable'); END`,

    `CREATE TRIGGER audit_log_no_update
     BEFORE UPDATE ON audit_log
     BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END`,

    `CREATE TRIGGER audit_log_no_delete
     BEFORE DELETE ON audit_log
     BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END`,
  ],
};
