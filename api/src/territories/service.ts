// Territories: loading a map and routing a record through it (migration 0194,
// rules in resolve.ts).
//
// A map is made of zips or of counties (unit, migration 0195). On a zip map
// the record's zip picks the territory. On a county map Google says which
// county the record's address, or failing that its zip, is in, and the county
// picks the territory.
//
// Routing a record: its zip or county picks the territory, its track picks the route,
// and the route gives the owner (a user, or the next person in an owner
// rotation) and the booking page to offer. The territory's stamps are written
// with the owner in one edit, made by the caller (their access applies) and
// recorded in the record's history with source "territory". Every record
// that reaches a map is logged, whatever happened to it.
//
// Records written outside a form are routed by the afterWrite listener at
// the bottom when their zip is set or changes, if their object has a map
// that reroutes.

import type pg from 'pg';
import { pool, type Db } from '../db.js';
import { ApiError, badRequest, forbidden, fromPg, notFound } from '../errors.js';
import { propertyAccess, requireScope, type Principal } from '../auth.js';
import { getObject, getProperty, type ObjectDef } from '../registry.js';
import { afterWrite, updateRecord } from '../records.js';
import { isLookupNeeded } from '../lookups.js';
import { DEFAULT_GROUPS, geocodeAddress, geocodeZip, loadSettings, type AddressGroup } from '../address.js';
import { pointInGeometry, readGeometry } from './compile.js';
import { pickMember } from '../rotations/pick.js';
import { advance, canReadOwnerName, loadRotation, logAssignment, ownershipRecord, pickReason, RECORD_ID_RE } from '../rotations/service.js';
import { chooseRoute, countyKey, keepsOwner, normalizeZip, plainValue, resolveTrack, stateKey, type Reroute, type Route, type Track, type TrackRule } from './resolve.js';

export type Source = 'form' | 'record' | 'api' | 'mcp' | 'ui' | 'backfill';

export interface Territory {
  id: number;
  name: string;
  stamps: Record<string, unknown>;
  color: string | null;
  position: number;
}

export interface TerritoryMap {
  id: number;
  name: string;
  objectTypeId: string;
  keyProperty: string;
  tracks: Track[];
  trackProperty: string | null;
  trackRules: TrackRule[];
  reroute: Reroute;
  // what its territories are made of
  unit: 'zip' | 'county';
  fillAddress: boolean;
  // route by the point of the record's street address, inside drawn shapes, before the zip
  useAddress: boolean;
  notifyUsers: string[];
  // written to records that go to "Everywhere else"
  fallbackStamps: Record<string, unknown>;
  territories: Territory[];
  routes: Route[];
}

const ID_RE = /^\d{1,18}$/;

export function mapId(raw: unknown): string {
  const s = String(raw ?? '');
  if (!ID_RE.test(s)) throw notFound('territory map not found');
  return s;
}

// The map with its territories and routes (lock: hold the map row until commit).
export async function loadMap(db: Db, id: string, lock = false): Promise<TerritoryMap> {
  const { rows } = await db.query(`select * from auth.territory_maps where id = $1 and archived_at is null${lock ? ' for update' : ''}`, [id]);
  const m = rows[0];
  if (!m) throw notFound('territory map not found');
  const { rows: ts } = await db.query('select * from auth.territories where map_id = $1 order by position, lower(name), id', [id]);
  const { rows: rs } = await db.query('select * from auth.territory_routes where map_id = $1 order by id', [id]);
  return {
    id: Number(m.id), name: m.name, objectTypeId: m.object_type_id, keyProperty: m.key_property,
    tracks: m.tracks as Track[], trackProperty: m.track_property, trackRules: m.track_rules as TrackRule[],
    reroute: m.reroute, unit: m.unit === 'county' ? 'county' : 'zip', fillAddress: m.fill_address, useAddress: m.use_address === true, notifyUsers: m.notify_users ?? [],
    fallbackStamps: m.fallback_stamps ?? {},
    territories: ts.map((t) => ({ id: Number(t.id), name: t.name, stamps: t.stamps ?? {}, color: t.color, position: t.position })),
    routes: rs.map((r) => ({
      id: Number(r.id), territoryId: r.territory_id === null ? null : Number(r.territory_id), track: r.track, userId: r.user_id,
      rotationId: r.rotation_id === null ? null : Number(r.rotation_id), bookingPageId: r.booking_page_id,
      memberPages: r.member_pages ?? {}
    }))
  };
}

export interface Lookup {
  zip: string | null;
  matched: boolean;
  territory: Territory | null;
  track: string;
  route: Route | null;
  fallback: boolean;
  // what picked the territory: the zip, the county (a county map), or the
  // address's point inside a drawn shape
  matchedBy: 'point' | 'zip' | 'county' | null;
}

export interface County { name: string; state: string }

// Which county an address, or failing that a zip, is in, as Google says. A
// zip's county is remembered (auth.zip_reference), so each zip is asked for
// once. note: why there is no county, for the log.
export async function countyOf(db: Db, address: string | null, zip: string | null, ask = true): Promise<{ county: County | null; lat: number | null; lng: number | null; note: string | null }> {
  const named = (name: string | null | undefined, state: string | null | undefined): County | null => {
    const st = stateKey(state);
    return name && countyKey(name) && st ? { name, state: st } : null;
  };
  if (!address && !zip) return { county: null, lat: null, lng: null, note: 'No address or zip on the record.' };
  try {
    if (address && ask) {
      const p = await geocodeAddress(address);
      const county = named(p?.county, p?.state);
      if (p && county) return { county, lat: p.lat, lng: p.lng, note: null };
    }
    if (zip) {
      const { rows } = await db.query('select county, state, lat, lng from auth.zip_reference where zip = $1', [zip]);
      const known = named(rows[0]?.county, rows[0]?.state);
      if (known) return { county: known, lat: rows[0].lat ?? null, lng: rows[0].lng ?? null, note: null };
      const place = ask ? await geocodeZip(zip) : null;
      if (place) {
        await db.query(
          `insert into auth.zip_reference (zip, place_id, lat, lng, city, county, state, source) values ($1, $2, $3, $4, $5, $6, $7, 'geocoding')
           on conflict (zip) do update set place_id = coalesce(auth.zip_reference.place_id, excluded.place_id),
             lat = coalesce(auth.zip_reference.lat, excluded.lat), lng = coalesce(auth.zip_reference.lng, excluded.lng),
             city = coalesce(auth.zip_reference.city, excluded.city), county = coalesce(auth.zip_reference.county, excluded.county),
             state = coalesce(auth.zip_reference.state, excluded.state), updated_at = now()`,
          [zip, place.place_id, place.lat, place.lng, place.city, place.county, place.state]);
        const county = named(place.county, place.state);
        if (county) return { county, lat: place.lat, lng: place.lng, note: null };
      }
    }
    return { county: null, lat: null, lng: null, note: ask ? 'Google could not tell which county this is in.' : 'Google was not asked.' };
  } catch (err) {
    if (isLookupNeeded(err)) throw err;
    return { county: null, lat: null, lng: null, note: `The county could not be looked up${err instanceof ApiError ? ` (${err.message})` : ''}.` };
  }
}

export interface Point { lat: number; lng: number }

// The territory whose drawn shape holds a point (the first in the map's order
// when shapes overlap), or null.
export async function territoryAt(db: Db, map: TerritoryMap, point: Point): Promise<Territory | null> {
  const { rows } = await db.query(
    'select s.territory_id, s.geojson from auth.territory_shapes s join auth.territories t on t.id = s.territory_id where t.map_id = $1', [map.id]);
  const inside = new Set<number>();
  for (const r of rows) {
    const g = readGeometry(r.geojson);
    if (g && pointInGeometry(point.lng, point.lat, g)) inside.add(Number(r.territory_id));
  }
  return map.territories.find((t) => inside.has(t.id)) ?? null;
}

// The address group (Settings > Google Maps) the map's zip property belongs to.
export async function addressGroupOf(map: TerritoryMap, obj: ObjectDef): Promise<AddressGroup | null> {
  const groups = (await loadSettings()).groups ?? DEFAULT_GROUPS;
  return groups.find((g) => g.object === obj.api_name && g.postal_code === map.keyProperty) ?? null;
}

// A record's street address on one line, or null when it has no street.
export function addressLine(group: AddressGroup, row: Record<string, unknown>): string | null {
  const part = (name: string | undefined): string | null => {
    if (!name) return null;
    // (state and country dropdowns hold codes such as CA and US, which a geocoder reads fine)
    return plainValue(row[name])?.trim() || null;
  };
  const street = part(group.street_1);
  if (!street) return null;
  return [street, part(group.city), part(group.province), part(group.postal_code), part(group.country)].filter(Boolean).join(', ');
}

// What a zip (or, on a county map, a county) and track resolve to, without
// touching any record.
export async function lookup(
  db: Db, map: TerritoryMap, rawZip: unknown, opts: { track?: string | null; trackValue?: unknown; point?: Point | null; county?: County | null } = {}
): Promise<Lookup> {
  const zip = normalizeZip(rawZip);
  let territory: Territory | null = null;
  let matchedBy: Lookup['matchedBy'] = null;
  if (map.unit === 'county') {
    if (opts.county) {
      const { rows } = await db.query('select territory_id from auth.territory_map_counties where map_id = $1 and state = $2 and county_key = $3',
        [map.id, stateKey(opts.county.state), countyKey(opts.county.name)]);
      if (rows[0]) territory = map.territories.find((t) => t.id === Number(rows[0].territory_id)) ?? null;
      if (territory) matchedBy = 'county';
    }
  } else if (opts.point) {
    territory = await territoryAt(db, map, opts.point);
    if (territory) matchedBy = 'point';
  }
  if (map.unit === 'zip' && !territory && zip) {
    const { rows } = await db.query('select territory_id from auth.territory_zips where map_id = $1 and zip = $2', [map.id, zip]);
    if (rows[0]) territory = map.territories.find((t) => t.id === Number(rows[0].territory_id)) ?? null;
    if (territory) matchedBy = 'zip';
  }
  const track = resolveTrack(map.tracks, map.trackRules, opts.track, opts.trackValue);
  const chosen = chooseRoute(map.routes, territory?.id ?? null, track);
  return { zip, matched: territory !== null, territory, track, route: chosen?.route ?? null, fallback: chosen?.fallback ?? false, matchedBy };
}

// The public address of a booking page a visitor can open now, or null.
export async function bookingKey(db: Db, pageId: string | null): Promise<string | null> {
  if (!pageId) return null;
  const { rows } = await db.query(
    `select coalesce(nullif(slug, ''), public_key) as key from crm.pc_0054
     where pc_0054_id = $1 and record_status = 'active' and status[1] = 'published'`, [pageId]);
  return rows[0]?.key ?? null;
}

export interface RouteResult {
  id: number;
  status: 'assigned' | 'kept_existing' | 'no_route' | 'error';
  zip: string | null;
  matched: boolean;
  territory_id: number | null;
  territory: string | null;
  track: string;
  fallback: boolean;
  owner: string | null;
  owner_name: string | null;
  booking_page_id: string | null;
  reason: string | null;
}

// Clients (transactions) in which the listener below stays out of the way: a
// form routes its own contact, with the form's track.
const quiet = new WeakSet<pg.PoolClient>();
// Clients in which nothing is asked of Google: an import's dry run, which is
// undone. Records are routed by zip and by what is already known about it.
const offline = new WeakSet<pg.PoolClient>();

export async function withoutGeocoding<T>(client: pg.PoolClient, fn: () => Promise<T>): Promise<T> {
  offline.add(client);
  try {
    return await fn();
  } finally {
    offline.delete(client);
  }
}

export async function withoutAutoRouting<T>(client: pg.PoolClient, fn: () => Promise<T>): Promise<T> {
  quiet.add(client);
  try {
    return await fn();
  } finally {
    quiet.delete(client);
  }
}

// City, state and county for a record whose own are empty, from what is known about its zip.
async function addressFill(db: Db, group: AddressGroup | null, obj: ObjectDef, row: Record<string, unknown>, zip: string | null): Promise<Record<string, unknown>> {
  if (!zip || !group) return {};
  const { rows } = await db.query('select city, state, county from auth.zip_reference where zip = $1', [zip]);
  const ref = rows[0];
  if (!ref) return {};
  const out: Record<string, unknown> = {};
  const fill = (prop: string | undefined, value: string | null) => {
    const target = prop ? obj.byName.get(prop) : undefined;
    if (!prop || !value || target?.type !== 'text' || target.record_status !== 'active') return;
    if (plainValue(row[prop]) === null) out[prop] = value;
  };
  fill(group.city, ref.city);
  fill(group.province, ref.state);
  fill(group.county, ref.county);
  return out;
}

async function userName(db: Db, id: string | null): Promise<string | null> {
  if (!id) return null;
  const { rows } = await db.query('select name from crm.pc_0000 where pc_0000_id = $1', [id]);
  return rows[0]?.name ?? null;
}

// Routes one record through a map. The edit is the caller's own; if it is
// refused, a rotation does not move. Explicit requests must pass read and
// edit checks before routing; authorization failures are returned as errors.
export async function routeRecord(
  client: pg.PoolClient, principal: Principal, rawMapId: string, recordId: string, source: Source,
  opts: { track?: string | null; sourceId?: string | null; force?: boolean } = {}
): Promise<RouteResult> {
  if (!RECORD_ID_RE.test(recordId)) throw badRequest('record_id must be a record id', { field: 'record_id' });
  // Forms use a fixed principal with contact read permission. The write
  // listener routes a record already selected by the enclosing write.
  const interactive = source !== 'form' && source !== 'record';
  if (interactive) {
    requireScope(principal, 'write');
    requireScope(principal, 'read');
  }
  const map = await loadMap(client, rawMapId);
  const obj = await getObject(map.objectTypeId);
  const byAddress = map.unit === 'county' || map.useAddress;
  const group = byAddress || map.fillAddress ? await addressGroupOf(map, obj) : null;
  const trackProperty = map.tracks.some((t) => t.key === opts.track) ? null : map.trackProperty;
  const rec = await ownershipRecord(client, obj, recordId, source === 'record' ? null : principal, [
    map.keyProperty, trackProperty,
    ...(group && byAddress ? [group.street_1, group.city, group.province, group.postal_code, group.country] : []),
    ...(group && map.fillAddress ? [group.city, group.province, group.county] : [])
  ], { requireEdit: interactive });
  const { row } = rec;
  const zipRaw = plainValue(row[map.keyProperty]);
  // by address: the street address's point, when Google places the address
  // itself and the map has shapes; anything else falls back to the zip
  let point: Point | null = null;
  let address: string | null = null;
  let pointNote: string | null = null;
  let county: County | null = null;
  let countyNote: string | null = null;
  if (map.unit === 'county') {
    address = group ? addressLine(group, row) : null;
    const placed = await countyOf(client, address, normalizeZip(zipRaw), !offline.has(client));
    county = placed.county;
    countyNote = placed.note;
    if (placed.lat !== null && placed.lng !== null) point = { lat: placed.lat, lng: placed.lng };
  } else if (map.useAddress && !offline.has(client)) {
    address = group ? addressLine(group, row) : null;
    const { rows: any } = address ? await client.query(
      'select 1 from auth.territory_shapes s join auth.territories t on t.id = s.territory_id where t.map_id = $1 limit 1', [map.id]) : { rows: [] };
    if (address && any.length) {
      try {
        const p = await geocodeAddress(address);
        if (p?.precise) point = { lat: p.lat, lng: p.lng };
        else pointNote = p ? 'Google could only place the address roughly, so the zip was used.' : 'Google did not find the address, so the zip was used.';
      } catch (err) {
        if (isLookupNeeded(err)) throw err;
        pointNote = `The address could not be looked up, so the zip was used${err instanceof ApiError ? ` (${err.message})` : ''}.`;
      }
    }
  }
  const found = await lookup(client, map, zipRaw, { track: opts.track, trackValue: trackProperty ? row[trackProperty] : null, point, county });
  if (map.unit === 'county') {
    if (county) countyNote = found.matched ? `In ${county.name}, ${county.state}.` : `${county.name}, ${county.state} is not in a territory.`;
  } else if (found.matchedBy === 'point') pointNote = 'Placed by its address, inside a drawn shape.';
  else if (point) pointNote = 'The address is outside every drawn shape, so the zip was used.';
  const base = {
    matchedBy: found.matchedBy, lat: point?.lat ?? null, lng: point?.lng ?? null, address, county: county?.name ?? null, countyState: county?.state ?? null,
    source, sourceId: opts.sourceId ?? null, objectTypeId: obj.object_type_id, recordId, recordName: rec.name, zipRaw, zip: found.zip, matched: found.matched,
    territoryId: found.territory?.id ?? null, territoryName: found.territory?.name ?? null, track: found.track, fallback: found.fallback,
    previousOwner: rec.owner, bookingPageId: found.route?.bookingPageId ?? null as string | null
  };
  const result = async (status: RouteResult['status'], owner: string | null, reason: string | null, rotationId: number | null = null): Promise<RouteResult> => {
    const id = await logRoute(client, map.id, { ...base, status, owner, reason, rotationId });
    return {
      id, status, zip: found.zip, matched: found.matched, territory_id: base.territoryId, territory: base.territoryName, track: found.track,
      fallback: found.fallback, owner, owner_name: canReadOwnerName(principal) ? await userName(client, owner) : null, booking_page_id: base.bookingPageId, reason
    };
  };

  // what is written with (or without) the owner: Everywhere else's stamps when
  // it is used, the territory's (which win), and city and state
  const extras = {
    ...(found.fallback || !found.territory ? map.fallbackStamps : {}), ...(found.territory?.stamps ?? {}),
    ...(await addressFill(client, map.fillAddress ? group : null, obj, row, found.zip))
  };
  const write = async (properties: Record<string, unknown>): Promise<string | null> => {
    const keys = Object.keys(properties);
    if (!keys.length) return null;
    // The generic writer reports hidden and read-only fields as validation errors.
    // For explicit routing these are authorization failures, not stamp errors.
    if (interactive && keys.some((key) => {
      const prop = getProperty(obj, key);
      return prop && propertyAccess(principal, prop) !== 'full';
    })) throw forbidden('Your role cannot write the fields needed for territory routing.');
    await client.query('savepoint territory_route');
    const { rows: was } = await client.query("select current_setting('crm.source', true) as source");
    try {
      await client.query("select set_config('crm.source', 'territory', true)");
      await updateRecord(client, obj, principal, recordId, properties);
      await client.query("select set_config('crm.source', $1, true)", [was[0].source ?? '']);
      return null;
    } catch (err) {
      await client.query('rollback to savepoint territory_route');
      const mapped = err instanceof ApiError ? err : interactive ? fromPg(err) : null;
      if (interactive && mapped && [401, 403, 404].includes(mapped.status)) throw err;
      return err instanceof ApiError ? err.message : 'The record could not be changed.';
    }
  };

  // The owner with the stamps and address in one edit. If that is refused (a
  // stamp that no longer fits its property), the owner is still written on
  // its own, and the log says what was left out.
  let leftOut: string | null = null;
  const writeOwner = async (owner: string): Promise<string | null> => {
    const failed = await write({ ...extras, owner });
    if (!failed || !Object.keys(extras).length) return failed;
    const alone = await write({ owner });
    if (!alone) leftOut = `The territory's stamps were not written: ${failed}`;
    return alone;
  };
  const notes = (...parts: (string | null)[]) => [...parts, leftOut].filter(Boolean).join(' ') || null;

  const zipOnly = found.matchedBy === 'point' ? null : !zipRaw ? 'No zip on the record.' : !found.zip ? 'The zip is not a postal code.' : !found.matched ? 'The map does not know this zip.' : null;
  const zipNote = map.unit === 'county' ? countyNote : [pointNote, zipOnly].filter(Boolean).join(' ') || null;

  if (keepsOwner(map.reroute, rec.owner, opts.force)) {
    const failed = await write(extras);
    if (failed) return result('error', rec.owner, failed);
    return result('kept_existing', rec.owner, 'Already had an owner.');
  }
  if (!found.route || (found.route.userId === null && found.route.rotationId === null)) {
    const failed = await write(extras);
    if (failed) return result('error', null, failed);
    return result('no_route', null, [zipNote, found.route ? 'The route has a booking page but no owner.' : 'No route for this track, and no fallback.'].filter(Boolean).join(' '));
  }

  if (found.route.userId !== null) {
    const failed = await writeOwner(found.route.userId);
    if (failed) return result('error', null, failed);
    return result('assigned', found.route.userId, notes(zipNote));
  }

  // an owner rotation: its own rules pick, and its log gets the record too
  const rotation = await loadRotation(client, String(found.route.rotationId), true).catch(() => null);
  if (!rotation) {
    const failed = await write(extras);
    if (failed) return result('error', null, failed);
    return result('no_route', null, 'The route points at an owner rotation that was archived.', found.route.rotationId);
  }
  // the map already decided the owner is replaced, so the rotation does not keep it
  const pick = pickMember({ ...rotation, skipIfOwned: false }, rotation.members, { now: new Date(), currentOwner: null });
  const rlog = {
    source: 'territory' as const, sourceId: String(map.id), objectTypeId: obj.object_type_id, recordId, recordName: rec.name,
    previousOwner: rec.owner, skipped: pick.skipped, boosted: pick.boosted
  };
  if (pick.status !== 'assigned' || !pick.member) {
    const reason = pick.status === 'paused' ? (rotation.pauseReason ? `The rotation is paused: ${rotation.pauseReason}` : 'The rotation is paused.')
      : 'Nobody in the rotation can take it (off, on time off, or no share).';
    await logAssignment(client, rotation.id, { ...rlog, owner: null, memberId: null, status: pick.status === 'paused' ? 'paused' : 'no_members', reason });
    const failed = await write(extras);
    if (failed) return result('error', null, failed, rotation.id);
    return result('no_route', null, reason, rotation.id);
  }
  const owner = pick.member.userId;
  // a rotation offers the booking page of the member it picked
  base.bookingPageId = found.route.memberPages?.[owner] ?? null;
  const failed = await writeOwner(owner);
  if (failed) {
    await logAssignment(client, rotation.id, { ...rlog, owner: null, memberId: pick.member.id, status: 'error', reason: failed });
    return result('error', null, failed, rotation.id);
  }
  await advance(client, rotation, pick);
  await logAssignment(client, rotation.id, { ...rlog, owner, memberId: pick.member.id, status: 'assigned', reason: pickReason(pick) });
  return result('assigned', owner, notes(zipNote, `From the rotation "${rotation.name}".`), rotation.id);
}

interface LogRow {
  source: Source;
  sourceId: string | null;
  objectTypeId: string;
  recordId: string | null;
  recordName: string | null;
  zipRaw: string | null;
  zip: string | null;
  matched: boolean;
  territoryId: number | null;
  territoryName: string | null;
  track: string;
  fallback: boolean;
  status: RouteResult['status'];
  previousOwner: string | null;
  owner: string | null;
  rotationId: number | null;
  bookingPageId: string | null;
  reason: string | null;
  matchedBy: 'point' | 'zip' | 'county' | null;
  lat: number | null;
  lng: number | null;
  address: string | null;
  county: string | null;
  countyState: string | null;
}

async function logRoute(db: Db, map: number, r: LogRow): Promise<number> {
  const { rows } = await db.query(
    `insert into auth.territory_assignments (map_id, source, source_id, object_type_id, record_id, record_name, zip_raw, zip, matched, territory_id,
       territory_name, track, fallback, status, previous_owner, owner, rotation_id, booking_page_id, reason, matched_by, lat, lng, address, county, county_state)
     values ($1, $2, $3, $4, $5, left($6, 300), left($7, 100), $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, left($19, 1000), $20, $21, $22, left($23, 500), left($24, 120), $25) returning id`,
    [map, r.source, r.sourceId, r.objectTypeId, r.recordId, r.recordName, r.zipRaw, r.zip, r.matched, r.territoryId, r.territoryName, r.track,
      r.fallback, r.status, r.previousOwner, r.owner, r.rotationId, r.bookingPageId, r.reason, r.matchedBy, r.lat, r.lng, r.address, r.county, r.countyState]
  );
  return Number(rows[0].id);
}

// ---- records written outside a form -------------------------------------------

// The map that routes an object's records on its own, if any (30 second cache).
let autoMaps: { at: number; byObject: Map<string, { id: string; keyProperty: string; reroute: Reroute; useAddress: boolean; unit: string }> } | null = null;

export function forgetAutoMaps(): void {
  autoMaps = null;
}

async function autoMapFor(objectTypeId: string) {
  if (!autoMaps || Date.now() - autoMaps.at > 30_000) {
    const { rows } = await pool.query("select id, object_type_id, key_property, reroute, use_address, unit from auth.territory_maps where archived_at is null and reroute <> 'never'");
    autoMaps = { at: Date.now(), byObject: new Map(rows.map((r) => [r.object_type_id, { id: String(r.id), keyProperty: r.key_property, reroute: r.reroute, useAddress: r.use_address === true, unit: r.unit as string }])) };
  }
  return autoMaps.byObject.get(objectTypeId) ?? null;
}

afterWrite(async (client, obj, principal, id, written, existing) => {
  if (quiet.has(client)) return;
  const map = await autoMapFor(obj.object_type_id);
  if (!map) return;
  // a county map, and a map that routes by address, also watch the street, city and state
  let watched = [map.keyProperty];
  const byAddress = map.useAddress || map.unit === 'county';
  let street: string | undefined;
  if (byAddress) {
    const groups = (await loadSettings()).groups ?? DEFAULT_GROUPS;
    const g = groups.find((x) => x.object === obj.api_name && x.postal_code === map.keyProperty);
    if (g) watched = [map.keyProperty, g.street_1, g.city, g.province].filter((x): x is string => !!x);
    street = g?.street_1;
  }
  if (!watched.some((w) => written.includes(w))) return;
  const { rows } = await client.query(`select to_jsonb(t) as row from crm.${obj.object_type_id} t where t.${obj.id_column} = $1`, [id]);
  const now = (rows[0]?.row ?? {}) as Record<string, unknown>;
  const zip = normalizeZip(plainValue(now[map.keyProperty]));
  // a record with no zip (or one that was cleared) is left alone; a county map
  // can also place a record by its street address
  if (!zip && !(map.unit === 'county' && street && plainValue(now[street]))) return;
  // an edit: only when the zip or the address itself changed
  const same = (w: string) => (w === map.keyProperty
    ? zip === normalizeZip(plainValue(existing![w]))
    : plainValue(now[w]) === plainValue(existing![w]));
  if (existing && watched.every(same)) return;
  // the routing edit below does not write the zip, so it does not come back here
  try {
    await routeRecord(client, principal, map.id, id, 'record');
  } catch (err) {
    // the transaction will start again with the answer (lookups.ts); the other
    // records in it first say what they need too
    if (!isLookupNeeded(err)) throw err;
  }
});
