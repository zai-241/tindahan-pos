import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { applyGlass, getGlassPref, measureGlassPerformance } from './lib/glass';
import { applyTheme, getThemePref } from './lib/theme';
import { App } from './App';

applyTheme(getThemePref());
applyGlass(getGlassPref());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Keeps the app's files on the device so it opens without internet.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}), { once: true });
}

// After first paint, check this device can afford blur. Turns glass solid if not.
window.addEventListener('load', () => setTimeout(() => measureGlassPerformance(), 500), { once: true });
