// Territories API (Settings -> Territories, n8n, the MCP). Managing and
// reading maps needs the Owner rotations permission, the same one that
// manages rotations. Routing a record needs write scope and edit access to that
// record, without the Owner rotations permission.

import type { FastifyInstance } from 'fastify';
import { pool, withTx, type Db } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { withTxAndLookups } from '../lookups.js';
import { countyAt, geocodeAddress, geocodeZip, zipsAround } from '../address.js';
import { requireScope, type Principal } from '../auth.js';
import { getObject, type ObjectDef } from '../registry.js';
import { canManage, canRead } from '../rotations/routes.js';
import { pointInGeometry, readGeometry } from './compile.js';
import { countyKey, normalizeZip, stateKey, type Track, type TrackRule } from './resolve.js';
import { bookingKey, countyOf, forgetAutoMaps, loadMap, lookup, mapId, routeRecord, type County, type Source, type TerritoryMap } from './service.js';

const NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;
const USER_ID_RE = /^[0-9a-f]{10}$/;
const FIPS_RE = /^[0-9]{5}$/;
const MAX_TERRITORIES = 500;
const MAX_IMPORT = 50_000;
// the most zips one lasso can pick
const MAX_WITHIN = 5000;
// The web lasso sends up to 300 corners plus the closing position.
const MAX_LASSO_POSITIONS = 301;
const MAX_LASSO_CANDIDATES = 50_000;
// About 20,000 zips in the box around a loop with every corner used.
const MAX_LASSO_EDGE_CHECKS = 6_000_000;

function readText(v: unknown, field: string, max: number): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw badRequest(`${field} must be text`, { field });
  const t = v.trim();
  if (t.length > max) throw badRequest(`${field} can be at most ${max} characters`, { field });
  return t || null;
}

function readId(v: unknown, what: string): string {
  const s = String(v ?? '');
  if (!/^\d{1,18}$/.test(s)) throw notFound(`${what} not found`);
  return s;
}

function sourceOf(p: Principal): Source {
  return p.channel === 'mcp' ? 'mcp' : p.session ? 'ui' : 'api';
}

function readTracks(raw: unknown): Track[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) throw badRequest('tracks must list 1 to 10 tracks', { field: 'tracks' });
  const out: Track[] = [];
  for (const t of raw as Record<string, unknown>[]) {
    const key = typeof t?.key === 'string' ? t.key.trim().toLowerCase() : '';
    if (!NAME_RE.test(key)) throw badRequest('a track key is lowercase letters, digits and underscores, starting with a letter', { field: 'tracks' });
    if (out.some((o) => o.key === key)) throw badRequest(`the track "${key}" is listed twice`, { field: 'tracks' });
    out.push({ key, label: readText(t.label, 'track label', 60) ?? key });
  }
  return out;
}

function readRules(raw: unknown, tracks: Track[]): TrackRule[] {
  if (!Array.isArray(raw) || raw.length > 50) throw badRequest('track_rules must be a list of at most 50 rules', { field: 'track_rules' });
  return (raw as Record<string, unknown>[]).map((r) => {
    const value = readText(r?.value, 'rule value', 200);
    if (!value) throw badRequest('each track rule needs a value', { field: 'track_rules' });
    if (typeof r.track !== 'string' || !tracks.some((t) => t.key === r.track)) throw badRequest(`the rule for "${value}" names a track the map does not have`, { field: 'track_rules' });
    return { value, track: r.track };
  });
}

// The object a map routes: it needs an owner, and the zip property must be text.
async function checkObject(objectKey: string, keyProperty: string, trackProperty: string | null): Promise<ObjectDef> {
  const obj = await getObject(objectKey);
  if (!obj.byName.get('owner')) throw badRequest(`${obj.label_plural} have no owner, so a territory map cannot route them`, { field: 'object' });
  const key = obj.byName.get(keyProperty);
  if (!key || key.type !== 'text') throw badRequest(`"${keyProperty}" is not a text property of ${obj.label_plural.toLowerCase()}`, { field: 'key_property' });
  if (trackProperty && !obj.byName.get(trackProperty)) throw badRequest(`"${trackProperty}" is not a property of ${obj.label_plural.toLowerCase()}`, { field: 'track_property' });
  return obj;
}

function readStamps(raw: unknown, obj: ObjectDef, map: { keyProperty: string }): Record<string, unknown> {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('stamps must map property names to values', { field: 'stamps' });
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const prop = obj.byName.get(k.toLowerCase());
    if (!prop) throw badRequest(`"${k}" is not a property of ${obj.label_plural.toLowerCase()}`, { field: 'stamps' });
    if (prop.api_name === 'owner' || prop.api_name === map.keyProperty) throw badRequest(`"${k}" cannot be stamped: the map sets the owner and reads the zip itself`, { field: 'stamps' });
    if (v === null || v === '') continue;
    out[prop.api_name] = v;
  }
  if (Object.keys(out).length > 20) throw badRequest('a territory can stamp at most 20 properties', { field: 'stamps' });
  return out;
}

// One map as the API shows it: its territories with their routes and what
// they are made of, the fallback routes, and what needs attention.
async function mapOut(db: Db, m: TerritoryMap) {
  const obj = await getObject(m.objectTypeId);
  const { rows: counts } = await db.query(
    `select territory_id, count(*)::int as n from auth.territory_zips where map_id = $1 group by territory_id`, [m.id]);
  const { rows: counties } = await db.query(
    'select territory_id, name, state, place_id from auth.territory_map_counties where map_id = $1 order by state, name', [m.id]);
  const { rows: users } = await db.query(
    `select pc_0000_id as id, name, record_status = 'active' as active from crm.pc_0000 where pc_0000_id = any ($1)`, [m.routes.map((r) => r.userId).filter(Boolean)]);
  const { rows: rotations } = await db.query(
    'select id, name, archived_at is not null as archived from auth.owner_rotations where id = any ($1)', [m.routes.map((r) => r.rotationId).filter((x) => x !== null)]);
  const pageIds = m.routes.flatMap((r) => [r.bookingPageId, ...Object.values(r.memberPages ?? {})]).filter(Boolean);
  const { rows: pages } = await db.query(
    `select pc_0054_id as id, coalesce(nullif(public_name, ''), name) as name, status[1] as status, host[1] as host, rotation_id,
            cardinality(array_remove(coalesce(co_hosts, '{}'), '')) > 0 as shared, record_status = 'active' as active
     from crm.pc_0054 where pc_0054_id = any ($1)`, [pageIds]);
  const { rows: members } = await db.query(
    `select m.rotation_id, m.user_id, u.name from auth.owner_rotation_members m left join crm.pc_0000 u on u.pc_0000_id = m.user_id
     where m.rotation_id = any ($1) order by m.position, m.id`, [m.routes.map((r) => r.rotationId).filter((x) => x !== null)]);
  const { rows: stats } = await db.query(
    `select count(*) filter (where created_at >= now() - interval '30 days')::int as month,
            count(*) filter (where created_at >= now() - interval '30 days' and not matched and (zip is not null or county is not null))::int as unmatched,
            max(created_at) as last_at
     from auth.territory_assignments where map_id = $1`, [m.id]);
  const trackLabel = (k: string) => m.tracks.find((t) => t.key === k)?.label ?? k;
  const warnings: { territory_id: number | null; track: string; message: string }[] = [];
  const routeOut = (territoryId: number | null) => m.tracks.map((t) => {
    const r = m.routes.find((x) => x.territoryId === territoryId && x.track === t.key);
    const user = r?.userId ? users.find((u) => u.id === r.userId) : null;
    const rotation = r?.rotationId != null ? rotations.find((x) => Number(x.id) === r.rotationId) : null;
    const page = r?.bookingPageId ? pages.find((x) => x.id === r.bookingPageId) : null;
    const warn = (message: string) => warnings.push({ territory_id: territoryId, track: t.key, message });
    if (r?.userId && (!user || !user.active)) warn(`${trackLabel(t.key)}: the owner is no longer an active user.`);
    if (r?.rotationId != null && (!rotation || rotation.archived)) warn(`${trackLabel(t.key)}: the owner rotation was archived.`);
    if (r?.bookingPageId && (!page || !page.active)) warn(`${trackLabel(t.key)}: the booking page was archived.`);
    else if (page && page.status !== 'published') warn(`${trackLabel(t.key)}: the booking page is not published, so leads are not offered it.`);
    else if (page && (page.rotation_id || page.shared)) warn(`${trackLabel(t.key)}: the booking page is shared by several people. Pick a one-on-one page of the owner.`);
    else if (page && r?.userId && page.host !== r.userId) warn(`${trackLabel(t.key)}: the booking page's host is not the owner.`);
    // a rotation: one-on-one page per member, all or none
    const inRotation = r?.rotationId != null ? members.filter((x) => Number(x.rotation_id) === r.rotationId) : [];
    const memberPages = r?.memberPages ?? {};
    if (r?.rotationId != null && Object.keys(memberPages).length) {
      for (const mem of inRotation) {
        const mp = memberPages[mem.user_id];
        const pg = mp ? pages.find((x) => x.id === mp) : null;
        const who = mem.name || 'A member';
        if (!mp) warn(`${trackLabel(t.key)}: ${who} has no booking page, so their leads are not offered one.`);
        else if (!pg || !pg.active) warn(`${trackLabel(t.key)}: ${who}'s booking page was archived.`);
        else if (pg.status !== 'published') warn(`${trackLabel(t.key)}: ${who}'s booking page is not published, so leads are not offered it.`);
        else if (pg.host !== mem.user_id || pg.rotation_id || pg.shared) warn(`${trackLabel(t.key)}: ${who}'s booking page is not their own one-on-one page.`);
      }
    }
    return {
      track: t.key,
      user_id: r?.userId ?? null, user_name: user?.name ?? null,
      rotation_id: r?.rotationId ?? null, rotation_name: rotation?.name ?? null,
      booking_page_id: r?.bookingPageId ?? null, booking_page_name: page?.name ?? null, booking_page_status: page?.status ?? null,
      member_pages: inRotation.map((mem) => {
        const mp = memberPages[mem.user_id] ?? null;
        return { user_id: mem.user_id as string, user_name: (mem.name as string | null) ?? null, booking_page_id: mp, booking_page_name: mp ? pages.find((x) => x.id === mp)?.name ?? null : null };
      })
    };
  });
  const territories = m.territories.map((t) => {
    const c = counts.find((x) => Number(x.territory_id) === t.id);
    return {
      id: t.id, name: t.name, stamps: t.stamps, color: t.color, position: t.position,
      zip_count: c?.n ?? 0,
      counties: counties.filter((x) => Number(x.territory_id) === t.id).map((x) => ({ name: x.name as string, state: x.state as string })),
      routes: routeOut(t.id)
    };
  });
  const fallback = routeOut(null);
  for (const t of m.tracks) {
    if (!fallback.some((r) => r.track === t.key && (r.user_id || r.rotation_id !== null))) {
      warnings.push({ territory_id: null, track: t.key, message: `${t.label}: nobody takes leads from everywhere else, so they get no owner.` });
    }
  }
  return {
    id: m.id, name: m.name, unit: m.unit, object: obj.api_name, object_label: obj.label_plural, key_property: m.keyProperty,
    tracks: m.tracks, track_property: m.trackProperty, track_rules: m.trackRules, reroute: m.reroute, fill_address: m.fillAddress, use_address: m.useAddress,
    notify_users: m.notifyUsers, territories, fallback, fallback_stamps: m.fallbackStamps, warnings,
    zip_count: counts.reduce((s, c) => s + c.n, 0), county_count: counties.length,
    records_last_30_days: stats[0].month, unmatched_last_30_days: stats[0].unmatched,
    last_record_at: stats[0].last_at ? new Date(stats[0].last_at).toISOString() : null
  };
}

const friendly = (err: unknown): never => {
  const e = err as { constraint?: string };
  if (e?.constraint === 'territory_maps_auto_idx') {
    throw badRequest('Another territory map already routes these records on its own. Set one of them to route from forms and the API only.', { field: 'reroute' });
  }
  if (e?.constraint === 'territories_name_idx') throw badRequest('This map already has a territory with that name.', { field: 'name' });
  throw err;
};

interface ZipRow { zip: string; territory: string | null; city: string | null; county: string | null; county_fips: string | null; state: string | null; kind: string | null; lat: number | null; lng: number | null }

function readZipRows(raw: unknown): { rows: ZipRow[]; bad: string[] } {
  if (!Array.isArray(raw)) throw badRequest('rows must be a list', { field: 'rows' });
  if (raw.length > MAX_IMPORT) throw badRequest(`At most ${MAX_IMPORT.toLocaleString('en-US')} zips at a time.`, { field: 'rows' });
  const rows = new Map<string, ZipRow>();
  const bad: string[] = [];
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const num = (v: unknown, limit: number) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
  };
  for (const r of raw as (Record<string, unknown> | string)[]) {
    const o = typeof r === 'string' ? { zip: r } : r ?? {};
    const zip = normalizeZip((o as Record<string, unknown>).zip);
    if (!zip) {
      if (bad.length < 50) bad.push(String((o as Record<string, unknown>).zip ?? ''));
      continue;
    }
    const x = o as Record<string, unknown>;
    const kind = typeof x.kind === 'string' ? x.kind.trim().toLowerCase().replace(/\s+/g, '_') : '';
    const fips = typeof x.county_fips === 'string' && FIPS_RE.test(x.county_fips.trim()) ? x.county_fips.trim() : null;
    rows.set(zip, {
      zip, territory: text(x.territory, 120), city: text(x.city, 120), county: text(x.county, 120), county_fips: fips, state: text(x.state, 3),
      kind: ['standard', 'po_box', 'unique'].includes(kind) ? kind : null, lat: num(x.lat, 90), lng: num(x.lng, 180)
    });
  }
  return { rows: [...rows.values()], bad };
}

// what is known about each zip, kept where the import says more than we had
async function saveReference(c: Db, rows: ZipRow[], source: 'import' | 'geocoding' | 'map'): Promise<void> {
  const known = rows.filter((r) => r.city || r.county || r.county_fips || r.state || r.kind || (r.lat !== null && r.lng !== null));
  if (!known.length) return;
  await c.query(
    `insert into auth.zip_reference (zip, city, county, county_fips, state, kind, lat, lng, source)
     select x.zip, x.city, x.county, x.county_fips, x.state, x.kind, x.lat, x.lng, $2
     from jsonb_to_recordset($1::jsonb) as x (zip text, city text, county text, county_fips text, state text, kind text, lat double precision, lng double precision)
     on conflict (zip) do update set city = coalesce(excluded.city, auth.zip_reference.city), county = coalesce(excluded.county, auth.zip_reference.county),
       county_fips = coalesce(excluded.county_fips, auth.zip_reference.county_fips), state = coalesce(excluded.state, auth.zip_reference.state),
       kind = coalesce(excluded.kind, auth.zip_reference.kind), lat = coalesce(excluded.lat, auth.zip_reference.lat),
       lng = coalesce(excluded.lng, auth.zip_reference.lng), updated_at = now()`,
    [JSON.stringify(known), source]);
}

// The log, newest first, with what happened to each owner since.
async function assignmentLog(db: Db, id: string, q: { before?: string; status?: string; limit?: string; unmatched?: string }) {
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
  const params: unknown[] = [id];
  const where = ['a.map_id = $1'];
  if (q.before) {
    if (!/^\d{1,18}$/.test(q.before)) throw badRequest('before must be a log id', { field: 'before' });
    params.push(q.before);
    where.push(`a.id < $${params.length}`);
  }
  if (q.status) {
    if (!['assigned', 'kept_existing', 'no_route', 'error'].includes(q.status)) throw badRequest('unknown status', { field: 'status' });
    params.push(q.status);
    where.push(`a.status = $${params.length}`);
  }
  if (q.unmatched === 'true') where.push('not a.matched');
  const { rows } = await db.query(
    `select a.*, u.name as owner_name, pu.name as previous_owner_name, o.api_name as object, o.label_singular as object_label,
            f.name as form_name, r.name as rotation_name, b.name as booking_page_name,
            h.changed_at as owner_changed_at, h.changed_by as owner_changed_by, h.new_value as owner_now, cu.name as owner_now_name
     from auth.territory_assignments a
     join meta.pc_0001 o on o.object_type_id = a.object_type_id
     left join crm.pc_0000 u on u.pc_0000_id = a.owner
     left join crm.pc_0000 pu on pu.pc_0000_id = a.previous_owner
     left join crm.pc_0052 f on a.source = 'form' and f.pc_0052_id = a.source_id
     left join auth.owner_rotations r on r.id = a.rotation_id
     left join crm.pc_0054 b on b.pc_0054_id = a.booking_page_id
     left join lateral (
       select rh.changed_at, rh.changed_by, rh.new_value from meta.record_history rh
       where rh.object_type_id = a.object_type_id and rh.record_id = a.record_id and rh.property = 'owner'
         and rh.changed_at > a.created_at + interval '2 seconds'
       order by rh.id desc limit 1
     ) h on a.record_id is not null and a.status = 'assigned'
     left join crm.pc_0000 cu on cu.pc_0000_id = (h.new_value ->> 0)
     where ${where.join(' and ')}
     order by a.id desc limit ${limit + 1}`,
    params
  );
  const more = rows.length > limit;
  return {
    results: rows.slice(0, limit).map((r) => {
      const now = r.owner_changed_at ? ((r.owner_now as string[] | null)?.[0] ?? null) : null;
      return {
        id: Number(r.id), created_at: new Date(r.created_at).toISOString(), source: r.source, source_id: r.source_id, form_name: r.form_name,
        object: r.object, object_label: r.object_label, record_id: r.record_id, record_name: r.record_name,
        zip_raw: r.zip_raw, zip: r.zip, matched: r.matched, territory_id: r.territory_id === null ? null : Number(r.territory_id),
        territory: r.territory_name, track: r.track, fallback: r.fallback, status: r.status,
        previous_owner: r.previous_owner, previous_owner_name: r.previous_owner_name, owner: r.owner, owner_name: r.owner_name,
        rotation_id: r.rotation_id === null ? null : Number(r.rotation_id), rotation_name: r.rotation_name,
        booking_page_id: r.booking_page_id, booking_page_name: r.booking_page_name, reason: r.reason,
        matched_by: r.matched_by, lat: r.lat, lng: r.lng, address: r.address, county: r.county, county_state: r.county_state,
        owner_changed: r.owner_changed_at && now !== r.owner
          ? { at: new Date(r.owner_changed_at).toISOString(), to: now, to_name: r.owner_now_name, by: r.owner_changed_by } : null
      };
    }),
    next_before: more ? Number(rows[limit - 1].id) : null
  };
}

interface CountyRow { name: string; state: string; key: string; place_id: string | null; lat: number | null; lng: number | null }

function readCounties(raw: unknown): CountyRow[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 500) throw badRequest('counties must list 1 to 500 counties', { field: 'counties' });
  const out = new Map<string, CountyRow>();
  const coord = (v: unknown, limit: number) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : null);
  for (const x of raw as Record<string, unknown>[]) {
    const name = readText(x?.name, 'county name', 120);
    const key = countyKey(name);
    const state = stateKey(x?.state);
    if (!name || !key || !state) throw badRequest('each county needs its name and its state code, such as "Alameda County" and "CA"', { field: 'counties' });
    const place = typeof x.place_id === 'string' && x.place_id && x.place_id.length <= 300 ? x.place_id : null;
    out.set(`${state}|${key}`, { name, state, key, place_id: place, lat: coord(x.lat, 90), lng: coord(x.lng, 180) });
  }
  return [...out.values()];
}

// Every change and read, shared by the REST routes and the MCP tools.
export const territoryOps = {
  async list(p: Principal) {
    canRead(p);
    const { rows } = await pool.query(
      `select m.id, m.name, m.object_type_id, m.reroute, m.unit,
              (select count(*)::int from auth.territory_map_counties k where k.map_id = m.id) as counties,
              (select count(*)::int from auth.territories t where t.map_id = m.id) as territories,
              (select count(*)::int from auth.territory_zips z where z.map_id = m.id) as zips,
              (select count(*)::int from auth.territory_assignments a where a.map_id = m.id and a.created_at >= now() - interval '30 days') as records
       from auth.territory_maps m where m.archived_at is null order by lower(m.name), m.id`);
    const out = [];
    for (const r of rows) {
      const obj = await getObject(r.object_type_id);
      out.push({ id: Number(r.id), name: r.name as string, unit: r.unit as string, county_count: r.counties as number, object: obj.api_name, object_label: obj.label_plural, reroute: r.reroute as string,
        territory_count: r.territories as number, zip_count: r.zips as number, records_last_30_days: r.records as number });
    }
    return out;
  },

  async get(p: Principal, rawId: unknown) {
    canRead(p);
    return mapOut(pool, await loadMap(pool, mapId(rawId)));
  },

  async create(p: Principal, b: Record<string, unknown>) {
    canManage(p);
    const name = readText(b.name, 'name', 120);
    if (!name) throw badRequest('Give the map a name.', { field: 'name' });
    const keyProperty = typeof b.key_property === 'string' && b.key_property ? b.key_property.toLowerCase() : 'address_postalcode';
    const trackProperty = typeof b.track_property === 'string' && b.track_property ? b.track_property.toLowerCase() : null;
    const obj = await checkObject(typeof b.object === 'string' && b.object ? b.object : 'contacts', keyProperty, trackProperty);
    const tracks = b.tracks === undefined ? [{ key: 'default', label: 'Default' }] : readTracks(b.tracks);
    const rules = b.track_rules === undefined ? [] : readRules(b.track_rules, tracks);
    const reroute = b.reroute === undefined ? 'never' : b.reroute;
    if (reroute !== 'never' && reroute !== 'if_unowned' && reroute !== 'always') throw badRequest('reroute must be never, if_unowned or always', { field: 'reroute' });
    const unit = b.unit === undefined ? 'zip' : b.unit;
    if (unit !== 'zip' && unit !== 'county') throw badRequest('unit must be zip or county', { field: 'unit' });
    return withTx({ principal: p }, async (c) => {
      const { rows } = await c.query(
        `insert into auth.territory_maps (name, object_type_id, key_property, tracks, track_property, track_rules, reroute, fill_address, created_by, unit)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [name, obj.object_type_id, keyProperty, JSON.stringify(tracks), trackProperty, JSON.stringify(rules), reroute, b.fill_address !== false, p.actor, unit]
      ).catch(friendly);
      forgetAutoMaps();
      return mapOut(c, await loadMap(c, String(rows[0].id)));
    });
  },

  async update(p: Principal, rawId: unknown, b: Record<string, unknown>) {
    canManage(p);
    const id = mapId(rawId);
    return withTx({ principal: p }, async (c) => {
      const before = await loadMap(c, id, true);
      const sets: string[] = [];
      const params: unknown[] = [id];
      const set = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
      if (b.name !== undefined) {
        const name = readText(b.name, 'name', 120);
        if (!name) throw badRequest('Give the map a name.', { field: 'name' });
        set('name', name);
      }
      const keyProperty = typeof b.key_property === 'string' && b.key_property ? b.key_property.toLowerCase() : before.keyProperty;
      const trackProperty = b.track_property === undefined ? before.trackProperty
        : typeof b.track_property === 'string' && b.track_property ? b.track_property.toLowerCase() : null;
      await checkObject(before.objectTypeId, keyProperty, trackProperty);
      if (b.key_property !== undefined) set('key_property', keyProperty);
      if (b.track_property !== undefined) set('track_property', trackProperty);
      const tracks = b.tracks === undefined ? before.tracks : readTracks(b.tracks);
      if (b.tracks !== undefined) {
        set('tracks', JSON.stringify(tracks));
        // routes of tracks that were removed go with them
        await c.query('delete from auth.territory_routes where map_id = $1 and not (track = any ($2))', [id, tracks.map((t) => t.key)]);
      }
      if (b.track_rules !== undefined || b.tracks !== undefined) {
        const rules = b.track_rules === undefined ? before.trackRules.filter((r) => tracks.some((t) => t.key === r.track)) : readRules(b.track_rules, tracks);
        set('track_rules', JSON.stringify(rules));
      }
      if (b.reroute !== undefined) {
        if (b.reroute !== 'never' && b.reroute !== 'if_unowned' && b.reroute !== 'always') throw badRequest('reroute must be never, if_unowned or always', { field: 'reroute' });
        set('reroute', b.reroute);
      }
      if (b.unit !== undefined && b.unit !== before.unit) {
        if (b.unit !== 'zip' && b.unit !== 'county') throw badRequest('unit must be zip or county', { field: 'unit' });
        // a map is all zips or all counties, so it can only switch while it is empty
        const { rows: has } = await c.query(
          'select exists (select 1 from auth.territory_zips where map_id = $1) or exists (select 1 from auth.territory_map_counties where map_id = $1) as any', [id]);
        if (has[0].any) {
          throw badRequest(`This map already has ${before.unit === 'zip' ? 'zips' : 'counties'} on it. Take them off first, or make a new map.`, { field: 'unit' });
        }
        set('unit', b.unit);
      }
      if (b.use_address !== undefined) {
        if (typeof b.use_address !== 'boolean') throw badRequest('use_address must be true or false', { field: 'use_address' });
        set('use_address', b.use_address);
      }
      if (b.fill_address !== undefined) {
        if (typeof b.fill_address !== 'boolean') throw badRequest('fill_address must be true or false', { field: 'fill_address' });
        set('fill_address', b.fill_address);
      }
      if (b.fallback_stamps !== undefined) {
        const obj = await getObject(before.objectTypeId);
        set('fallback_stamps', JSON.stringify(readStamps(b.fallback_stamps, obj, { keyProperty })));
      }
      if (b.notify_users !== undefined) {
        if (!Array.isArray(b.notify_users) || !b.notify_users.every((u) => typeof u === 'string' && USER_ID_RE.test(u))) throw badRequest('notify_users must be a list of user ids', { field: 'notify_users' });
        set('notify_users', b.notify_users);
      }
      if (sets.length) await c.query(`update auth.territory_maps set ${sets.join(', ')}, updated_at = now() where id = $1`, params).catch(friendly);
      forgetAutoMaps();
      return mapOut(c, await loadMap(c, id));
    });
  },

  // archived, not deleted: the log stays; forms that use it stop routing
  async archive(p: Principal, rawId: unknown) {
    canManage(p);
    const id = mapId(rawId);
    await withTx({ principal: p }, async (c) => {
      await loadMap(c, id, true);
      await c.query('update auth.territory_maps set archived_at = now(), updated_at = now() where id = $1', [id]);
    });
    forgetAutoMaps();
    return { archived: true };
  },

  // create (no id) or change one territory
  async saveTerritory(p: Principal, rawId: unknown, rawTid: unknown, b: Record<string, unknown>) {
    canManage(p);
    const id = mapId(rawId);
    return withTx({ principal: p }, async (c) => {
      const map = await loadMap(c, id, true);
      const obj = await getObject(map.objectTypeId);
      const name = b.name === undefined ? undefined : readText(b.name, 'name', 120);
      if (b.name !== undefined && !name) throw badRequest('Give the territory a name.', { field: 'name' });
      const stamps = b.stamps === undefined ? undefined : readStamps(b.stamps, obj, map);
      const color = b.color === undefined ? undefined : b.color === null || b.color === '' ? null : String(b.color);
      if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw badRequest('color must be a hex colour such as #3366cc', { field: 'color' });
      if (rawTid === null || rawTid === undefined) {
        if (!name) throw badRequest('Give the territory a name.', { field: 'name' });
        if (map.territories.length >= MAX_TERRITORIES) throw badRequest(`A map can have at most ${MAX_TERRITORIES} territories.`, { field: 'name' });
        const position = map.territories.reduce((mx, t) => Math.max(mx, t.position), 0) + 1;
        await c.query('insert into auth.territories (map_id, name, stamps, color, position) values ($1, $2, $3, $4, $5)',
          [id, name, JSON.stringify(stamps ?? {}), color ?? null, position]).catch(friendly);
      } else {
        const tid = readId(rawTid, 'territory');
        if (!map.territories.some((t) => String(t.id) === tid)) throw notFound('territory not found');
        const sets: string[] = [];
        const params: unknown[] = [tid];
        const set = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
        if (name !== undefined) set('name', name);
        if (stamps !== undefined) set('stamps', JSON.stringify(stamps));
        if (color !== undefined) set('color', color);
        if (b.position !== undefined && Number.isInteger(b.position)) set('position', b.position);
        if (sets.length) await c.query(`update auth.territories set ${sets.join(', ')} where id = $1`, params).catch(friendly);
      }
      return mapOut(c, await loadMap(c, id));
    });
  },

  async removeTerritory(p: Principal, rawId: unknown, rawTid: unknown) {
    canManage(p);
    const id = mapId(rawId);
    const tid = readId(rawTid, 'territory');
    return withTx({ principal: p }, async (c) => {
      await loadMap(c, id, true);
      const { rowCount } = await c.query('delete from auth.territories where id = $1 and map_id = $2', [tid, id]);
      if (!rowCount) throw notFound('territory not found');
      return mapOut(c, await loadMap(c, id));
    });
  },

  // who gets a territory's records on a track (territory_id null: the fallback)
  async setRoute(p: Principal, rawId: unknown, b: Record<string, unknown>) {
    canManage(p);
    const id = mapId(rawId);
    return withTx({ principal: p }, async (c) => {
      const map = await loadMap(c, id, true);
      const territoryId = b.territory_id === null || b.territory_id === undefined || b.territory_id === '' ? null : Number(b.territory_id);
      if (territoryId !== null && !map.territories.some((t) => t.id === territoryId)) throw notFound('territory not found');
      if (typeof b.track !== 'string' || !map.tracks.some((t) => t.key === b.track)) throw badRequest('track must be one of the map\'s tracks', { field: 'track' });
      const empty = (v: unknown) => v === null || v === undefined || v === '';
      const user = empty(b.user_id) ? null : String(b.user_id);
      const rotation = empty(b.rotation_id) ? null : String(b.rotation_id);
      const page = empty(b.booking_page_id) ? null : String(b.booking_page_id);
      if (user && rotation) throw badRequest('A route goes to one person or one owner rotation, not both.', { field: 'user_id' });
      if (user) {
        const { rows } = USER_ID_RE.test(user) ? await c.query("select 1 from crm.pc_0000 where pc_0000_id = $1 and record_status = 'active'", [user]) : { rows: [] };
        if (!rows.length) throw badRequest('user not found', { field: 'user_id' });
      }
      if (rotation) {
        const { rows } = /^\d{1,18}$/.test(rotation) ? await c.query('select 1 from auth.owner_rotations where id = $1 and archived_at is null', [rotation]) : { rows: [] };
        if (!rows.length) throw badRequest('owner rotation not found', { field: 'rotation_id' });
      }
      // territories offer one-on-one pages only: one host, no co-hosts, no owner rotation of its own
      const oneOnOne = async (pageId: string, host: string | null, field: string, who: string) => {
        const { rows } = USER_ID_RE.test(pageId) ? await c.query(
          `select host[1] as host, rotation_id, cardinality(array_remove(coalesce(co_hosts, '{}'), '')) > 0 as shared
           from crm.pc_0054 where pc_0054_id = $1 and record_status = 'active'`, [pageId]) : { rows: [] };
        if (!rows.length) throw badRequest('booking page not found', { field });
        if (rows[0].rotation_id || rows[0].shared) throw badRequest(`${who}: pick a one-on-one booking page. Round robin and group pages cannot be used for territories.`, { field });
        if (host && rows[0].host !== host) throw badRequest(`${who}: the booking page must be the owner's own page.`, { field });
      };
      const memberPages: Record<string, string> = {};
      if (rotation) {
        if (page) throw badRequest('An owner rotation takes one booking page per member (member_pages), not booking_page_id.', { field: 'booking_page_id' });
        const raw = b.member_pages ?? {};
        if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('member_pages must map user ids to booking page ids', { field: 'member_pages' });
        for (const [u, pg] of Object.entries(raw as Record<string, unknown>)) if (!empty(pg)) memberPages[u] = String(pg);
        if (Object.keys(memberPages).length) {
          const { rows: mems } = await c.query(
            `select m.user_id, u.name from auth.owner_rotation_members m left join crm.pc_0000 u on u.pc_0000_id = m.user_id where m.rotation_id = $1`, [rotation]);
          for (const u of Object.keys(memberPages)) {
            if (!mems.some((x) => x.user_id === u)) throw badRequest('member_pages names someone who is not in the owner rotation', { field: 'member_pages' });
          }
          for (const mem of mems) {
            const who = mem.name || 'A member';
            if (!memberPages[mem.user_id]) throw badRequest(`${who} needs a booking page: pick one for every member of the rotation, or none.`, { field: 'member_pages' });
            await oneOnOne(memberPages[mem.user_id], mem.user_id, 'member_pages', who);
          }
        }
      } else if (!empty(b.member_pages) && Object.keys(b.member_pages as object).length) {
        throw badRequest('member_pages is only for a route to an owner rotation', { field: 'member_pages' });
      }
      if (page) await oneOnOne(page, user, 'booking_page_id', 'Booking page');
      await c.query('delete from auth.territory_routes where map_id = $1 and coalesce(territory_id, 0) = $2 and track = $3', [id, territoryId ?? 0, b.track]);
      if (user || rotation || page) {
        await c.query('insert into auth.territory_routes (map_id, territory_id, track, user_id, rotation_id, booking_page_id, member_pages) values ($1, $2, $3, $4, $5, $6, $7)',
          [id, territoryId, b.track, user, rotation, page, JSON.stringify(memberPages)]);
      }
      return mapOut(c, await loadMap(c, id));
    });
  },

  async zips(p: Principal, rawId: unknown, q: { q?: string; territory?: string; source?: string; limit?: string; offset?: string }) {
    canRead(p);
    const id = mapId(rawId);
    await loadMap(pool, id);
    const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 5000);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const params: unknown[] = [id];
    const where = ['z.map_id = $1'];
    if (q.q?.trim()) {
      params.push(`%${q.q.trim().toLowerCase().replace(/[%_\\]/g, '\\$&')}%`);
      where.push(`(lower(z.zip) like $${params.length} or lower(coalesce(r.city, '')) like $${params.length} or lower(coalesce(r.county, '')) like $${params.length})`);
    }
    if (q.territory) {
      params.push(readId(q.territory, 'territory'));
      where.push(`z.territory_id = $${params.length}`);
    }
    if (q.source) {
      if (!['manual', 'shape', 'county'].includes(q.source)) throw badRequest('unknown source', { field: 'source' });
      params.push(q.source);
      where.push(`z.source = $${params.length}`);
    }
    const { rows } = await pool.query(
      `select z.zip, z.territory_id, t.name as territory, z.source, r.city, r.county, r.county_fips, r.state, r.kind, r.lat, r.lng, r.place_id,
              count(*) over ()::int as total
       from auth.territory_zips z join auth.territories t on t.id = z.territory_id left join auth.zip_reference r on r.zip = z.zip
       where ${where.join(' and ')} order by z.zip limit ${limit} offset ${offset}`, params);
    return {
      total: rows[0]?.total ?? 0,
      results: rows.map((r) => ({
        zip: r.zip, territory_id: Number(r.territory_id), territory: r.territory, source: r.source, city: r.city, county: r.county,
        county_fips: r.county_fips, state: r.state, kind: r.kind, lat: r.lat, lng: r.lng, place_id: r.place_id
      }))
    };
  },

  // Zips typed, pasted or imported: each row names its territory (by name), or
  // every row goes to territory_id. dry_run: say what would change, change nothing.
  async importZips(p: Principal, rawId: unknown, b: Record<string, unknown>) {
    canManage(p);
    const id = mapId(rawId);
    const { rows, bad } = readZipRows(b.rows);
    const dryRun = b.dry_run === true;
    const createMissing = b.create_territories === true;
    return withTx({ principal: p }, async (c) => {
      const map = await loadMap(c, id, true);
      if (map.unit !== 'zip') throw badRequest('This map is made of counties. Add counties to it, not zips.', { field: 'rows' });
      const fixed = b.territory_id === null || b.territory_id === undefined || b.territory_id === '' ? null : Number(b.territory_id);
      if (fixed !== null && !map.territories.some((t) => t.id === fixed)) throw notFound('territory not found');
      const byName = new Map(map.territories.map((t) => [t.name.toLowerCase(), t.id]));
      const missing = new Set<string>();
      if (fixed === null) {
        for (const r of rows) {
          if (!r.territory) throw badRequest(`The zip ${r.zip} has no territory. Give each row a territory, or pick one territory for the whole list.`, { field: 'rows' });
          if (!byName.has(r.territory.toLowerCase())) missing.add(r.territory);
        }
      }
      if (missing.size && !createMissing) {
        if (!dryRun) throw badRequest(`These territories are not on the map: ${[...missing].slice(0, 10).join(', ')}. Add them first, or let the import create them.`, { field: 'rows' });
      } else if (missing.size && !dryRun) {
        if (map.territories.length + missing.size > MAX_TERRITORIES) throw badRequest(`A map can have at most ${MAX_TERRITORIES} territories.`, { field: 'rows' });
        let position = map.territories.reduce((mx, t) => Math.max(mx, t.position), 0);
        for (const name of missing) {
          const { rows: made } = await c.query('insert into auth.territories (map_id, name, position) values ($1, $2, $3) returning id', [id, name, ++position]).catch(friendly);
          byName.set(name.toLowerCase(), Number(made[0].id));
        }
      }
      const { rows: have } = await c.query('select zip, territory_id, source from auth.territory_zips where map_id = $1 and zip = any ($2)', [id, rows.map((r) => r.zip)]);
      const current = new Map(have.map((h) => [h.zip as string, { territory: Number(h.territory_id), source: h.source as string }]));
      const target = (r: ZipRow) => fixed ?? byName.get(r.territory!.toLowerCase()) ?? null;
      let added = 0, moved = 0, unchanged = 0;
      for (const r of rows) {
        const now = current.get(r.zip);
        const to = target(r);
        if (!now) added++;
        else if (to !== null && now.territory === to) unchanged++;
        else moved++;
      }
      const summary = { rows: rows.length, added, moved, unchanged, not_zips: bad, new_territories: [...missing], applied: false };
      if (dryRun) return summary;
      const data = rows.map((r) => ({ zip: r.zip, territory_id: target(r) })).filter((r) => r.territory_id !== null);
      if (data.length) {
        await c.query(
          `insert into auth.territory_zips (map_id, zip, territory_id, source)
           select $1, x.zip, x.territory_id, 'manual' from jsonb_to_recordset($2::jsonb) as x (zip text, territory_id bigint)
           on conflict (map_id, zip) do update set territory_id = excluded.territory_id, source = 'manual'`, [id, JSON.stringify(data)]);
      }
      await saveReference(c, rows, 'import');
      return { ...summary, applied: true };
    });
  },

  async removeZips(p: Principal, rawId: unknown, raw: unknown) {
    canManage(p);
    const id = mapId(rawId);
    if (!Array.isArray(raw)) throw badRequest('zips must be a list', { field: 'zips' });
    const zips = raw.map(normalizeZip).filter((z): z is string => z !== null);
    return withTx({ principal: p }, async (c) => {
      await loadMap(c, id, true);
      const { rowCount } = await c.query('delete from auth.territory_zips where map_id = $1 and zip = any ($2)', [id, zips]);
      return { removed: rowCount ?? 0 };
    });
  },

  // the counties on a county map, with their territory
  async counties(p: Principal, rawId: unknown) {
    canRead(p);
    const id = mapId(rawId);
    await loadMap(pool, id);
    const { rows } = await pool.query(
      `select k.name, k.state, k.territory_id, t.name as territory from auth.territory_map_counties k join auth.territories t on t.id = k.territory_id
       where k.map_id = $1 order by k.state, k.name`, [id]);
    return { total: rows.length, results: rows.map((r) => ({ name: r.name as string, state: r.state as string, territory_id: Number(r.territory_id), territory: r.territory as string })) };
  },

  // Counties onto a county map: each goes to territory_id, moving from the
  // territory that had it. A county is its name as Google gives it ("Alameda
  // County") and its state code.
  async addCounties(p: Principal, rawId: unknown, b: Record<string, unknown>) {
    canManage(p);
    const id = mapId(rawId);
    const counties = readCounties(b.counties);
    return withTx({ principal: p }, async (c) => {
      const map = await loadMap(c, id, true);
      if (map.unit !== 'county') throw badRequest('This map is made of zips. Add zips to it, not counties.', { field: 'counties' });
      const tid = Number(b.territory_id);
      if (!map.territories.some((t) => t.id === tid)) throw notFound('territory not found');
      let added = 0, moved = 0, unchanged = 0;
      for (const k of counties) {
        const { rows: had } = await c.query('select territory_id from auth.territory_map_counties where map_id = $1 and state = $2 and county_key = $3', [id, k.state, k.key]);
        if (!had[0]) added++;
        else if (Number(had[0].territory_id) === tid) unchanged++;
        else moved++;
        await c.query(
          `insert into auth.territory_map_counties (map_id, state, county_key, name, territory_id, place_id, lat, lng) values ($1, $2, $3, $4, $5, $6, $7, $8)
           on conflict (map_id, state, county_key) do update set territory_id = excluded.territory_id, name = excluded.name,
             place_id = coalesce(excluded.place_id, auth.territory_map_counties.place_id), lat = coalesce(excluded.lat, auth.territory_map_counties.lat),
             lng = coalesce(excluded.lng, auth.territory_map_counties.lng)`,
          [id, k.state, k.key, k.name, tid, k.place_id, k.lat, k.lng]);
      }
      return { added, moved, unchanged };
    });
  },

  async removeCounties(p: Principal, rawId: unknown, raw: unknown) {
    canManage(p);
    const id = mapId(rawId);
    const counties = readCounties(raw);
    return withTx({ principal: p }, async (c) => {
      await loadMap(c, id, true);
      let removed = 0;
      for (const k of counties) {
        const { rowCount } = await c.query('delete from auth.territory_map_counties where map_id = $1 and state = $2 and county_key = $3', [id, k.state, k.key]);
        removed += rowCount ?? 0;
      }
      return { removed };
    });
  },

  // What a zip or an address resolves to on each track, without touching a
  // record. On a zip map an address is only read for its zip; on a county map
  // Google says which county the address (or the zip) is in.
  async lookup(p: Principal, rawId: unknown, zip: unknown, track?: string, address?: string) {
    canRead(p);
    const map = await loadMap(pool, mapId(rawId));
    const typed = typeof address === 'string' && address.trim() ? address.trim() : null;
    let zipClean = normalizeZip(zip);
    let county: County | null = null;
    let point: { lat: number; lng: number } | null = null;
    let note: string | null = null;
    let formatted: string | null = null;
    if (map.unit === 'county') {
      const placed = await countyOf(pool, typed, zipClean);
      county = placed.county;
      note = placed.note;
      if (placed.lat !== null && placed.lng !== null) point = { lat: placed.lat, lng: placed.lng };
    } else if (typed) {
      const placed = await geocodeAddress(typed);
      if (placed) {
        point = { lat: placed.lat, lng: placed.lng };
        formatted = placed.formatted;
        zipClean = zipClean ?? normalizeZip(placed.zip);
      }
      if (!zipClean) note = placed ? 'Google did not find a zip for that address.' : 'Google did not find that address.';
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ref: any[] = zipClean ? (await pool.query('select city, county, state, kind, lat, lng from auth.zip_reference where zip = $1', [zipClean])).rows : [];
    if (!point && ref[0]?.lat != null && ref[0]?.lng != null) point = { lat: ref[0].lat, lng: ref[0].lng };
    // a zip the CRM has no point for: ask Google once, so the map can mark it (no key, no pin)
    if (!point && zipClean && map.unit === 'zip') {
      const place = await geocodeZip(zipClean).catch(() => null);
      if (place && place.lat !== null && place.lng !== null) {
        point = { lat: place.lat, lng: place.lng };
        await pool.query(
          `insert into auth.zip_reference (zip, place_id, lat, lng, city, county, state, source) values ($1, $2, $3, $4, $5, $6, $7, 'geocoding')
           on conflict (zip) do update set place_id = coalesce(auth.zip_reference.place_id, excluded.place_id),
             lat = coalesce(auth.zip_reference.lat, excluded.lat), lng = coalesce(auth.zip_reference.lng, excluded.lng),
             city = coalesce(auth.zip_reference.city, excluded.city), county = coalesce(auth.zip_reference.county, excluded.county),
             state = coalesce(auth.zip_reference.state, excluded.state), updated_at = now()`,
          [zipClean, place.place_id, place.lat, place.lng, place.city, place.county, place.state]);
        if (!ref[0]) ref.push({ city: place.city, county: place.county, state: place.state, kind: null, lat: place.lat, lng: place.lng });
      }
    }
    const out = [];
    for (const t of map.tracks.filter((x) => !track || x.key === track)) {
      const found = await lookup(pool, map, zipClean, { track: t.key, county });
      const r = found.route;
      const { rows: names } = await pool.query(
        `select (select name from crm.pc_0000 where pc_0000_id = $1) as user_name,
                (select name from auth.owner_rotations where id = $2) as rotation_name,
                (select coalesce(nullif(public_name, ''), name) from crm.pc_0054 where pc_0054_id = $3) as page_name`,
        [r?.userId ?? null, r?.rotationId ?? null, r?.bookingPageId ?? null]);
      out.push({
        track: t.key, track_label: t.label, zip: found.zip, matched: found.matched, matched_by: found.matchedBy, territory_id: found.territory?.id ?? null,
        territory: found.territory?.name ?? null,
        stamps: { ...(found.fallback || !found.territory ? map.fallbackStamps : {}), ...(found.territory?.stamps ?? {}) }, fallback: found.fallback,
        user_id: r?.userId ?? null, user_name: names[0].user_name, rotation_id: r?.rotationId ?? null, rotation_name: names[0].rotation_name,
        booking_page_id: r?.bookingPageId ?? null, booking_page_name: names[0].page_name,
        booking_open: (await bookingKey(pool, r?.bookingPageId ?? null)) !== null
      });
    }
    return {
      unit: map.unit, zip: zipClean, county, point, note, formatted,
      place: ref[0] ? { city: ref[0].city, county: ref[0].county, state: ref[0].state, kind: ref[0].kind } : null, tracks: out
    };
  },

  async log(p: Principal, rawId: unknown, q: { before?: string; status?: string; limit?: string; unmatched?: string }) {
    canRead(p);
    const id = mapId(rawId);
    await loadMap(pool, id);
    return assignmentLog(pool, id, q);
  },

  // zips (or, on a county map, counties) leads came in with that are not on
  // the map, most common first
  async unmatched(p: Principal, rawId: unknown, q: { days?: string }) {
    canRead(p);
    const id = mapId(rawId);
    const map = await loadMap(pool, id);
    const days = Math.min(Math.max(Number(q.days) || 90, 1), 730);
    if (map.unit === 'county') {
      const { rows } = await pool.query(
        `select a.county, a.county_state, count(*)::int as records, max(a.created_at) as last_at
         from auth.territory_assignments a
         where a.map_id = $1 and not a.matched and a.county is not null and a.county_state is not null and a.created_at >= now() - make_interval(days => $2)
         group by a.county, a.county_state order by records desc, a.county limit 500`, [id, days]);
      const { rows: have } = await pool.query('select state, county_key from auth.territory_map_counties where map_id = $1', [id]);
      const on = new Set(have.map((h) => `${h.state}|${h.county_key}`));
      return {
        days, unit: 'county',
        results: rows.filter((r) => !on.has(`${stateKey(r.county_state)}|${countyKey(r.county)}`))
          .map((r) => ({ zip: null, county: r.county as string, state: r.county_state as string, city: null, records: r.records as number, last_at: new Date(r.last_at).toISOString() }))
      };
    }
    const { rows } = await pool.query(
      `select a.zip, count(*)::int as records, max(a.created_at) as last_at, r.city, r.county, r.state
       from auth.territory_assignments a left join auth.zip_reference r on r.zip = a.zip
       where a.map_id = $1 and not a.matched and a.zip is not null and a.created_at >= now() - make_interval(days => $2)
         and not exists (select 1 from auth.territory_zips z where z.map_id = a.map_id and z.zip = a.zip)
       group by a.zip, r.city, r.county, r.state order by records desc, a.zip limit 500`, [id, days]);
    return { days, unit: 'zip', results: rows.map((r) => ({ zip: r.zip, records: r.records, last_at: new Date(r.last_at).toISOString(), city: r.city, county: r.county, state: r.state })) };
  }
};

// ---- the map (Settings > Territories > Map) ----

// everything the map draws: each zip or county with its territory, and where it is
async function geo(p: Principal, rawId: unknown) {
  canRead(p);
  const id = mapId(rawId);
  const map = await loadMap(pool, id);
  const { rows: zips } = await pool.query(
    `select z.zip, z.territory_id, r.place_id, r.lat, r.lng, r.city, r.state
     from auth.territory_zips z left join auth.zip_reference r on r.zip = z.zip where z.map_id = $1 order by z.zip`, [id]);
  const { rows: counties } = await pool.query(
    'select name, state, territory_id, place_id, lat, lng from auth.territory_map_counties where map_id = $1 order by state, name', [id]);
  const { rows: known } = await pool.query('select count(*) filter (where lat is not null and lng is not null)::int as points from auth.zip_reference');
  const toLocate = map.unit === 'zip' ? ((await pool.query(`select count(*)::int as n ${TO_LOCATE}`, [id])).rows[0].n as number) : 0;
  return {
    unit: map.unit,
    zips: zips.map((z) => ({
      zip: z.zip as string, territory_id: Number(z.territory_id), place_id: z.place_id as string | null, lat: z.lat as number | null, lng: z.lng as number | null,
      city: z.city as string | null, state: z.state as string | null
    })),
    counties: counties.map((k) => ({
      name: k.name as string, state: k.state as string, territory_id: Number(k.territory_id), place_id: k.place_id as string | null,
      lat: k.lat as number | null, lng: k.lng as number | null
    })),
    // zips on the map with no outline to colour yet (they show as dots, or not at all without a point)
    unlocated: zips.filter((z) => z.place_id === null).length,
    // how many of them Google has not been asked about yet (the map looks these up by itself)
    to_locate: toLocate,
    // how many zips the CRM knows the place of: what the lasso can pick from
    zip_points: known[0].points as number
  };
}

// The lasso: the zips whose centre point is inside a loop drawn on the map,
// with the territory each is in now. Only zips the CRM knows the place of
// (auth.zip_reference) can be found. Nothing is changed.
async function within(p: Principal, rawId: unknown, b: Record<string, unknown>) {
  canRead(p);
  const id = mapId(rawId);
  const map = await loadMap(pool, id);
  if (map.unit !== 'zip') throw badRequest('The lasso picks zips, and this map is made of counties.', { field: 'geojson' });
  const geometry = readGeometry(b.geojson);
  if (!geometry) throw badRequest('geojson must be a GeoJSON Polygon with a closed ring of [longitude, latitude] points', { field: 'geojson' });
  const points = (geometry.type === 'Polygon' ? geometry.coordinates : geometry.coordinates.flat()).flat();
  if (points.length > MAX_LASSO_POSITIONS || JSON.stringify(geometry).length > 200_000) {
    throw badRequest('That loop has too many points. Draw a simpler one.', { field: 'geojson' });
  }
  // Each candidate can visit every position, including holes and separate polygons.
  const maxCandidates = Math.min(MAX_LASSO_CANDIDATES, Math.floor(MAX_LASSO_EDGE_CHECKS / points.length));
  const lngs = points.map((x) => x[0]), lats = points.map((x) => x[1]);
  const { rows } = await pool.query(
    `select r.zip, r.lat, r.lng, r.place_id, r.city, r.state, z.territory_id
     from auth.zip_reference r left join auth.territory_zips z on z.map_id = $1 and z.zip = r.zip
     where r.lat between $2 and $3 and r.lng between $4 and $5 order by r.zip limit $6`,
    [id, Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs), maxCandidates + 1]);
  // The extra row signals overflow; never return results from a partial scan.
  if (rows.length > maxCandidates) throw badRequest('That loop covers too many ZIP points. Draw a smaller or simpler one.', { field: 'geojson' });
  const inside = rows.filter((r) => pointInGeometry(r.lng, r.lat, geometry));
  if (inside.length > MAX_WITHIN) throw badRequest(`That loop holds ${inside.length.toLocaleString('en-US')} zips. Draw a smaller one (at most ${MAX_WITHIN.toLocaleString('en-US')} at a time).`, { field: 'geojson' });
  const { rows: known } = await pool.query('select count(*) filter (where lat is not null and lng is not null)::int as points from auth.zip_reference');
  return {
    zips: inside.map((r) => ({
      zip: r.zip as string, lat: r.lat as number, lng: r.lng as number, place_id: r.place_id as string | null, city: r.city as string | null, state: r.state as string | null,
      territory_id: r.territory_id === null ? null : Number(r.territory_id)
    })),
    zip_points: known[0].points as number
  };
}

// A zip clicked on the map: Google's boundary layer names its place id, which
// is what colours it next time.
async function learnZip(p: Principal, b: Record<string, unknown>) {
  canManage(p);
  const zip = normalizeZip(b.zip);
  if (!zip) throw badRequest('zip must be a postal code', { field: 'zip' });
  if (typeof b.place_id !== 'string' || !b.place_id || b.place_id.length > 300) throw badRequest('place_id must be a Google place id', { field: 'place_id' });
  const coord = (v: unknown, limit: number) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : null);
  await pool.query(
    `insert into auth.zip_reference (zip, place_id, lat, lng, source) values ($1, $2, $3, $4, 'map')
     on conflict (zip) do update set place_id = excluded.place_id, lat = coalesce(auth.zip_reference.lat, excluded.lat),
       lng = coalesce(auth.zip_reference.lng, excluded.lng), updated_at = now()`,
    [zip, b.place_id, coord(b.lat, 90), coord(b.lng, 180)]);
  return { zip };
}

// Finds where the map's zips are (Geocoding, the server key), a batch at a
// time: the page calls it until remaining is 0. Zips Google does not know are
// marked so they are not asked for again.
// Zips on a map that Geocoding has not been asked about yet and that have no
// outline or no point: what locate() still has to look up.
const TO_LOCATE = `from auth.territory_zips z left join auth.zip_reference r on r.zip = z.zip
    where z.map_id = $1 and (r.zip is null or ((r.place_id is null or r.lat is null) and r.source <> 'geocoding'))`;

async function locate(p: Principal, rawId: unknown) {
  canManage(p);
  const id = mapId(rawId);
  await loadMap(pool, id, true);
  const missing = TO_LOCATE;
  const { rows } = await pool.query(`select z.zip ${missing} order by z.zip limit 40`, [id]);
  let located = 0;
  const unknown: string[] = [];
  for (let i = 0; i < rows.length; i += 5) {
    await Promise.all(rows.slice(i, i + 5).map(async ({ zip }) => {
      const place = await geocodeZip(zip as string);
      if (!place) unknown.push(zip as string);
      else located++;
      await pool.query(
        `insert into auth.zip_reference (zip, place_id, lat, lng, city, county, state, source) values ($1, $2, $3, $4, $5, $6, $7, 'geocoding')
         on conflict (zip) do update set place_id = coalesce(auth.zip_reference.place_id, excluded.place_id),
           lat = coalesce(auth.zip_reference.lat, excluded.lat), lng = coalesce(auth.zip_reference.lng, excluded.lng),
           city = coalesce(auth.zip_reference.city, excluded.city), county = coalesce(auth.zip_reference.county, excluded.county),
           state = coalesce(auth.zip_reference.state, excluded.state), source = 'geocoding', updated_at = now()`,
        [zip, place?.place_id ?? null, place?.lat ?? null, place?.lng ?? null, place?.city ?? null, place?.county ?? null, place?.state ?? null]);
    }));
  }
  const { rows: left } = await pool.query(`select count(*)::int as n ${missing}`, [id]);
  return { located, unknown, remaining: left[0].n as number };
}

// What the CRM knows about zips in general (where each one is), without
// putting them on a map: what the lasso picks from.
async function importReference(p: Principal, b: Record<string, unknown>) {
  canManage(p);
  const { rows, bad } = readZipRows(b.rows);
  return withTx({ principal: p }, async (c) => {
    await saveReference(c, rows, 'import');
    const { rows: known } = await c.query('select count(*)::int as n, count(county_fips)::int as with_county from auth.zip_reference');
    return { rows: rows.length, not_zips: bad, reference: { zips: known[0].n as number, with_county: known[0].with_county as number } };
  });
}

// A county clicked on the map: its name and state, asked of Geocoding at the
// point clicked, so it is named exactly as a lead's address will be.
async function countyAtPoint(p: Principal, q: { lat?: string; lng?: string }) {
  canManage(p);
  const lat = Number(q.lat), lng = Number(q.lng);
  if (!q.lat || !q.lng || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw badRequest('lat and lng are needed', { field: 'lat' });
  return { county: await countyAt(lat, lng) };
}

// The zips at a point on the map and around it, for the hover card. Each is
// also remembered in the zip reference (outline, point, city, county, state),
// filling only what it does not know yet, so the lasso can catch it later.
async function zipsNear(p: Principal, q: { lat?: string; lng?: string; step?: string }) {
  canManage(p);
  const lat = Number(q.lat), lng = Number(q.lng);
  if (!q.lat || !q.lng || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw badRequest('lat and lng are needed', { field: 'lat' });
  const step = Math.min(0.5, Math.max(0.005, Number(q.step) || 0.05));
  const found = (await zipsAround(lat, lng, step)).filter((z) => normalizeZip(z.zip) === z.zip);
  for (const z of found) {
    await pool.query(
      `insert into auth.zip_reference (zip, place_id, lat, lng, city, county, state, country, source)
       values ($1, $2, $3, $4, $5, $6, $7, coalesce($8, 'US'), 'geocoding')
       on conflict (zip) do update set place_id = coalesce(auth.zip_reference.place_id, excluded.place_id),
         lat = coalesce(auth.zip_reference.lat, excluded.lat), lng = coalesce(auth.zip_reference.lng, excluded.lng),
         city = coalesce(auth.zip_reference.city, excluded.city), county = coalesce(auth.zip_reference.county, excluded.county),
         state = coalesce(auth.zip_reference.state, excluded.state), updated_at = now()
       where auth.zip_reference.place_id is null or auth.zip_reference.lat is null or auth.zip_reference.city is null
         or auth.zip_reference.county is null or auth.zip_reference.state is null`,
      [z.zip, z.place_id, z.lat, z.lng, z.city, z.county, z.state, z.country && /^[A-Z]{2}$/.test(z.country) ? z.country : null]).catch(() => undefined);
  }
  return { zips: found.map((z) => ({ zip: z.zip, place_id: z.place_id, city: z.city, state: z.state })) };
}

// Booking pages for the route picker, each with the people who can host it
// (its host, its co-hosts and the members of its owner rotation), so the
// picker offers an owner only the pages that owner is on.
async function bookingPagesForPicker(p: Principal) {
  canRead(p);
  // one-on-one pages only (one host, no co-hosts, no owner rotation): a
  // territory offers the lead its owner's own page, never a round robin
  const { rows } = await pool.query(
    `select b.pc_0054_id as id, b.name, b.public_name, b.host[1] as host
     from crm.pc_0054 b where b.record_status = 'active' and coalesce(b.rotation_id, '') = ''
       and cardinality(array_remove(coalesce(b.co_hosts, '{}'), '')) = 0 and coalesce(b.host[1], '') <> ''
     order by lower(b.name), b.pc_0054_id limit 500`);
  // each rotation's members, in order, so a rotation route picks a page per member
  const { rows: members } = await pool.query(
    `select m.rotation_id, m.user_id from auth.owner_rotation_members m join auth.owner_rotations r on r.id = m.rotation_id
     where r.archived_at is null order by m.rotation_id, m.position, m.id`);
  const rotations = new Map<string, string[]>();
  for (const m of members) rotations.set(String(m.rotation_id), [...(rotations.get(String(m.rotation_id)) ?? []), m.user_id]);
  return {
    results: rows.map((r) => ({
      id: String(r.id), name: r.name as string | null, public_name: r.public_name as string | null,
      // kept for older clients: the one person who hosts it
      rotation_id: null, users: [r.host as string], host: r.host as string
    })),
    rotations: [...rotations].map(([id, users]) => ({ id, users }))
  };
}

// names only, for pickers (the form builder): anyone who can sign in
export async function mapsForPicker(db: Db) {
  const { rows } = await db.query('select id, name, tracks from auth.territory_maps where archived_at is null order by lower(name), id');
  return rows.map((r) => ({ id: String(r.id), name: r.name as string, tracks: r.tracks as Track[] }));
}

export async function territoryRoutes(app: FastifyInstance) {
  type Id = { Params: { id: string } };
  type Body = { Body: Record<string, unknown> };
  app.get('/v1/territory-maps', async (req) => ({ results: await territoryOps.list(req.principal!) }));
  app.get('/v1/territory-maps/booking-pages', async (req) => bookingPagesForPicker(req.principal!));
  app.get('/v1/territory-maps/options', async () => ({ results: await mapsForPicker(pool) }));
  app.post<Body>('/v1/territory-maps', async (req, reply) => {
    const r = await territoryOps.create(req.principal!, req.body ?? {});
    reply.code(201);
    return r;
  });
  app.get<Id>('/v1/territory-maps/:id', async (req) => territoryOps.get(req.principal!, req.params.id));
  app.patch<Id & Body>('/v1/territory-maps/:id', async (req) => territoryOps.update(req.principal!, req.params.id, req.body ?? {}));
  app.delete<Id>('/v1/territory-maps/:id', async (req) => territoryOps.archive(req.principal!, req.params.id));

  app.post<Id & Body>('/v1/territory-maps/:id/territories', async (req, reply) => {
    const r = await territoryOps.saveTerritory(req.principal!, req.params.id, null, req.body ?? {});
    reply.code(201);
    return r;
  });
  app.patch<{ Params: { id: string; tid: string } } & Body>('/v1/territory-maps/:id/territories/:tid', async (req) =>
    territoryOps.saveTerritory(req.principal!, req.params.id, req.params.tid, req.body ?? {}));
  app.delete<{ Params: { id: string; tid: string } }>('/v1/territory-maps/:id/territories/:tid', async (req) =>
    territoryOps.removeTerritory(req.principal!, req.params.id, req.params.tid));
  app.put<Id & Body>('/v1/territory-maps/:id/routes', async (req) => territoryOps.setRoute(req.principal!, req.params.id, req.body ?? {}));

  app.get<Id & { Querystring: { q?: string; territory?: string; source?: string; limit?: string; offset?: string } }>(
    '/v1/territory-maps/:id/zips', async (req) => territoryOps.zips(req.principal!, req.params.id, req.query));
  app.post<Id & Body>('/v1/territory-maps/:id/zips', { bodyLimit: 8 * 1024 * 1024 }, async (req) =>
    territoryOps.importZips(req.principal!, req.params.id, req.body ?? {}));
  app.post<Id & { Body: { zips?: unknown } }>('/v1/territory-maps/:id/zips/remove', async (req) =>
    territoryOps.removeZips(req.principal!, req.params.id, req.body?.zips));

  app.get<Id>('/v1/territory-maps/:id/counties', async (req) => territoryOps.counties(req.principal!, req.params.id));
  app.post<Id & Body>('/v1/territory-maps/:id/counties', async (req) => territoryOps.addCounties(req.principal!, req.params.id, req.body ?? {}));
  app.post<Id & { Body: { counties?: unknown } }>('/v1/territory-maps/:id/counties/remove', async (req) =>
    territoryOps.removeCounties(req.principal!, req.params.id, req.body?.counties));

  app.get<Id & { Querystring: { zip?: string; track?: string; address?: string } }>('/v1/territory-maps/:id/lookup', async (req) =>
    territoryOps.lookup(req.principal!, req.params.id, req.query.zip, req.query.track, req.query.address));
  app.get<Id & { Querystring: { before?: string; status?: string; limit?: string; unmatched?: string } }>(
    '/v1/territory-maps/:id/assignments', async (req) => territoryOps.log(req.principal!, req.params.id, req.query));
  app.get<Id & { Querystring: { days?: string } }>('/v1/territory-maps/:id/unmatched', async (req) =>
    territoryOps.unmatched(req.principal!, req.params.id, req.query));

  app.get<Id>('/v1/territory-maps/:id/geo', async (req) => geo(req.principal!, req.params.id));
  app.get<{ Querystring: { lat?: string; lng?: string; step?: string } }>('/v1/territory-maps/zips-near', async (req) => zipsNear(req.principal!, req.query));
  app.get<{ Querystring: { lat?: string; lng?: string } }>('/v1/territory-maps/county-at', async (req) => countyAtPoint(req.principal!, req.query));
  app.post<Id & Body>('/v1/territory-maps/:id/within', { bodyLimit: 512 * 1024 }, async (req) => within(req.principal!, req.params.id, req.body ?? {}));
  app.post<Id>('/v1/territory-maps/:id/locate', async (req) => locate(req.principal!, req.params.id));
  app.post<Body>('/v1/zip-reference', { bodyLimit: 8 * 1024 * 1024 }, async (req) => importReference(req.principal!, req.body ?? {}));
  // the zip an outline on the map belongs to, if the CRM has seen it before
  app.get<{ Querystring: { place_id?: string } }>('/v1/zip-reference/place', async (req) => {
    canRead(req.principal!);
    const id = req.query.place_id;
    if (typeof id !== 'string' || !id || id.length > 300) throw badRequest('place_id is needed', { field: 'place_id' });
    const { rows } = await pool.query<{ zip: string }>('select zip from auth.zip_reference where place_id = $1 limit 1', [id]);
    return { zip: rows[0]?.zip ?? null };
  });
  app.post<Body>('/v1/zip-reference/learn', async (req) => learnZip(req.principal!, req.body ?? {}));

  // n8n and the API: route one record by the zip (or, on a county map, the address) on it
  app.post<Id & { Body: { record_id?: unknown; track?: unknown; force?: unknown } }>('/v1/territory-maps/:id/route', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const id = mapId(req.params.id);
    const record = req.body?.record_id;
    if (typeof record !== 'string') throw badRequest('record_id must be a record id', { field: 'record_id' });
    const track = typeof req.body?.track === 'string' && req.body.track ? req.body.track : null;
    return withTxAndLookups({ principal: p }, (c) => routeRecord(c, p, id, record, sourceOf(p), { track, force: req.body?.force === true }));
  });
}
