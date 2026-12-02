import { visitorId, forgetVisitor } from './visitor';
import { allowed, hideBanner, loadConfig, saveChoice, showBanner, storedChoice, type TrackingConfig } from './consent';

// Page view tracking for customer websites, built as one small classic script
// (vite.track.config.ts) served at /p/track.js:
//
//   <script src="https://crm.profitpad.com/p/track.js" async></script>
//
// Put it on every page, like HubSpot's tracking code. The website must be in
// Settings > Embed domains, or the API ignores its views. Each view is stored
// under the browser's visitor id (visitor.ts) and shows on the contact's card
// once that browser sends a CRM form (api/src/page-views.ts).
//
// Consent (consent.ts, Settings > Embed domains > Tracking consent): nothing
// is stored or sent until the visitor accepts, unless the CRM is set not to
// ask. With "the CRM's banner" this script shows it; with "the website's own
// consent tool" the website calls window.pcrmConsent(true) once the visitor
// agrees (or sets window.pcrmConsentGranted = true before this script loads).
// window.pcrmConsent(false) takes consent back and removes the cookie;
// window.pcrmShowConsent() opens the banner again (for a "Cookie settings"
// link). window.pcrmTrackingDisabled = true still turns everything off.
//
// Single page apps: a change of address through history.pushState or the
// back button counts as a new view.

declare global {
  interface Window {
    pcrmTrackingDisabled?: boolean;
    pcrmConsentGranted?: boolean;
    pcrmConsent?: (granted: boolean) => void;
    pcrmShowConsent?: () => void;
    __pcrmTrack?: boolean;
  }
}

const script = document.currentScript as HTMLScriptElement | null;
const API_BASE = (import.meta.env.VITE_API_URL || (script?.src ? new URL(script.src).origin : '')).replace(/\/$/, '');

let last = '';
let lastReferrer = document.referrer;
let config: TrackingConfig | null = null;
let started = false;

function send(): void {
  if (window.pcrmTrackingDisabled || !config || !allowed(config.consent)) return;
  // the address without its #part: a jump to an anchor is not a new page
  const url = location.href.split('#')[0];
  if (url === last) return;
  const referrer = last || lastReferrer;
  last = url;
  const id = visitorId();
  if (!id) return;
  // the whole address: the API reads tags after # too (/#/page?utm_source=x), then drops the #part
  const body = JSON.stringify({ visitor_id: id, url: location.href, title: document.title, referrer });
  try {
    // text/plain: no CORS preflight; keepalive: still sent when leaving the page
    void fetch(`${API_BASE}/v1/public/track`, {
      method: 'POST', body, keepalive: true, credentials: 'omit', mode: 'cors',
      headers: { 'content-type': 'text/plain' }
    }).catch(() => undefined);
  } catch {
    // old browsers without keepalive: nothing to do
  }
  lastReferrer = '';
}

// a single page app changes the address, then its title: wait a moment
function later(): void {
  setTimeout(send, 300);
}

// starts counting views (once); the first is this page
function start(): void {
  if (started) return;
  started = true;
  for (const name of ['pushState', 'replaceState'] as const) {
    const orig = history[name];
    history[name] = function (this: History, ...args: Parameters<History['pushState']>) {
      const r = orig.apply(this, args);
      later();
      return r;
    };
  }
  window.addEventListener('popstate', later);
  // prerendered pages count once they are actually shown
  if ((document as Document & { prerendering?: boolean }).prerendering) {
    document.addEventListener('prerenderingchange', send, { once: true });
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', send, { once: true });
  } else {
    send();
  }
}

function ask(): void {
  if (!config) return;
  const show = () => showBanner(config!, (yes) => { if (yes) start(); });
  if (document.body) show();
  else document.addEventListener('DOMContentLoaded', show, { once: true });
}

async function init(): Promise<void> {
  config = await loadConfig(API_BASE);
  if (window.pcrmTrackingDisabled) return;
  // the website said yes while the settings were loading: count this page now
  if (started) return send();
  if (config.consent === 'none') return start();
  const choice = storedChoice();
  if (choice === 'yes') return start();
  // no consent yet: no id may stay behind (one from before asking was turned on)
  forgetVisitor();
  if (choice === 'no') return;
  if (window.pcrmConsentGranted === true) {
    saveChoice(true);
    return start();
  }
  if (config.consent === 'banner') ask();
}

if (!window.__pcrmTrack) {
  window.__pcrmTrack = true;
  window.pcrmConsent = (granted: boolean) => {
    hideBanner();
    saveChoice(granted === true);
    if (granted === true) start();
  };
  window.pcrmShowConsent = () => {
    if (config) ask();
  };
  void init();
}

export {};
