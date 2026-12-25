import { jwtVerify, SignJWT } from 'jose';

export type ApprovalAction = 'discount' | 'void' | 'refund';

/**
 * A manager approval is a short-lived signed note: "member M approved ACTION on order O of
 * tenant T". The PIN is checked once, on the server; the device only carries this token, and
 * it cannot be reused for another order, another action or another business.
 */
export class Approvals {
  private readonly key: Uint8Array;
  constructor(secret: string, private readonly ttl = '5m') {
    this.key = new TextEncoder().encode(secret);
  }

  sign(p: { tenantId: string; memberId: string; action: ApprovalAction; orderId: string }): Promise<string> {
    return new SignJWT({ tid: p.tenantId, act: p.action, oid: p.orderId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(p.memberId)
      .setAudience('pos-approval')
      .setIssuedAt()
      .setExpirationTime(this.ttl)
      .sign(this.key);
  }

  /**
   * Returns the approving member's id, or null when the token does not fit this exact use.
   * `late`: an order sold offline is sent hours after the manager typed the PIN, so its approval may
   * be old. It is still tied to that one order.
   */
  async check(token: string | undefined, want: { tenantId: string; action: ApprovalAction; orderId: string }, late = false): Promise<string | null> {
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, this.key, { audience: 'pos-approval', algorithms: ['HS256'], clockTolerance: late ? '90 days' : 0 });
      if (payload.tid !== want.tenantId || payload.act !== want.action || payload.oid !== want.orderId || !payload.sub) return null;
      return payload.sub;
    } catch {
      return null;
    }
  }
}
