import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { BillingService } from '../billing/service.js';
import type { ControlRepo } from '../control/controlDb.js';
import { apiError, type TenantEnv } from '../routing/tenantRouter.js';
import type { Approvals } from '../tenant/approvals.js';
import {
  CreateOrderBody,
  createOrder,
  getOrder,
  listOrdersForDay,
  OfflineOrderBody,
  RefundBody,
  refundOrder,
  setQueueStatus,
  VoidBody,
  voidOrder,
} from '../tenant/orders.js';
import { verifyPin, type PinLimiter } from '../tenant/pins.js';
import { readSettings } from '../tenant/settings.js';
import { randomUUID } from 'node:crypto';

const ApprovalBody = z.object({
  pin: z.string().regex(/^\d{4,6}$/, 'PIN is 4 to 6 digits'),
  action: z.enum(['discount', 'void', 'refund']),
  orderId: z.string().uuid(),
});

/** Routes for the sell screen, checkout, receipts and the order queue (Phase 2). */
export function registerTenantRoutes(api: Hono<TenantEnv>, deps: { approvals: Approvals; pinLimiter: PinLimiter; control: ControlRepo; billing: BillingService }) {
  const actorOf = (t: TenantEnv['Variables']['tenant']) => ({ tenantId: t.tenantId, memberId: t.member.id, deviceId: t.deviceId, schemaVersion: t.schemaVersion });

  api.get('/settings', async (c) => c.json(await readSettings(c.get('tenant').db)));

  // Checks a manager PIN once and returns a 5-minute approval for one action on one order.
  api.post('/approvals', async (c) => {
    const t = c.get('tenant');
    const body = ApprovalBody.parse(await c.req.json());
    const wait = await deps.pinLimiter.lockedFor(t.tenantId);
    if (wait) throw new HTTPException(429, { message: `Too many wrong PINs. Try again in ${Math.ceil(wait / 60)} min.` });

    const rs = await t.db.execute(
      "SELECT id, display_name, pin_hash FROM members WHERE active = 1 AND role IN ('owner','manager') AND pin_hash IS NOT NULL",
    );
    let approver: { id: string; name: string } | null = null;
    for (const m of rs.rows) {
      if (await verifyPin(body.pin, String(m.pin_hash))) {
        approver = { id: String(m.id), name: String(m.display_name) };
        break;
      }
    }
    const requester = t.member;
    const at = new Date().toISOString();
    await t.db.execute({
      sql: 'INSERT INTO audit_log (id, at, member_id, action, entity, entity_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [
        randomUUID(), at, requester.id, approver ? 'approval_granted' : 'approval_failed', 'order', body.orderId,
        JSON.stringify({ action: body.action, approver: approver?.id ?? null }),
      ],
    });
    if (!approver) {
      await deps.pinLimiter.fail(t.tenantId);
      // 403, not 401: a wrong PIN must not look like an expired sign-in.
      throw new HTTPException(403, { message: rs.rows.length ? 'Wrong manager PIN' : 'No manager PIN is set up yet' });
    }
    await deps.pinLimiter.succeed(t.tenantId);
    const approvalToken = await deps.approvals.sign({ tenantId: t.tenantId, memberId: approver.id, action: body.action, orderId: body.orderId });
    return c.json({ approvalToken, approverName: approver.name, expiresInSeconds: 300 });
  });

  api.get('/orders', async (c) => c.json({ orders: await listOrdersForDay(c.get('tenant').db) }));

  api.get('/orders/:id', async (c) => {
    const order = await getOrder(c.get('tenant').db, c.req.param('id'));
    if (!order) throw new HTTPException(404, { message: 'Order not found' });
    return c.json(order);
  });

  // PUT with the device's own order id: sending it again never makes a second order.
  api.put('/orders/:id', async (c) => {
    const t = c.get('tenant');
    const body = CreateOrderBody.parse(await c.req.json());
    const result = await createOrder(t.db, actorOf(t), c.req.param('id'), body, deps.approvals);
    return c.json(result.order, result.created ? 201 : 200);
  });

  /**
   * A sale a register made without internet. It already happened, so it is recorded even if the menu
   * changed since, someone else is signed in now, the register was set up again, or the plan ran out
   * in the meantime.
   */
  api.put('/offline-orders/:id', async (c) => {
    const t = c.get('tenant');
    const body = OfflineOrderBody.parse(await c.req.json());
    const device = await deps.control.getDevice(body.deviceId);
    if (device && device.tenant_id !== t.tenantId) throw new HTTPException(403, { message: 'This sale belongs to another business' });
    if (t.tenantStatus !== 'active') {
      const plan = await deps.billing.status(t.tenantId);
      const ended = Date.parse(plan.graceEndsAt ?? plan.paidThrough ?? new Date().toISOString());
      // A register can be offline for up to a week without knowing that the plan ended.
      if (Date.parse(body.offline.soldAt) > ended + 7 * 86_400_000) throw apiError(403, 'This sale was made after the plan ended. Renew the plan to record it.', 'read_only');
    }
    const result = await createOrder(t.db, { ...actorOf(t), deviceId: null }, c.req.param('id'), body, deps.approvals, body.offline);
    return c.json(result.order, result.created ? 201 : 200);
  });

  api.post('/orders/:id/refund', async (c) => {
    const t = c.get('tenant');
    const body = RefundBody.parse(await c.req.json());
    return c.json(await refundOrder(t.db, actorOf(t), c.req.param('id'), body, deps.approvals));
  });

  api.post('/orders/:id/queue', async (c) => {
    const t = c.get('tenant');
    const { status } = z.object({ status: z.enum(['preparing', 'ready', 'completed']) }).parse(await c.req.json());
    return c.json(await setQueueStatus(t.db, actorOf(t), c.req.param('id'), status));
  });

  api.post('/orders/:id/void', async (c) => {
    const t = c.get('tenant');
    const body = VoidBody.parse(await c.req.json());
    return c.json(await voidOrder(t.db, actorOf(t), c.req.param('id'), body, deps.approvals));
  });
}
