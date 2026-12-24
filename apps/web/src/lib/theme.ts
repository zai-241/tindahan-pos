import { storage } from './storage';

export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'pos.theme';

export function getThemePref(): ThemePref {
  const v = storage.get(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

export function applyTheme(pref: ThemePref): void {
  const root = document.documentElement;
  if (pref === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', pref);
  storage.set(KEY, pref);
}
