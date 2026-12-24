import { randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Stand-in for the identity provider's email codes, for development and automated tests only.
 * The code is printed in the API console instead of being emailed. Production uses Supabase
 * Auth (see README), and this is never mounted there.
 */
export class DevAuthCodes {
  private readonly codes = new Map<string, { code: string; expires: number; tries: number }>();
  constructor(
    private readonly fixedCode?: string,
    private readonly ttlMs = 10 * 60_000,
    private readonly clock: () => number = Date.now,
  ) {}

  request(email: string): string {
    const code = this.fixedCode || String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.codes.set(email, { code, expires: this.clock() + this.ttlMs, tries: 0 });
    return code;
  }

  /** One code, five tries, ten minutes. */
  verify(email: string, code: string): boolean {
    const entry = this.codes.get(email);
    if (!entry || entry.expires < this.clock() || entry.tries >= 5) return false;
    entry.tries += 1;
    const ok = code.length === entry.code.length && timingSafeEqual(Buffer.from(code), Buffer.from(entry.code));
    if (ok) this.codes.delete(email);
    return ok;
  }
}
