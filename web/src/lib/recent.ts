// Recently viewed records, kept per browser and account (localStorage), newest
// first. Signing out clears them, and nobody sees another account's: the names
// may be of records they cannot open.
// The trail (lib/trail.tsx) adds a record here once its page has named itself,
// so the entry carries the name people saw. Home and the search palette read it.
// This is a per-viewer convenience only: storage may be blocked or cleared, and
// every read and write copes with that.

export interface RecentVisit {
  // the record page's address, /objects/<object>/<id>
  path: string;
  object: string;
  id: string;
  label: string;
  // when it was last opened (ms since 1970)
  at: number;
}

// followed by the account; the bare key is from before lists were per account
const STORE_PREFIX = 'pcrm.recent';
// the trail (lib/trail.tsx) holds record names too, and whose it is
const TRAIL_KEY = 'pcrm.trail';
const TRAIL_OWNER_KEY = 'pcrm.trail_owner';
const MAX_VISITS = 15;
const RECORD_PATH = /^\/objects\/([^/]+)\/([^/]+)\/?$/;
const listeners = new Set<() => void>();
let storeKey: string | null = null;

// Called with the signed-in account before any page is drawn
export function openHistory(account: string): void {
  storeKey = `${STORE_PREFIX}.${account}`;
  try {
    localStorage.removeItem(STORE_PREFIX);
    if (sessionStorage.getItem(TRAIL_OWNER_KEY) !== account) {
      sessionStorage.removeItem(TRAIL_KEY);
      sessionStorage.setItem(TRAIL_OWNER_KEY, account);
    }
  } catch {
    // storage is blocked, so nothing was kept
  }
}

// Called on sign out: forgets every account's records on this browser
export function clearHistory(): void {
  storeKey = null;
  try {
    for (const k of Object.keys(localStorage)) if (k === STORE_PREFIX || k.startsWith(`${STORE_PREFIX}.`)) localStorage.removeItem(k);
    sessionStorage.removeItem(TRAIL_KEY);
    sessionStorage.removeItem(TRAIL_OWNER_KEY);
  } catch {
    // storage is blocked, so nothing was kept
  }
}

export function recentVisits(): RecentVisit[] {
  if (!storeKey) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is RecentVisit =>
      !!v && typeof v.path === 'string' && RECORD_PATH.test(v.path) && typeof v.label === 'string' && typeof v.at === 'number'
    );
  } catch {
    return [];
  }
}

// Puts a record at the top of the list (moving it up when it is already there)
export function recordVisit(path: string, label: string): void {
  const m = RECORD_PATH.exec(path);
  if (!m || !label || !storeKey) return;
  const visit: RecentVisit = { path: path.replace(/\/$/, ''), object: m[1], id: m[2], label, at: Date.now() };
  const list = [visit, ...recentVisits().filter((v) => v.path !== visit.path)].slice(0, MAX_VISITS);
  try {
    localStorage.setItem(storeKey, JSON.stringify(list));
  } catch {
    // not kept this time; nothing else depends on it
  }
  listeners.forEach((fn) => fn());
}

// Drops one record (it was archived, or no longer opens)
export function forgetVisit(path: string): void {
  if (!storeKey) return;
  try {
    localStorage.setItem(storeKey, JSON.stringify(recentVisits().filter((v) => v.path !== path)));
  } catch {
    // nothing to do
  }
  listeners.forEach((fn) => fn());
}

// Called whenever the list changes in this tab; returns the unsubscribe
export function onRecentChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
