import { storage } from './storage';

/**
 * Glass on/off. "auto" measures real frame times once after load and switches glass to the
 * solid fallback if the device can't hold ~50fps with blur on. The OS "reduce transparency"
 * setting and missing backdrop-filter support are handled in CSS, so they always win.
 */
export type GlassPref = 'auto' | 'on' | 'off';
const KEY = 'pos.glass';
const PERF_KEY = 'pos.glass.autoOff';

export function getGlassPref(): GlassPref {
  const v = storage.get(KEY);
  return v === 'on' || v === 'off' ? v : 'auto';
}

export function isGlassActive(): boolean {
  return document.documentElement.getAttribute('data-glass') !== 'off';
}

export function applyGlass(pref: GlassPref): void {
  storage.set(KEY, pref);
  const autoOff = storage.get(PERF_KEY) === '1';
  const off = pref === 'off' || (pref === 'auto' && autoOff);
  document.documentElement.setAttribute('data-glass', off ? 'off' : 'on');
}

/** Sample ~90 frames; if the median frame takes longer than 20ms, turn glass off for this device. */
export function measureGlassPerformance(onResult?: (medianMs: number, turnedOff: boolean) => void): void {
  if (getGlassPref() !== 'auto' || storage.get(PERF_KEY) === '1') return;
  if (document.visibilityState !== 'visible') return;
  const frames: number[] = [];
  let last = performance.now();
  const tick = (t: number) => {
    frames.push(t - last);
    last = t;
    if (frames.length < 90) {
      requestAnimationFrame(tick);
      return;
    }
    const sorted = frames.slice(10).sort((a, b) => a - b); // skip warm-up frames
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const turnedOff = median > 20;
    if (turnedOff) {
      storage.set(PERF_KEY, '1');
      applyGlass('auto');
    }
    onResult?.(median, turnedOff);
  };
  requestAnimationFrame(tick);
}

export function resetGlassPerformance(): void {
  storage.set(PERF_KEY, '0');
}
