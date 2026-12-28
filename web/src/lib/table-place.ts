// Where someone was in a table when they left it, so going back shows the same
// rows at the same place at once, while the table is read again behind. In
// memory only, for the signed-in user only. No imports here: the API's tests
// check this file too.

interface Row { id: string; properties: Record<string, unknown> }
export interface KeptTable {
  // whose it is, the object and the address it was left at (its view, search and filters)
  actor: string;
  object: string;
  search: string;
  // the exact request its rows answered
  request: string;
  rows: Row[];
  total: number | null;
  scroll: { phone: boolean; top: number; left: number };
}

const MAX_KEPT = 5;
const KEEP_MS = 30 * 60_000;
let owner: string | null = null;
// the one left last is at the end
let kept: { at: number; table: KeptTable }[] = [];

const isSame = (t: KeptTable, actor: string, object: string, search: string) => t.actor === actor && t.object === object && t.search === search;

// Signing out, or another user: nothing of the last one stays
export function clearTablePlaces(): void {
  owner = null;
  kept = [];
}
export function tablePlacesFor(actor: string): void {
  if (owner !== actor) clearTablePlaces();
  owner = actor;
}

export function keepTablePlace(table: KeptTable, now = Date.now()): void {
  if (table.actor !== owner) return;
  kept = [...kept.filter((k) => !isSame(k.table, table.actor, table.object, table.search)), { at: now, table }].slice(-MAX_KEPT);
}

// How a page was reached: the browser's Back or Forward, or a link back to a
// page already on the trail (lib/trail.tsx). Anything else, like the menu, starts at the top.
export const isGoingBack = (type: string, state: unknown): boolean =>
  type === 'POP' || (state as { trail?: unknown } | null)?.trail === 'back';

export function tablePlace<T extends KeptTable = KeptTable>(actor: string, object: string, search: string, now = Date.now()): T | null {
  if (actor !== owner) return null;
  const found = kept.find((k) => isSame(k.table, actor, object, search));
  return found && now - found.at < KEEP_MS ? found.table as T : null;
}

// A record saved or archived in the meantime shows as it is now, before the
// table is read again (which also puts it in its new place, or takes it out)
const RECORD = /^\/v1\/objects\/([^/?]+)\/([^/?]+)$/;
export function noteRecordWrite(method: string, path: string, answer: unknown): void {
  const m = kept.length && (method === 'PATCH' || method === 'DELETE') ? RECORD.exec(path) : null;
  if (!m) return;
  const [, object, id] = m;
  const saved = (answer as { properties?: Record<string, unknown> } | undefined)?.properties;
  kept = kept.map((k) => {
    if (k.table.object !== object || !k.table.rows.some((r) => r.id === id)) return k;
    if (method === 'DELETE') {
      return { ...k, table: { ...k.table, rows: k.table.rows.filter((r) => r.id !== id), total: k.table.total === null ? null : k.table.total - 1 } };
    }
    if (!saved) return k;
    // only what the row already holds: the columns shown
    const rows = k.table.rows.map((r) => (r.id !== id ? r
      : { ...r, properties: Object.fromEntries(Object.entries(r.properties).map(([p, v]) => [p, p in saved ? saved[p] : v])) }));
    return { ...k, table: { ...k.table, rows } };
  });
}

// Reading again as many rows as were loaded, at most 200 a request: the sizes
// to ask for. Whole pages, so that "Load more" goes on from the right row.
export function rereadSizes(loaded: number, page: number, most = 200): number[] {
  const sizes: number[] = [];
  for (let left = Math.max(1, Math.ceil(loaded / page)) * page; left > 0; left -= most) sizes.push(Math.min(left, most));
  return sizes;
}

// The rows read again so far, then the old ones not reached yet
export function mergeReread<R extends { id: string }>(fresh: R[], old: R[], done: boolean): R[] {
  if (done) return fresh;
  const seen = new Set(fresh.map((r) => r.id));
  return [...fresh, ...old.slice(fresh.length).filter((r) => !seen.has(r.id))];
}
