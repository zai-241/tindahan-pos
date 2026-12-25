import { latestVersion, validateMigrations, type Migration } from '../../db/migrate.js';
import { m0001_init } from './0001_init.js';
import { m0002_catalog_management } from './0002_catalog_management.js';
import { m0003_offline_stock_shifts_reports } from './0003_offline_stock_shifts_reports.js';

/**
 * Every tenant schema version, in order. To change the schema, append a new file here.
 * Never edit or renumber a migration that has shipped.
 */
export const tenantMigrations: Migration[] = [m0001_init, m0002_catalog_management, m0003_offline_stock_shifts_reports];
validateMigrations(tenantMigrations);

export const LATEST_TENANT_SCHEMA = latestVersion(tenantMigrations);

/**
 * During a rollout some tenants are still one version behind. Code must work against
 * both; the router refuses anything older than this with a "being upgraded" error.
 */
export const MIN_SUPPORTED_TENANT_SCHEMA = Math.max(1, LATEST_TENANT_SCHEMA - 1);
