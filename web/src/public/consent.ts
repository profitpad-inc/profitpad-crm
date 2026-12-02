import { forgetVisitor, setCookieWide } from './visitor';

// Consent before page view tracking (api/src/page-views.ts "consent",
// docs/gdpr.md). The CRM sets no visitor id cookie and sends no page view
// until the visitor accepts, unless the CRM is set not to ask.
//
// The visitor's choice is kept in a first-party cookie, pcrm_consent (yes or
// no, 13 months), with a localStorage copy. Remembering a refusal is allowed
// without consent: it is what keeps the banner from coming back.

export type ConsentMode = 'banner' | 'site' | 'none';
export interface TrackingConfig {
  consent: ConsentMode;
  message: string | null;
  privacy_url: string | null;
}

const NAME = 'pcrm_consent';
const DAYS = 395;
const DEFAULT_MESSAGE = 'We use a cookie to see which pages visitors read, so we can improve this site. It is only set if you accept.';

export function storedChoice(): 'yes' | 'no' | null {
  const m = document.cookie.match(/(?:^|;\s*)pcrm_consent=(yes|no)(?:;|$)/);
  if (m) return m[1] as 'yes' | 'no';
  try {
    const v = localStorage.getItem(NAME);
    return v === 'yes' || v === 'no' ? v : null;
  } catch {
    return null;
  }
}

// Saves the choice. A refusal also removes any visitor id already stored.
export function saveChoice(yes: boolean): void {
  const v = yes ? 'yes' : 'no';
  try {
    setCookieWide(NAME, v, DAYS);
  } catch {
    // cookies blocked: the localStorage copy alone
  }
  try {
    localStorage.setItem(NAME, v);
  } catch {
    // storage blocked
  }
  if (!yes) forgetVisitor();
}

// May the CRM track this browser now?
export function allowed(mode: ConsentMode): boolean {
  return mode === 'none' || storedChoice() === 'yes';
}

export async function loadConfig(apiBase: string): Promise<TrackingConfig> {
  try {
    const res = await fetch(`${apiBase}/v1/public/track/config`, { credentials: 'omit' });
    if (res.ok) {
      const c = (await res.json()) as Partial<TrackingConfig>;
      const consent = c.consent === 'site' || c.consent === 'none' ? c.consent : 'banner';
      return { consent, message: c.message ?? null, privacy_url: c.privacy_url ?? null };
    }
  } catch {
    // offline or blocked: ask, the safe default
  }
  return { consent: 'banner', message: null, privacy_url: null };
}

let open: HTMLElement | null = null;

// The CRM's banner (Accept and Decline look the same, so neither is pushed),
// at the bottom of the page in its own shadow root so the
// website's styles do not reach it. onChoice runs once, with the answer.
export function showBanner(cfg: TrackingConfig, onChoice: (yes: boolean) => void): void {
  if (open) return;
  const host = document.createElement('div');
  host.setAttribute('data-pcrm-consent', '');
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .box { position: fixed; left: 16px; right: 16px; bottom: 16px; z-index: 2147483647; max-width: 640px; margin: 0 auto;
      box-sizing: border-box; padding: 14px 16px; border-radius: 12px; background: #fff; color: #1f2937;
      box-shadow: 0 8px 30px rgba(15, 23, 42, .18); border: 1px solid #e5e7eb;
      font: 14px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif; display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; }
    p { margin: 0; flex: 1 1 280px; }
    a { color: inherit; }
    .actions { display: flex; gap: 8px; flex: 0 0 auto; }
    button { font: inherit; font-weight: 600; padding: 8px 14px; border-radius: 8px; cursor: pointer; border: 1px solid #d1d5db; background: #1f2937; color: #fff; }
    button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    @media (prefers-color-scheme: dark) {
      .box { background: #111827; color: #f3f4f6; border-color: #374151; }
      button { background: #f3f4f6; color: #111827; border-color: #f3f4f6; }
    }
  `;
  const box = document.createElement('div');
  box.className = 'box';
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', 'Cookie consent');
  const p = document.createElement('p');
  p.textContent = `${cfg.message ?? DEFAULT_MESSAGE} `;
  if (cfg.privacy_url && /^https?:\/\//i.test(cfg.privacy_url)) {
    const a = document.createElement('a');
    a.href = cfg.privacy_url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'Privacy policy';
    p.append(a);
  }
  const actions = document.createElement('div');
  actions.className = 'actions';
  const decline = document.createElement('button');
  decline.type = 'button';
  decline.textContent = 'Decline';
  const accept = document.createElement('button');
  accept.type = 'button';
  accept.textContent = 'Accept';
  actions.append(decline, accept);
  box.append(p, actions);
  root.append(style, box);
  const done = (yes: boolean) => {
    saveChoice(yes);
    host.remove();
    open = null;
    onChoice(yes);
  };
  decline.addEventListener('click', () => done(false));
  accept.addEventListener('click', () => done(true));
  open = host;
  (document.body ?? document.documentElement).append(host);
}

export function hideBanner(): void {
  open?.remove();
  open = null;
}
