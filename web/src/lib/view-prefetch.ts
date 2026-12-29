import { api, API_BASE } from './api';

// Custom views open faster when their code is already on its way: pointing at,
// focusing or touching any link to a view (/view/#<slug>) fetches the
// published view, and CustomView takes that answer when it opens. An answer
// is used once and only while fresh, so a view published since is not missed.
const FRESH_MS = 10_000;
const fetched = new Map<string, { at: number; answer: Promise<unknown> }>();

const viewPath = (slug: string) => `/v1/views/${encodeURIComponent(slug)}`;

function prefetchView(slug: string): void {
  const last = fetched.get(slug);
  if (last && Date.now() - last.at < FRESH_MS) return;
  const answer = api<unknown>('GET', viewPath(slug));
  fetched.set(slug, { at: Date.now(), answer });
  // a failed one is forgotten: opening the view asks again and shows the error
  answer.catch(() => {
    if (fetched.get(slug)?.answer === answer) fetched.delete(slug);
  });
}

export function fetchView<T>(slug: string, draft: boolean): Promise<T> {
  if (draft) return api<T>('GET', `${viewPath(slug)}?draft=1`);
  const early = fetched.get(slug);
  fetched.delete(slug);
  if (early && Date.now() - early.at < FRESH_MS) return early.answer as Promise<T>;
  return api<T>('GET', viewPath(slug));
}

// The sandboxed frame views run in. It comes from the API, which adds a
// Content-Security-Policy built from Settings > Security > View script domains
// (api/src/view-outside-code.ts).
export const FRAME_URL = `${API_BASE}/v1/view-frame`;

// The frame is one large file, the same for every view. Downloaded ahead of
// time (lib/pages.tsx, when the browser is idle), the first view opened after
// an update does not wait for it. Browsers keep what a frame loads apart from
// what the page fetches, so only a frame does it. sandbox="": nothing in this
// one runs, and it is gone once the file is here.
export function preloadViewFrame(): void {
  if (document.querySelector('.custom-view-frame')) return;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', '');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.display = 'none';
  frame.addEventListener('load', () => frame.remove());
  frame.src = FRAME_URL;
  document.body.appendChild(frame);
}

export const forgetFetchedViews = () => fetched.clear();

function onPoint(e: Event): void {
  const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href*="/view/"]') : null;
  if (!a || a.origin !== window.location.origin || a.search || a.pathname !== `${import.meta.env.BASE_URL}view/`) return;
  // the view that is open already
  if (window.location.pathname === a.pathname && window.location.hash.split('?')[0] === a.hash.split('?')[0]) return;
  try {
    const slug = decodeURIComponent(a.hash.slice(1).split('?')[0]).trim().toLowerCase();
    if (slug) prefetchView(slug);
  } catch {
    // a malformed address: opening it says so
  }
}

export function installViewPrefetch(): () => void {
  const events = ['pointerover', 'focusin', 'touchstart'] as const;
  for (const type of events) document.addEventListener(type, onPoint, { passive: true });
  return () => {
    for (const type of events) document.removeEventListener(type, onPoint);
    forgetFetchedViews();
  };
}
