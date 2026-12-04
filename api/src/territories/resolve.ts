// Which territory, track and route a record gets. Pure: the caller loads the
// map (api/src/territories/service.ts) and saves what these return. Rules
// (migration 0194):
//   1. the zip is cleaned first: trimmed, upper case, and a US zip cut to its
//      first five digits (94110-1234 and "94110 1234" are 94110);
//   2. the track is the one the caller names (a form with a fixed track),
//      else the one the record's track property picks, else the map's first;
//   3. the route is the territory's for that track, else the map's fallback
//      for that track. A route with no owner and no booking page counts as
//      missing.

export interface Track {
  key: string;
  label: string;
}

export interface TrackRule {
  value: string;
  track: string;
}

export interface Route {
  id: number;
  // null: the map's fallback
  territoryId: number | null;
  track: string;
  userId: string | null;
  rotationId: number | null;
  bookingPageId: string | null;
  // a rotation route: each member's own booking page, by user id
  memberPages?: Record<string, string>;
}

export type Reroute = 'never' | 'if_unowned' | 'always';

const US_ZIP = /^(\d{5})(?:[-\s]?\d{4})?$/;
export const ZIP_RE = /^[0-9A-Z][0-9A-Z -]{1,11}$/;

// The zip as it is looked up, or null when it is not a postal code at all.
export function normalizeZip(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const s = String(raw).trim().toUpperCase().replace(/\s+/g, ' ');
  if (!s) return null;
  const us = US_ZIP.exec(s);
  if (us) return us[1];
  return ZIP_RE.test(s) ? s : null;
}

// A county's name as it is matched: Google says "Alameda County", a table may
// say "Alameda". Lower case, without the word for the kind of county. null:
// not a name.
const COUNTY_WORDS = /\s+(county|parish|borough|census area|municipality|city and borough|municipio)$/i;
export function countyKey(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const s = name.trim().replace(/\s+/g, ' ').replace(COUNTY_WORDS, '').toLowerCase();
  return s && s.length <= 120 ? s : null;
}

// A state as it is matched: its code, upper case ("CA"). null: not a code.
export function stateKey(state: unknown): string | null {
  if (typeof state !== 'string') return null;
  const s = state.trim().toUpperCase();
  return /^[A-Z]{2,3}$/.test(s) ? s : null;
}

// A property's value as plain text: dropdowns are stored as lists.
export function plainValue(v: unknown): string | null {
  const one = Array.isArray(v) ? v[0] : v;
  if (one === null || one === undefined || one === '') return null;
  return String(one);
}

export function resolveTrack(tracks: Track[], rules: TrackRule[], override: string | null | undefined, propertyValue: unknown): string {
  const has = (k: string) => tracks.some((t) => t.key === k);
  if (override && has(override)) return override;
  const value = plainValue(propertyValue);
  if (value !== null) {
    const rule = rules.find((r) => r.value.toLowerCase() === value.toLowerCase());
    if (rule && has(rule.track)) return rule.track;
  }
  return tracks[0]?.key ?? 'default';
}

const usable = (r: Route | undefined): r is Route => !!r && (r.userId !== null || r.rotationId !== null || r.bookingPageId !== null);

export function chooseRoute(routes: Route[], territoryId: number | null, track: string): { route: Route; fallback: boolean } | null {
  if (territoryId !== null) {
    const own = routes.find((r) => r.territoryId === territoryId && r.track === track);
    if (usable(own)) return { route: own, fallback: false };
  }
  const fallback = routes.find((r) => r.territoryId === null && r.track === track);
  return usable(fallback) ? { route: fallback, fallback: true } : null;
}

// A record with an owner keeps it unless the map always reroutes.
export function keepsOwner(reroute: Reroute, currentOwner: string | null, force = false): boolean {
  return !!currentOwner && reroute !== 'always' && !force;
}
