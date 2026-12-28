import { quoteIdent } from './db.js';
import { badRequest } from './errors.js';
import { getProperty, isSingleValue, type ObjectDef, type PropertyDef } from './registry.js';
import { toDb } from './values.js';
import { checkPhone } from './phone.js';
import { isMultiType } from './multi-values.js';
import { compileCampaignActivity, isCampaignActivity } from './campaign-activity-filter.js';

export interface Filter {
  property: string;
  operator: string;
  value?: unknown;
  values?: unknown[];
  // text comparisons: false compares ignoring case (eq, neq, in, not_in),
  // true makes contains / starts_with / ends_with match case. Omitted keeps
  // the defaults: equality exact, contains and friends ignoring case.
  case_sensitive?: boolean;
  // a condition on associated records of another object: true when at least one
  // active associated record of that object (one the caller may read; with
  // label_id, associated under that label) meets it. property is the other
  // object's property. property "__count" filters on how many associated records
  // there are instead: has_property (any), not_has_property (none), or a
  // number (eq, neq, gt, gte, lt, lte, between).
  association?: { object: string; label_id?: string };
}

// The association filter's property for the number of associated records (real
// property names start with a letter, so it never clashes).
export const ASSOCIATION_COUNT = '__count';

// The filter "property" for list membership (lists, migration 0154): in
// matches records in any of the given lists (values: list ids), not_in
// records in none of them. Only lists of the same object count, as record
// ids are unique within an object only. A dynamic list's members are as of
// its last refresh. With association, it filters on associated records instead
// ("contacts whose company is in list X").
export const LIST_MEMBERSHIP = '__list';

function compileListMembership(obj: ObjectDef, f: Filter, params: unknown[], alias: string): string {
  if (f.operator !== 'in' && f.operator !== 'not_in') throw badRequest('list membership ("__list") takes in or not_in');
  const vals = f.values ?? (Array.isArray(f.value) ? f.value : undefined);
  if (!Array.isArray(vals) || vals.length === 0 || !vals.every((v) => typeof v === 'string' && v)) {
    throw badRequest('list membership ("__list") needs values: [list ids]');
  }
  params.push(vals, obj.api_name);
  const exists = `exists (select 1 from meta.list_members lm join crm.pc_0064 l on l.pc_0064_id = lm.list_id`
    + ` where lm.list_id = any ($${params.length - 1}::text[]) and l.list_object = $${params.length}::text and l.record_status = 'active'`
    + ` and lm.record_id = ${alias}.${quoteIdent(obj.id_column)})`;
  return f.operator === 'in' ? exists : `not ${exists}`;
}

// The filter "property" for what automations did to a record (values:
// automation ids):
//   in / not_in                    any of them ever enrolled the record (run
//                                  going or done, the enrollments a record's
//                                  Automations tab lists), or none of them did.
//                                  Records that already met a criteria trigger
//                                  when it was turned on (never run) don't count.
//   modified_by / not_modified_by  any of them ever changed or created the
//                                  record (its history), whatever object they
//                                  are triggered on, or none of them did.
//   enrolled_or_modified_by /      either of the above, or neither.
//   not_enrolled_or_modified_by
// History counts, so archived automations still match. With association, it
// filters on associated records instead.
export const AUTOMATION_MEMBERSHIP = '__automation';
// the operators only "__automation" takes (on top of in and not_in)
export const AUTOMATION_ONLY_OPERATORS = ['enrolled_or_modified_by', 'not_enrolled_or_modified_by', 'modified_by', 'not_modified_by'];
export const AUTOMATION_OPERATORS = ['in', 'not_in', ...AUTOMATION_ONLY_OPERATORS];

function compileAutomationMembership(obj: ObjectDef, f: Filter, params: unknown[], alias: string): string {
  if (!AUTOMATION_OPERATORS.includes(f.operator)) throw badRequest(`automation membership ("__automation") takes ${AUTOMATION_OPERATORS.join(', ')}`);
  const vals = f.values ?? (Array.isArray(f.value) ? f.value : undefined);
  if (!Array.isArray(vals) || vals.length === 0 || !vals.every((v) => typeof v === 'string' && v)) {
    throw badRequest('automation membership ("__automation") needs values: [automation ids]');
  }
  params.push(vals, obj.object_type_id);
  const ids = `$${params.length - 1}::text[]`;
  const object = `$${params.length}::text`;
  const id = `${alias}.${quoteIdent(obj.id_column)}`;
  const modified = `exists (select 1 from meta.record_history rh where rh.object_type_id = ${object} and rh.record_id = ${id} and rh.automation_id = any (${ids}))`;
  const enrolled = `exists (select 1 from auth.automation_enrollments ae where ae.automation_id = any (${ids}) and ae.object_type_id = ${object}`
    + ` and (ae.status = 'active' or ae.run_id is not null) and ae.record_id = ${id})`;
  const either = `(${enrolled} or ${modified})`;
  switch (f.operator) {
    case 'in': return enrolled;
    case 'not_in': return `not ${enrolled}`;
    case 'modified_by': return modified;
    case 'not_modified_by': return `not ${modified}`;
    case 'enrolled_or_modified_by': return either;
    default: return `not ${either}`;
  }
}
const COUNT_OPERATORS = ['has_property', 'not_has_property', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between'];

// What compiling filters on associated records needs: the associated objects
// (by api_name), which of their records the caller may read, and which of
// their properties are hidden from the caller. Built by
// filterAssociationContext (records.ts); without one such filters are refused.
export interface AssociationFilterContext {
  objects: Map<string, ObjectDef>;
  access: (other: ObjectDef, alias: string, params: unknown[]) => string;
  isHidden: (p: PropertyDef) => boolean;
  // Which way associations with each other object (by object_type_id) are stored: an
  // association takes its label's direction, and default labels run from the lower
  // object code to the higher. Missing: both ways are searched.
  directions?: Map<string, { forward: boolean; reverse: boolean }>;
}

// The objects named by filters on associated records (api names as sent).
export function filterAssociationObjects(groups: FilterGroup[] | undefined): string[] {
  if (!Array.isArray(groups)) return [];
  const names = new Set<string>();
  for (const g of groups) for (const f of Array.isArray(g?.filters) ? g.filters : []) {
    if (f?.association !== undefined) {
      if (!f.association || typeof f.association.object !== 'string' || !f.association.object) throw badRequest('association must be { object, label_id? }');
      names.add(f.association.object);
    }
  }
  return [...names];
}

// The lists named by list membership filters, on the records or associated ones.
export function filterListIds(groups: FilterGroup[] | undefined): string[] {
  if (!Array.isArray(groups)) return [];
  return listIdsIn(groups.flatMap((g) => (Array.isArray(g?.filters) ? g.filters : [])));
}

export function listIdsIn(filters: { property: string; value?: unknown; values?: unknown[] }[]): string[] {
  const ids = new Set<string>();
  for (const f of filters) {
    if (f?.property !== LIST_MEMBERSHIP) continue;
    const vals = f.values ?? (Array.isArray(f.value) ? f.value : []);
    // anything else is refused when the filter compiles
    if (Array.isArray(vals)) for (const v of vals) if (typeof v === 'string' && v) ids.add(v);
  }
  return [...ids];
}

export interface FilterGroup {
  filters: Filter[];
}

export interface SearchRequest {
  filter_groups?: FilterGroup[];
  query?: string;
  sorts?: { property: string; direction?: 'asc' | 'desc' }[];
  properties?: string[];
  limit?: number;
  after?: string;
  status?: 'active' | 'archived';
  associations?: { object: string; properties?: string[]; limit?: number }[];
  // counting every match can take far longer than finding the first page:
  // 'none' leaves total null, 'only' returns the total and no records. A
  // search for one or two letters stops counting at COUNT_CAP (total_capped);
  // 'exact' is 'only' without that stop
  count?: CountMode;
}
export type CountMode = 'with' | 'none' | 'only' | 'exact';
export function countMode(v: unknown): CountMode {
  if (v === undefined || v === null || v === '') return 'with';
  if (v !== 'with' && v !== 'none' && v !== 'only' && v !== 'exact') throw badRequest('count must be with, none, only or exact');
  return v;
}

// One or two letters match a large part of a table and no trigram index helps
// (2 s for "al" at a million contacts), so their total stops here.
export const COUNT_CAP = 10_000;
export function isShortQuery(query: string | undefined): boolean {
  const n = [...normalizeQuery(query ?? '')].length;
  return n > 0 && n <= 2;
}

export const OPERATORS = [
  'eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'between', 'in', 'not_in',
  'has_property', 'not_has_property', 'contains', 'not_contains', 'starts_with', 'ends_with', 'contains_all',
  'last_n_days', 'next_n_days', 'more_than_n_days_ago',
  // automation membership ("__automation") only
  'enrolled_or_modified_by', 'not_enrolled_or_modified_by', 'modified_by', 'not_modified_by'
] as const;

export function valueType(prop: PropertyDef): string {
  if (prop.type === 'calculation') return prop.calc_output_type ?? 'text';
  if (prop.type === 'id' || prop.type === 'id_list' || prop.type === 'actor') return 'text';
  return prop.type;
}

export const CAST: Record<string, string> = { text: 'text', number: 'numeric', date: 'date', datetime: 'timestamptz', dropdown: 'text', file: 'text' };

function coerceScalar(prop: PropertyDef, v: unknown): unknown {
  const t = valueType(prop);
  if (t === 'dropdown' || t === 'file' || t === 'text') {
    if (typeof v !== 'string') throw badRequest(`filter on "${prop.api_name}" expects a string`);
    return v;
  }
  return toDb({ ...prop, type: t as PropertyDef['type'] }, v).value;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

// contains / not_contains / starts_with / ends_with -> a LIKE pattern
function likePattern(op: string, s: string): string {
  const e = escapeLike(s);
  return op === 'starts_with' ? e + '%' : op === 'ends_with' ? '%' + e : '%' + e + '%';
}

// Email and phone lists: true when any entry matches. A phone is compared
// as stored (+15550100) for eq and in; contains and starts_with also match
// its digits, so "555 0100" finds +15550100.
function multiMatch(col: string, param: string, digitsParam?: string, caseSensitive = false): string {
  const digits = digitsParam ? ` or regexp_replace(e ->> 'value', '[^0-9]', '', 'g') like ${digitsParam}` : '';
  return `exists (select 1 from jsonb_array_elements(${col}) e where e ->> 'value' ${caseSensitive ? 'like' : 'ilike'} ${param}${digits})`;
}

// The same for whole values, as containment, which each email and phone
// property's own index serves (pci_<id>_gin, migration 0129). An empty
// property gives false, never null, so "not" keeps those records.
const multiEntry = (value: string) => JSON.stringify([{ value: Buffer.from(value).toString() }]);

// contains, starts_with and ends_with read every entry of every record, unless
// row_search_text (its trigram index) first narrows them down. It holds each
// value of the object's search properties, and phones' digits too, so this
// condition is true whenever multiMatch is. Null when the column does not hold
// the property, or the text has no three letters or digits in a row to look up.
function multiPrefilter(obj: ObjectDef, prop: PropertyDef, alias: string, text: string, digits: string | null, p: (v: unknown, c: string) => string): string | null {
  if (!obj.search_text_properties?.includes(prop.api_name)) return null;
  // a phone containing the text also contains the text's digits
  if (digits) return `${alias}.row_search_text like ${p('%' + digits + '%', 'text')}`;
  return /[\p{L}\p{N}]{3}/u.test(text) ? `${alias}.row_search_text ilike ${p(likePattern('contains', text), 'text')}` : null;
}

function multiScalar(prop: PropertyDef, v: unknown): string {
  if (typeof v !== 'string') throw badRequest(`filter on "${prop.api_name}" expects a string`);
  const t = v.trim();
  if (prop.type === 'email') return t.toLowerCase();
  const phone = checkPhone(t);
  return phone.valid ? phone.value! : t;
}

function phoneDigits(v: string): string | null {
  const d = v.replace(/[^0-9]/g, '');
  return d.length >= 3 ? d : null;
}

export function compileFilter(
  obj: ObjectDef, f: Filter, params: unknown[], isHidden: (p: PropertyDef) => boolean, alias = 't', assoc?: AssociationFilterContext
): string {
  if (f.association !== undefined) return compileAssociationFilter(obj, f, params, alias, assoc);
  if (f.property === LIST_MEMBERSHIP) return compileListMembership(obj, f, params, alias);
  if (f.property === AUTOMATION_MEMBERSHIP) return compileAutomationMembership(obj, f, params, alias);
  // what a contact did with email campaigns (campaign-activity-filter.ts)
  if (isCampaignActivity(f.property)) return compileCampaignActivity(obj.object_type_id, f, params, alias);
  const prop = getProperty(obj, f.property);
  if (!prop || prop.record_status !== 'active' || isHidden(prop)) throw badRequest(`unknown property "${f.property}"`);
  if (!(OPERATORS as readonly string[]).includes(f.operator) || AUTOMATION_ONLY_OPERATORS.includes(f.operator)) {
    throw badRequest(`unknown operator "${f.operator}"${AUTOMATION_ONLY_OPERATORS.includes(f.operator) ? ' (it applies to "__automation" only)' : ''}`);
  }
  const col = `${alias}.${quoteIdent(prop.api_name)}`;
  const t = valueType(prop);
  const isArray = t === 'dropdown' || t === 'file' || prop.type === 'id_list';
  const cast = CAST[t] ?? 'text';
  const p = (v: unknown, c = cast) => {
    params.push(v);
    return `$${params.length}::${c}`;
  };
  const list = () => {
    const vals = f.values ?? (Array.isArray(f.value) ? f.value : undefined);
    if (!Array.isArray(vals) || vals.length === 0) throw badRequest(`"${f.operator}" on "${f.property}" needs values: [...]`);
    return vals.map((v) => coerceScalar(prop, v));
  };

  switch (f.operator) {
    case 'has_property':
      return `${col} is not null`;
    case 'not_has_property':
      return `${col} is null`;
  }

  if (isMultiType(prop)) {
    switch (f.operator) {
      case 'eq':
      case 'neq': {
        const is = `(${col} is not null and ${col} @> ${p(multiEntry(multiScalar(prop, f.value)), 'jsonb')})`;
        return f.operator === 'eq' ? is : `not ${is}`;
      }
      case 'in':
      case 'not_in': {
        const vals = f.values ?? (Array.isArray(f.value) ? f.value : undefined);
        if (!Array.isArray(vals) || vals.length === 0) throw badRequest(`"${f.operator}" on "${f.property}" needs values: [...]`);
        const any = `(${col} is not null and ${col} @> any (${p(vals.map((v) => multiEntry(multiScalar(prop, v))), 'jsonb[]')}))`;
        return f.operator === 'in' ? any : `not ${any}`;
      }
      case 'contains':
      case 'not_contains':
      case 'starts_with':
      case 'ends_with': {
        if (typeof f.value !== 'string') throw badRequest(`filter on "${prop.api_name}" expects a string`);
        const s = f.value.trim();
        const d = prop.type === 'phone' ? phoneDigits(s) : null;
        const dp = d ? p(likePattern(f.operator, d), 'text') : undefined;
        const m = multiMatch(col, p(likePattern(f.operator, s), 'text'), dp, f.case_sensitive === true);
        if (f.operator === 'not_contains') return `not ${m}`;
        const narrow = multiPrefilter(obj, prop, alias, s, d, p);
        return narrow ? `(${narrow} and ${m})` : m;
      }
      default:
        throw badRequest(`operator "${f.operator}" does not apply to ${prop.type} properties`);
    }
  }

  if (isArray) {
    switch (f.operator) {
      case 'eq':
        return `${col} @> array[${p(coerceScalar(prop, f.value))}]`;
      case 'neq':
        return `not coalesce(${col} @> array[${p(coerceScalar(prop, f.value))}], false)`;
      case 'in':
        return `${col} && ${p(list(), 'text[]')}`;
      case 'not_in':
        return `not coalesce(${col} && ${p(list(), 'text[]')}, false)`;
      case 'contains_all':
        return `${col} @> ${p(list(), 'text[]')}`;
      case 'contains':
      case 'not_contains': {
        // dropdowns: a string search over the options' labels (and values),
        // turned into the matching options so the array index still applies
        if (t !== 'dropdown') throw badRequest(`operator "${f.operator}" does not apply to ${prop.type} properties`);
        if (typeof f.value !== 'string') throw badRequest(`filter on "${prop.api_name}" expects a string`);
        const exact = f.case_sensitive === true;
        const s = exact ? f.value.trim() : f.value.trim().toLowerCase();
        const has = (x: string) => (exact ? x : x.toLowerCase()).includes(s);
        const matched = prop.dropdown_options.filter((o) => has(o.label) || has(o.api_value)).map((o) => o.api_value);
        const any = `coalesce(${col} && ${p(matched, 'text[]')}, false)`;
        return f.operator === 'contains' ? any : `not ${any}`;
      }
      default:
        throw badRequest(`operator "${f.operator}" does not apply to ${prop.type} properties`);
    }
  }

  // text compared ignoring case: case_sensitive: false
  const fold = t === 'text' && f.case_sensitive === false;
  const lc = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v);
  const c = fold ? `lower(${col})` : col;
  switch (f.operator) {
    case 'eq':
      return `${c} = ${p(fold ? lc(coerceScalar(prop, f.value)) : coerceScalar(prop, f.value))}`;
    case 'neq':
      return `${c} is distinct from ${p(fold ? lc(coerceScalar(prop, f.value)) : coerceScalar(prop, f.value))}`;
    case 'in':
      return `${c} = any (${p(fold ? list().map(lc) : list(), cast + '[]')})`;
    case 'not_in':
      return `not coalesce(${c} = any (${p(fold ? list().map(lc) : list(), cast + '[]')}), false)`;
  }
  // relative dates, value a whole number of days: rolling windows for
  // datetimes (now() - n days .. now()), whole days for dates
  if (f.operator === 'last_n_days' || f.operator === 'next_n_days' || f.operator === 'more_than_n_days_ago') {
    if (t !== 'date' && t !== 'datetime') throw badRequest(`operator "${f.operator}" only applies to date and datetime properties`);
    const n = Number(f.value);
    if (!Number.isInteger(n) || n < 0 || n > 36500) throw badRequest(`"${f.operator}" on "${f.property}" needs a whole number of days (0 to 36500)`);
    const days = p(n, 'integer');
    const now = t === 'date' ? 'current_date' : 'now()';
    const span = t === 'date' ? days : `make_interval(days => ${days})`;
    if (f.operator === 'last_n_days') return `${col} between ${now} - ${span} and ${now}`;
    if (f.operator === 'next_n_days') return `${col} between ${now} and ${now} + ${span}`;
    return `${col} < ${now} - ${span}`;
  }
  if (['lt', 'lte', 'gt', 'gte', 'between'].includes(f.operator)) {
    if (t === 'text') throw badRequest(`operator "${f.operator}" does not apply to text properties`);
    const ops: Record<string, string> = { lt: '<', lte: '<=', gt: '>', gte: '>=' };
    if (f.operator === 'between') {
      const [lo, hi] = list();
      return `${col} between ${p(lo)} and ${p(hi)}`;
    }
    return `${col} ${ops[f.operator]} ${p(coerceScalar(prop, f.value))}`;
  }
  if (t !== 'text') throw badRequest(`operator "${f.operator}" only applies to text properties`);
  const s = coerceScalar(prop, f.value) as string;
  const like = f.case_sensitive === true ? 'like' : 'ilike';
  switch (f.operator) {
    case 'contains':
    case 'starts_with':
    case 'ends_with':
      return `${col} ${like} ${p(likePattern(f.operator, s))}`;
    case 'not_contains':
      return `coalesce(${col} not ${like} ${p(likePattern(f.operator, s))}, true)`;
  }
  throw badRequest(`unsupported operator "${f.operator}"`);
}

// Associated records of another object, for conditions on them: the other
// object, plus SQL builders over its active associations that the caller may read.
//   anyAssociated(extra)  "exists an associated record (meeting extra)"
//   oneWay(way)           one direction's "from ... where ..." and the record's alias
// Each call takes fresh aliases, so several can sit side by side.
export interface AssociatedRecords {
  other: ObjectDef;
  ways: ('forward' | 'reverse')[];
  oneWay: (way: 'forward' | 'reverse') => { sql: string; o: string };
  anyAssociated: (extra?: (o: string) => string) => string;
}

export function associatedRecords(
  obj: ObjectDef, a: { object: string; label_id?: string } | undefined, params: unknown[], alias: string, assoc?: AssociationFilterContext
): AssociatedRecords {
  if (!assoc) throw badRequest('filters on associated records are not supported here');
  if (!a || typeof a.object !== 'string') throw badRequest('association must be { object, label_id? }');
  const other = assoc.objects.get(a.object);
  if (!other || !obj.associates_with.includes(other.api_name)) throw badRequest(`${obj.api_name} records cannot be associated with "${a.object}"`);
  if (a.label_id !== undefined && (typeof a.label_id !== 'string' || !a.label_id)) throw badRequest('association.label_id must be a label id');
  params.push(obj.object_type_id, other.object_type_id);
  const from = `$${params.length - 1}::text`;
  const to = `$${params.length}::text`;
  let labelParam = '';
  if (a.label_id) {
    params.push(a.label_id);
    labelParam = `$${params.length}::text`;
  }
  // Reads crm.pc_0005 directly, one direction per subquery, so the planner
  // can use its from/to indexes (through the two-way associations_both view
  // it misjudged the row count and gathered every match before sorting: 2 s
  // at a million contacts, the 2026-11-27 stress test). Each direction gets
  // its own aliases (unique per filter, so several can sit side by side).
  const known = assoc.directions?.get(other.object_type_id);
  const ways = (['forward', 'reverse'] as const).filter((w) => !known || known[w]);
  if (ways.length === 0) ways.push('forward');
  const oneWay = (way: 'forward' | 'reverse') => {
    const n = params.length + 1;
    const al = `al${n}`;
    const o = `ar${n}`;
    const [mine, theirs, mineType, theirsType] = way === 'forward'
      ? ['from_id', 'to_id', 'from_object_type', 'to_object_type'] : ['to_id', 'from_id', 'to_object_type', 'from_object_type'];
    const access = assoc.access(other, o, params);
    const sql = `from crm.pc_0005 ${al} join crm.${quoteIdent(other.object_type_id)} ${o} on ${o}.${quoteIdent(other.id_column)} = ${al}.${theirs}`
      + ` where ${al}.${mineType} = ${from} and ${al}.${mine} = ${alias}.${quoteIdent(obj.id_column)} and ${al}.${theirsType} = ${to}`
      + (labelParam ? ` and ${al}.label_id = ${labelParam}` : '')
      + ` and ${o}.record_status = 'active'` + (access === 'true' ? '' : ` and ${access}`);
    return { sql, o };
  };
  const anyAssociated = (extra?: (o: string) => string) => {
    const parts = ways.map((w) => {
      const l = oneWay(w);
      return `exists (select 1 ${l.sql}${extra ? ` and ${extra(l.o)}` : ''})`;
    });
    return parts.length === 1 ? parts[0] : `(${parts.join(' or ')})`;
  };
  return { other, ways, oneWay, anyAssociated };
}

// A condition on associated records: exists (an association with an active, readable
// record of the other object that meets the condition).
function compileAssociationFilter(obj: ObjectDef, f: Filter, params: unknown[], alias: string, assoc?: AssociationFilterContext): string {
  const { other, ways, oneWay, anyAssociated } = associatedRecords(obj, f.association, params, alias, assoc);

  if (f.property === ASSOCIATION_COUNT) {
    if (!COUNT_OPERATORS.includes(f.operator)) throw badRequest(`operator "${f.operator}" does not apply to the number of associated ${other.label_plural.toLowerCase()}`);
    if (f.operator === 'has_property') return anyAssociated();
    if (f.operator === 'not_has_property') return `not ${anyAssociated()}`;
    const count = (v: unknown) => {
      const n = Number(v);
      if (v === null || v === '' || !Number.isInteger(n) || n < 0) throw badRequest(`the number of associated ${other.label_plural.toLowerCase()} must be a whole number, 0 or more`);
      params.push(n);
      return `$${params.length}::integer`;
    };
    const ids = ways.map((w) => {
      const l = oneWay(w);
      return `select ${l.o}.${quoteIdent(other.id_column)} as id ${l.sql}`;
    });
    const total = `(select count(distinct u.id) from (${ids.join(' union all ')}) u)`;
    if (f.operator === 'between') {
      const vals = f.values ?? (Array.isArray(f.value) ? f.value : undefined);
      if (!Array.isArray(vals) || vals.length !== 2) throw badRequest('"between" needs values: [low, high]');
      return `${total} between ${count(vals[0])} and ${count(vals[1])}`;
    }
    const ops: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
    return `${total} ${ops[f.operator]} ${count(f.value)}`;
  }

  return anyAssociated((o) => compileFilter(other, { property: f.property, operator: f.operator, value: f.value, values: f.values, case_sensitive: f.case_sensitive }, params, assoc!.isHidden, o));
}

// filter_groups -> "((a and b) or (c))" on the given table alias, or null
// when there are no groups. Also used by sharing rules (auth.ts), which pass
// no association context: filters on associated records are refused there.
export function compileFilterGroups(
  obj: ObjectDef, groups: FilterGroup[], params: unknown[], isHidden: (p: PropertyDef) => boolean, alias = 't', assoc?: AssociationFilterContext
): string | null {
  if (!Array.isArray(groups)) throw badRequest('filter_groups must be an array');
  if (groups.length > 5) throw badRequest('at most 5 filter groups');
  const ors = groups.map((g) => {
    if (!Array.isArray(g?.filters) || g.filters.length === 0 || g.filters.length > 10) throw badRequest('each filter group needs 1 to 10 filters');
    return '(' + g.filters.map((f) => compileFilter(obj, f, params, isHidden, alias, assoc)).join(' and ') + ')';
  });
  return ors.length > 0 ? '(' + ors.join(' or ') + ')' : null;
}

export interface CompiledSearch {
  where: string;
  orderBy: string;
  // set when the first sort is descending on a column that can be empty: see pageSql
  emptyLast?: { expr: string; filled: string; empty: string };
  limit: number;
  offset: number;
}

// One page of a search. "desc nulls last" matches no index (read backwards, an
// index gives the empty values first), so it sorted every match: 330 ms at a
// million contacts. The filled values are read in index order instead, and the
// empty ones only when those do not reach the end of the page. The rows and
// their order are those of "order by orderBy". where: every condition on t.
export function pageSql(columns: string, table: string, idColumn: string, where: string, q: CompiledSearch): string {
  const tail = `order by ${q.orderBy} limit ${q.limit} offset ${q.offset}`;
  if (!q.emptyLast) return `select ${columns} from ${table} t where ${where} ${tail}`;
  const id = `t.${quoteIdent(idColumn)}`;
  const upTo = q.offset + q.limit;
  const { expr, filled, empty } = q.emptyLast;
  return `with filled as materialized (select ${id} as id from ${table} t where ${where} and ${expr} is not null order by ${filled} limit ${upTo}),
    empty as materialized (select ${id} as id from ${table} t where ${where} and ${expr} is null and (select count(*) from filled) < ${upTo} order by ${empty} limit ${upTo})
    select ${columns} from ${table} t where ${id} in (select id from filled union all select id from empty) ${tail}`;
}

// Whether the row_search_text column holds exactly the properties this
// caller searches. When one is hidden from them or archived since, or the
// table has no such column, each property is matched on its own instead.
// It also holds "first last" when the first name is searched, so the last
// name counts even when it is not a search property itself.
function usesSearchText(obj: ObjectDef, searched: PropertyDef[], canSee: (name: string) => boolean): boolean {
  const built = obj.search_text_properties;
  if (!built || built.length === 0 || built.length !== searched.length) return false;
  const last = getProperty(obj, 'last_name');
  if (built.includes('first_name') && last?.record_status === 'active' && !canSee('last_name')) return false;
  return searched.every((p) => built.includes(p.api_name));
}

// Searches shorter than this match exactly only: short typos match too much.
const FUZZY_MIN_LENGTH = 5;

// "  Becher   Christopher " -> "Becher Christopher"
export function normalizeQuery(q: string): string {
  return q.replace(/\s+/g, ' ').trim();
}

// The distinct words of a query, at most 6 (each adds a condition).
export function searchWords(q: string): string[] {
  return [...new Set(normalizeQuery(q).split(' ').filter(Boolean))].slice(0, 6);
}

export function compileSearch(
  obj: ObjectDef, req: SearchRequest, params: unknown[], isHidden: (p: PropertyDef) => boolean, assoc?: AssociationFilterContext
): CompiledSearch {
  const clauses: string[] = [];
  params.push(req.status ?? 'active');
  clauses.push(`t.record_status = $${params.length}`);
  if (req.status && !['active', 'archived'].includes(req.status)) throw badRequest('status must be active or archived');

  // repeated and outer spaces never change what a search finds
  const query = req.query ? normalizeQuery(req.query) : '';
  if (query) {
    // the object's search properties, plus "first last" when both exist
    const searched = obj.search_properties
      .map((name) => getProperty(obj, name))
      .filter((p): p is PropertyDef => !!p && p.record_status === 'active' && !isHidden(p));
    const canSee = (name: string) => {
      const p = getProperty(obj, name);
      return !!p && p.record_status === 'active' && !isHidden(p);
    };
    // phone search properties also match the query's digits ("555 0100")
    let digitsAt = 0;
    const digitsParam = () => {
      const d = phoneDigits(query);
      if (!d) return undefined;
      if (!digitsAt) {
        params.push('%' + d + '%');
        digitsAt = params.length;
      }
      return `$${digitsAt}`;
    };
    const nameProp = getProperty(obj, 'name');
    const nameHidden = !!nameProp && isHidden(nameProp);
    // one pattern matched against every searched property
    const matchOne = (text: string, withDigits: boolean): string => {
      params.push('%' + escapeLike(text) + '%');
      const n = params.length;
      if (usesSearchText(obj, searched, canSee)) {
        // one trigram-indexed column holding all of them (migration 0144)
        const d = withDigits && searched.some((p) => p.type === 'phone') ? digitsParam() : undefined;
        return d ? `(t.row_search_text ilike $${n} or t.row_search_text like ${d})` : `t.row_search_text ilike $${n}`;
      }
      const cols = searched.map((p) => isMultiType(p)
        ? multiMatch(`t.${quoteIdent(p.api_name)}`, `$${n}`, withDigits && p.type === 'phone' ? digitsParam() : undefined)
        : `t.${quoteIdent(p.api_name)} ilike $${n}`);
      if (canSee('first_name') && canSee('last_name') && obj.search_properties.includes('first_name')) {
        cols.push(`concat_ws(' ', t."first_name", t."last_name") ilike $${n}`);
      }
      return '(' + (cols.length ? cols.join(' or ') : nameHidden ? 'false' : `t.name ilike $${n}`) + ')';
    };
    const options = [matchOne(query, true)];
    // several words match in any order ("Becher Christopher"): each word
    // somewhere in the searched properties
    const words = searchWords(query);
    if (words.length > 1) options.push('(' + words.map((w) => matchOne(w, false)).join(' and ') + ')');
    // a one-letter slip in a longer name ("Cristopher") still finds it, through
    // pg_trgm word similarity on the name (trigram-indexed on every object)
    if (!nameHidden && query.length >= FUZZY_MIN_LENGTH && /\p{L}/u.test(query)) {
      params.push(query);
      options.push(`$${params.length} operator(public.<%) t.name`);
    }
    clauses.push(options.length === 1 ? options[0] : '(' + options.join(' or ') + ')');
  }
  const groups = compileFilterGroups(obj, req.filter_groups ?? [], params, isHidden, 't', assoc);
  if (groups) clauses.push(groups);

  let emptyFirstKey: string | undefined;
  const sorts = req.sorts ?? [];
  const orders = sorts.map((s, i) => {
    const prop = getProperty(obj, s.property);
    if (!prop || prop.record_status !== 'active' || isHidden(prop)) throw badRequest(`unknown sort property "${s.property}"`);
    if ((prop.type === 'dropdown' && !isSingleValue(prop)) || prop.type === 'file' || prop.type === 'id_list') {
      throw badRequest(`cannot sort by multi-value property "${s.property}"`);
    }
    // Columns that are never empty sort without "nulls last", so an index on
    // them can be read in order instead of sorting every row (a plain index
    // read backwards puts nulls first). updated_at sorts by row_updated_at,
    // the same value, which has the index.
    if (prop.api_name === 'created_at' || prop.api_name === obj.id_column || prop.api_name === 'updated_at') {
      const col = prop.api_name === 'updated_at' ? 'row_updated_at' : prop.api_name;
      return `t.${quoteIdent(col)} ${s.direction === 'desc' ? 'desc' : 'asc'}`;
    }
    // email and phone lists sort by their primary entry
    const expr = prop.type === 'dropdown' ? `t.${quoteIdent(prop.api_name)}[1]`
      : isMultiType(prop) ? `(t.${quoteIdent(prop.api_name)} -> 0 ->> 'value')` : `t.${quoteIdent(prop.api_name)}`;
    if (i === 0 && s.direction === 'desc') emptyFirstKey = expr;
    return `${expr} ${s.direction === 'desc' ? 'desc nulls last' : 'asc nulls last'}`;
  });
  // equal values run by record id, in the sort's own direction when it is the
  // only one, so one index on (column, id) serves both directions (0252)
  orders.push(`t.${quoteIdent(obj.id_column)} ${emptyFirstKey && sorts.length === 1 ? 'desc' : 'asc'}`);
  const emptyLast = emptyFirstKey
    ? { expr: emptyFirstKey, filled: [`${emptyFirstKey} desc`, ...orders.slice(1)].join(', '), empty: orders.slice(1).join(', ') } : undefined;

  const limit = Math.min(Math.max(Number(req.limit ?? 50), 1), 200);
  const offset = req.after ? Number(Buffer.from(req.after, 'base64url').toString()) : 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > 10000) throw badRequest('invalid "after" cursor (searches page up to 10000 results)');
  return { where: clauses.join(' and '), orderBy: orders.join(', '), ...(emptyLast ? { emptyLast } : {}), limit, offset };
}

export function nextCursor(offset: number, limit: number, returned: number): string | null {
  return returned < limit ? null : Buffer.from(String(offset + limit)).toString('base64url');
}
