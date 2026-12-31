import { AsyncLocalStorage } from 'node:async_hooks';
import { pool, prepareOnce } from './db.js';
import { notFound } from './errors.js';

export interface ObjectDef {
  object_type_id: string;
  api_name: string;
  label_singular: string;
  label_plural: string;
  kind: 'system' | 'native' | 'custom';
  description: string | null;
  record_status: string;
  search_properties: string[];
  // the search properties the row_search_text column holds (0144); null when
  // the table has none. Search uses the column only when this matches what
  // the caller may search.
  search_text_properties?: string[] | null;
  // objects this one may be associated with (meta.association_allowed), and those
  // among them that only the system associates (meta.association_system_only)
  associates_with: string[];
  system_associations: string[];
  // other names people use for it (0047)
  aliases: string[];
  // Lucide icon name for menus (0116); null means the UI's default
  icon: string | null;
  // the activities its records show: on custom objects notes, tasks and those
  // turned on (0210), on the others all they associate with, and the texts of
  // their contacts on SMS_OF_CONTACTS
  activity_types: string[];
  id_column: string;
  properties: PropertyDef[];
  byName: Map<string, PropertyDef>;
}

export interface OptionDef {
  api_value: string;
  label: string;
  display_order: number;
  record_status: string;
  // option details (0035), for pipeline stages and the like
  parent_values: string[];
  is_closed: boolean;
  is_won: boolean;
  probability: number | null;
  // #rrggbb or null (0039)
  color: string | null;
}

export interface PropertyDef {
  pc_0002_id: string;
  object_type_id: string;
  api_name: string;
  label: string;
  description: string | null;
  // actor: who did it (created_by, updated_by), as stored in crm.actor:
  // user:<id>, api:<key prefix>, system:<what> or public
  type: 'text' | 'number' | 'dropdown' | 'date' | 'datetime' | 'calculation' | 'file' | 'id' | 'id_list' | 'actor' | 'email' | 'phone';
  options: Record<string, unknown>;
  calc_sql: string | null;
  calc_output_type: string | null;
  calc_last_error: string | null;
  is_base: boolean;
  is_native: boolean;
  read_only: boolean;
  record_status: string;
  // for actor properties: one per user (user:<id>, archived users included),
  // so their names show and filters can offer them
  dropdown_options: OptionDef[];
  // the shared option list this dropdown follows (migration 0097), if any
  option_list: { id: string; api_name: string; label: string } | null;
}

// Every activity a record can show (activities.ts has them in the stream)
export const ACTIVITY_OBJECTS = ['calls', 'emails', 'sms_messages', 'notes', 'tasks', 'signing_requests', 'form_submissions'] as const;
// Built-in objects whose Texts tab has their contacts' texts (docs/sms.md)
const SMS_OF_CONTACTS = ['companies', 'deals', 'tickets', 'services'];
export function activityTypes(o: { api_name: string; kind: string; associates_with: string[]; activity_types: string[] }): string[] {
  return ACTIVITY_OBJECTS.filter((a) => (o.kind === 'custom' ? a === 'notes' || a === 'tasks' || o.activity_types.includes(a)
    : o.associates_with.includes(a) || (a === 'sms_messages' && SMS_OF_CONTACTS.includes(o.api_name))));
}

export interface Registry {
  version: string;
  objects: ObjectDef[];
  byKey: Map<string, ObjectDef>;
}

let cached: Registry | null = null;
let loading: { version: string; registry: Promise<Registry> } | null = null;

// Goes up with every schema change, whatever order they commit in: a change
// that got its id first but commits last has a lower id than the newest one,
// so the newest id alone would miss it. It adds its id to the sum instead (and
// takes a lower one out), which only ever makes the sum larger.
const VERSION_SQL = 'select max(id)::text || \'.\' || sum(id)::text as v from (select id from meta.schema_changes order by id desc limit 500) newest';
prepareOnce('schema_version', VERSION_SQL);

// One request that only reads asks for the version once and keeps that
// registry to its end (server.ts). Requests that write, and work outside
// requests, ask every time, so they see their own changes.
interface Reading { registry: Promise<Registry> | null; done: boolean }
const reading = new AsyncLocalStorage<Reading | null>();
export function readingRequest(readsOnly: boolean, next: () => void): () => void {
  const r: Reading | null = readsOnly ? { registry: null, done: false } : null;
  reading.run(r, next);
  // whatever the request leaves running after its answer asks again
  return () => { if (r) r.done = true; };
}

// Which requests only read: signed in, and by method, or one of the reads that
// are sent as POST because they carry a body.
const READS = new Set(['GET', 'HEAD', 'QUERY']);
const READ_POSTS = new Set(['/v1/objects/:object/search', '/v1/objects/:object/batch/read', '/v1/objects/:object/exports', '/v1/views/:slug/queries/:name', '/v1/comments/counts']);
export const onlyReads = (method: string, route: string | undefined): boolean =>
  READS.has(method) || (method === 'POST' && READ_POSTS.has(route ?? ''));

export function getRegistry(): Promise<Registry> {
  const r = reading.getStore();
  if (!r || r.done) return loadRegistry();
  if (!r.registry) {
    const p = loadRegistry();
    r.registry = p;
    p.catch(() => { if (r.registry === p) r.registry = null; });
  }
  return r.registry;
}

// The registry is reloaded whenever meta.schema_changes has a newer row, so
// schema changes made by the AI (or anyone) show up on the next request.
async function loadRegistry(): Promise<Registry> {
  const { rows } = await pool.query<{ v: string | null }>(VERSION_SQL);
  const version = rows[0].v ?? '0';
  if (cached && cached.version === version) return cached;
  // requests that find the same new version together read it once
  if (loading?.version === version) return loading.registry;
  const mine = { version, registry: readRegistry(version) };
  loading = mine;
  try {
    return await mine.registry;
  } finally {
    if (loading === mine) loading = null;
  }
}

async function readRegistry(version: string): Promise<Registry> {
  // user renames reach the registry through sync_user_options, which logs a schema change
  const [objects, properties, options, users, lists] = await Promise.all([
    pool.query(`select o.object_type_id, o.api_name, o.label_singular, o.label_plural, o.kind, o.description, o.record_status, o.search_properties, o.search_text_properties, o.aliases, o.icon, o.activity_types,
                       array(select x.api_name from meta.pc_0001 x where x.schema_name = 'crm' and x.object_type_id <> 'pc_0005'
                               and meta.association_allowed(o.object_type_id, x.object_type_id) order by x.object_type_id) as associates_with,
                       array(select x.api_name from meta.pc_0001 x where x.schema_name = 'crm' and x.object_type_id <> 'pc_0005'
                               and meta.association_system_only(o.object_type_id, x.object_type_id) order by x.object_type_id) as system_associations
                from meta.pc_0001 o where o.schema_name = 'crm' and o.object_type_id <> 'pc_0005' order by o.object_type_id`),
    pool.query(`select pc_0002_id, object_type_id, api_name, label, description, type, options, calc_sql, calc_output_type,
                       calc_last_error, is_base, is_native, read_only, record_status
                from meta.pc_0002 order by object_type_id, is_base desc, pc_0002_id`),
    pool.query(`select property_id, api_value, label, display_order, record_status, parent_values, is_closed, is_won, probability, color from meta.pc_0003 order by property_id, display_order, api_value`),
    pool.query(`select pc_0000_id as id, coalesce(nullif(btrim(name), ''), pc_0000_id) as name, record_status
                from crm.pc_0000 where record_status in ('active', 'archived') order by lower(name), pc_0000_id`),
    pool.query(`select m.property_id, l.id, l.api_name, l.label from meta.option_list_members m join meta.option_lists l on l.id = m.list_id`)
  ]);
  const listByProp = new Map<string, { id: string; api_name: string; label: string }>(
    lists.rows.map((r) => [r.property_id, { id: r.id, api_name: r.api_name, label: r.label }]));

  const optionsByProp = new Map<string, OptionDef[]>();
  for (const o of options.rows) {
    const list = optionsByProp.get(o.property_id) ?? [];
    list.push({
      api_value: o.api_value, label: o.label, display_order: o.display_order, record_status: o.record_status,
      parent_values: o.parent_values, is_closed: o.is_closed, is_won: o.is_won, probability: o.probability === null ? null : Number(o.probability),
      color: o.color
    });
    optionsByProp.set(o.property_id, list);
  }

  const actorOptions: OptionDef[] = users.rows.map((u, i) => ({
    api_value: `user:${u.id}`, label: u.name, display_order: i + 1, record_status: u.record_status,
    parent_values: [], is_closed: false, is_won: false, probability: null, color: null
  }));

  const byKey = new Map<string, ObjectDef>();
  const list: ObjectDef[] = objects.rows.map((o) => {
    const def: ObjectDef = { ...o, activity_types: activityTypes(o), id_column: `${o.object_type_id}_id`, properties: [], byName: new Map() };
    byKey.set(o.object_type_id, def);
    byKey.set(o.api_name, def);
    return def;
  });
  for (const p of properties.rows) {
    const obj = byKey.get(p.object_type_id);
    if (!obj) continue;
    const prop: PropertyDef = {
      ...p, dropdown_options: p.type === 'actor' ? actorOptions : optionsByProp.get(p.pc_0002_id) ?? [],
      option_list: listByProp.get(p.pc_0002_id) ?? null
    };
    obj.properties.push(prop);
    obj.byName.set(p.api_name.toLowerCase(), prop);
  }

  cached = { version, objects: list, byKey };
  return cached;
}

// The last loaded registry's property and object by property id, without a
// query (error messages use it; null before the first load).
export function cachedPropertyById(id: string): { obj: ObjectDef; prop: PropertyDef } | null {
  for (const obj of cached?.objects ?? []) {
    const prop = obj.properties.find((p) => p.pc_0002_id === id);
    if (prop) return { obj, prop };
  }
  return null;
}

// An object from the last loaded registry, without a query (null before the
// first load). Access filters built synchronously use it.
export function cachedObject(key: string): ObjectDef | null {
  return cached?.byKey.get(key) ?? null;
}

export async function getObject(key: string): Promise<ObjectDef> {
  const reg = await getRegistry();
  const obj = reg.byKey.get(key);
  if (!obj) throw notFound(`The object "${key}" was not found. Check the name in the address.`);
  return obj;
}

// "id" is an alias for the object's own id property (pc_0010_id on contacts).
// The database reserves "id", so it can never clash with a real property.
export function getProperty(obj: ObjectDef, name: string): PropertyDef | undefined {
  const key = name.toLowerCase();
  return obj.byName.get(key === 'id' ? obj.id_column : key);
}

export function isSingleValue(prop: PropertyDef): boolean {
  return prop.type === 'dropdown' && prop.options.single_value === true;
}

export function activeProperties(obj: ObjectDef): PropertyDef[] {
  return obj.properties.filter((p) => p.record_status === 'active');
}
