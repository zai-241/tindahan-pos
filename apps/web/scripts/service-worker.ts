import { createHash } from 'node:crypto';
import type { Plugin } from 'vite';

/**
 * Writes sw.js at build time. It stores the app's own files so the shop opens without internet.
 * Pages come from the network when there is one, so a new version shows up at the next open. API calls
 * are never touched: what the app may use offline is decided in the app itself.
 */
export function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = ['/', ...Object.keys(bundle).filter((f) => f !== 'index.html' && !f.endsWith('.map')).map((f) => `/${f}`), '/icon.svg', '/manifest.webmanifest'];
      const hash = createHash('sha256');
      for (const f of Object.values(bundle)) hash.update(f.type === 'chunk' ? f.code : f.source);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: source(files, hash.digest('hex').slice(0, 12)) });
    },
  };
}

const source = (files: string[], version: string) => `const CACHE = 'tindahan-${version}';
const FILES = ${JSON.stringify(files)};

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('tindahan-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    e.respondWith(page(request));
  } else if (url.pathname !== '/' && FILES.includes(url.pathname)) {
    e.respondWith(caches.match(url.pathname).then((hit) => hit || fetch(request)));
  }
});

// A connection that hangs should not keep the shop closed: after 4 seconds, open the saved copy.
async function page(request) {
  const saved = await caches.match('/');
  if (!saved) return fetch(request);
  const slow = new Promise((resolve) => setTimeout(() => resolve(saved), 4000));
  const fresh = fetch(request).then((res) => (res.ok ? res : saved), () => saved);
  return Promise.race([fresh, slow]);
}
`;
