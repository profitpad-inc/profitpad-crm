import { queryParamsFromLocation } from './public-api';
import { existingVisitorId, forgetVisitor, visitorId } from './visitor';
import { allowed, loadConfig, showBanner, storedChoice, type TrackingConfig } from './consent';

// Landing page shell: /p/page/<slug> (admins: /p/page/<slug>?draft=1 for the
// draft; anyone with a preview link: /p/page/<slug>?preview=<token>). Landing pages are plain HTML written through the API or MCP and do
// not use the CRM's look, so this page loads none of the public CSS or fonts:
// it shows the page's HTML in a frame filling the window. The API puts that
// frame in the shell for a published page; for drafts and previews this script
// asks where the HTML is and makes the frame. The HTML runs in a sandbox the API sets (api/src/landing-pages.ts),
// so the page's own scripts and embeds never run as this site.

const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
const root = document.getElementById('root')!;
// /p/page/<slug>: the API serves this shell there with the page's head
const slug = (window.location.pathname.match(/^\/p\/page\/([a-z0-9][a-z0-9-]{1,58}[a-z0-9])\/?$/) ?? [])[1] ?? '';
const draft = new URLSearchParams(window.location.search).get('draft') === '1';
// a shareable preview link: ?preview=<token>, the draft for anyone holding it
const previewToken = new URLSearchParams(window.location.search).get('preview') ?? '';

interface PageInfo {
  slug: string;
  title: string;
  html_url: string;
  draft?: boolean;
  // with a draft: lets draft forms embedded in it be seen (not sent); see answer()
  form_preview?: string;
}

// The frame gets every sandbox flag the API may give; the API's own CSP
// sandbox takes away allow-same-origin when the HTML comes from the CRM's host.
const SANDBOX = [
  'allow-scripts', 'allow-forms', 'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-modals', 'allow-downloads',
  'allow-presentation', 'allow-pointer-lock', 'allow-orientation-lock', 'allow-top-navigation-by-user-activation', 'allow-same-origin'
].join(' ');
// what embeds inside the page may ask for (fullscreen video, autoplay, a
// booking widget's clipboard button...)
const ALLOW = 'autoplay; fullscreen; picture-in-picture; clipboard-write; encrypted-media; web-share; camera; microphone; geolocation; payment';

const css = `
html, body { margin: 0; height: 100%; }
body { font: 16px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif; color: #1f2937; background: #fff; }
.lp-frame { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; display: block; }
.lp-message { min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; text-align: center; background: #f8fafc; }
.lp-message h1 { font-size: 22px; margin: 0 0 6px; }
.lp-message p { margin: 0; color: #6b7280; }
.lp-badge { position: fixed; top: 10px; right: 10px; z-index: 2; pointer-events: none; padding: 4px 10px; border-radius: 999px;
  font-size: 12px; font-weight: 600; letter-spacing: .02em; color: #fff; background: rgba(17, 24, 39, .78); }
`;

function addStyle(): void {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
}

function message(title: string, text: string): void {
  document.title = title;
  const box = document.createElement('main');
  box.className = 'lp-message';
  const inner = document.createElement('div');
  const h = document.createElement('h1');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = text;
  inner.append(h, p);
  box.append(inner);
  root.replaceChildren(box);
}

// The frame the API already put in the shell (shellWithHead in
// api/src/landing-pages.ts), or null when this script has to make it: drafts,
// previews, params after a # (the API never sees those), and Back to a page
// whose address changed while it was open, where the browser would put the
// frame back at its first address.
function readyFrame(place: Place | null): HTMLIFrameElement | null {
  if (!slug || draft || previewToken || window.location.hash.includes('?')) return null;
  if (place && (window.history.state as { pcrmParam?: boolean } | null)?.pcrmParam) return null;
  return root.querySelector<HTMLIFrameElement>('iframe.lp-frame');
}

async function load(): Promise<void> {
  const place = returningPlace();
  const ready = readyFrame(place);
  if (ready) {
    document.title = ready.title;
    listen(ready, slug, place);
    // the page may have started before this script: it says again what was missed
    ready.contentWindow?.postMessage({ pcrmShell: 'hello' }, '*');
    void consentThenTrack(slug);
    // counts the visit, and says when the page was taken down since the shell was kept
    const res = await fetch(`${API_BASE}/v1/public/pages/${encodeURIComponent(slug)}`, { credentials: 'omit', headers: { accept: 'application/json' } }).catch(() => null);
    if (res?.status === 404) message('Page not found', 'This page does not exist or is no longer available.');
    return;
  }
  if (!slug) return message('Page not found', 'This link is missing its page address.');
  const path = draft
    ? `/v1/landing-pages/${encodeURIComponent(slug)}/preview`
    : previewToken
      ? `/v1/public/pages/${encodeURIComponent(slug)}/preview?token=${encodeURIComponent(previewToken)}`
      : `/v1/public/pages/${encodeURIComponent(slug)}`;
  let res: Response;
  try {
    // the draft is for signed-in admins (the CRM's session cookie); the
    // published page needs nothing
    res = await fetch(`${API_BASE}${path}`, { credentials: draft ? 'include' : 'omit', headers: { accept: 'application/json' } });
  } catch {
    return message('Could not load this page', 'Check your connection and try again.');
  }
  if (draft && (res.status === 401 || res.status === 403)) {
    return message('Sign in to preview', 'Drafts can only be seen by CRM admins. Sign in to the CRM, then open this link again.');
  }
  if (res.status === 404 && previewToken) return message('Preview not available', 'This preview link has expired or was turned off. Ask for a new one.');
  if (res.status === 404) return message('Page not found', 'This page does not exist or is no longer available.');
  if (!res.ok) return message('Could not load this page', `The server answered ${res.status}. Try again in a moment.`);
  const page = (await res.json()) as PageInfo;
  document.title = page.title;
  if (page.draft && typeof page.form_preview === 'string') formPreview = { page: page.slug, token: page.form_preview };

  const frame = document.createElement('iframe');
  frame.className = 'lp-frame';
  frame.title = page.title;
  frame.setAttribute('sandbox', SANDBOX);
  frame.setAttribute('allow', ALLOW);
  frame.setAttribute('allowfullscreen', '');
  frame.src = withVisitorParams(page.html_url);
  const parts: HTMLElement[] = [frame];
  // inside a frame (the CRM's own preview, which labels itself) the draft badge
  // would only repeat that label
  let framed = false;
  try {
    framed = window.top !== window;
  } catch {
    framed = true;
  }
  if ((draft && !framed) || (!draft && previewToken)) {
    const badge = document.createElement('div');
    badge.className = 'lp-badge';
    badge.textContent = draft ? 'Draft preview' : 'Preview';
    parts.push(badge);
  }
  root.replaceChildren(...parts);
  listen(frame, page.slug, place);
  if (!draft && !previewToken) void consentThenTrack(page.slug);
}

// What the page in the frame says to this window.
function listen(frame: HTMLIFrameElement, pageSlug: string, place: Place | null): void {
  let giveBack = place;
  // requests already answered: the page says them once more after a hello
  const taken = new Set<unknown>();
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow) return;
    const d = e.data as BridgeRequest & { pcrmPage?: string; title?: unknown; color?: unknown; y?: unknown; state?: unknown; name?: unknown; value?: unknown } | null;
    // the page reports its <title> (it may change it while running)
    if (d?.pcrmPage === 'title' && typeof d.title === 'string' && d.title.trim()) document.title = d.title.trim().slice(0, 200);
    // and its background colour, so the window around the frame (the strips
    // behind a phone's status bar and Safari's toolbar) matches it, not white
    if (d?.pcrmPage === 'bg' && typeof d.color === 'string') setBackground(d.color);
    // where the visitor is on the page, given back when they return to it
    if (d?.pcrmPage === 'ready' && giveBack) {
      frame.contentWindow?.postMessage({ pcrmShell: 'restore', ...giveBack }, '*');
      giveBack = null;
    }
    if (d?.pcrmPage === 'scroll' && typeof d.y === 'number' && Number.isFinite(d.y)) savePlace({ y: Math.max(0, d.y) });
    if (d?.pcrmPage === 'state' && typeof d.state === 'string') savePlace({ state: d.state.slice(0, 500) });
    // something the page wants its address to remember (an open section)
    if (d?.pcrmPage === 'param') setParam(d.name, d.value);
    if (d?.pcrmBridge === 'fetch' && !(d.again === true && taken.has(d.id))) {
      taken.add(d.id);
      void answer(d, e.source as Window);
    }
    // a "Cookie settings" link in the page: parent.postMessage({ pcrmConsent: 'show' }, '*')
    if ((d as { pcrmConsent?: unknown } | null)?.pcrmConsent === 'show' && !draft && !previewToken) void showConsent(pageSlug);
  });
}

// ---- the visitor's place on the page -------------------------------------------

// The sandboxed page has no storage, so this window keeps how far down it was
// scrolled, plus any short text the page reports about itself (which slide is
// showing), for this tab only. Given back after Back, Forward or a reload; a
// page opened from a link starts at its top, as on any website.
interface Place { y: number; state: string }
// read each time: the page can change its address's params (setParam)
const placeKey = () => `pcrm_place:${window.location.pathname}${window.location.search}`;
let current: Place = { y: 0, state: '' };

function returningPlace(): Place | null {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (nav?.type !== 'back_forward' && nav?.type !== 'reload') return null;
    const saved = JSON.parse(sessionStorage.getItem(placeKey()) ?? 'null') as Partial<Place> | null;
    if (!saved) return null;
    current = { y: Number(saved.y) || 0, state: typeof saved.state === 'string' ? saved.state : '' };
    return { ...current };
  } catch {
    return null;
  }
}

function savePlace(change: Partial<Place>): void {
  current = { ...current, ...change };
  try {
    sessionStorage.setItem(placeKey(), JSON.stringify(current));
  } catch {
    // storage is off: the page opens at its top
  }
}

// The sandboxed page cannot change this window's address, so it asks: one short
// param set, or taken off with an empty value, without a reload or a new history
// entry. The page gets it back in its own address (withVisitorParams). The
// CRM's own params and the visitor's tracking ones stay as they are.
function setParam(name: unknown, value: unknown): void {
  if (typeof name !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(name)) return;
  if (/^(draft|preview|utm_.*|gclid|fbclid|msclkid)$/.test(name)) return;
  const text = typeof value === 'string' ? value.slice(0, 100) : '';
  const url = new URL(window.location.href);
  if ((url.searchParams.get(name) ?? '') === text) return;
  if (text) url.searchParams.set(name, text);
  else url.searchParams.delete(name);
  window.history.replaceState({ ...(window.history.state as object | null), pcrmParam: true }, '', url);
  // kept under the new address too, so a reload still returns to the same place
  savePlace({});
}

// The page's background colour (its theme-color, else its body's) on this
// window and as this window's theme-color, which Safari tints its bars with.
function setBackground(color: string): void {
  const c = color.trim().slice(0, 100);
  if (!c || !CSS.supports('color', c)) return;
  document.documentElement.style.background = c;
  document.body.style.background = c;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);
  }
  meta.content = c;
}

// The visitor's address params (?utm_source=..., form prefills), without the
// CRM's own draft and preview params.
function visitorParams(): URLSearchParams {
  const params = queryParamsFromLocation();
  params.delete('draft');
  params.delete('preview');
  return params;
}
function visitorQuery(): string {
  const q = visitorParams().toString();
  return q ? `?${q}` : '';
}

// They go to the page too, so scripts and the CRM's forms in it can read them,
// and its links carry them on (api/src/landing-pages.ts, helperScript).
function withVisitorParams(htmlUrl: string): string {
  const url = new URL(htmlUrl, window.location.href);
  visitorParams().forEach((value, key) => url.searchParams.append(key, value));
  return url.href;
}

// ---- page views ---------------------------------------------------------------

// Consent first (consent.ts): with the CRM set to ask (the banner, or the
// website's own tool, which cannot reach the CRM's own pages), the banner shows
// until the visitor answers, and nothing is stored or sent before a yes.
let trackingConfig: TrackingConfig | null = null;
async function consentThenTrack(pageSlug: string): Promise<void> {
  trackingConfig = await loadConfig(API_BASE);
  if (allowed(trackingConfig.consent)) return trackView(pageSlug);
  forgetVisitor();
  if (storedChoice() === 'no') return;
  showBanner(trackingConfig, (yes) => { if (yes) trackView(pageSlug); });
}

async function showConsent(pageSlug: string): Promise<void> {
  const cfg = trackingConfig ?? (await loadConfig(API_BASE));
  if (cfg.consent === 'none') return;
  showBanner(cfg, (yes) => { if (yes) trackView(pageSlug); });
}

// The published page counts as a view of this visitor (api/src/page-views.ts).
// The id lives on the CRM's own address, like the hosted form page's, so a
// form sent here or on /p/form/ ties these views to the contact. The address
// is stored as /p/page/<slug>?utm_...
function trackView(pageSlug: string): void {
  const id = visitorId();
  if (!id) return;
  try {
    void fetch(`${API_BASE}/v1/public/track`, {
      method: 'POST', keepalive: true, credentials: 'omit',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ visitor_id: id, url: `${window.location.origin}/p/page/${pageSlug}${visitorQuery()}`, title: document.title, referrer: document.referrer, landing_page: pageSlug })
    }).catch(() => undefined);
  } catch {
    // nothing to do
  }
}

// ---- the bridge -------------------------------------------------------------

// The page runs without an origin of its own (a sandbox), so the CRM's forms
// and booking pages drawn in it (embed.js) cannot call the API themselves:
// their requests come here as messages and this page makes them on the
// CRM's origin, which the API accepts like the hosted form page. Only the
// public form, booking and phone routes, which anyone may call anyway.
interface BridgeRequest {
  pcrmBridge?: string;
  id?: unknown;
  // said a second time, after this page's hello
  again?: unknown;
  path?: unknown;
  method?: unknown;
  type?: unknown;
  body?: unknown;
}

const BRIDGED = /^\/v1\/public\/(forms|booking|phone)\/[^?#]*(\?[^#]*)?$/;
const MAX_BODY = 1_000_000;
// Showing a draft (?draft=1 or a preview link): the API's signed value for
// this page. It goes with the request that reads a form, and only that one,
// so a draft form embedded in the draft is drawn (the API checks the value
// and that the draft embeds the form; it still refuses submissions). The
// page in the frame never sees it.
let formPreview: { page: string; token: string } | null = null;
const FORM_READ = /^\/v1\/public\/forms\/[^/?#]+$/;

async function answer(d: BridgeRequest, target: Window): Promise<void> {
  const reply = (r: { status?: number; type?: string; body?: string; error?: string }) =>
    target.postMessage({ pcrmBridge: 'response', id: d.id, ...r }, '*');
  const path = typeof d.path === 'string' ? d.path : '';
  const method = d.method === 'POST' ? 'POST' : d.method === 'GET' ? 'GET' : null;
  let body = typeof d.body === 'string' ? d.body : null;
  if (typeof d.id !== 'number' || !BRIDGED.test(path) || path.includes('..') || !method || (body && body.length > MAX_BODY) || (method === 'GET' && body)) {
    return reply({ error: 'not allowed' });
  }
  // submissions record the page the visitor was on: this address (with its
  // ?utm_... params), not the sandboxed frame's
  if (body && method === 'POST') {
    try {
      const json = JSON.parse(body) as Record<string, unknown>;
      if (json && typeof json === 'object' && 'page_url' in json) {
        const here = new URL(window.location.href);
        here.searchParams.delete('draft');
        here.searchParams.delete('preview');
        json.page_url = here.href;
        // the frame has no storage of its own: this page's visitor id, when
        // the visitor accepted tracking
        const id = existingVisitorId();
        if (id) json.visitor_id = id;
        else delete json.visitor_id;
        body = JSON.stringify(json);
      }
    } catch {
      // not JSON: sent as it is
    }
  }
  let url = `${API_BASE}${path}`;
  if (formPreview && method === 'GET' && FORM_READ.test(path)) {
    url += `?preview_page=${encodeURIComponent(formPreview.page)}&preview_token=${encodeURIComponent(formPreview.token)}`;
  }
  try {
    const res = await fetch(url, {
      method,
      credentials: 'omit',
      headers: body ? { 'content-type': typeof d.type === 'string' ? d.type : 'application/json' } : undefined,
      body
    });
    reply({ status: res.status, type: res.headers.get('content-type') ?? 'application/json', body: await res.text() });
  } catch {
    reply({ error: 'network' });
  }
}

addStyle();
window.addEventListener('hashchange', () => window.location.reload());
void load();
