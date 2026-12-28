import type { FastifyInstance } from 'fastify';
import { pool } from './db.js';
import { ApiError, badRequest, forbidden } from './errors.js';
import { requireNotSandbox, sandboxUse, usageKey } from './sandbox-mode.js';
import { hasPermission, requireRecentSignIn, requireScope } from './auth.js';
import { getObject, getProperty, type ObjectDef } from './registry.js';
import { open, seal, secretBoxReady } from './secret-box.js';
import { logEvent } from './audit.js';
import { requireVendor } from './strict-mode.js';
import { lookUp } from './lookups.js';

// Address autocomplete (migration 0069, Settings → Address autocomplete,
// web/src/components/AddressInput.tsx). Once an admin adds a Google Maps API
// key, the street box of each address group suggests addresses as people
// type; picking one fills the group's other boxes (street 2, city,
// province, postal code, country). The key stays on this server: the browser
// asks this API, which asks Google Places (New), the same two calls as the
// n8n flow "Test CRM: address autocomplete" (autocomplete, then place
// details for the picked suggestion, with one session token so Google bills
// the pair as one session).

const PLACES = 'https://places.googleapis.com/v1';
const TIMEOUT_MS = 10_000;

export interface AddressGroup {
  object: string;
  street_1: string;
  street_2?: string;
  city?: string;
  province?: string;
  postal_code?: string;
  county?: string;
  country?: string;
  // what the CRM calls the address shown as one field ("Address" when left out)
  label?: string;
}

const PARTS = ['street_1', 'street_2', 'city', 'province', 'postal_code', 'county', 'country'] as const;

// Street 1 on contacts and companies with their built-in address properties
// (migrations 0058 and 0059).
export const DEFAULT_GROUPS: AddressGroup[] = ['contacts', 'companies'].map((object) => ({
  object,
  street_1: 'address_street_1',
  street_2: 'address_street_2',
  city: 'address_city',
  province: 'address_province',
  postal_code: 'address_postalcode',
  county: 'address_county',
  country: 'address_country'
}));

export interface Settings {
  enabled: boolean;
  key: string | null;
  key_hint: string | null;
  countries: string[];
  groups: AddressGroup[] | null; // null: DEFAULT_GROUPS
  // the territory map: a browser key (restricted by website) and a Map ID
  mapsBrowserKey: string | null;
  mapsMapId: string | null;
}

let cached: { at: number; value: Settings } | null = null;

export async function loadSettings(): Promise<Settings> {
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  const { rows } = await pool.query('select enabled, google_key, key_hint, countries, groups, maps_browser_key, maps_map_id from auth.address_settings');
  const r = rows[0];
  let key: string | null = null;
  if (r?.google_key && secretBoxReady()) {
    try {
      key = open(r.google_key);
    } catch {
      key = null; // sealed with another MASTER_ENCRYPTION_KEY
    }
  }
  const value: Settings = r
    ? { enabled: r.enabled, key, key_hint: r.key_hint, countries: r.countries ?? [], groups: r.groups ?? null,
      mapsBrowserKey: r.maps_browser_key ?? null, mapsMapId: r.maps_map_id ?? null }
    : { enabled: true, key: null, key_hint: null, countries: ['CA', 'US'], groups: null, mapsBrowserKey: null, mapsMapId: null };
  cached = { at: Date.now(), value };
  return value;
}

// Groups whose object and street property still exist and are active (a
// property archived since it was picked drops out instead of failing);
// optional parts that no longer exist are left out.
async function liveGroups(groups: AddressGroup[]): Promise<AddressGroup[]> {
  const out: AddressGroup[] = [];
  for (const g of groups) {
    let obj: ObjectDef;
    try {
      obj = await getObject(g.object);
    } catch {
      continue;
    }
    const ok = (name: string | undefined) => {
      if (!name) return false;
      const p = getProperty(obj, name);
      return !!p && p.record_status === 'active';
    };
    if (!ok(g.street_1)) continue;
    const live: AddressGroup = { object: obj.api_name, street_1: g.street_1, ...(g.label ? { label: g.label } : {}) };
    for (const part of PARTS) if (part !== 'street_1' && ok(g[part])) live[part] = g[part];
    out.push(live);
  }
  return out;
}

// Checks groups an admin saves: known objects, properties on them that can
// hold the part, and each property used once per object.
export async function checkGroups(raw: unknown): Promise<AddressGroup[]> {
  if (!Array.isArray(raw)) throw badRequest('groups must be a list');
  if (raw.length > 50) throw badRequest('at most 50 address groups');
  const out: AddressGroup[] = [];
  const used = new Set<string>();
  for (const [i, g] of raw.entries()) {
    const at = `Address group ${i + 1}`;
    if (!g || typeof g !== 'object') throw badRequest(`${at} must be an object`);
    const b = g as Record<string, unknown>;
    if (typeof b.object !== 'string' || !b.object) throw badRequest(`${at}: pick an object`);
    let obj: ObjectDef;
    try {
      obj = await getObject(b.object);
    } catch {
      throw badRequest(`${at}: there is no object "${b.object}"`);
    }
    const group: AddressGroup = { object: obj.api_name, street_1: '' };
    if (b.label !== undefined && b.label !== null && b.label !== '') {
      if (typeof b.label !== 'string' || b.label.trim().length > 60) throw badRequest(`${at}: the label must be text of at most 60 characters`);
      if (b.label.trim()) group.label = b.label.trim();
    }
    for (const part of PARTS) {
      const name = b[part];
      if (name === undefined || name === null || name === '') {
        if (part === 'street_1') throw badRequest(`${at}: pick the street property suggestions show on`);
        continue;
      }
      if (typeof name !== 'string') throw badRequest(`${at}: ${part} must be a property api_name`);
      const p = getProperty(obj, name);
      if (!p || p.record_status !== 'active') throw badRequest(`${at}: ${obj.label_plural} has no property "${name}"`);
      const dropdown = p.type === 'dropdown' && p.options.single_value === true;
      const text = p.type === 'text' && !p.is_base && !p.read_only && p.options.display !== 'html' && p.options.display !== 'code';
      if (part === 'street_1' ? !text : !(text || ((part === 'province' || part === 'country') && dropdown))) {
        throw badRequest(`${at}: ${p.label} can't hold the ${part.replace('_', ' ')}${part === 'province' || part === 'country' ? ' (use a text property or a single-value dropdown)' : ' (use a text property)'}`);
      }
      const k = `${obj.api_name}.${name}`;
      if (used.has(k)) throw badRequest(`${at}: ${p.label} is already used in another address group or part`);
      used.add(k);
      group[part] = name;
    }
    out.push(group);
  }
  return out;
}

// ---- Google Places (New) -----------------------------------------------------

export interface Suggestion { place_id: string; main: string; secondary: string; label: string }
export interface PlaceAddress {
  street_1: string;
  street_2: string;
  city: string;
  province_code: string;
  province_name: string;
  postal_code: string;
  county: string;
  country_code: string;
  country_name: string;
  formatted: string;
}

class GoogleError extends Error {
  constructor(message: string, readonly status: number, readonly reason: string | null) {
    super(message);
  }
}

async function google(apiKey: string, path: string, init: { method: 'GET' | 'POST'; body?: unknown; fieldMask?: string }): Promise<any> {
  await requireVendor('google_maps');
  sandboxUse('maps');
  let res: Response;
  try {
    res = await fetch(`${PLACES}${path}`, {
      method: init.method,
      headers: {
        'X-Goog-Api-Key': apiKey,
        ...(init.fieldMask ? { 'X-Goog-FieldMask': init.fieldMask } : {}),
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch {
    throw new GoogleError('Google Places did not answer. Try again.', 0, null);
  }
  const json = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || json?.error) {
    const err = json?.error ?? {};
    const reason = (err.details ?? []).find((d: any) => d?.reason)?.reason ?? err.status ?? null;
    throw new GoogleError(err.message || `Google Places answered ${res.status}`, res.status, reason);
  }
  return json;
}

export function suggestionsFrom(res: any): Suggestion[] {
  return (res?.suggestions ?? [])
    .map((s: any) => s?.placePrediction)
    .filter(Boolean)
    .slice(0, 6)
    .map((p: any) => ({
      place_id: String(p.placeId ?? ''),
      main: p.structuredFormat?.mainText?.text ?? p.text?.text ?? '',
      secondary: p.structuredFormat?.secondaryText?.text ?? '',
      label: p.text?.text ?? ''
    }))
    .filter((s: Suggestion) => s.place_id);
}

export function addressFrom(res: any): PlaceAddress {
  const comps: any[] = res?.addressComponents ?? [];
  const get = (type: string, short = false) => {
    const c = comps.find((x) => (x.types ?? []).includes(type));
    if (!c) return '';
    return short ? c.shortText || c.longText || '' : c.longText || c.shortText || '';
  };
  return {
    street_1: [get('street_number'), get('route')].filter(Boolean).join(' '),
    street_2: get('subpremise'),
    city: get('locality') || get('postal_town') || get('sublocality') || get('sublocality_level_1') || get('administrative_area_level_3'),
    province_code: get('administrative_area_level_1', true),
    province_name: get('administrative_area_level_1'),
    postal_code: get('postal_code'),
    county: get('administrative_area_level_2'),
    country_code: get('country', true),
    country_name: get('country'),
    formatted: res?.formattedAddress ?? ''
  };
}

// Which box is being typed in. The street box searches every place. The
// others search only places of their own kind (a postal code box postal codes,
// a city box cities) while the text looks like one; anything else, such as a
// whole address typed in the postal code box, searches every place too.
export type SearchPart = 'street_1' | 'city' | 'province' | 'postal_code' | 'country';
const PRIMARY_TYPES: Record<SearchPart, string[] | null> = {
  street_1: null,
  city: ['(cities)'],
  province: ['administrative_area_level_1'],
  postal_code: ['postal_code'],
  country: ['country']
};
export const searchPart = (v: unknown): SearchPart =>
  typeof v === 'string' && Object.hasOwn(PRIMARY_TYPES, v) ? (v as SearchPart) : 'street_1';

// A postal code has a digit and at most one space or dash ("90210",
// "K2C 3P4", "90210-1234"); a city, province or country has no digits.
function looksLike(part: SearchPart, query: string): boolean {
  if (part === 'postal_code') return /\d/.test(query) && query.length <= 10 && /^[A-Za-z0-9]+(?:[ -][A-Za-z0-9]+)?$/.test(query);
  return !/\d/.test(query);
}

export const autocompleteBody = (query: string, countries: string[], session?: string, part: SearchPart = 'street_1') => ({
  input: query,
  ...(PRIMARY_TYPES[part] && looksLike(part, query) ? { includedPrimaryTypes: PRIMARY_TYPES[part] } : {}),
  ...(countries.length ? { includedRegionCodes: countries.map((c) => c.toLowerCase()) } : {}),
  ...(session ? { sessionToken: session } : {})
});

// A cheap call that fails on a bad key, or on one without Places API (New).
async function checkKey(apiKey: string): Promise<void> {
  try {
    await google(apiKey, '/places:autocomplete', { method: 'POST', body: { input: '1 Main St' } });
  } catch (err) {
    if (err instanceof GoogleError && err.status >= 400 && err.status < 500) {
      throw badRequest(`Google did not accept this key: ${err.message}`);
    }
    throw new ApiError(502, err instanceof Error ? err.message : 'Could not check the key with Google. Try again.', 'key_check_failed');
  }
}

const cleanSession = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : undefined);

function settingsOut(s: Settings, groups: AddressGroup[]) {
  return {
    enabled: s.enabled,
    has_key: s.key_hint !== null,
    key_unreadable: s.key_hint !== null && s.key === null,
    key_hint: s.key_hint,
    countries: s.countries,
    groups,
    using_defaults: s.groups === null,
    default_groups: DEFAULT_GROUPS,
    can_store_secrets: secretBoxReady(),
    maps_browser_key: s.mapsBrowserKey,
    maps_map_id: s.mapsMapId
  };
}

// ---- Geocoding (the territory map) ----

export interface ZipPlace {
  zip: string; place_id: string | null; lat: number | null; lng: number | null;
  city: string | null; county: string | null; state: string | null; country: string | null;
}

// Where a postal code is, from the Geocoding API with the server key (Google
// refuses website-restricted keys for this web service, so the browser never
// calls it). null: Google does not know the code. The key needs Geocoding API
// turned on.
export async function geocodeZip(zip: string, country = 'US'): Promise<ZipPlace | null> {
  const s = await loadSettings();
  if (!s.key) throw new ApiError(503, 'Add a Google Maps API key in Settings > Google Maps first.', 'google_maps_off');
  await requireVendor('google_maps');
  const mapsKey = s.key;
  return lookUp(`zip:${country}:${zip}`, () => askForZip(zip, country, mapsKey));
}

async function askForZip(zip: string, country: string, mapsKey: string): Promise<ZipPlace | null> {
  sandboxUse('maps');
  const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  url.searchParams.set('components', `postal_code:${zip}|country:${country}`);
  url.searchParams.set('key', mapsKey);
  let json: any;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    json = await res.json();
  } catch {
    throw new ApiError(502, 'Google Geocoding did not answer. Try again.', 'geocoding_failed');
  }
  if (json?.status === 'ZERO_RESULTS') return null;
  if (json?.status !== 'OK') {
    throw new ApiError(502, `Google Geocoding refused the request: ${json?.error_message || json?.status || 'no reason given'}. The server key needs Geocoding API turned on.`, 'geocoding_failed');
  }
  return zipPlaceFrom(zip, json.results?.[0]);
}

// The county a point is in (reverse Geocoding, the server key), named the way
// Geocoding names it for an address, so a county picked on the map matches
// the county a lead's address resolves to. null: no county there (open sea,
// or a city that is in no county).
export async function countyAt(lat: number, lng: number): Promise<{ name: string; state: string } | null> {
  const s = await loadSettings();
  if (!s.key) throw new ApiError(503, 'Add a Google Maps API key in Settings > Google Maps first.', 'google_maps_off');
  await requireVendor('google_maps');
  sandboxUse('maps');
  const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  url.searchParams.set('latlng', `${lat},${lng}`);
  url.searchParams.set('result_type', 'administrative_area_level_2');
  url.searchParams.set('key', s.key);
  let json: any;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    json = await res.json();
  } catch {
    throw new ApiError(502, 'Google Geocoding did not answer. Try again.', 'geocoding_failed');
  }
  if (json?.status === 'ZERO_RESULTS') return null;
  if (json?.status !== 'OK') {
    throw new ApiError(502, `Google Geocoding refused the request: ${json?.error_message || json?.status || 'no reason given'}. The server key needs Geocoding API turned on.`, 'geocoding_failed');
  }
  const place = zipPlaceFrom('', json.results?.[0]);
  return place?.county && place.state ? { name: place.county, state: place.state.toUpperCase() } : null;
}

// The zips at a point and at the eight points around it, `step` degrees
// apart (reverse Geocoding, the server key): the territory map's hover card
// names an empty zip and its neighbours before the pointer gets there. The
// grid is snapped to multiples of `step`, so a second pass over an area at the
// same zoom asks about the same points, and every answer is kept for good in
// auth.zip_points: a point is asked of Google once, across restarts.
type Asked = { place: ZipPlace | null } | 'failed';
async function askGoogleAt(key: string, lat: number, lng: number): Promise<Asked> {
  sandboxUse('maps');
  const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  url.searchParams.set('latlng', `${lat},${lng}`);
  url.searchParams.set('result_type', 'postal_code');
  url.searchParams.set('key', key);
  let json: any;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    json = await res.json();
  } catch {
    return 'failed';
  }
  if (json?.status === 'ZERO_RESULTS') return { place: null };
  if (json?.status !== 'OK') {
    throw new ApiError(502, `Google Geocoding refused the request: ${json?.error_message || json?.status || 'no reason given'}. The server key needs Geocoding API turned on.`, 'geocoding_failed');
  }
  const result = json?.results?.[0];
  const code = (result?.address_components ?? []).find((c: any) => Array.isArray(c?.types) && c.types.includes('postal_code'))?.short_name;
  return { place: typeof code === 'string' && code ? zipPlaceFrom(code.trim().toUpperCase(), result) : null };
}

// the grid of nine points around (lat, lng), snapped to multiples of step, as "lat,lng" at 4 decimals
export function gridAround(lat: number, lng: number, step: number): string[] {
  const lat0 = Math.round(lat / step) * step, lng0 = Math.round(lng / step) * step;
  const out: string[] = [];
  for (const dy of [0, -1, 1]) for (const dx of [0, -1, 1]) {
    const a = lat0 + dy * step, b = lng0 + dx * step;
    if (Math.abs(a) > 85 || Math.abs(b) > 180) continue;
    const spot = `${a.toFixed(4)},${b.toFixed(4)}`.replace(/-0\.0000/g, '0.0000');
    if (!out.includes(spot)) out.push(spot);
  }
  return out;
}

const ZIP_ANSWER = /^[0-9A-Z][0-9A-Z -]{1,11}$/;

export async function zipsAround(lat: number, lng: number, step: number): Promise<ZipPlace[]> {
  const spots = gridAround(lat, lng, step);
  const { rows } = await pool.query<{ spot: string; zip: string | null; place_id: string | null; lat: number | null; lng: number | null; city: string | null; county: string | null; state: string | null; country: string | null }>(
    `select p.spot, p.zip, r.place_id, r.lat, r.lng, r.city, r.county, r.state, r.country
     from auth.zip_points p left join auth.zip_reference r on r.zip = p.zip where p.spot = any($1)`, [spots]);
  const byZip = new Map<string, ZipPlace>();
  const keep = (z: ZipPlace | null) => { if (z?.place_id && !byZip.has(z.zip)) byZip.set(z.zip, z); };
  const known = new Set(rows.map((r) => r.spot));
  for (const r of rows) if (r.zip) keep({ zip: r.zip, place_id: r.place_id, lat: r.lat, lng: r.lng, city: r.city, county: r.county, state: r.state, country: r.country });
  const missing = spots.filter((x) => !known.has(x));
  if (missing.length) {
    const s = await loadSettings();
    if (!s.key) throw new ApiError(503, 'Add a Google Maps API key in Settings > Google Maps first.', 'google_maps_off');
    await requireVendor('google_maps');
    const answers = await Promise.all(missing.map((spot) => {
      const [a, b] = spot.split(',').map(Number);
      return askGoogleAt(s.key!, a, b);
    }));
    for (let i = 0; i < missing.length; i++) {
      const got = answers[i];
      // Google did not answer: not kept, asked again next time
      if (got === 'failed') continue;
      const zip = got.place && ZIP_ANSWER.test(got.place.zip) ? got.place.zip : null;
      await pool.query('insert into auth.zip_points (spot, zip) values ($1, $2) on conflict (spot) do nothing', [missing[i], zip]);
      if (zip) keep(got.place);
    }
  }
  return [...byZip.values()];
}

export interface AddressPoint {
  lat: number; lng: number; precise: boolean; formatted: string | null;
  // what Google says the address is in: its county (as named, "Alameda County"), state code and postal code
  county: string | null; state: string | null; zip: string | null;
}

const pointCache = new Map<string, AddressPoint | null>();

// Where a street address is (Geocoding, the server key). precise: Google
// placed the street address itself (a rooftop or a point along the street),
// not just its town or postal code. null: Google does not know it.
export async function geocodeAddress(address: string): Promise<AddressPoint | null> {
  const key = address.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!key) return null;
  if (pointCache.has(key)) return pointCache.get(key)!;
  const s = await loadSettings();
  if (!s.key) throw new ApiError(503, 'Add a Google Maps API key in Settings > Google Maps first.', 'google_maps_off');
  await requireVendor('google_maps');
  const mapsKey = s.key;
  return lookUp(`address:${key}`, () => askForAddress(address, key, mapsKey));
}

async function askForAddress(address: string, key: string, mapsKey: string): Promise<AddressPoint | null> {
  sandboxUse('maps');
  const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  url.searchParams.set('address', address.slice(0, 500));
  url.searchParams.set('key', mapsKey);
  let json: any;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    json = await res.json();
  } catch {
    throw new ApiError(502, 'Google Geocoding did not answer. Try again.', 'geocoding_failed');
  }
  if (json?.status !== 'OK' && json?.status !== 'ZERO_RESULTS') {
    throw new ApiError(502, `Google Geocoding refused the request: ${json?.error_message || json?.status || 'no reason given'}. The server key needs Geocoding API turned on.`, 'geocoding_failed');
  }
  const point = json.status === 'OK' ? addressPointFrom(json.results?.[0]) : null;
  if (pointCache.size >= 2000) pointCache.delete(pointCache.keys().next().value as string);
  pointCache.set(key, point);
  return point;
}

export function addressPointFrom(result: any): AddressPoint | null {
  const loc = result?.geometry?.location;
  if (typeof loc?.lat !== 'number' || typeof loc?.lng !== 'number') return null;
  const type = result.geometry.location_type;
  const part = (kind: string, short = false): string | null => {
    const c = (result.address_components ?? []).find((x: any) => Array.isArray(x?.types) && x.types.includes(kind));
    const v = c ? (short ? c.short_name : c.long_name) : null;
    return typeof v === 'string' && v ? v.slice(0, 120) : null;
  };
  const state = part('administrative_area_level_1', true);
  return {
    lat: loc.lat, lng: loc.lng,
    precise: type === 'ROOFTOP' || type === 'RANGE_INTERPOLATED',
    formatted: typeof result.formatted_address === 'string' ? result.formatted_address.slice(0, 500) : null,
    county: part('administrative_area_level_2'), state: state && state.length <= 3 ? state.toUpperCase() : null, zip: part('postal_code')
  };
}

export function zipPlaceFrom(zip: string, result: any): ZipPlace | null {
  if (!result) return null;
  const part = (type: string, short = false): string | null => {
    const c = (result.address_components ?? []).find((x: any) => Array.isArray(x?.types) && x.types.includes(type));
    const v = c ? (short ? c.short_name : c.long_name) : null;
    return typeof v === 'string' && v ? v.slice(0, 120) : null;
  };
  const loc = result.geometry?.location;
  const state = part('administrative_area_level_1', true);
  return {
    zip,
    place_id: typeof result.place_id === 'string' ? result.place_id : null,
    lat: typeof loc?.lat === 'number' ? loc.lat : null,
    lng: typeof loc?.lng === 'number' ? loc.lng : null,
    city: part('locality') ?? part('postal_town') ?? part('sublocality') ?? part('neighborhood'),
    county: part('administrative_area_level_2'),
    state: state && state.length <= 3 ? state : null,
    country: part('country', true)
  };
}

// ---- routes -------------------------------------------------------------------

// Suggestions for what is typed in one address box, and the full address of
// a picked suggestion: shared by the staff routes below and the public form
// routes (routes/public.ts).
export async function suggestAddresses(query: string, session: unknown, part: SearchPart): Promise<Suggestion[]> {
  const s = await loadSettings();
  if (!s.enabled || !s.key) throw new ApiError(503, 'Address autocomplete is not set up.', 'address_autocomplete_off');
  try {
    return suggestionsFrom(await google(s.key, '/places:autocomplete', { method: 'POST', body: autocompleteBody(query, s.countries, cleanSession(session), part) }));
  } catch (err) {
    if (err instanceof GoogleError) throw new ApiError(502, `Google Places: ${err.message}`, 'google_places_error');
    throw err;
  }
}

export async function placeAddress(placeId: string, rawSession: unknown): Promise<PlaceAddress> {
  if (!/^[A-Za-z0-9_-]{10,400}$/.test(placeId)) throw badRequest('place_id must be a suggestion\'s place_id');
  const s = await loadSettings();
  if (!s.enabled || !s.key) throw new ApiError(503, 'Address autocomplete is not set up.', 'address_autocomplete_off');
  const session = cleanSession(rawSession);
  try {
    return addressFrom(await google(s.key, `/places/${encodeURIComponent(placeId)}${session ? `?sessionToken=${session}` : ''}`, {
      method: 'GET', fieldMask: 'addressComponents,formattedAddress'
    }));
  } catch (err) {
    if (err instanceof GoogleError) throw new ApiError(502, `Google Places: ${err.message}`, 'google_places_error');
    throw err;
  }
}

// Every address group, whether or not suggestions are on (public forms draw
// each one's questions as one Address block).
export async function addressGroups(): Promise<AddressGroup[]> {
  const s = await loadSettings();
  return liveGroups(s.groups ?? DEFAULT_GROUPS);
}

// The address groups in use, or none while suggestions are off.
export async function activeAddressGroups(): Promise<AddressGroup[]> {
  const s = await loadSettings();
  return s.enabled && s.key ? liveGroups(s.groups ?? DEFAULT_GROUPS) : [];
}

export async function addressRoutes(app: FastifyInstance) {
  // For every signed-in page: whether street boxes suggest addresses, and
  // which properties make up each group. The groups come back even when
  // suggestions are off: record pages list each group's properties together.
  app.get('/v1/address/config', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const s = await loadSettings();
    return { enabled: s.enabled && !!s.key, groups: await liveGroups(s.groups ?? DEFAULT_GROUPS) };
  });

  // The territory map (Settings > Territories > Map): what the browser loads
  // Maps JavaScript with. The browser key is restricted by website, not secret.
  app.get('/v1/address/maps-config', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    if (!hasPermission(p, 'owner_rotations', { write: false }) && !hasPermission(p, 'integrations', { write: false })) {
      throw forbidden('the territory map needs the Owner rotations permission');
    }
    const s = await loadSettings();
    return { browser_key: s.mapsBrowserKey, map_id: s.mapsMapId, geocoding: !!s.key };
  });

  // part: the box being typed in (street_1, city, province, postal_code,
  // country); street_1 when left out.
  app.post<{ Body: { query?: unknown; session?: unknown; part?: unknown } }>('/v1/address/autocomplete', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const part = searchPart(req.body?.part);
    const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 200) : '';
    if (query.length < (part === 'province' || part === 'country' ? 2 : 3)) return { suggestions: [] };
    sandboxUse('maps', usageKey(req), req.log);
    return { suggestions: await suggestAddresses(query, req.body?.session, part) };
  });

  app.post<{ Body: { place_id?: unknown; session?: unknown } }>('/v1/address/details', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const placeId = typeof req.body?.place_id === 'string' ? req.body.place_id : '';
    if (!/^[A-Za-z0-9_-]{10,400}$/.test(placeId)) throw badRequest('place_id must be a suggestion\'s place_id');
    sandboxUse('maps', usageKey(req), req.log);
    return { address: await placeAddress(placeId, req.body?.session) };
  });

  // ---- admin: Settings → Address autocomplete ----

  app.get('/v1/address/settings', async (req) => {
    const p = req.principal!;
    if (!hasPermission(p, 'integrations', { write: false })) throw forbidden('address autocomplete settings need the Integrations permission');
    const s = await loadSettings();
    return settingsOut(s, s.groups ?? DEFAULT_GROUPS);
  });

  // google_key: a new key (checked with Google before it is stored), or null
  // to remove it. groups: a list, or null to go back to the defaults.
  app.put<{ Body: { enabled?: unknown; google_key?: unknown; countries?: unknown; groups?: unknown; maps_browser_key?: unknown; maps_map_id?: unknown } }>('/v1/address/settings', async (req) => {
    const p = req.principal!;
    if (!hasPermission(p, 'integrations')) throw forbidden('address autocomplete settings need the Integrations permission');
    requireRecentSignIn(p);
    const b = req.body ?? {};
    const cur = await loadSettings();
    const next = { enabled: cur.enabled, countries: cur.countries, groups: cur.groups, mapsBrowserKey: cur.mapsBrowserKey, mapsMapId: cur.mapsMapId };
    if (b.maps_browser_key !== undefined) {
      const k = typeof b.maps_browser_key === 'string' ? b.maps_browser_key.trim() : '';
      if (k && !/^AIza[0-9A-Za-z_-]{30,60}$/.test(k)) throw badRequest('That does not look like a Google Maps API key (they start with AIza).', { field: 'maps_browser_key' });
      next.mapsBrowserKey = k || null;
    }
    if (b.maps_map_id !== undefined) {
      const m = typeof b.maps_map_id === 'string' ? b.maps_map_id.trim() : '';
      if (m && !/^[0-9A-Za-z_-]{4,64}$/.test(m)) throw badRequest('That does not look like a Map ID (letters and digits, from Google Cloud > Map Management).', { field: 'maps_map_id' });
      next.mapsMapId = m || null;
    }
    if (b.enabled !== undefined) {
      if (typeof b.enabled !== 'boolean') throw badRequest('enabled must be true or false');
      next.enabled = b.enabled;
    }
    // the sandbox keeps ProfitPad's keys and suggestions on (sandbox-mode.ts)
    if (b.google_key !== undefined || next.mapsBrowserKey !== cur.mapsBrowserKey || next.mapsMapId !== cur.mapsMapId) requireNotSandbox('google_maps_key');
    if (!next.enabled) requireNotSandbox('address_suggestions');
    if (b.countries !== undefined) {
      if (!Array.isArray(b.countries) || b.countries.some((c) => typeof c !== 'string' || !/^[A-Za-z]{2}$/.test(c))) {
        throw badRequest('countries must be a list of 2-letter country codes');
      }
      const list = [...new Set((b.countries as string[]).map((c) => c.toUpperCase()))];
      if (list.length > 15) throw badRequest('Google allows at most 15 countries');
      next.countries = list;
    }
    if (b.groups !== undefined) next.groups = b.groups === null ? null : await checkGroups(b.groups);
    let keyChange: { sealed: Buffer | null; hint: string | null } | undefined;
    if (b.google_key === null || b.google_key === '') {
      keyChange = { sealed: null, hint: null };
    } else if (b.google_key !== undefined) {
      const key = typeof b.google_key === 'string' ? b.google_key.trim() : '';
      if (!/^AIza[0-9A-Za-z_-]{30,60}$/.test(key)) throw badRequest('That does not look like a Google Maps API key (they start with AIza).');
      if (!secretBoxReady()) throw new ApiError(503, 'The server cannot store secrets: MASTER_ENCRYPTION_KEY is not set.', 'not_configured');
      await checkKey(key);
      keyChange = { sealed: seal(key), hint: key.slice(-4) };
    }
    const params = [
      next.enabled, keyChange?.sealed ?? null, keyChange?.hint ?? null, next.countries,
      next.groups === null ? null : JSON.stringify(next.groups), p.actor, keyChange !== undefined
    ];
    const mapParams = [next.mapsBrowserKey, next.mapsMapId];
    const { rowCount } = await pool.query(
      `update auth.address_settings set enabled = $1,
         google_key = case when $7 then $2 else google_key end,
         key_hint = case when $7 then $3 else key_hint end,
         countries = $4, groups = $5::jsonb, updated_by = $6, updated_at = now()
       where id`,
      params
    );
    if (!rowCount) {
      await pool.query(
        `insert into auth.address_settings (id, enabled, google_key, key_hint, countries, groups, updated_by)
         values (true, $1, $2, $3, $4, $5::jsonb, $6)`,
        params.slice(0, 6)
      );
    }
    await pool.query('update auth.address_settings set maps_browser_key = $1, maps_map_id = $2 where id', mapParams);
    cached = null;
    await logEvent(req, 'settings.updated', {
      target: { type: 'setting', id: 'address_autocomplete' },
      details: {
        enabled: next.enabled, countries: next.countries, groups: next.groups === null ? 'default' : next.groups.length,
        maps_browser_key: next.mapsBrowserKey ? 'set' : 'none', maps_map_id: next.mapsMapId,
        ...(keyChange ? { google_key: keyChange.sealed ? 'replaced' : 'removed' } : {})
      }
    });
    const s = await loadSettings();
    return settingsOut(s, s.groups ?? DEFAULT_GROUPS);
  });
}
