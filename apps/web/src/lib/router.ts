import { useSyncExternalStore } from 'react';

/** A very small path router: a handful of screens does not need a library. */
const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb);
  window.addEventListener('pos:navigate', cb);
  return () => {
    window.removeEventListener('popstate', cb);
    window.removeEventListener('pos:navigate', cb);
  };
};

export function useLocation(): { path: string; query: URLSearchParams } {
  const href = useSyncExternalStore(subscribe, () => window.location.pathname + window.location.search);
  const url = new URL(href, window.location.origin);
  return { path: url.pathname, query: url.searchParams };
}

export function navigate(to: string, { replace = false } = {}) {
  if (replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  window.dispatchEvent(new Event('pos:navigate'));
  window.scrollTo(0, 0);
}
