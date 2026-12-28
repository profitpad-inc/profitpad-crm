import { confirmDialog } from '../components/confirm';
import { forgetUnsavedChanges, hasUnsavedChanges } from './use-dirty';

// A tab that was open while the CRM was updated still runs the old version,
// and the files it has not fetched yet are gone from the server. When it asks
// for one, the page loads again and gets the new version. Never in a loop: only
// when the server really has another version, and once per version. What
// someone typed is never dropped without asking.

const RELOADED_KEY = 'pcrm.reloadedFrom';

// the version this tab runs: its own script's address, which has a hash in it
// (none under the dev server)
const running = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute('src') ?? null;

async function serverHasAnother(mine: string): Promise<boolean> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}index.html`, { cache: 'no-store' });
    if (!res.ok) return false;
    const html = await res.text();
    return /<script[^>]+src="[^"]*\/assets\//.test(html) && !html.includes(mine);
  } catch {
    return false; // no connection: nothing to reload to
  }
}

// ---- text that a reload would lose ------------------------------------------------

const typed = new Set<Element>();
if (typeof document !== 'undefined') {
  document.addEventListener('input', (e) => {
    if (e.target instanceof Element) typed.add(e.target);
  }, { capture: true, passive: true });
}
function wouldLoseWork(): boolean {
  for (const el of typed) if (!el.isConnected) typed.delete(el);
  return hasUnsavedChanges()
    || [...typed].some((el) => ((el as HTMLInputElement).value ?? el.textContent ?? '').trim() !== '')
    // an open dialog or side panel, a call, or a custom view (what is typed in its frame cannot be seen here)
    || !!document.querySelector('.overlay:not(.part-loading), .create-panel, .call-dock, .custom-view-frame');
}

// ---- recovering --------------------------------------------------------------------

let working: Promise<boolean> | null = null;

// true when the page is about to load again
export function recoverFromUpdate(): Promise<boolean> {
  working ??= recover().finally(() => { working = null; });
  return working;
}

async function recover(): Promise<boolean> {
  const mine = running();
  if (!mine || !(await serverHasAnother(mine))) return false;
  if (wouldLoseWork()) {
    const go = await confirmDialog(
      'The CRM was updated while this page was open, and this part needs the new version. Reloading drops anything on this page you have not saved.',
      { title: 'Reload the CRM?', confirmLabel: 'Reload', cancelLabel: 'Not now' }
    );
    if (!go) return false;
    forgetUnsavedChanges();
  } else {
    try {
      // this version was already left once and came back: do not try for ever
      if (sessionStorage.getItem(RELOADED_KEY) === mine) return false;
      sessionStorage.setItem(RELOADED_KEY, mine);
    } catch {
      return false; // blocked storage: without the note it could loop
    }
  }
  window.location.reload();
  return true;
}

// Files fetched ahead of time that failed: no reason to reload until they are needed
const quiet = new WeakSet<object>();
export function wasOnlyPreload(err: unknown): void {
  if (err && typeof err === 'object') quiet.add(err);
}

// Every other file fetched on demand (Excel import, emoji, PDF pages, ...)
export function installUpdateRecovery(): void {
  window.addEventListener('vite:preloadError', (e) => {
    const err = (e as Event & { payload?: unknown }).payload;
    // after the one that asked has heard of it
    window.setTimeout(() => {
      if (!(err && typeof err === 'object' && quiet.has(err))) void recoverFromUpdate();
    }, 0);
  });
}
