import { describe, expect, it } from 'vitest';
import { parsePercent, parsePeso, percentInput, pesoInput } from './money';
import { weakPinReason } from './pin';

describe('parsePeso', () => {
  it.each([
    ['90', 9000],
    ['90.5', 9050],
    ['90.50', 9050],
    ['0.05', 5],
    ['1,200', 120000],
    ['₱ 1,200.00', 120000],
    ['0', 0],
    ['100000', 10_000_000],
  ])('%s → %i centavos', (text, centavos) => expect(parsePeso(text)).toBe(centavos));

  it.each(['', '-5', '9.999', 'abc', '1.2.3', '100000.01', '1e3', '12,34'])('rejects %j', (text) => expect(parsePeso(text)).toBeNull());

  it('round-trips through the edit field without drift', () => {
    for (let c = 0; c <= 200_000; c += 37) expect(parsePeso(pesoInput(c))).toBe(c);
  });
});

describe('parsePercent', () => {
  it('reads whole and decimal percents as basis points', () => {
    expect(parsePercent('12')).toBe(1200);
    expect(parsePercent('12.5%')).toBe(1250);
    expect(parsePercent('20')).toBe(2000);
    expect(parsePercent('100')).toBe(10000);
    expect(parsePercent('101')).toBeNull();
    expect(parsePercent('-1')).toBeNull();
    expect(percentInput(1250)).toBe('12.5');
    expect(percentInput(1200)).toBe('12');
    expect(percentInput(1234)).toBe('12.34');
  });
});

describe('weakPinReason (same rule as the API)', () => {
  it('refuses repeats and straight runs, accepts the rest', () => {
    expect(weakPinReason('0000')).not.toBeNull();
    expect(weakPinReason('1234')).not.toBeNull();
    expect(weakPinReason('654321')).not.toBeNull();
    expect(weakPinReason('2580')).toBeNull();
    expect(weakPinReason('12')).not.toBeNull();
  });
});
