// Recently viewed records, kept per browser (localStorage), newest first.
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

const STORE_KEY = 'pcrm.recent';
const MAX_VISITS = 15;
const RECORD_PATH = /^\/objects\/([^/]+)\/([^/]+)\/?$/;
const listeners = new Set<() => void>();

export function recentVisits(): RecentVisit[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]');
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
  if (!m || !label) return;
  const visit: RecentVisit = { path: path.replace(/\/$/, ''), object: m[1], id: m[2], label, at: Date.now() };
  const list = [visit, ...recentVisits().filter((v) => v.path !== visit.path)].slice(0, MAX_VISITS);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list));
  } catch {
    // not kept this time; nothing else depends on it
  }
  listeners.forEach((fn) => fn());
}

// Drops one record (it was moved to the recycle bin, or no longer opens)
export function forgetVisit(path: string): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(recentVisits().filter((v) => v.path !== path)));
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
