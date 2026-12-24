/**
 * Money is always an integer number of centavos. Formatting uses integer math only,
 * so a displayed total can never disagree with the stored one.
 */
export function formatPeso(centavos: number): string {
  if (!Number.isSafeInteger(centavos)) throw new Error(`Money must be integer centavos, got ${centavos}`);
  const sign = centavos < 0 ? '−' : '';
  const abs = Math.abs(centavos);
  const pesos = Math.floor(abs / 100).toLocaleString('en-PH');
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}₱${pesos}.${cents}`;
}

/** Spoken form for screen readers: "210 pesos" / "290 pesos and 50 centavos". */
export function pesoLabel(centavos: number): string {
  const abs = Math.abs(centavos);
  const pesos = Math.floor(abs / 100);
  const cents = abs % 100;
  const sign = centavos < 0 ? 'minus ' : '';
  return cents ? `${sign}${pesos} pesos and ${cents} centavos` : `${sign}${pesos} pesos`;
}

/**
 * What an owner types as a price → integer centavos, without floating point.
 * Accepts "90", "90.5", "90.50", "1,200", "₱ 1,200.00". Returns null for anything else
 * (negative, more than 2 decimals, letters, over ₱100,000).
 */
export function parsePeso(text: string): number | null {
  const t = text.replace(/[₱\s]/g, '').replace(/,(?=\d{3}(\D|$))/g, '');
  const m = /^(\d{1,6})(?:\.(\d{0,2}))?$/.exec(t);
  if (!m) return null;
  const centavos = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return centavos <= 10_000_000 ? centavos : null;
}

/** Centavos → the text a price field starts with: 9000 → "90", 9050 → "90.50". */
export function pesoInput(centavos: number): string {
  const cents = centavos % 100;
  return cents ? `${Math.floor(centavos / 100)}.${String(cents).padStart(2, '0')}` : String(centavos / 100);
}

/** "12" or "12.5" percent → basis points (1200, 1250). Null for anything else or over 100%. */
export function parsePercent(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{0,2}))?$/.exec(text.trim().replace(/%$/, '').trim());
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bp <= 10_000 ? bp : null;
}

export function percentInput(bp: number): string {
  return bp % 100 ? (bp / 100).toFixed(2).replace(/0$/, '') : String(bp / 100);
}
