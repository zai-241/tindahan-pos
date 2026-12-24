import { describe, expect, it } from 'vitest';
import { formatPeso, pesoLabel } from './money.ts';

describe('formatPeso', () => {
  it('formats integer centavos without floating point', () => {
    expect(formatPeso(21000)).toBe('₱210.00');
    expect(formatPeso(29000)).toBe('₱290.00');
    expect(formatPeso(5)).toBe('₱0.05');
    expect(formatPeso(123456789)).toBe('₱1,234,567.89');
    expect(formatPeso(-1500)).toBe('−₱15.00');
  });
  it('refuses fractional centavos', () => {
    expect(() => formatPeso(90.5)).toThrow(/integer centavos/);
  });
  it('has a screen-reader form', () => {
    expect(pesoLabel(21000)).toBe('210 pesos');
    expect(pesoLabel(29050)).toBe('290 pesos and 50 centavos');
  });
});
