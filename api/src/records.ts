import { isDeepStrictEqual } from 'node:util';
import type pg from 'pg';
import { channelOf, pool, quoteIdent, withTx, type Db } from './db.js';
import { withTxAndLookups } from './lookups.js';
import { badRequest, forbidden, notFound } from './errors.js';
import { isSignerBearerKey, propertyAccess, recordFilter, requireObjectPermission, requireUserSignInChange, type AccessMode, type Principal } from './auth.js';
import { activeProperties, cachedObject, getObject, getProperty, getRegistry, isSingleValue, type ObjectDef, type PropertyDef } from './registry.js';
import { compileSearch, COUNT_CAP, countMode, filterAssociationObjects, filterListIds, isShortQuery, nextCursor, pageSql, type AssociationFilterContext, type FilterGroup, type SearchRequest } from './search.js';
import { emailValueProblem, fromDb, isWritable, toDb } from './values.js';
import { MultiValueError, isMultiType, normalizeMultiValue, splitMultiText } from './multi-values.js';

export interface RecordOut {
  id: string;
  object_type_id: string;
  record_status: string;
  merged_into_id?: string;
  // single reads only: whether the caller may edit this record
  can_edit?: boolean;
  // set when a batch read asked for a merged id and got its winner
  requested_id?: string;
  properties: Record<string, unknown>;
  // keyed by the associated object's api_name
  associations?: Record<string, AssociatedOut[]>;
  // single reads only: readable only because the caller is @mentioned in it
  // (its note body, or a comment on it), not through their role
  via_mention?: boolean;
}

// Mention access (migration 0085): a user @mentioned in a note's body, or in a
// comment on one of these records, may read that record whatever their role
// says. It reaches that record (and its comments) only: never the records it
// is associated with, its associations, edits or deletes.
export const MENTION_GRANT_OBJECTS = new Set(['pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0061', 'pc_0063']);

export async function mentionGrant(db: Db, p: Principal, obj: ObjectDef, id: string): Promise<boolean> {
  if (!p.userId || !MENTION_GRANT_OBJECTS.has(obj.object_type_id)) return false;
  const { rows } = await db.query(
    `select exists (select 1 from ui.mentions m where $2 = 'pc_0032' and m.note_id = $3 and m.user_id = $1)
         or exists (select 1 from ui.comment_mentions m
                    join crm.pc_0034 c on c.pc_0034_id = m.comment_id and c.record_status = 'active'
                    join crm.associations_both a on a.object_type_id = 'pc_0034' and a.record_id = c.pc_0034_id
                    where m.user_id = $1 and a.other_object_type_id = $2 and a.other_record_id = $3) as ok`,
    [p.userId, obj.object_type_id, id]
  );
  return rows[0].ok === true;
}

// Who may read a comment follows the record it is on (comments.ts): someone
// who can read that record, or was @mentioned in it (mentionGrant, as SQL).
function commentParentFilter(p: Principal, params: unknown[], alias: string): string {
  const whole: string[] = [];
  const parts: string[] = [];
  const on = `select 1 from crm.associations_both cpa`;
  const mine = `cpa.object_type_id = 'pc_0034' and cpa.record_id = ${alias}.pc_0034_id`;
  for (const code of MENTION_GRANT_OBJECTS) {
    const parent = cachedObject(code);
    if (!parent || !p.permissions?.objects.get(code)?.read) continue;
    const access = recordFilter(p, parent, params, 'cp');
    if (access === 'true') whole.push(code);
    else parts.push(`exists (${on} join crm.${quoteIdent(code)} cp on cp.${quoteIdent(parent.id_column)} = cpa.other_record_id
      where ${mine} and cpa.other_object_type_id = '${code}' and cp.record_status <> 'deleted' and ${access})`);
  }
  if (whole.length > 0) {
    params.push(whole);
    parts.push(`exists (${on} where ${mine} and cpa.other_object_type_id = any ($${params.length}::text[]))`);
  }
  if (p.userId) {
    params.push(p.userId);
    const me = `$${params.length}`;
    parts.push(`exists (${on} where ${mine} and (
      (cpa.other_object_type_id = 'pc_0032' and exists (select 1 from ui.mentions m where m.note_id = cpa.other_record_id and m.user_id = ${me}))
      or exists (select 1 from ui.comment_mentions m
        join crm.pc_0034 mc on mc.pc_0034_id = m.comment_id and mc.record_status = 'active'
        join crm.associations_both ma on ma.object_type_id = 'pc_0034' and ma.record_id = mc.pc_0034_id
        where m.user_id = ${me} and ma.other_object_type_id = cpa.other_object_type_id and ma.other_record_id = cpa.other_record_id)))`);
  }
  return parts.length > 0 ? `(${parts.join(' or ')})` : 'false';
}

// recordFilter for reading records: comments also need their record readable.
export function readFilter(p: Principal, obj: ObjectDef, params: unknown[], alias = 't', mode: AccessMode = 'read'): string {
  const own = recordFilter(p, obj, params, alias, mode);
  if (obj.object_type_id !== 'pc_0034' || !p.permissions) return own;
  const parent = commentParentFilter(p, params, alias);
  return own === 'true' ? parent : `(${own}) and ${parent}`;
}

export function visibleProperties(obj: ObjectDef, principal: Principal, requested?: string[]): PropertyDef[] {
  const all = activeProperties(obj).filter((p) => propertyAccess(principal, p) !== 'hidden');
  if (!requested || requested.length === 0) return all;
  return requested.map((name) => {
    const target = getProperty(obj, name);
    const prop = target && all.includes(target) ? target : undefined;
    if (!prop) throw badRequest(`unknown property "${name}"`);
    return prop;
  });
}

export function selectList(obj: ObjectDef, props: PropertyDef[]): string {
  const cols = new Set([obj.id_column, 'record_status', 'merged_into_id', ...props.map((p) => p.api_name)]);
  return [...cols].map((c) => `t.${quoteIdent(c)}`).join(', ');
}

export function serialize(obj: ObjectDef, props: PropertyDef[], row: Record<string, unknown>): RecordOut {
  const properties: Record<string, unknown> = {};
  for (const p of props) properties[p.api_name] = fromDb(p, row[p.api_name]);
  const out: RecordOut = { id: row[obj.id_column] as string, object_type_id: obj.object_type_id, record_status: row.record_status as string, properties };
  if (row.merged_into_id) out.merged_into_id = row.merged_into_id as string;
  return out;
}

// Which associated records to include with a read: the other object, and
// optionally which of its properties to return (none = ids and labels only).
export interface AssociationSpec {
  object: string;
  properties?: string[];
  limit?: number;
}

export interface AssociatedOut {
  id: string;
  labels: { label_id: string; label: string | null }[];
  properties?: Record<string, unknown>;
}

const ASSOC_DEFAULT_LIMIT = 100;
const ASSOC_MAX_LIMIT = 500;

// Parses the GET form: associations=companies,deals and
// association_properties=companies:name,companies:domain
export function parseAssociationQuery(associations?: string, associationProperties?: string): AssociationSpec[] {
  if (!associations) {
    if (associationProperties) throw badRequest('association_properties needs associations');
    return [];
  }
  const specs = new Map<string, AssociationSpec>();
  for (const name of associations.split(',').map((s) => s.trim()).filter(Boolean)) specs.set(name, { object: name });
  for (const pair of (associationProperties ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [object, property] = pair.split(':');
    const spec = specs.get(object);
    if (!spec || !property) throw badRequest(`association_properties entries look like companies:name, and the object must be listed in associations ("${pair}")`);
    (spec.properties ??= []).push(property);
  }
  return [...specs.values()];
}

function validateSpecs(specs: unknown): AssociationSpec[] {
  if (specs === undefined) return [];
  if (!Array.isArray(specs) || specs.length > 10) throw badRequest('associations must be an array of at most 10 {object, properties?, limit?}');
  return specs.map((s) => {
    if (!s || typeof s.object !== 'string') throw badRequest('each association needs an object');
    if (s.properties !== undefined && (!Array.isArray(s.properties) || !s.properties.every((p: unknown) => typeof p === 'string'))) {
      throw badRequest(`associations.${s.object}.properties must be an array of property names`);
    }
    if (s.limit !== undefined && (!Number.isInteger(s.limit) || s.limit < 1 || s.limit > ASSOC_MAX_LIMIT)) {
      throw badRequest(`associations.${s.object}.limit must be 1 to ${ASSOC_MAX_LIMIT}`);
    }
    return s as AssociationSpec;
  });
}

// Loads associated records for many source records at once. Only active
// associated records the caller may read are returned; hidden properties are
// never included. Records with more than `limit` associations per object get the
// oldest `limit` associations.
export async function attachAssociations(db: Db, obj: ObjectDef, principal: Principal, records: RecordOut[], specs: AssociationSpec[]): Promise<void> {
  if (specs.length === 0 || records.length === 0) return;
  const ids = records.map((r) => r.id);
  for (const spec of specs) {
    const other = await objectForWrite(spec.object);
    requireObjectPermission(principal, other, 'read');
    const props = spec.properties ? visibleProperties(other, principal, spec.properties) : [];
    const limit = spec.limit ?? ASSOC_DEFAULT_LIMIT;
    const params: unknown[] = [obj.object_type_id, ids, other.object_type_id];
    const access = readFilter(principal, other, params);
    const { rows } = await db.query(
      `select a.record_id as "__source_id", a.label_id as "__label_id", a.label as "__label", ${selectList(other, props)}
       from crm.associations_both a
       join crm.${quoteIdent(other.object_type_id)} t on t.${quoteIdent(other.id_column)} = a.other_record_id
       where a.object_type_id = $1 and a.record_id = any ($2) and a.other_object_type_id = $3
         and t.record_status = 'active' and ${access}
       order by a.record_id, a.created_at, a.association_id`,
      params
    );
    const bySource = new Map<string, Map<string, AssociatedOut>>();
    for (const row of rows) {
      const associatedById = bySource.get(row.__source_id) ?? new Map<string, AssociatedOut>();
      bySource.set(row.__source_id, associatedById);
      const otherId = row[other.id_column] as string;
      let entry = associatedById.get(otherId);
      if (!entry) {
        if (associatedById.size >= limit) continue;
        entry = { id: otherId, labels: [] };
        if (spec.properties) entry.properties = serialize(other, props, row).properties;
        associatedById.set(otherId, entry);
      }
      entry.labels.push({ label_id: row.__label_id, label: row.__label });
    }
    for (const r of records) {
      r.associations ??= {};
      r.associations[other.api_name] = [...(bySource.get(r.id)?.values() ?? [])];
    }
  }
}

// Gets one record. Merged ids resolve to the record they were merged into.
export async function getRecord(
  db: Db, obj: ObjectDef, principal: Principal, id: string, requested?: string[], associations: AssociationSpec[] = []
): Promise<RecordOut> {
  // the role first; failing that, an @mention of the caller (mentionGrant)
  let viaMention = false;
  let roleReads = true;
  try {
    requireObjectPermission(principal, obj, 'read');
  } catch (err) {
    if (!(await mentionGrant(db, principal, obj, id))) throw err;
    viaMention = true;
    roleReads = false;
  }
  const props = visibleProperties(obj, principal, requested);
  for (let hop = 0; hop < 5; hop++) {
    const params: unknown[] = [id];
    const access = viaMention ? 'true' : readFilter(principal, obj, params);
    const { rows } = await db.query(
      `select ${selectList(obj, props)} from crm.${quoteIdent(obj.object_type_id)} t
       where t.${quoteIdent(obj.id_column)} = $1 and t.record_status <> 'deleted' and ${access}`,
      params
    );
    if (rows.length === 0) {
      // outside the caller's own/team records: an @mention still opens it
      if (!viaMention && (await mentionGrant(db, principal, obj, id))) {
        viaMention = true;
        hop--;
        continue;
      }
      break;
    }
    if (rows[0].record_status === 'merged' && rows[0].merged_into_id) {
      // a mention opens the record it is in, not the one that was merged into
      id = rows[0].merged_into_id as string;
      viaMention = false;
      if (!roleReads) {
        if (!(await mentionGrant(db, principal, obj, id))) break;
        viaMention = true;
      }
      continue;
    }
    const record = serialize(obj, props, rows[0]);
    // what it is associated with stays behind the caller's role
    if (viaMention) record.via_mention = true;
    else await attachAssociations(db, obj, principal, [record], associations);
    return record;
  }
  // keeps "not found" in the text: the record page looks for it to show its not-found state
  throw notFound(`This ${obj.label_singular.toLowerCase()} was not found. It may have been deleted, or the address may be mistyped.`);
}

// Reads up to 100 records by id in one call. Merged ids resolve to their
// winner (reported as requested_id on the result). Ids that do not exist or
// are not visible are listed in not_found.
export async function batchReadRecords(
  db: Db, obj: ObjectDef, principal: Principal, body: { ids?: unknown; properties?: string[]; associations?: unknown }
): Promise<{ results: RecordOut[]; not_found: string[] }> {
  requireObjectPermission(principal, obj, 'read');
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || !ids.every((i) => typeof i === 'string')) {
    throw badRequest('ids must be an array of 1 to 100 record IDs');
  }
  const specs = validateSpecs(body.associations);
  const props = visibleProperties(obj, principal, body.properties);
  // requested id -> id currently being looked up (follows merges)
  const lookup = new Map<string, string>([...new Set(ids as string[])].map((i) => [i, i]));
  const found = new Map<string, Record<string, unknown>>();
  let pending = [...new Set(lookup.values())];
  for (let hop = 0; hop < 5 && pending.length > 0; hop++) {
    const params: unknown[] = [pending];
    const access = readFilter(principal, obj, params);
    const { rows } = await db.query(
      `select ${selectList(obj, props)} from crm.${quoteIdent(obj.object_type_id)} t
       where t.${quoteIdent(obj.id_column)} = any ($1) and t.record_status <> 'deleted' and ${access}`,
      params
    );
    const next = new Set<string>();
    for (const row of rows) {
      const rowId = row[obj.id_column] as string;
      if (row.record_status === 'merged' && row.merged_into_id) {
        for (const [req, cur] of lookup) if (cur === rowId) lookup.set(req, row.merged_into_id);
        if (!found.has(row.merged_into_id)) next.add(row.merged_into_id);
      } else {
        found.set(rowId, row);
      }
    }
    pending = [...next];
  }
  const records = new Map<string, RecordOut>();
  for (const [id, row] of found) records.set(id, serialize(obj, props, row));
  await attachAssociations(db, obj, principal, [...records.values()], specs);

  const results: RecordOut[] = [];
  const emitted = new Set<string>();
  const notFound: string[] = [];
  for (const [requested, current] of lookup) {
    const rec = records.get(current);
    if (!rec) {
      notFound.push(requested);
      continue;
    }
    if (requested === current) {
      if (!emitted.has(current)) results.push(rec);
      emitted.add(current);
    } else {
      results.push({ ...rec, requested_id: requested });
    }
  }
  return { results, not_found: notFound };
}


// What filters on associated records need (see AssociationFilterContext): the
// associated objects they name, each readable by the caller, with the caller's
// record access and hidden properties. principal null (checking a saved
// filter's shape) skips the access checks. undefined when no filter needs one.
export async function filterAssociationContext(obj: ObjectDef, groups: FilterGroup[] | undefined, principal: Principal | null): Promise<AssociationFilterContext | undefined> {
  if (principal) await assertListsReadable(principal, filterListIds(groups));
  const names = filterAssociationObjects(groups);
  if (names.length === 0) return undefined;
  return associationContext(obj, names, principal);
}

// Who is in a list is only for people who can read the list, so a filter on a
// list they cannot read is refused: leaving the list out would quietly show
// everyone for "not in". One that is gone answers the same.
export async function assertListsReadable(p: Principal, ids: string[]): Promise<void> {
  if (!p.permissions || ids.length === 0) return;
  const lists = await getObject('lists');
  requireObjectPermission(p, lists, 'read');
  const params: unknown[] = [ids];
  const access = recordFilter(p, lists, params);
  const { rows } = await pool.query(
    `select count(*)::int as n from crm.pc_0064 t where t.pc_0064_id = any ($1::text[]) and t.record_status <> 'deleted' and ${access}`, params);
  if (rows[0].n !== ids.length) throw notFound('A list in these filters was not found. It may have been deleted, or you may not have access to it.');
}

// The same for any set of associated objects (by api_name): lists name theirs in
// their definition (lists/compile.ts).
export async function associationContext(obj: ObjectDef, names: string[], principal: Principal | null): Promise<AssociationFilterContext> {
  const objects = new Map<string, ObjectDef>();
  for (const name of names) {
    const other = await getObject(name).catch(() => null);
    if (!other) throw badRequest(`unknown object "${name}" in a filter's association`);
    if (principal) requireObjectPermission(principal, other, 'read');
    objects.set(name, other);
  }
  // which way the associations are stored: from the labels between the two objects
  // (archived ones too, their associations remain)
  const codes = [...new Set([...objects.values()].map((o) => o.object_type_id))];
  const { rows } = await pool.query(
    `select o as code, bool_or(l.from_object_type = $1 and l.to_object_type = o) as forward,
            bool_or(l.from_object_type = o and l.to_object_type = $1) as reverse
     from unnest($2::text[]) o left join meta.pc_0004 l
       on (l.from_object_type = $1 and l.to_object_type = o) or (l.from_object_type = o and l.to_object_type = $1)
     group by o`,
    [obj.object_type_id, codes]
  );
  const directions = new Map(rows.map((r) => [r.code as string, { forward: r.forward === true, reverse: r.reverse === true }]));
  return {
    objects,
    directions,
    access: (other, alias, params) => (principal ? readFilter(principal, other, params, alias) : 'true'),
    isHidden: (p) => principal ? propertyAccess(principal, p) === 'hidden' : isSignerBearerKey(p)
  };
}

// up to this many matches, a search fetches them all and sorts them (see searchRecords)
const FEW_MATCHES = 1000;
// The ids of up to FEW_MATCHES + 1 matches. For a text search the limit stays
// out of Postgres' sight: with it, it may read the table row by row, hoping to
// meet that many matches soon (92 ms instead of 4 at 100,000 contacts). The
// rows are still read only as far as needed.
const probeSql = (id: string, table: string, where: string, byText: boolean): string => {
  const matches = `select ${id} as id from ${table} t where ${where}`;
  return byText ? `with m as materialized (${matches}) select id from m limit ${FEW_MATCHES + 1}` : `${matches} limit ${FEW_MATCHES + 1}`;
};
// records an export reads at a time
const EXPORT_PAGE = 200;

export async function searchRecords(obj: ObjectDef, principal: Principal, req: SearchRequest) {
  requireObjectPermission(principal, obj, 'read');
  const counting = countMode(req.count);
  const props = visibleProperties(obj, principal, req.properties);
  const params: unknown[] = [];
  const hidden = (p: PropertyDef) => propertyAccess(principal, p) === 'hidden';
  const q = compileSearch(obj, req, params, hidden, await filterAssociationContext(obj, req.filter_groups, principal));
  const access = readFilter(principal, obj, params);
  const table = `crm.${quoteIdent(obj.object_type_id)}`;
  const counted = `select count(*)::int as n from ${table} t where ${q.where} and ${access}`;
  // one or two letters: the count stops just past COUNT_CAP
  const stops = counting !== 'exact' && isShortQuery(req.query);
  const countedUpTo = `select count(*)::int as n from (select 1 from ${table} t where ${q.where} and ${access} limit ${COUNT_CAP + 1}) c`;
  const page = pageSql(selectList(obj, props), table, obj.id_column, `${q.where} and ${access}`, q);
  // the whole table, which the caller may read in full: the running count
  // (migration 0147) instead of counting every row
  const whole = !req.query && !req.filter_groups?.length && access === 'true';
  const total = async (): Promise<number | null> => {
    if (counting === 'none') return null;
    const { rows: c } = whole
      ? await pool.query('select meta.record_count($1, $2)::int as n', [obj.object_type_id, req.status ?? 'active'])
      : await pool.query(stops ? countedUpTo : counted, params);
    return c[0].n as number;
  };
  // total_capped: there are more than total
  const totals = (n: number | null) => (stops && n !== null && n > COUNT_CAP ? { total: COUNT_CAP, total_capped: true } : { total: n });
  if (counting === 'only' || counting === 'exact') return { ...totals(await total()), results: [], next: null };
  let rows: Record<string, unknown>[];
  let n: number | null;
  if (req.query || req.filter_groups?.length) {
    // A search or filter. Postgres often guesses thousands of matches where
    // there are few or none, and then walks the whole table in sort order
    // looking for them (4 s for "acme" at a million contacts). A probe for
    // up to FEW_MATCHES + 1 ids finds them through the indexes: none, no
    // page query; a few, fetch exactly those and sort them; many, the usual
    // query. The exact count runs alongside.
    const id = quoteIdent(obj.id_column);
    const countP = total();
    countP.catch(() => undefined); // awaited below; this keeps an early probe failure from leaving it unhandled
    const { rows: probe } = await pool.query(probeSql(`t.${id}`, table, `${q.where} and ${access}`, !!req.query), params);
    if (probe.length === 0 || q.offset >= probe.length && probe.length <= FEW_MATCHES) {
      rows = [];
    } else if (probe.length <= FEW_MATCHES) {
      rows = (await pool.query(
        `select ${selectList(obj, props)} from ${table} t where t.${id} = any ($1::text[]) order by ${q.orderBy} limit ${q.limit} offset ${q.offset}`,
        [probe.map((r) => r.id)]
      )).rows;
    } else {
      rows = (await pool.query(page, params)).rows;
    }
    n = await countP;
  } else {
    const [p, c] = await Promise.all([pool.query(page, params), total()]);
    rows = p.rows;
    n = c;
  }
  const results = rows.map((r) => serialize(obj, props, r));
  await attachAssociations(pool, obj, principal, results, validateSpecs(req.associations));
  return {
    ...totals(n),
    results,
    next: nextCursor(q.offset, q.limit, rows.length)
  };
}

// Every match of a search, page by page, for exports: the order is settled once
// (which records, sorted as searchRecords sorts them), then each page is read
// by record id instead of sorting everything again to skip the pages before
// it. The ids are kept as one text, 11 bytes each, since there may be a million.
// matched is told how many there are. The list is the one at the start: a record that changes meanwhile comes
// once, in its place, with its values of that moment; one that is archived, or
// that the caller may no longer see, is left out.
export async function* searchPages(obj: ObjectDef, principal: Principal, req: SearchRequest, max: number, matched?: (n: number) => void) {
  requireObjectPermission(principal, obj, 'read');
  const props = visibleProperties(obj, principal, req.properties);
  const params: unknown[] = [];
  const hidden = (p: PropertyDef) => propertyAccess(principal, p) === 'hidden';
  const q = { ...compileSearch(obj, { ...req, after: undefined }, params, hidden, await filterAssociationContext(obj, req.filter_groups, principal)), limit: max };
  const access = readFilter(principal, obj, params);
  const table = `crm.${quoteIdent(obj.object_type_id)}`;
  const idCol = `t.${quoteIdent(obj.id_column)}`;
  const where = `${q.where} and ${access}`;
  const joined = async (sql: string, values: unknown[]) => (await pool.query(`select string_agg(id, ',') as ids from (${sql}) x`, values)).rows[0]?.ids as string | null ?? '';
  let ids: string | null = null;
  if (req.query || req.filter_groups?.length) {
    // few matches: found through the indexes, then sorted (see searchRecords)
    const { rows: probe } = await pool.query(probeSql(idCol, table, where, !!req.query), params);
    if (probe.length === 0) return void matched?.(0);
    if (probe.length <= FEW_MATCHES) {
      ids = await joined(`select ${idCol} as id from ${table} t where ${idCol} = any ($1::text[]) order by ${q.orderBy} limit ${max}`, [probe.map((r) => r.id)]);
    }
  }
  ids ??= await joined(pageSql(`${idCol} as id`, table, obj.id_column, where, q), params);
  // every id is as long as the first
  const step = ids.indexOf(',') + 1 || ids.length + 1;
  const total = ids ? Math.round((ids.length + 1) / step) : 0;
  matched?.(total);
  const pageParams: unknown[] = [null, req.status ?? 'active'];
  const still = readFilter(principal, obj, pageParams);
  for (let at = 0; at < total; at += EXPORT_PAGE) {
    pageParams[0] = ids.slice(at * step, (at + EXPORT_PAGE) * step - 1).split(',');
    const { rows } = await pool.query(
      `select ${selectList(obj, props)} from ${table} t where ${idCol} = any ($1::text[]) and t.record_status = $2 and ${still}
       order by array_position($1::text[], ${idCol})`, pageParams);
    yield rows.map((row) => serialize(obj, props, row));
  }
}

// The ids of every record a search matches and the principal may change
// (mode), as SQL selecting "id": a bulk job's "select all" (bulk-jobs.ts).
// Only the search's query, status and filters count; sorts and paging don't.
export async function matchingIdsSql(obj: ObjectDef, principal: Principal, req: SearchRequest, params: unknown[], mode: AccessMode): Promise<string> {
  requireObjectPermission(principal, obj, 'read');
  const hidden = (p: PropertyDef) => propertyAccess(principal, p) === 'hidden';
  const search: SearchRequest = { query: req.query, status: req.status, filter_groups: req.filter_groups };
  const q = compileSearch(obj, search, params, hidden, await filterAssociationContext(obj, req.filter_groups, principal));
  const access = readFilter(principal, obj, params, 't', mode);
  return `select t.${quoteIdent(obj.id_column)} as id from crm.${quoteIdent(obj.object_type_id)} t where ${q.where} and ${access}`;
}

// Checks file ids newly placed in a file property (files.ts registers it):
// each must be a ready file the caller can already open, so putting a file
// on a record never grants access to it.
type FileIdCheck = (db: Db, principal: Principal, ids: string[], property: string) => Promise<void>;
let fileIdCheck: FileIdCheck | null = null;
export function onFilePropertyWrite(check: FileIdCheck): void {
  fileIdCheck = check;
}

interface WritePlan {
  columns: string[];
  values: unknown[];
}

// Use the same property lookup for business rules and SQL planning. Keep
// unrecognized keys so the planner still reports them as unknown.
export function canonicalWriteProperties(obj: ObjectDef, input: Record<string, unknown>): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('properties must be an object');
  const properties = new Map<string, unknown>();
  for (const [key, value] of Object.entries(input)) {
    const name = getProperty(obj, key)?.api_name ?? key;
    if (properties.has(name)) throw badRequest(`property "${name}" was supplied more than once`, { property: name });
    properties.set(name, value);
  }
  return Object.fromEntries(properties);
}

export function isUserSignInProperty(obj: ObjectDef, column: string): boolean {
  return obj.object_type_id === 'pc_0000' && (column === 'email' || column === 'status' || column === 'user_type');
}

// Choices a dry run of an import checked but did not add, per transaction:
// property -> internal values. They are left out of what is written.
const dryRunChoices = new WeakMap<pg.PoolClient, Map<string, Set<string>>>();
// thrown by planWrite for an import's group when a row must be written alone
const NEEDS_SINGLE = new Error('one row at a time');

// Validates and converts input properties; creates dropdown options on the
// fly where the property allows it.
async function planWrite(
  client: pg.PoolClient,
  obj: ObjectDef,
  principal: Principal,
  input: Record<string, unknown>,
  existing?: Record<string, unknown>,
  grouped = false
): Promise<WritePlan> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('properties must be an object');
  const plan: WritePlan = { columns: [], values: [] };
  const notStored = dryRunChoices.get(client);
  // email addresses are checked for the CRM UI and MCP, not the API itself
  // or the server's own writes (values.ts emailValueProblem)
  const channel = channelOf(principal);
  const checkEmails = channel === 'crm_ui' || channel === 'mcp';
  for (const [name, raw] of Object.entries(input)) {
    const prop = getProperty(obj, name);
    if (!prop || prop.record_status !== 'active' || propertyAccess(principal, prop) === 'hidden') throw badRequest(`unknown property "${name}"`);
    if (!isWritable(prop) || propertyAccess(principal, prop) === 'read_only') throw badRequest(`"${prop.api_name}" is read-only`);
    const { value, newOptions } = toDb(prop, raw, existing?.[prop.api_name]);
    if (checkEmails) {
      const why = emailValueProblem(prop, value, existing?.[prop.api_name]);
      if (why) throw badRequest(why, { property: prop.api_name });
    }
    if (grouped && (newOptions.length > 0 || (prop.type === 'file' && value !== null))) throw NEEDS_SINGLE;
    if (prop.type === 'file' && Array.isArray(value) && fileIdCheck) {
      const before = new Set(Array.isArray(existing?.[prop.api_name]) ? (existing![prop.api_name] as string[]) : []);
      const added = (value as string[]).filter((id) => !before.has(id));
      if (added.length > 0) await fileIdCheck(client, principal, added, prop.api_name);
    }
    for (const v of newOptions) {
      await client.query('select meta.add_option($1, $2, $3, $4)', [obj.object_type_id, prop.api_name, v, v]);
    }
    const skip = notStored?.get(prop.api_name);
    if (skip && Array.isArray(value)) {
      const kept = (value as string[]).filter((v) => !skip.has(v));
      if (kept.length === 0 && value.length > 0) continue;
      plan.columns.push(prop.api_name);
      plan.values.push(kept);
      continue;
    }
    plan.columns.push(prop.api_name);
    plan.values.push(value);
  }
  return plan;
}

// Object-specific checks run before a create or update is planned, whatever
// route the write comes from (forms check their custom HTML, see forms.ts).
// A hook gets properties with canonical keys and the current row (null on create)
// and returns the properties to write, or throws. It gets the caller on every
// write. On create it also gets the associations the record is about to be made
// with (a call's contact), so defaults can be filled in only where that person
// may write.
export type CreateContext = { principal: Principal; associations: { object: string; id: string }[] };
type WriteHook = (
  client: pg.PoolClient, properties: Record<string, unknown>, existing: Record<string, unknown> | null,
  create: CreateContext | undefined, principal: Principal
) => Promise<Record<string, unknown>>;
const writeHooks = new Map<string, WriteHook>();
// a page address the user picked (slug): /p/quote/#acme-roof
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/;
// Quote, invoice and form writes: the slug is stored lowercase and checked
// here for a readable message (the database enforces the same rule).
export function cleanSlug(properties: Record<string, unknown>): Record<string, unknown> {
  if (typeof properties.slug !== 'string') return properties;
  const slug = properties.slug.trim().toLowerCase();
  if (slug && !SLUG_RE.test(slug)) {
    throw badRequest('The page address can have lowercase letters, digits and dashes (3 to 60, not starting or ending with a dash).', { property: 'slug' });
  }
  return { ...properties, slug: slug || null };
}

export function onWrite(objectApiName: string, hook: WriteHook): void {
  writeHooks.set(objectApiName, hook);
}

// Listeners told about every record after it is created or updated, in the
// same transaction: the columns that were written and the row as it was
// before (null on create). Territories route a record whose zip was written
// this way (territories/service.ts). A listener that throws undoes the write.
type AfterWrite = (
  client: pg.PoolClient, obj: ObjectDef, principal: Principal, id: string, written: string[], existing: Record<string, unknown> | null
) => Promise<void>;
const afterWriteListeners: AfterWrite[] = [];

export function afterWrite(listener: AfterWrite): void {
  afterWriteListeners.push(listener);
}

// Create-only inputs that are not columns (a new user's role): taken out of
// the properties before the write and handed to run after the insert, in the
// same transaction, so a failure there undoes the create.
type CreateExtra = {
  fields: string[];
  run: (client: pg.PoolClient, principal: Principal, id: string, values: Record<string, unknown>) => Promise<void>;
};
const createExtras = new Map<string, CreateExtra>();

export function onCreate(objectApiName: string, extra: CreateExtra): void {
  createExtras.set(objectApiName, extra);
}

type RecordAssociation = { object: string; id: string; label_id?: string };

// Generic API creates accept caller-selected targets. Other workflows (such as
// comments and form submissions) supply associations under their own rules.
export async function createRecordWithUserAssociations(
  obj: ObjectDef,
  principal: Principal,
  properties: Record<string, unknown>,
  associations: RecordAssociation[] = [],
  source?: string
): Promise<string> {
  requireObjectPermission(principal, obj, 'create');
  if (!Array.isArray(associations) || associations.some((a) => !a || typeof a.object !== 'string' || typeof a.id !== 'string')) {
    throw badRequest('associations must be a list of {object, id}');
  }
  const targets = new Map<ObjectDef, string[]>();
  if (associations.length) {
    for (const a of associations) {
      const to = await objectForWrite(a.object);
      assertUserAssociable(obj, to);
      const ids = targets.get(to) ?? [];
      ids.push(a.id);
      targets.set(to, ids);
    }
  }
  return withTxAndLookups({ principal, source }, async (client) => {
    for (const [to, ids] of targets) await assertAssociationTargetReadable(client, to, principal, ids);
    return createRecord(client, obj, principal, properties, associations);
  });
}

export async function createRecord(
  client: pg.PoolClient,
  obj: ObjectDef,
  principal: Principal,
  properties: Record<string, unknown>,
  associations: RecordAssociation[] = []
): Promise<string> {
  requireObjectPermission(principal, obj, 'create');
  // a comment goes on exactly one record (migration 0085 checks it at commit)
  if (obj.object_type_id === 'pc_0034' && associations.length !== 1) {
    throw badRequest('a comment must be on one record: add it with POST /v1/objects/<object>/<record id>/comments, or the add_comment MCP tool');
  }
  const extra = createExtras.get(obj.api_name);
  const extraValues: Record<string, unknown> = {};
  if (extra) {
    properties = { ...(properties ?? {}) };
    for (const f of extra.fields) {
      extraValues[f] = properties[f];
      delete properties[f];
    }
  }
  const hook = writeHooks.get(obj.api_name);
  properties = canonicalWriteProperties(obj, properties ?? {});
  if (hook) properties = await hook(client, properties, null, { principal, associations }, principal);
  const plan = await planWrite(client, obj, principal, properties ?? {});
  const cols = plan.columns.map(quoteIdent).join(', ');
  const vals = plan.values.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query(
    plan.columns.length
      ? `insert into crm.${quoteIdent(obj.object_type_id)} (${cols}) values (${vals}) returning ${quoteIdent(obj.id_column)} as id`
      : `insert into crm.${quoteIdent(obj.object_type_id)} default values returning ${quoteIdent(obj.id_column)} as id`,
    plan.values
  );
  const id = rows[0].id as string;
  for (const a of associations) {
    await client.query('select meta.associate($1, $2, $3, $4, $5)', [obj.object_type_id, id, a.object, a.id, a.label_id ?? null]);
  }
  if (extra) await extra.run(client, principal, id, extraValues);
  for (const l of afterWriteListeners) await l(client, obj, principal, id, plan.columns, null);
  return id;
}

// ---- imports: many rows at once ------------------------------------------------
// Rows are checked one by one here (same checks, same order, same messages as
// createRecord and updateRecord), then a group is written with one insert and
// one update per set of columns, under one savepoint. A group the database
// refuses is split in half until the bad row is alone, and that row takes the
// normal path, so its message is the one it always had. A row that depends on
// an earlier one (same record, same value to match on, a unique value the group
// is about to write) starts a new group.
//
// A dry run (release) undoes each group as soon as it is checked, so nobody
// waits for the records it touched until the whole file is done. A group stays
// until the last row that can meet it is checked: a row can only meet an
// earlier one through a value that has to be unique.
export interface ImportOutcome { savedIds: string[]; created: number; updated: number; errors: { index: number; error: string }[] }
export interface ImportOptions {
  // upsert: the unique property that finds the record a row updates
  idProperty?: string | null;
  // a dry run's new choices, which were not stored: property -> internal values
  notStored?: Map<string, Set<string>>;
  // a dry run: the caller rolls everything back
  release?: boolean;
  // rows written together; 1 writes each on its own (the tests compare the two)
  group?: number;
}
const IMPORT_GROUP = 100;
// objects whose write hook only looks at the row itself
const ROW_ONLY_HOOKS = new Set(['contacts']);
// users (sign-in checks, roles) and comments (always on one record)
const NEVER_GROUPED = new Set(['pc_0000', 'pc_0034']);
// triggers that do not look at the table's other records
const ROW_ONLY_TRIGGERS = [
  'tg_object_before_write', 'tg_object_after_write', 'tg_dropdown_dates', 'tg_unique_values', 'tg_record_count_insert', 'tg_record_count_update',
  'tg_record_count_delete', 'tg_erased_email_check', 'tg_contact_calendar_lookback', 'tg_scheduled_texts_contact', 'tg_booking_texts_forget',
  'tg_contact_signal_id', 'tg_contact_whatsapp_id'
];

interface PlannedRow { index: number; id: string | null; existing: Record<string, unknown> | null; plan: WritePlan }

// Whether records of an object may be written several at a time: nothing in its
// write path looks at more than the record itself.
const groupable = (obj: ObjectDef) => !createExtras.has(obj.api_name) && !NEVER_GROUPED.has(obj.object_type_id)
  && (!writeHooks.has(obj.api_name) || ROW_ONLY_HOOKS.has(obj.api_name));

async function columnTypes(client: pg.PoolClient, obj: ObjectDef): Promise<Map<string, string>> {
  const { rows } = await client.query<{ name: string; type: string }>(
    'select attname as name, format_type(atttypid, atttypmod) as type from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped',
    [`crm.${quoteIdent(obj.object_type_id)}`]);
  return new Map(rows.map((t) => [t.name, t.type]));
}

// One update per set of columns, for records already checked and locked.
async function writeUpdates(client: pg.PoolClient, obj: ObjectDef, typeOf: Map<string, string>, list: { id: string; plan: WritePlan }[]): Promise<void> {
  const bySet = new Map<string, { id: string; plan: WritePlan }[]>();
  for (const x of list) {
    if (x.plan.columns.length === 0) continue;
    const k = x.plan.columns.join('\u0000');
    const same = bySet.get(k);
    if (same) same.push(x);
    else bySet.set(k, [x]);
  }
  for (const same of bySet.values()) {
    const cols = same[0].plan.columns;
    const params: unknown[] = [];
    // the first row says what type each column has
    const cast = (row: number, col: number) => (row > 0 ? '' : `::${col === 0 ? 'text' : typeOf.get(cols[col - 1])}`);
    const tuples = same.map((x, r) => `(${[x.id, ...x.plan.values].map((v, c) => `$${params.push(v)}${cast(r, c)}`).join(', ')})`);
    await client.query(
      `update crm.${quoteIdent(obj.object_type_id)} t set ${cols.map((c, i) => `${quoteIdent(c)} = v.c${i}`).join(', ')}
       from (values ${tuples.join(', ')}) v (id, ${cols.map((_, i) => `c${i}`).join(', ')}) where t.${quoteIdent(obj.id_column)} = v.id`, params);
  }
}

export async function importRecords(
  client: pg.PoolClient, obj: ObjectDef, principal: Principal, rows: Record<string, unknown>[], opts: ImportOptions = {}
): Promise<ImportOutcome> {
  if (opts.notStored?.size) dryRunChoices.set(client, opts.notStored);
  try {
    return await importRows(client, obj, principal, rows, opts.idProperty ?? null, opts.release === true, opts.group ?? IMPORT_GROUP);
  } finally {
    dryRunChoices.delete(client);
  }
}

async function importRows(
  client: pg.PoolClient, obj: ObjectDef, principal: Principal, rows: Record<string, unknown>[], idProperty: string | null, release: boolean, size: number
): Promise<ImportOutcome> {
  const out: ImportOutcome = { savedIds: [], created: 0, updated: 0, errors: [] };
  const table = `crm.${quoteIdent(obj.object_type_id)}`;
  const idCol = quoteIdent(obj.id_column);
  const matchProp = idProperty ? getProperty(obj, idProperty) : undefined;
  const keyOf = (row: Record<string, unknown>) => {
    if (!idProperty) return undefined;
    const k = row[idProperty];
    return k === undefined || k === null || (typeof k === 'string' && k.trim() === '') ? undefined : k;
  };

  // one row, as always; the record it saved, if it did
  const single = async (index: number): Promise<string | null> => {
    const row = rows[index];
    await client.query('savepoint import_row');
    try {
      const k = keyOf(row);
      let id = k !== undefined ? await findIdByUnique(client, obj, idProperty!, k, principal) : null;
      if (id) {
        await updateRecord(client, obj, principal, id, await upsertProperties(client, obj, idProperty!, id, row));
        out.updated++;
      } else {
        id = await createRecord(client, obj, principal, row);
        out.created++;
      }
      out.savedIds.push(id);
      await client.query('release savepoint import_row');
      return id;
    } catch (err) {
      await client.query('rollback to savepoint import_row');
      out.errors.push({ index, error: (err as Error).message });
      return null;
    }
  };

  const hook = writeHooks.get(obj.api_name);
  if (size <= 1 || !groupable(obj)) {
    for (let i = 0; i < rows.length; i++) await single(i);
    return out;
  }
  const typeOf = await columnTypes(client, obj);
  const uniques = activeProperties(obj).filter((p) => p.options.unique === true && (isMultiType(p) || p.type === 'text'));

  // Dry runs: the last row of the file with each unique value, whatever the
  // property. Written alike here and in valuesOf, so a later row that could
  // match or clash with an earlier one is always seen (a value too many only
  // keeps a group longer).
  const lastRow = new Map<string, number>();
  const rowValues: string[][] = [];
  const plainKey = (v: unknown) => String(v).trim().toLowerCase();
  if (release) {
    const { rows: other } = await client.query(
      `select 1 from pg_trigger t join pg_proc f on f.oid = t.tgfoid where t.tgrelid = $1::regclass and not t.tgisinternal and not f.proname = any ($2)
       union all select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
         where i.indrelid = $1::regclass and i.indisunique and not i.indisprimary and not c.relname = any ($3) limit 1`,
      [table, ROW_ONLY_TRIGGERS, uniques.map((u) => `pci_${u.pc_0002_id}_uq`)]);
    if (other.length > 0) release = false;
  }
  if (release) {
    for (const [i, row] of rows.entries()) {
      const vals = new Set<string>();
      for (const [k, v] of Object.entries(row)) {
        const prop = getProperty(obj, k);
        if (!prop || v === null || v === undefined || !uniques.includes(prop)) continue;
        for (const e of Array.isArray(v) ? v : [v]) {
          const text = e && typeof e === 'object' ? (e as { value?: unknown }).value : e;
          if (text === null || text === undefined) continue;
          for (const one of isMultiType(prop) ? splitMultiText(prop.type, String(text)) : [String(text)]) {
            vals.add(plainKey(one));
            if (!isMultiType(prop)) continue;
            // a value that is not an address or number fails its own row
            try { vals.add(plainKey(normalizeMultiValue(prop.type, one))); } catch { /* refused later */ }
          }
        }
      }
      rowValues.push([...vals]);
      for (const v of vals) lastRow.set(v, i);
    }
  }
  // the unique values a record has now
  const valuesOf = (record: Record<string, unknown> | null | undefined): string[] =>
    (record ? uniques : []).flatMap((u) => {
      const v = record![u.api_name];
      if (v === null || v === undefined) return [];
      return isMultiType(u) ? (Array.isArray(v) ? v : []).map((e) => plainKey((e as { value?: unknown }).value)) : [plainKey(v)];
    });

  // which record each row's value to match on finds, for all rows of a group
  const match = async (idx: number[]): Promise<Map<number, { id: string | null; keys: string[] } | Error>> => {
    const found = new Map<number, { id: string | null; keys: string[] } | Error>();
    const wanted = new Map<number, string[]>();
    for (const i of idx) {
      const k = keyOf(rows[i]);
      if (k === undefined) { found.set(i, { id: null, keys: [] }); continue; }
      try {
        // the checks of findIdByUnique
        const prop = matchProp;
        if (prop && propertyAccess(principal, prop) === 'hidden') throw badRequest(`unknown property "${idProperty}"`);
        if (!prop || isSignerBearerKey(prop) || (prop.type !== 'text' && !isMultiType(prop)) || prop.options.unique !== true) {
          throw badRequest(`id_property "${idProperty}" must be a unique text, email or phone property`);
        }
        if (typeof k !== 'string') throw badRequest(`missing "${prop.api_name}" value to match on`);
        if (isMultiType(prop)) {
          try {
            wanted.set(i, splitMultiText(prop.type, k).map((v) => normalizeMultiValue(prop.type as 'email' | 'phone', v)));
          } catch (err) {
            if (err instanceof MultiValueError) throw badRequest(`${prop.label}: ${err.message}`, { property: prop.api_name });
            throw err;
          }
        } else {
          // Postgres refuses this character: that must fail its own row, not the lookup of them all
          if (k.includes('\u0000')) throw NEEDS_SINGLE;
          wanted.set(i, [k]);
        }
      } catch (err) {
        found.set(i, err as Error);
      }
    }
    if (wanted.size === 0) return found;
    if (isMultiType(matchProp!)) {
      const { rows: hits } = await client.query<{ value: string; id: string }>(
        `select u.value, u.record_id as id from crm.unique_values u join ${table} t on t.${idCol} = u.record_id
         where u.property_id = $1 and u.value = any ($2) and t.record_status in ('active', 'archived')`,
        [matchProp!.pc_0002_id, [...new Set([...wanted.values()].flat())]]);
      const byValue = new Map(hits.map((h) => [h.value, h.id])); // unique per property
      for (const [i, vals] of wanted) found.set(i, { id: vals.map((v) => byValue.get(v)).find((x) => x) ?? null, keys: vals });
    } else {
      const col = quoteIdent(matchProp!.api_name);
      const ci = matchProp!.options.case_insensitive === true;
      const list = [...wanted];
      const { rows: hits } = await client.query<{ n: number; id: string }>(
        `select v.n::int as n, h.id from unnest($1::text[]) with ordinality v (x, n)
         cross join lateral (select t.${idCol} as id from ${table} t where ${ci ? `lower(t.${col}) = lower(v.x)` : `t.${col} = v.x`} and t.record_status in ('active', 'archived') limit 1) h`,
        [list.map(([, v]) => v[0])]);
      const byN = new Map(hits.map((h) => [h.n, h.id]));
      list.forEach(([i, v], n) => found.set(i, { id: byN.get(n + 1) ?? null, keys: [ci ? v[0].toLowerCase() : v[0]] }));
    }
    return found;
  };

  // the unique values a planned row is about to store, to see clashes before the database does
  const uniqueKeys = (plan: WritePlan): string[] => {
    const keys: string[] = [];
    for (const u of uniques) {
      const at = plan.columns.indexOf(u.api_name);
      const v = at >= 0 ? plan.values[at] : null;
      if (typeof v !== 'string') continue;
      if (isMultiType(u)) for (const e of JSON.parse(v) as { value: string }[]) keys.push(`${u.pc_0002_id} ${e.value}`);
      else keys.push(`${u.pc_0002_id} ${u.options.case_insensitive === true ? v.toLowerCase() : v}`);
    }
    return keys;
  };

  const write = async (group: PlannedRow[]): Promise<void> => {
    if (group.length === 0) return;
    if (group.length === 1) {
      await single(group[0].index);
      return;
    }
    await client.query('savepoint import_group');
    const ids = new Map<number, string>();
    try {
      const creates = group.filter((g) => !g.id);
      if (creates.length > 0) {
        const cols = [...new Set(creates.flatMap((g) => g.plan.columns))];
        const params: unknown[] = [];
        // a column this row does not have keeps its default
        const tuples = creates.map((g) => {
          const at = new Map(g.plan.columns.map((c, i) => [c, i]));
          return `(${cols.map((c) => (at.has(c) ? `$${params.push(g.plan.values[at.get(c)!])}` : 'default')).join(', ')})`;
        });
        const sql = `insert into ${table} (${cols.map(quoteIdent).join(', ')}) values ${tuples.join(', ')} returning ${idCol} as id`;
        const { rows: made } = await client.query<{ id: string }>(sql, params);
        creates.forEach((g, i) => ids.set(g.index, made[i].id));
      }
      for (const g of group) if (g.id) ids.set(g.index, g.id);
      await writeUpdates(client, obj, typeOf, group.flatMap((g) => (g.id ? [{ id: g.id, plan: g.plan }] : [])));
      for (const g of group) {
        if (g.id && g.plan.columns.length === 0) continue;
        for (const l of afterWriteListeners) await l(client, obj, principal, ids.get(g.index)!, g.plan.columns, g.existing);
      }
      await client.query('release savepoint import_group');
    } catch {
      await client.query('rollback to savepoint import_group');
      const half = group.length >> 1;
      await write(group.slice(0, half));
      await write(group.slice(half));
      return;
    }
    for (const g of group) {
      out.savedIds.push(ids.get(g.index)!);
      if (g.id) out.updated++;
      else out.created++;
    }
  };

  // the last row that can meet a row written since the savepoint; -1: none is open
  let meets = -1;
  const mark = (i: number, record: Record<string, unknown> | null | undefined) => {
    for (const v of [...rowValues[i], ...valuesOf(record)]) meets = Math.max(meets, lastRow.get(v) ?? -1);
  };
  let next = 0;
  while (next < rows.length) {
    const idx = Array.from({ length: Math.min(size, rows.length - next) }, (_, k) => next + k);
    if (release && meets < 0) await client.query('savepoint import_check');
    const found = await match(idx);
    // current rows of the ones to update, locked
    const updateIds = [...new Set([...found.values()].flatMap((f) => (f instanceof Error || !f.id ? [] : [f.id])))];
    const current = new Map<string, Record<string, unknown>>();
    let mayEdit: Error | null = null;
    if (updateIds.length > 0) {
      try { requireObjectPermission(principal, obj, 'edit'); } catch (err) { mayEdit = err as Error; }
      if (!mayEdit) {
        const params: unknown[] = [updateIds];
        const access = recordFilter(principal, obj, params, 't', 'edit');
        const { rows: cur } = await client.query(
          `select * from ${table} t where t.${idCol} = any ($1) and t.record_status in ('active', 'archived') and ${access} order by t.${idCol} for update`, params);
        for (const r of cur) current.set(r[obj.id_column] as string, r);
      }
    }
    const group: PlannedRow[] = [];
    const touched = new Set<string>();
    const seenKeys = new Set<string>();
    let end = next + idx.length;
    let alone: number | null = null;
    let addsMore = false;
    for (const i of idx) {
      const f = found.get(i)!;
      try {
        if (f instanceof Error) throw f;
        // depends on a row of this group: look again once that one is written
        if ((f.id && touched.has(f.id)) || f.keys.some((k) => seenKeys.has(`${matchProp!.pc_0002_id} ${k}`))) { end = i; break; }
        let existing: Record<string, unknown> | null = null;
        if (f.id) {
          if (mayEdit) throw mayEdit;
          existing = current.get(f.id) ?? null;
          if (!existing) throw notFound(`This ${obj.label_singular.toLowerCase()} was not found. It may have been archived, or you may not have access to edit it.`);
        } else requireObjectPermission(principal, obj, 'create');
        let properties = canonicalWriteProperties(obj, rows[i]);
        if (hook) properties = await hook(client, properties, existing, f.id ? undefined : { principal, associations: [] }, principal);
        const plan = await planWrite(client, obj, principal, properties, existing ?? undefined, true);
        const keys = uniqueKeys(plan);
        if (keys.some((k) => seenKeys.has(k)) || (!f.id && plan.columns.length === 0)) { end = i; alone = i; break; }
        for (const k of keys) seenKeys.add(k);
        for (const k of f.keys) seenKeys.add(`${matchProp!.pc_0002_id} ${k}`);
        if (f.id) touched.add(f.id);
        group.push({ index: i, id: f.id, existing, plan });
      } catch (err) {
        if (err === NEEDS_SINGLE) { end = i; alone = i; addsMore = true; break; }
        out.errors.push({ index: i, error: (err as Error).message });
      }
    }
    // unique values other records already have: those rows fail, alone
    const multi = uniques.filter(isMultiType).map((u) => u.pc_0002_id);
    const clashes = new Set<number>();
    if (multi.length > 0 && group.length > 1) {
      const pairs = group.flatMap((g) => uniqueKeys(g.plan).map((k) => ({ g, prop: k.slice(0, k.indexOf(' ')), value: k.slice(k.indexOf(' ') + 1) }))).filter((x) => multi.includes(x.prop));
      if (pairs.length > 0) {
        const { rows: taken } = await client.query<{ property_id: string; value: string; record_id: string }>(
          `select property_id, value, record_id from crm.unique_values where property_id = any ($1) and value = any ($2)`, [multi, [...new Set(pairs.map((x) => x.value))]]);
        const owner = new Map(taken.map((t) => [`${t.property_id} ${t.value}`, t.record_id]));
        for (const x of pairs) { const o = owner.get(`${x.prop} ${x.value}`); if (o && o !== x.g.id) clashes.add(x.g.index); }
      }
    }
    // a row written on its own
    const aloneRow = async (i: number) => {
      const updated = out.updated;
      const id = await single(i);
      if (!release || !id) return;
      const f = found.get(i);
      const was = f && !(f instanceof Error) ? f.id : null;
      // it added a choice, or saved another record than the one looked at here: keep it to the end
      if ((i === alone && addsMore) || (was ? was !== id : out.updated > updated)) meets = rows.length;
      else mark(i, was ? current.get(was) : null);
    };
    // in file order: the rows between two clashes are one group
    let run: PlannedRow[] = [];
    for (const g of group) {
      if (!clashes.has(g.index)) { run.push(g); continue; }
      await write(run);
      run = [];
      await aloneRow(g.index);
    }
    await write(run);
    if (alone !== null) { await aloneRow(alone); end = alone + 1; }
    if (release) {
      for (const g of group) mark(g.index, g.existing);
      // no later row can meet what was written since the savepoint
      if (meets < end) {
        await client.query('rollback to savepoint import_check');
        await client.query('release savepoint import_check');
        meets = -1;
      }
    }
    next = end;
  }
  out.errors.sort((a, b) => a.index - b.index);
  return out;
}

export async function updateRecord(
  client: pg.PoolClient,
  obj: ObjectDef,
  principal: Principal,
  id: string,
  properties: Record<string, unknown>
): Promise<void> {
  requireObjectPermission(principal, obj, 'edit');
  const params: unknown[] = [id];
  const access = recordFilter(principal, obj, params, 't', 'edit');
  const { rows } = await client.query(
    `select * from crm.${quoteIdent(obj.object_type_id)} t
     where t.${quoteIdent(obj.id_column)} = $1 and t.record_status in ('active', 'archived') and ${access} for update`,
    params
  );
  if (rows.length === 0) throw notFound(`This ${obj.label_singular.toLowerCase()} was not found. It may have been archived, or you may not have access to edit it.`);
  // only the person who wrote a comment changes it, whatever the path
  if (obj.object_type_id === 'pc_0034' && rows[0].created_by !== principal.actor) {
    throw forbidden('only the person who wrote a comment can change it');
  }
  const hook = writeHooks.get(obj.api_name);
  properties = canonicalWriteProperties(obj, properties);
  if (hook) properties = await hook(client, properties, rows[0], undefined, principal);
  const plan = await planWrite(client, obj, principal, properties, rows[0]);
  if (plan.columns.length === 0) return;
  // An upsert can echo a user's existing email as its lookup key. Compare
  // converted values so only changes need the account management checks.
  if (plan.columns.some((column, i) => {
    if (!isUserSignInProperty(obj, column)) return false;
    const value = plan.values[i];
    // pg reads jsonb as an object; toDb sends it as serialized JSON.
    return !isDeepStrictEqual(rows[0][column], column === 'email' && typeof value === 'string' ? JSON.parse(value) : value);
  })) {
    await requireUserSignInChange(client, principal, id);
  }
  const sets = plan.columns.map((c, i) => `${quoteIdent(c)} = $${i + 2}`).join(', ');
  await client.query(`update crm.${quoteIdent(obj.object_type_id)} set ${sets} where ${quoteIdent(obj.id_column)} = $1`, [id, ...plan.values]);
  for (const l of afterWriteListeners) await l(client, obj, principal, id, plan.columns, rows[0]);
}

// A merge fills the winner's empty fields from the loser in SQL, past
// planWrite. Refused when that would really change a property this caller's
// role hides or makes read-only. Properties nobody may write (when a contact
// opted out of texts, ...) still carry over: they are the system's to keep.
export async function checkMergeFields(client: pg.PoolClient, obj: ObjectDef, p: Principal, winner: string, loser: string): Promise<void> {
  if (!p.permissions) return;
  const kept = obj.properties.filter((prop) => isWritable(prop) && prop.api_name !== 'created_at' && propertyAccess(p, prop) !== 'full');
  if (kept.length === 0) return;
  const id = quoteIdent(obj.id_column);
  const changes = kept.map((prop) => {
    const c = quoteIdent(prop.api_name);
    return isMultiType(prop) ? `meta.merge_multi(w.${c}, l.${c}) is distinct from w.${c}` : `w.${c} is null and l.${c} is not null`;
  });
  const { rows } = await client.query<{ changed: boolean[] }>(
    `select array[${changes.join(', ')}] as changed
     from crm.${quoteIdent(obj.object_type_id)} w, crm.${quoteIdent(obj.object_type_id)} l where w.${id} = $1 and l.${id} = $2 for update`,
    [winner, loser]
  );
  const changed = kept.filter((_, i) => rows[0]?.changed[i]);
  if (changed.length === 0) return;
  // hidden ones are not named
  const named = changed.filter((prop) => propertyAccess(p, prop) === 'read_only').map((prop) => prop.label);
  throw forbidden(`Merging these ${obj.label_plural.toLowerCase()} would change ${named.length ? named.join(', ') : 'a property'}, which your role cannot edit. Ask a Super Admin to merge them.`);
}

export type MultiMode = 'append' | 'remove' | 'replace';
export const BULK_MAX = 500;

// Sets the same values on many records (the table's "Edit all"), each through
// updateRecord so access, hooks and checks match a single edit. Unique
// properties are refused: one value can't be on two records. Multi-choice
// dropdowns can add to (append) or take from (remove) each record's own
// choices instead of replacing them.
export async function bulkUpdateRecords(
  client: pg.PoolClient,
  obj: ObjectDef,
  principal: Principal,
  ids: string[],
  properties: Record<string, unknown>,
  modes: Record<string, MultiMode> = {}
): Promise<void> {
  requireObjectPermission(principal, obj, 'edit');
  const merged: { key: string; prop: PropertyDef; mode: MultiMode; given: string[] }[] = [];
  for (const [key, value] of Object.entries(properties)) {
    const prop = getProperty(obj, key);
    if (!prop) continue; // planWrite reports unknown names
    if (prop.options.unique === true) throw badRequest(`"${prop.api_name}" is unique, so it can't be set on several records at once`, { property: prop.api_name });
    if (isMultiType(prop)) throw badRequest(`"${prop.api_name}" is a list of ${prop.type === 'email' ? 'addresses' : 'numbers'}; edit it on each record`, { property: prop.api_name });
    const mode = modes[key] ?? 'replace';
    if (!['append', 'remove', 'replace'].includes(mode)) throw badRequest(`mode for "${key}" must be append, remove or replace`, { property: prop.api_name });
    if (mode === 'replace') continue;
    if (prop.type !== 'dropdown' || isSingleValue(prop)) throw badRequest(`"${prop.api_name}" is not a multi-choice dropdown, so it can only be replaced`, { property: prop.api_name });
    const given = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(';').map((s) => s.trim()).filter(Boolean) : [];
    merged.push({ key, prop, mode, given });
  }
  const current = new Map<string, Record<string, unknown>>();
  if (merged.length > 0) {
    const { rows } = await client.query(
      `select ${quoteIdent(obj.id_column)} as id, ${merged.map((m) => quoteIdent(m.prop.api_name)).join(', ')}
       from crm.${quoteIdent(obj.object_type_id)} where ${quoteIdent(obj.id_column)} = any ($1) for update`,
      [ids]
    );
    for (const r of rows) current.set(r.id, r);
  }
  const propsFor = (id: string) => {
    const props = { ...properties };
    for (const m of merged) {
      const had = (current.get(id)?.[m.prop.api_name] as string[] | null) ?? [];
      props[m.key] = m.mode === 'append' ? [...new Set([...had, ...m.given])] : had.filter((v) => !m.given.includes(v));
    }
    return props;
  };
  const typeOf = ids.length > 1 && new Set(ids).size === ids.length && groupable(obj) ? await columnTypes(client, obj) : null;
  for (let at = 0; at < ids.length; at += IMPORT_GROUP) {
    const group = ids.slice(at, at + IMPORT_GROUP);
    if (typeOf && await updateTogether(client, obj, principal, typeOf, group, propsFor)) continue;
    for (const id of group) {
      try {
        await updateRecord(client, obj, principal, id, propsFor(id));
      } catch (err) {
        (err as Error).message = `record ${id}: ${(err as Error).message}`;
        throw err;
      }
    }
  }
}

// updateRecord for a group of records at once: the same checks, then one
// update. False when anything is refused, with nothing changed: the records
// then go one by one, which says which one and why.
async function updateTogether(
  client: pg.PoolClient, obj: ObjectDef, principal: Principal, typeOf: Map<string, string>, ids: string[], propsFor: (id: string) => Record<string, unknown>
): Promise<boolean> {
  await client.query('savepoint update_group');
  try {
    const params: unknown[] = [ids];
    const access = recordFilter(principal, obj, params, 't', 'edit');
    const idCol = `t.${quoteIdent(obj.id_column)}`;
    const { rows } = await client.query(
      `select * from crm.${quoteIdent(obj.object_type_id)} t where ${idCol} = any ($1) and t.record_status in ('active', 'archived') and ${access} order by ${idCol} for update`, params);
    if (rows.length !== ids.length) throw NEEDS_SINGLE;
    const existing = new Map(rows.map((r) => [r[obj.id_column] as string, r as Record<string, unknown>]));
    const hook = writeHooks.get(obj.api_name);
    const list: { id: string; plan: WritePlan }[] = [];
    for (const id of ids) {
      let properties = canonicalWriteProperties(obj, propsFor(id));
      if (hook) properties = await hook(client, properties, existing.get(id)!, undefined, principal);
      list.push({ id, plan: await planWrite(client, obj, principal, properties, existing.get(id), true) });
    }
    await writeUpdates(client, obj, typeOf, list);
    for (const { id, plan } of list) {
      if (plan.columns.length === 0) continue;
      for (const l of afterWriteListeners) await l(client, obj, principal, id, plan.columns, existing.get(id)!);
    }
    await client.query('release savepoint update_group');
    return true;
  } catch {
    await client.query('rollback to savepoint update_group');
    return false;
  }
}

// Ensures the caller may read, edit or delete every listed record
// (record-level access, see AccessMode).
export async function assertAccessible(db: Db, obj: ObjectDef, principal: Principal, ids: string[], mode: AccessMode = 'read'): Promise<void> {
  const params: unknown[] = [ids];
  // an author may change their own comment on a record a mention opened
  const access = mode === 'read' ? readFilter(principal, obj, params) : recordFilter(principal, obj, params, 't', mode);
  const { rows } = await db.query(
    `select count(*)::int as n from crm.${quoteIdent(obj.object_type_id)} t
     where t.${quoteIdent(obj.id_column)} = any ($1) and t.record_status <> 'deleted' and ${access}`,
    params
  );
  if (rows[0].n !== new Set(ids).size) throw notFound(`One or more of these ${obj.label_plural.toLowerCase()} were not found. They may have been deleted, or you may not have access to them.`);
}

export async function assertAssociationTargetReadable(db: Db, obj: ObjectDef, principal: Principal, ids: string[]): Promise<void> {
  requireObjectPermission(principal, obj, 'read');
  await assertAccessible(db, obj, principal, ids);
}

// Whether the caller may edit this record: write scope, the role's edit
// permission and record-level access in edit mode (a record seen only
// through a read-only sharing rule is not editable).
export async function canEditRecord(db: Db, obj: ObjectDef, principal: Principal, id: string): Promise<boolean> {
  if (!principal.scopes.has('admin') && !principal.scopes.has('write')) return false;
  if (!principal.permissions) return true;
  if (!principal.permissions.objects.get(obj.object_type_id)?.edit) return false;
  const params: unknown[] = [id];
  const access = recordFilter(principal, obj, params, 't', 'edit');
  if (access === 'true') return true;
  const { rows } = await db.query(
    `select 1 from crm.${quoteIdent(obj.object_type_id)} t
     where t.${quoteIdent(obj.id_column)} = $1 and t.record_status in ('active', 'archived') and ${access}`,
    params
  );
  return rows.length > 0;
}

export async function findIdByUnique(db: Db, obj: ObjectDef, propName: string, value: unknown, principal?: Principal): Promise<string | null> {
  const prop = getProperty(obj, propName);
  // a hidden property is not matched on: found or not would tell its value
  if (prop && principal && propertyAccess(principal, prop) === 'hidden') throw badRequest(`unknown property "${propName}"`);
  if (!prop || isSignerBearerKey(prop) || (prop.type !== 'text' && !isMultiType(prop)) || prop.options.unique !== true) {
    throw badRequest(`id_property "${propName}" must be a unique text, email or phone property`);
  }
  if (typeof value !== 'string' || value === '') throw badRequest(`missing "${prop.api_name}" value to match on`);
  // email and phone lists: any of the record's entries matches (crm.unique_values,
  // migration 0129); a cell with several values matches on the first one found
  if (isMultiType(prop)) {
    let wanted: string[];
    try {
      wanted = splitMultiText(prop.type, value).map((v) => normalizeMultiValue(prop.type as 'email' | 'phone', v));
    } catch (err) {
      if (err instanceof MultiValueError) throw badRequest(`${prop.label}: ${err.message}`, { property: prop.api_name });
      throw err;
    }
    const { rows } = await db.query(
      `select u.record_id as id from crm.unique_values u
       join crm.${quoteIdent(obj.object_type_id)} t on t.${quoteIdent(obj.id_column)} = u.record_id
       where u.property_id = $1 and u.value = any ($2) and t.record_status in ('active', 'archived')
       order by array_position($2, u.value), t.created_at limit 1`,
      [prop.pc_0002_id, wanted]
    );
    return rows[0]?.id ?? null;
  }
  const ci = prop.options.case_insensitive === true;
  const col = quoteIdent(prop.api_name);
  const { rows } = await db.query(
    `select ${quoteIdent(obj.id_column)} as id from crm.${quoteIdent(obj.object_type_id)}
     where ${ci ? `lower(${col}) = lower($1)` : `${col} = $1`} and record_status in ('active', 'archived') limit 1`,
    [value]
  );
  return rows[0]?.id ?? null;
}

// For an upsert matched by findIdByUnique: the properties to update it with.
// Nothing to change since email and phone became lists (migration 0129): a
// plain string written to a list only adds values the record lacks, so a
// contact matched through one of its other addresses keeps its primary.
export async function upsertProperties<T extends Record<string, unknown>>(_db: Db, _obj: ObjectDef, _propName: string, _id: string, props: T): Promise<T> {
  return props;
}

// Calculations are recomputed by a queue. Right after a write, this works out
// the records it touched, so the response has their new values, and the ones
// one association away that wait because of a change (a quote whose line was
// edited). Everything else waiting, other people's changes included, is the
// background worker's (calc-worker.ts, migration 0251). Pass every record the
// write touched: both ends of an association, both records of a merge.
export interface SavedRecords { object_type_id: string; ids: string[] }
const CALC_CHUNK = 500;
const CALC_ROUNDS = 3;
const CALC_WAIT_MS = 1000;
const CALC_WAIT_STEP_MS = 25;
const CALC_BUSY = new Set(['40P01', '55P03', '57014']); // deadlock, lock or statement timeout
export async function drainCalcQueue(saved: SavedRecords[], { maxMs = 10_000 }: { maxMs?: number } = {}): Promise<void> {
  const until = Date.now() + maxMs;
  const all = saved.flatMap((s) => [...new Set(s.ids)].map((id) => ({ object: s.object_type_id, id })));
  for (let at = 0; at < all.length && Date.now() < until; at += CALC_CHUNK) {
    const chunk = all.slice(at, at + CALC_CHUNK);
    const params = [chunk.map((r) => r.object), chunk.map((r) => r.id), CALC_CHUNK];
    let waited = 0;
    // more than once: a calculation can read another one of the same record
    for (let round = 0; round < CALC_ROUNDS;) {
      let r: { done: number; waiting: number };
      try {
        r = (await pool.query<{ done: number; waiting: number }>('select done, waiting from meta.process_saved_calcs($1, $2, $3)', params)).rows[0]!;
      } catch (err) {
        // the save itself is done: what lost against another write (or took too
        // long) stays in the queue, for another try or the background worker
        if (!CALC_BUSY.has((err as { code?: string }).code ?? '')) throw err;
        r = { done: 0, waiting: (err as { code?: string }).code === '57014' ? 0 : 1 };
      }
      if (r.waiting === 0) break;
      if (r.done > 0) round++;
      else {
        // the background worker has these records in its batch right now
        if (waited >= CALC_WAIT_MS) break;
        waited += CALC_WAIT_STEP_MS;
        await new Promise((resolve) => setTimeout(resolve, CALC_WAIT_STEP_MS));
      }
    }
  }
}

// Callers may not add or remove associations the system manages (a form and its
// submissions). Pairs that cannot be associated at all are refused by the database.
export function assertUserAssociable(from: ObjectDef, to: ObjectDef): void {
  if (from.system_associations.includes(to.api_name)) {
    throw badRequest(`associations between ${from.api_name} and ${to.api_name} are made by the system and cannot be changed`);
  }
}

export async function objectForWrite(key: string): Promise<ObjectDef> {
  const reg = await getRegistry();
  const obj = reg.byKey.get(key);
  if (!obj || obj.record_status !== 'active') throw notFound(`The object "${key}" was not found. Check the name in the address.`);
  return obj;
}
