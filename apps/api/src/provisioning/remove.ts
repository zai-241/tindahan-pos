import { now, type ControlRepo } from '../control/controlDb.js';
import type { TenantDbProvider } from '../db/provider.js';
import type { TenantConnectionCache } from '../routing/connectionCache.js';
import { apiError } from '../routing/tenantRouter.js';

/**
 * Permanently deletes a canceled business's own database once its 90 days are over. Nothing calls
 * this by itself: a platform admin presses the button and types the business's short name.
 * Payments and the audit log stay in the control database. Safe to repeat if the host fails halfway.
 */
export async function deleteTenantData(
  deps: { control: ControlRepo; provider: TenantDbProvider; connections: TenantConnectionCache; clock?: () => Date },
  tenantId: string,
  confirmSlug: string,
  actor: string,
): Promise<void> {
  const { control } = deps;
  const today = (deps.clock?.() ?? new Date()).toISOString();
  const tenant = (await control.db.execute({ sql: 'SELECT slug, status, read_only_until FROM tenants WHERE id = ?', args: [tenantId] })).rows[0];
  const database = await control.getTenantDatabase(tenantId);
  if (!tenant || !database) throw apiError(404, 'Business not found');
  if (tenant.slug !== confirmSlug) throw apiError(400, 'The name you typed doesn’t match.', 'confirm');
  if (database.state === 'deleted') return;

  // Closed in one statement that checks again, so an owner who pays at the last moment keeps everything.
  const closed = await control.db.execute({
    sql: `UPDATE tenants SET status = 'deleted', deleted_at = ?
           WHERE id = ? AND (status = 'deleted' OR (status = 'canceled' AND read_only_until IS NOT NULL AND read_only_until <= ?))`,
    args: [today, tenantId, today],
  });
  if (!closed.rowsAffected) throw apiError(409, 'Only a business canceled more than 90 days ago can be deleted.', 'too_early');
  await control.audit(actor, 'tenant_data_delete_started', tenantId, { slug: confirmSlug });
  deps.connections.evict(tenantId);
  if (database.location) await deps.provider.remove(database.location);
  await control.db.batch(
    [
      { sql: "UPDATE tenant_databases SET state = 'deleted', location = NULL, updated_at = ? WHERE tenant_id = ?", args: [now(), tenantId] },
      { sql: 'UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ?', args: [now(), tenantId] },
    ],
    'write',
  );
  await control.audit(actor, 'tenant_data_deleted', tenantId, { slug: confirmSlug });
}
