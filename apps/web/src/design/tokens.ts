/**
 * Design tokens: the single source of truth for color, shape, spacing, depth, blur, type
 * and motion. `npm run tokens` writes tokens.generated.css from this file, and the contrast
 * test reads it directly, so the numbers you see here are the numbers that get audited.
 *
 * Brand accent: "Lagoon" teal. Chosen over iOS blue because white text on #0A84FF is only
 * about 3.6:1, below the WCAG AA 4.5:1 a cashier-facing button label needs.
 */

export type ColorTokens = {
  bg: string; // app background (behind cards)
  surface: string; // cards, item buttons, cart lines: always solid
  surface2: string; // grouped rows, inputs, secondary buttons
  surfacePressed: string;
  separator: string;
  fg: string; // primary text
  fgMuted: string; // secondary text: still AA on every solid surface
  fgDisabled: string; // disabled only (exempt from contrast rules)
  accent: string;
  accentPressed: string;
  onAccent: string;
  accentSoft: string; // selected-state background
  accentText: string; // accent-colored text on surface / bg
  success: string;
  onSuccess: string;
  successSoft: string;
  successText: string;
  warning: string;
  onWarning: string;
  warningSoft: string;
  warningText: string;
  danger: string;
  dangerPressed: string;
  onDanger: string;
  dangerSoft: string;
  dangerText: string;
  focus: string;
  // Glass is chrome only. glassTint is the translucent fill; glassSolid is the opaque
  // fallback used for reduced transparency, missing backdrop-filter, or slow devices.
  glassTint: string; // hex color, alpha below
  glassAlpha: number;
  glassBorder: string;
  glassHighlight: string;
  glassSolid: string;
  scrim: string;
};

export const light: ColorTokens = {
  bg: '#F2F2F7',
  surface: '#FFFFFF',
  surface2: '#E9E9EE',
  surfacePressed: '#DCDCE1',
  separator: '#D1D1D6',
  fg: '#0B0B0F',
  fgMuted: '#55555E',
  fgDisabled: '#A1A1A8',
  accent: '#0B6E67',
  accentPressed: '#08544F',
  onAccent: '#FFFFFF',
  accentSoft: '#DDF1EE',
  accentText: '#0A635D',
  success: '#1E7B3C',
  onSuccess: '#FFFFFF',
  successSoft: '#DEF3E4',
  successText: '#1A6B34',
  warning: '#F5B400',
  onWarning: '#1F1600',
  warningSoft: '#FFF2CC',
  warningText: '#7A4F00',
  danger: '#C42B2B',
  dangerPressed: '#A11F1F',
  onDanger: '#FFFFFF',
  dangerSoft: '#FCE4E4',
  dangerText: '#B02424',
  focus: '#0B6E67',
  glassTint: '#FAFAFC',
  glassAlpha: 0.86,
  glassBorder: 'rgba(255, 255, 255, 0.6)',
  glassHighlight: 'rgba(255, 255, 255, 0.85)',
  glassSolid: '#F7F7FA',
  scrim: 'rgba(0, 0, 0, 0.32)',
};

export const dark: ColorTokens = {
  bg: '#000000',
  surface: '#1C1C1E',
  surface2: '#2C2C2E',
  surfacePressed: '#3A3A3C',
  separator: '#3A3A3C',
  fg: '#F5F5F7',
  fgMuted: '#AEAEB5',
  fgDisabled: '#5E5E63',
  accent: '#3DD9C5',
  accentPressed: '#2BBFAC',
  onAccent: '#00201C',
  accentSoft: '#0F3B37',
  accentText: '#5BE3D1',
  success: '#34C759',
  onSuccess: '#00210A',
  successSoft: '#0E3319',
  successText: '#4CD970',
  warning: '#FFD60A',
  onWarning: '#1F1600',
  warningSoft: '#3A3000',
  warningText: '#FFD60A',
  danger: '#FF6B61',
  dangerPressed: '#FF4F43',
  onDanger: '#2A0000',
  dangerSoft: '#3D1412',
  dangerText: '#FF8A82',
  focus: '#5BE3D1',
  glassTint: '#1C1C1E',
  glassAlpha: 0.88,
  glassBorder: 'rgba(255, 255, 255, 0.10)',
  glassHighlight: 'rgba(255, 255, 255, 0.08)',
  glassSolid: '#1F1F22',
  scrim: 'rgba(0, 0, 0, 0.55)',
};

/** 8pt grid. `half` (4px) is only for hairline gaps inside a component. */
export const space = { half: 4, 1: 8, 2: 16, 3: 24, 4: 32, 5: 40, 6: 48, 8: 64, 10: 80 } as const;

export const radius = { sm: 12, md: 16, lg: 20, pill: 999 } as const;

export const shadow = {
  1: '0 1px 2px rgba(0,0,0,0.06), 0 1px 1px rgba(0,0,0,0.04)',
  2: '0 4px 12px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.06)',
  3: '0 12px 32px rgba(0,0,0,0.14), 0 4px 8px rgba(0,0,0,0.06)',
} as const;

/** Budget from the build prompt: never above 20px, at most 3 blurred layers on screen. */
export const blur = { popover: 12, bar: 20, sheet: 20 } as const;
export const GLASS_MAX_BLUR = 20;
export const GLASS_MAX_LAYERS = 3;

export const font = {
  family: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", Inter, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`,
  // [size px, line-height px, weight]
  scale: {
    caption: [13, 18, 400],
    footnote: [15, 20, 400],
    body: [17, 24, 400],
    headline: [17, 24, 600],
    title3: [20, 28, 600],
    title2: [24, 32, 700],
    title1: [28, 36, 700],
    largeTitle: [34, 40, 700],
    // Money a cashier reads under pressure: big, tabular, never on glass.
    amount: [22, 28, 600],
    total: [44, 52, 700],
    hero: [56, 64, 800],
  },
} as const;

export const motion = {
  fast: 150,
  base: 220,
  slow: 300,
  spring: 'cubic-bezier(0.32, 0.72, 0, 1)', // iOS sheet curve
  pressScale: 0.97,
} as const;

/** Touch targets: 48px minimum everywhere, item buttons 88px tall on tablet. */
export const touch = { min: 48, item: 88, key: 64 } as const;
