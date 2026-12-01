import { API_BASE } from './api';

// Strict mode (api/src/strict-mode.ts): the app's own CSP (a <meta> tag built
// into index.html, vite.config.ts) lets images come from any https site, for
// email bodies, signatures and form HTML drawn in the CRM. In Strict mode a
// second policy narrows images to the CRM itself and the domains an admin
// allowed in Settings > Security (https only; the API sends them as CSP
// sources in /v1/me). Browsers enforce every policy on a page, so this one
// only ever takes away. HTML previews drawn in srcdoc frames (HtmlEditor,
// quote and template previews, a view's <HtmlPreview>) inherit it. Scripts,
// styles, fonts, frames and connections are already limited to the CRM by the
// built-in policy. A policy cannot be loosened once set, so a domain added
// later applies after the next page load.
let applied = false;

// only https origins and https wildcard hosts, nothing that could end the
// directive
const SOURCE_RE = /^https:\/\/(\*\.)?[a-z0-9.-]+(:\d{1,5})?$/;

export function strictImagePolicy(sources: string[]): string {
  let api = '';
  try {
    api = API_BASE ? new URL(API_BASE).origin : '';
  } catch {
    // a relative API_BASE is the same origin
  }
  const extra = [...(api ? [api] : []), ...sources].filter((s) => SOURCE_RE.test(s));
  return `img-src 'self' data: blob:${[...new Set(extra)].map((s) => ` ${s}`).join('')}`;
}

export function applyStrictContentPolicy(sources: string[]): void {
  if (applied || typeof document === 'undefined') return;
  applied = true;
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = strictImagePolicy(sources);
  document.head.appendChild(meta);
}
