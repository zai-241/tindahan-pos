import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Client } from '@libsql/client';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 16384;
const R = 8;
const P = 1;

export const PIN_RE = /^\d{4,6}$/;

/** Manager PINs are stored as scrypt hashes, never as digits. */
export async function hashPin(pin: string): Promise<string> {
  if (!PIN_RE.test(pin)) throw new Error('PIN must be 4 to 6 digits');
  const salt = randomBytes(16);
  const hash = await scrypt(pin, salt, 32, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const got = await scrypt(pin, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/**
 * PINs anyone would guess first: one digit repeated (0000, 111111) or a straight run up or
 * down (1234, 4321, 012345). Returns why it is refused, or null when the PIN is acceptable.
 */
export function weakPinReason(pin: string): string | null {
  if (!PIN_RE.test(pin)) return 'PIN must be 4 to 6 digits';
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return 'Pick a PIN that isn’t one digit repeated';
  const steps = d.slice(1).map((x, i) => x - d[i]!);
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return 'Pick a PIN that isn’t a straight run like 1234';
  return null;
}

export async function setMemberPin(db: Client, memberId: string, pin: string): Promise<void> {
  await db.execute({ sql: 'UPDATE members SET pin_hash = ? WHERE id = ?', args: [await hashPin(pin), memberId] });
}

/**
 * Slows down PIN guessing: after 5 wrong PINs the key (a business's approvals, or one person's
 * login on one register) is locked for 5 minutes. Each further lockout without a correct PIN
 * in between doubles the wait, up to 1 hour, so guessing all 10,000 four-digit PINs takes
 * months instead of days. In memory, per API process (good enough for one server; Phase 8
 * revisits this if the API runs on several machines).
 */
export class PinAttemptLimiter {
  private readonly state = new Map<string, { failures: number; lockedUntil: number; lockouts: number }>();
  constructor(
    private readonly maxFailures = 5,
    private readonly lockMs = 5 * 60_000,
    private readonly clock: () => number = Date.now,
    private readonly maxLockMs = 60 * 60_000,
  ) {}

  /** Seconds until approvals unlock, or 0. */
  lockedFor(key: string): number {
    const s = this.state.get(key);
    if (!s || s.lockedUntil <= this.clock()) return 0;
    return Math.ceil((s.lockedUntil - this.clock()) / 1000);
  }

  fail(key: string): void {
    const s = this.state.get(key) ?? { failures: 0, lockedUntil: 0, lockouts: 0 };
    if (s.lockedUntil && s.lockedUntil <= this.clock()) {
      s.failures = 0;
      s.lockedUntil = 0;
    }
    s.failures += 1;
    if (s.failures >= this.maxFailures) {
      s.lockedUntil = this.clock() + Math.min(this.lockMs * 2 ** s.lockouts, this.maxLockMs);
      s.lockouts += 1;
    }
    this.state.set(key, s);
  }

  succeed(key: string): void {
    this.state.delete(key);
  }
}
