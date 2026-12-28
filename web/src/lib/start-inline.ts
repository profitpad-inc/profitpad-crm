import { pageName, startPaths, wasSignedIn, type PageName } from './start-list';

// The script inside index.html (vite.start.ts builds it, with its hash in the
// page's Content Security Policy). It runs before any of the app's files have
// arrived: it sends the app's first requests and starts downloading the open
// page's files, which saves the wait for the app's own code. If it fails, the
// app does both itself, a little later.

// each page's files, filled in by the build
declare const __PAGE_FILES__: Partial<Record<PageName, string[]>>;

try {
  const base = import.meta.env.BASE_URL;
  const name = pageName(location.pathname, base);
  for (const file of (name && __PAGE_FILES__[name]) || []) {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.crossOrigin = '';
    link.href = base + file;
    document.head.appendChild(link);
  }
  const api = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
  const early: NonNullable<Window['__pcrmEarly']> = window.__pcrmEarly = {};
  for (const path of startPaths(location, base, wasSignedIn())) early[path] = fetch(api + path, { credentials: 'include' }).catch(() => null);
} catch {
  // the app asks by itself
}
