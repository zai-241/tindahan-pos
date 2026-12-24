import { decodeJwt, jwtVerify, SignJWT } from 'jose';

/**
 * Tokens this API issues itself, for shared registers where cashiers have no email:
 *
 * - Device token: "device D belongs to business T". Issued once when an owner or manager
 *   registers the device. It does not expire; removing the device in Manage → Registers
 *   revokes it, and every request re-checks that.
 * - Staff token: "member M is signed in on device D of business T". Issued after a PIN login
 *   on a registered device, valid for 12 hours or until someone locks the register.
 *
 * Both are signed with DEVICE_TOKEN_SECRET and carry a different audience, so one can never
 * be used as the other. Owner sign-ins come from the identity provider, not from here.
 */
export const DEVICE_AUDIENCE = 'pos-device';
export const STAFF_AUDIENCE = 'pos-staff';

export interface DeviceClaims {
  tenantId: string;
  deviceId: string;
}

export interface StaffClaims extends DeviceClaims {
  memberId: string;
}

export class SessionTokens {
  private readonly key: Uint8Array;
  constructor(
    secret: string,
    private readonly staffTtl = '12h',
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  signDevice(c: DeviceClaims): Promise<string> {
    return new SignJWT({ tid: c.tenantId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.deviceId)
      .setAudience(DEVICE_AUDIENCE)
      .setIssuedAt()
      .sign(this.key);
  }

  signStaff(c: StaffClaims): Promise<string> {
    return new SignJWT({ tid: c.tenantId, did: c.deviceId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.memberId)
      .setAudience(STAFF_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(this.staffTtl)
      .sign(this.key);
  }

  async verifyDevice(token: string): Promise<DeviceClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { audience: DEVICE_AUDIENCE, algorithms: ['HS256'] });
      if (typeof payload.tid !== 'string' || !payload.sub) return null;
      return { tenantId: payload.tid, deviceId: payload.sub };
    } catch {
      return null;
    }
  }

  async verifyStaff(token: string): Promise<StaffClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { audience: STAFF_AUDIENCE, algorithms: ['HS256'] });
      if (typeof payload.tid !== 'string' || typeof payload.did !== 'string' || !payload.sub) return null;
      return { tenantId: payload.tid, deviceId: payload.did, memberId: payload.sub };
    } catch {
      return null;
    }
  }
}

/** Reads the audience without trusting it, only to pick which verifier to run. */
export function audienceOf(token: string): string | null {
  try {
    const aud = decodeJwt(token).aud;
    return typeof aud === 'string' ? aud : Array.isArray(aud) ? (aud[0] ?? null) : null;
  } catch {
    return null;
  }
}
