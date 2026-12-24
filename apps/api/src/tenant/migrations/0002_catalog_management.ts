import type { Migration } from '../../db/migrate.js';

/**
 * Catalog management (Phase 3). Option groups can now be archived like items and categories.
 * Nothing in the catalog is ever hard-deleted: past order lines keep their own snapshot, and an
 * archived row can be restored.
 *
 * Additive only, so code that still runs against schema 1 during a rollout keeps working.
 */
export const m0002_catalog_management: Migration = {
  version: 2,
  name: 'catalog_management',
  up: [`ALTER TABLE modifier_groups ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))`],
};
