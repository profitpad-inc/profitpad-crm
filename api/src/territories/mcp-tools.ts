import { requireScopes, type CallToolResult, type McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { pool, withTx } from '../db.js';
import { ApiError, fromPg } from '../errors.js';
import { requireScope, type Principal } from '../auth.js';
import { clientRequestIdArg, once } from '../request-ids.js';
import { mapsForPicker, territoryOps } from './routes.js';
import { loadMap, mapId, routeRecord } from './service.js';

// Territory tools for the MCP server (mcp.ts). Managing maps needs the Owner
// rotations permission (territoryOps checks it); routing a record needs only
// edit access to that record.

export const TERRITORIES_GUIDE = `Territories route records (contacts by default) by postal code, in Settings > Territories.
- A territory map has territories. Each zip belongs to one territory. A territory can be defined three ways, mixed freely: a zip list (import_territory_zips), counties (set_territory_counties) and shapes drawn on a map (save_territory_shape). Counties and shapes are turned into zips by compile_territory_map, using what the CRM knows about each zip (its centre point and county, filled by imports and Google Geocoding). A zip listed by hand wins over a shape, and a shape over a county. compile refuses while two territories claim the same zip.
- Tracks are kinds of lead, such as Inquirer and Referrer. The first track is the default. track_property names a record property, and track_rules say which of its values pick which track ({"value": "Professional", "track": "referrer"}). A form can also fix the track.
- A route says, for one territory and one track, who owns the record (user_id, or rotation_id for an owner rotation) and which booking page the lead is offered (booking_page_id). set_territory_route with no territory_id sets the map's fallback for that track, used for zips the map does not know and for territories with no route on that track.
- stamps are property values written to every record routed to a territory, such as {"region": "East Bay"}.
- reroute: "never" routes only from forms and route_record_by_territory; "if_unowned" also routes any record whose zip is set or changed, when it has no owner; "always" replaces the owner each time. A record that already has an owner keeps it unless reroute is "always" (it still gets the stamps). Only one map per object may reroute.
- A form routes its contact when its definition has routing: {"map_id": 1, "track": "referrer" (optional, fixes the track), "booking": "always" | "never" | {"field": "<field name>", "values": ["Book a time"]}}. The form must fill the map's zip property (contacts: address_postalcode). After the submit the visitor is shown the route's booking page in place, when it is published.
- Every routed record is logged: get_territory_log. list_unmatched_zips shows zips leads came in with that the map does not know.
- lookup_territory shows what a zip resolves to on each track without touching a record. Use it to check a map.`;

const ok = (data: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });

async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    const mapped = err instanceof ApiError ? err : fromPg(err);
    if (!mapped) throw err;
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: mapped.code, message: mapped.message, details: mapped.details }) }] };
  }
}

const mapArg = z.string().describe('From list_territory_maps');
const territoryArg = z.string().describe('A territory id from get_territory_map');
const tracksArg = z.array(z.object({ key: z.string(), label: z.string().optional() })).min(1).max(10)
  .describe('Kinds of lead; the first is the default. key: lowercase letters, digits, underscores');
const rulesArg = z.array(z.object({ value: z.string(), track: z.string() })).max(50)
  .describe('Which values of track_property pick which track');
const rerouteArg = z.enum(['never', 'if_unowned', 'always']);

export function registerTerritoryTools(server: McpServer, p: Principal): void {
  const writeChallenge = requireScopes('read', 'write');
  const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };

  server.registerTool('territories_guide', {
    title: 'Territories guide',
    description: 'How territory maps work: zips, counties and drawn shapes, tracks, routes to an owner or owner rotation and a booking page, stamps, rerouting, and how a form routes its contact. Read before making or changing a map.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true }
  }, async () => ({ content: [{ type: 'text', text: TERRITORIES_GUIDE }] }));

  server.registerTool('list_territory_maps', {
    title: 'List territory maps',
    description: 'The CRM\'s territory maps (Settings > Territories): id, name and tracks. A map routes records by postal code to an owner and a booking page. Read territories_guide first.',
    annotations: { readOnlyHint: true }
  }, async () => run(() => mapsForPicker(pool)));

  server.registerTool('get_territory_map', {
    title: 'Get territory map',
    description: 'One territory map: its settings, tracks, territories (zip counts, counties, shapes, stamps, the route per track), the fallback routes and warnings about routes that need attention. Needs the Owner rotations permission.',
    inputSchema: z.object({ map_id: mapArg }),
    annotations: { readOnlyHint: true }
  }, async ({ map_id }) => run(() => territoryOps.get(p, map_id)));

  server.registerTool('create_territory_map', {
    title: 'Create territory map',
    description: 'Creates a territory map. object: the object it routes (default contacts; it needs an owner). key_property: the text property holding the zip (default address_postalcode). reroute defaults to never (forms and route_record_by_territory only). Needs the Owner rotations permission; confirm with the user first.',
    inputSchema: z.object({
      client_request_id: clientRequestIdArg,
      name: z.string(),
      object: z.string().optional(),
      key_property: z.string().optional(),
      tracks: tracksArg.optional(),
      track_property: z.string().optional(),
      track_rules: rulesArg.optional(),
      reroute: rerouteArg.optional(),
      fill_address: z.boolean().optional().describe('Fill an empty city and state from the zip (default true)')
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeChallenge
  }, async ({ client_request_id, ...b }) => run(() => once(p, 'create_territory_map', client_request_id, () => territoryOps.create(p, b))));

  server.registerTool('update_territory_map', {
    title: 'Update territory map',
    description: 'Changes a territory map; only what is given changes. Removing a track removes its routes. track_property null clears it. Needs the Owner rotations permission; confirm with the user first.',
    inputSchema: z.object({
      map_id: mapArg,
      name: z.string().optional(),
      key_property: z.string().optional(),
      tracks: tracksArg.optional(),
      track_property: z.string().nullable().optional(),
      track_rules: rulesArg.optional(),
      reroute: rerouteArg.optional(),
      fill_address: z.boolean().optional(),
      use_address: z.boolean().optional().describe('Route by the point of the record\'s street address inside drawn shapes before the zip (needs Geocoding API on the server key); a shape can then split a zip')
    }),
    annotations: write,
    scopeChallenge: writeChallenge
  }, async ({ map_id, ...b }) => run(() => territoryOps.update(p, map_id, b)));

  server.registerTool('archive_territory_map', {
    title: 'Archive territory map',
    description: 'Archives a territory map: it stops routing, and forms that use it show only their thank-you message. Its log is kept. Needs the Owner rotations permission; confirm with the user first.',
    inputSchema: z.object({ map_id: mapArg }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    scopeChallenge: writeChallenge
  }, async ({ map_id }) => run(() => territoryOps.archive(p, map_id)));

  server.registerTool('save_territory', {
    title: 'Create or change a territory',
    description: 'Adds a territory to a map (no territory_id) or changes one. stamps: property values written to every record routed here, such as {"region": "East Bay"}; owner and the zip property cannot be stamped. color: hex, for the map. Needs the Owner rotations permission.',
    inputSchema: z.object({
      map_id: mapArg,
      territory_id: territoryArg.optional(),
      name: z.string().optional(),
      stamps: z.record(z.string(), z.unknown()).optional(),
      color: z.string().nullable().optional()
    }),
    annotations: write,
    scopeChallenge: writeChallenge
  }, async ({ map_id, territory_id, ...b }) => run(() => territoryOps.saveTerritory(p, map_id, territory_id ?? null, b)));

  server.registerTool('remove_territory', {
    title: 'Remove a territory',
    description: 'Removes a territory with its zips, counties, shapes and routes. Records already routed keep their owner, and the log keeps its name. Needs the Owner rotations permission; confirm with the user first.',
    inputSchema: z.object({ map_id: mapArg, territory_id: territoryArg }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    scopeChallenge: writeChallenge
  }, async ({ map_id, territory_id }) => run(() => territoryOps.removeTerritory(p, map_id, territory_id)));

  server.registerTool('set_territory_route', {
    title: 'Set a territory route',
    description: 'Who gets a territory\'s records on one track, and the booking page leads are offered. Give user_id (find_users_to_mention or search_records on users) or rotation_id (list_owner_rotations), not both, and optionally booking_page_id (list_booking_pages). No territory_id: the map\'s fallback for that track. Giving none of the three clears the route. Replaces the route for that territory and track. Needs the Owner rotations permission.',
    inputSchema: z.object({
      map_id: mapArg,
      territory_id: territoryArg.nullable().optional(),
      track: z.string(),
      user_id: z.string().nullable().optional(),
      rotation_id: z.string().nullable().optional(),
      booking_page_id: z.string().nullable().optional()
    }),
    annotations: write,
    scopeChallenge: writeChallenge
  }, async ({ map_id, ...b }) => run(() => territoryOps.setRoute(p, map_id, b)));

  server.registerTool('list_territory_zips', {
    title: 'List territory zips',
    description: 'The zips on a map with their territory, how they got there (manual, shape, county) and what is known about each (city, county, state). q searches zip, city and county. Needs the Owner rotations permission.',
    inputSchema: z.object({
      map_id: mapArg,
      q: z.string().optional(),
      territory_id: territoryArg.optional(),
      source: z.enum(['manual', 'shape', 'county']).optional(),
      limit: z.number().int().min(1).max(5000).optional().describe('Default 100'),
      offset: z.number().int().min(0).optional()
    }),
    annotations: { readOnlyHint: true }
  }, async ({ map_id, q, territory_id, source, limit, offset }) => run(() => territoryOps.zips(p, map_id, {
    q, territory: territory_id, source, limit: limit === undefined ? undefined : String(limit), offset: offset === undefined ? undefined : String(offset)
  })));

  server.registerTool('import_territory_zips', {
    title: 'Import territory zips',
    description: 'Adds or moves zips on a map, up to 50,000 a call. Each row: zip, and territory (its name) unless territory_id sends every row to one territory; optional city, county, county_fips (5 digits), state, kind (standard, po_box, unique), lat, lng, which the CRM keeps to fill addresses and compile counties and shapes. US zips are cut to five digits. create_territories: make territories the rows name that the map lacks. dry_run: report what would change (added, moved, unchanged, not_zips, new_territories) and change nothing; do this first and show the user. Needs the Owner rotations permission.',
    inputSchema: z.object({
      map_id: mapArg,
      territory_id: territoryArg.optional(),
      rows: z.array(z.object({
        zip: z.union([z.string(), z.number()]),
        territory: z.string().optional(),
        city: z.string().optional(), county: z.string().optional(), county_fips: z.string().optional(), state: z.string().optional(),
        kind: z.string().optional(), lat: z.number().optional(), lng: z.number().optional()
      })).min(1).max(50000),
      create_territories: z.boolean().optional(),
      dry_run: z.boolean().optional()
    }),
    annotations: write,
    scopeChallenge: writeChallenge
  }, async ({ map_id, ...b }) => run(() => territoryOps.importZips(p, map_id, b)));

  server.registerTool('remove_territory_zips', {
    title: 'Remove territory zips',
    description: 'Takes zips off a map; leads from them then get the fallback. Needs the Owner rotations permission; confirm with the user first.',
    inputSchema: z.object({ map_id: mapArg, zips: z.array(z.string()).min(1).max(50000) }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    scopeChallenge: writeChallenge
  }, async ({ map_id, zips }) => run(() => territoryOps.removeZips(p, map_id, zips)));

  server.registerTool('set_territory_counties', {
    title: 'Set a territory\'s counties',
    description: 'The counties a territory is made of (replaces its list): county_fips is the five digit US county code (state code + county code, such as 06001 for Alameda County, California). Run compile_territory_map afterwards to turn them into zips. Needs the Owner rotations permission.',
    inputSchema: z.object({
      map_id: mapArg,
      territory_id: territoryArg,
      counties: z.array(z.object({ county_fips: z.string(), name: z.string().optional(), state: z.string().optional() })).max(500)
    }),
    annotations: write,
    scopeChallenge: writeChallenge
  }, async ({ map_id, territory_id, counties }) => run(() => territoryOps.setCounties(p, map_id, territory_id, counties)));

  server.registerTool('save_territory_shape', {
    title: 'Save a territory shape',
    description: 'Adds a shape to a territory (no id) or changes one. geojson: a GeoJSON Polygon or MultiPolygon, closed rings of [longitude, latitude]. A zip is in the shape when its centre point is inside. Run compile_territory_map afterwards. Needs the Owner rotations permission.',
    inputSchema: z.object({
      map_id: mapArg,
      territory_id: territoryArg,
      id: z.string().optional().describe('A shape id from get_territory_map, to change it'),
      name: z.string().optional(),
      geojson: z.object({ type: z.enum(['Polygon', 'MultiPolygon']), coordinates: z.array(z.unknown()) })
    }),
    annotations: write,
    scopeChallenge: writeChallenge
  }, async ({ map_id, territory_id, ...b }) => run(() => territoryOps.saveShape(p, map_id, territory_id, b)));

  server.registerTool('remove_territory_shape', {
    title: 'Remove a territory shape',
    description: 'Removes a drawn shape. Run compile_territory_map afterwards. Needs the Owner rotations permission.',
    inputSchema: z.object({ map_id: mapArg, shape_id: z.string() }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    scopeChallenge: writeChallenge
  }, async ({ map_id, shape_id }) => run(() => territoryOps.removeShape(p, map_id, shape_id)));

  server.registerTool('compile_territory_map', {
    title: 'Compile a territory map',
    description: 'Turns the map\'s counties and shapes into zips, replacing the zips compiled before; zips listed by hand are left alone. Only zips the CRM knows the place of can be compiled (zips_known). Returns conflicts (zips two territories claim) and applies nothing while there are any. dry_run: report only. Needs the Owner rotations permission.',
    inputSchema: z.object({ map_id: mapArg, dry_run: z.boolean().optional() }),
    annotations: write,
    scopeChallenge: writeChallenge
  }, async ({ map_id, dry_run }) => run(() => territoryOps.compile(p, map_id, dry_run === true)));

  server.registerTool('lookup_territory', {
    title: 'Look up a zip',
    description: 'What a zip resolves to on each track (or one track): territory, stamps, owner or owner rotation, booking page and whether it is open for booking, and whether the fallback was used. Touches no record. Needs the Owner rotations permission.',
    inputSchema: z.object({ map_id: mapArg, zip: z.string(), track: z.string().optional(), address: z.string().optional().describe('A street address to place first, as a map that routes by address does') }),
    annotations: { readOnlyHint: true }
  }, async ({ map_id, zip, track, address }) => run(() => territoryOps.lookup(p, map_id, zip, track, address)));

  server.registerTool('route_record_by_territory', {
    title: 'Route a record by territory',
    description: 'Routes one record through a territory map by the zip on it: sets the owner (a person, or the next in an owner rotation), writes the territory\'s stamps, and logs it. A record that already has an owner keeps it unless the map always reroutes or force is true. track: fix the track instead of reading it from the record. Every call is logged and can move an owner rotation on, so only call it when the user wants the record routed.',
    inputSchema: z.object({ map_id: mapArg, record_id: z.string(), track: z.string().optional(), force: z.boolean().optional() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeChallenge
  }, async ({ map_id, record_id, track, force }) => run(async () => {
    requireScope(p, 'write');
    const id = mapId(map_id);
    await loadMap(pool, id);
    return withTx({ principal: p, source: 'mcp' }, (c) => routeRecord(c, p, id, record_id, 'mcp', { track: track ?? null, force: force === true }));
  }));

  server.registerTool('get_territory_log', {
    title: 'Territory log',
    description: 'Every record a map routed, newest first: zip, territory, track, result (assigned, kept_existing, no_route, error), owner, booking page, reason, and whether the owner was changed afterwards. unmatched: only zips the map does not know. Needs the Owner rotations permission.',
    inputSchema: z.object({
      map_id: mapArg,
      status: z.enum(['assigned', 'kept_existing', 'no_route', 'error']).optional(),
      unmatched: z.boolean().optional(),
      before: z.string().optional().describe('next_before from a previous page'),
      limit: z.number().int().min(1).max(200).optional()
    }),
    annotations: { readOnlyHint: true }
  }, async ({ map_id, status, unmatched, before, limit }) => run(() => territoryOps.log(p, map_id, {
    status, before, unmatched: unmatched ? 'true' : undefined, limit: limit === undefined ? undefined : String(limit)
  })));

  server.registerTool('list_unmatched_zips', {
    title: 'Unmatched zips',
    description: 'Zips leads came in with that the map does not know (and still does not), most common first, over the last days (default 90). Add them with import_territory_zips. Needs the Owner rotations permission.',
    inputSchema: z.object({ map_id: mapArg, days: z.number().int().min(1).max(730).optional() }),
    annotations: { readOnlyHint: true }
  }, async ({ map_id, days }) => run(() => territoryOps.unmatched(p, map_id, { days: days === undefined ? undefined : String(days) })));
}
