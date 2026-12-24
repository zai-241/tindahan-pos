import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hexToRgb, renderTokensCss } from './renderTokens.ts';
import { blur, dark, GLASS_MAX_BLUR, light, touch, type ColorTokens } from './tokens.ts';

type RGB = [number, number, number];

function luminance([r, g, b]: RGB): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const blend = (top: RGB, alpha: number, bottom: RGB): RGB =>
  top.map((c, i) => Math.round(alpha * c + (1 - alpha) * bottom[i]!)) as RGB;

const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;

function textPairs(c: ColorTokens): [string, keyof ColorTokens, keyof ColorTokens][] {
  return [
    ['primary text on app background', 'fg', 'bg'],
    ['primary text on card', 'fg', 'surface'],
    ['primary text on grouped row', 'fg', 'surface2'],
    ['primary text on pressed row', 'fg', 'surfacePressed'],
    ['secondary text on app background', 'fgMuted', 'bg'],
    ['secondary text on card', 'fgMuted', 'surface'],
    ['secondary text on grouped row', 'fgMuted', 'surface2'],
    ['button label on accent', 'onAccent', 'accent'],
    ['button label on pressed accent', 'onAccent', 'accentPressed'],
    ['accent text on card', 'accentText', 'surface'],
    ['accent text on app background', 'accentText', 'bg'],
    ['accent text on grouped row', 'accentText', 'surface2'],
    ['selected text on accent tint', 'accentText', 'accentSoft'],
    ['primary text on accent tint', 'fg', 'accentSoft'],
    ['label on success', 'onSuccess', 'success'],
    ['success text on success tint', 'successText', 'successSoft'],
    ['success text on card', 'successText', 'surface'],
    ['label on warning', 'onWarning', 'warning'],
    ['warning text on warning tint', 'warningText', 'warningSoft'],
    ['primary text on warning tint', 'fg', 'warningSoft'],
    ['label on danger', 'onDanger', 'danger'],
    ['label on pressed danger', 'onDanger', 'dangerPressed'],
    ['danger text on danger tint', 'dangerText', 'dangerSoft'],
    ['danger text on card', 'dangerText', 'surface'],
    ['primary text on solid glass fallback', 'fg', 'glassSolid'],
    ['secondary text on solid glass fallback', 'fgMuted', 'glassSolid'],
  ];
}

describe.each([
  ['light', light],
  ['dark', dark],
] as const)('%s theme contrast (WCAG AA)', (_name, c) => {
  it.each(textPairs(c))('%s ≥ 4.5:1', (_label, fg, bg) => {
    const ratio = contrast(hexToRgb(c[fg] as string), hexToRgb(c[bg] as string));
    expect(ratio, `${String(fg)} on ${String(bg)} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('focus ring is visible against app background and cards (≥ 3:1)', () => {
    for (const bg of ['bg', 'surface', 'surface2'] as const) {
      expect(contrast(hexToRgb(c.focus), hexToRgb(c[bg]))).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });

  // Glass is translucent, so what sits under it changes. Test the text against the glass
  // composited over the worst backdrops a scrolled screen can put there.
  const backdrops: [string, string][] = [
    ['black', '#000000'],
    ['white', '#FFFFFF'],
    ['accent', c.accent],
    ['danger', c.danger],
    ['app background', c.bg],
    ['card', c.surface],
  ];
  const glassText: [string, keyof ColorTokens][] = [
    ['primary text', 'fg'],
    ['secondary text', 'fgMuted'],
    ['accent text', 'accentText'],
  ];
  it.each(backdrops.flatMap(([bn, bh]) => glassText.map(([tn, tk]) => [tn, bn, bh, tk] as const)))(
    '%s on glass over %s ≥ 4.5:1',
    (_t, _b, backdropHex, textKey) => {
      const glass = blend(hexToRgb(c.glassTint), c.glassAlpha, hexToRgb(backdropHex));
      const ratio = contrast(hexToRgb(c[textKey] as string), glass);
      expect(ratio, `ratio ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );
});

describe('token budgets', () => {
  it('no blur level exceeds the 20px budget', () => {
    for (const v of Object.values(blur)) expect(v).toBeLessThanOrEqual(GLASS_MAX_BLUR);
  });
  it('touch targets meet the POS minimums', () => {
    expect(touch.min).toBeGreaterThanOrEqual(48);
    expect(touch.item).toBeGreaterThanOrEqual(88);
  });
  it('tokens.generated.css is in sync with tokens.ts (run `npm run tokens`)', () => {
    const file = fileURLToPath(new URL('./tokens.generated.css', import.meta.url));
    expect(readFileSync(file, 'utf8')).toBe(renderTokensCss());
  });
});
