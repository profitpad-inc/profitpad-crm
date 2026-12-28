import type { Principal } from './auth.js';
import { propertyAccess, requireObjectPermission } from './auth.js';
import { pool, quoteIdent } from './db.js';
import { badRequest } from './errors.js';
import { displayName } from './display/cards.js';
import { objectForWrite, readFilter, selectList, serialize, type RecordOut } from './records.js';
import type { ObjectDef, PropertyDef } from './registry.js';

// Records as the MCP tools answer with them. An AI pays for every character it
// reads, so a record comes without its blank properties, and a list of records
// without the whole of long texts. The REST API and the web app are unchanged.

// Longest text in a list of records.
const MAX_TEXT = 500;
const SHORTENED = /\[shortened by the CRM: first \d+ of \d+ characters/;

function shorten(value: unknown): unknown {
  if (typeof value !== 'string' || value.length <= MAX_TEXT) return value;
  // not half of a character made of two code units (an emoji)
  const start = value.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, '');
  return `${start}… [shortened by the CRM: first ${start.length} of ${value.length} characters; get_record has the whole text, never save this one]`;
}

const isBlank = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);

// One record. Properties asked for by name always come whole, also when blank.
export function recordForAi(obj: ObjectDef, record: RecordOut, opts: { requested?: string[]; whole?: boolean } = {}): Record<string, unknown> {
  if (opts.requested?.length) return { ...record };
  const { object_type_id: _type, record_status, properties, ...rest } = record;
  return {
    ...rest,
    ...(record_status === 'active' ? {} : { record_status }),
    properties: Object.fromEntries(Object.entries(properties)
      // the id and the object are already on the record
      .filter(([name, v]) => !isBlank(v) && name !== 'object_type_id' && name !== obj.id_column)
      .map(([name, v]) => [name, opts.whole ? v : shorten(v)]))
  };
}

// Said once per answer.
export const BLANK_NOTE = 'Properties that are blank are left out.';

export function recordsForAi(obj: ObjectDef, records: RecordOut[], requested?: string[]): { note?: string; results: Record<string, unknown>[] } {
  return { ...(requested?.length || records.length === 0 ? {} : { note: BLANK_NOTE }), results: records.map((r) => recordForAi(obj, r, { requested })) };
}

// A shortened text saved back would lose the rest of the real one.
export function refuseShortened(properties: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(properties ?? {})) {
    if (typeof value === 'string' && SHORTENED.test(value)) {
      throw badRequest(`"${name}" is a text the CRM shortened for a list of records. Read the whole text with get_record, and save that with your change`, { property: name });
    }
  }
}

// what displayName (display/cards.ts) makes a record's name from
const NAME_PROPERTIES = ['name', 'first_name', 'last_name', 'email', 'domain', 'subject'];

export const ASSOCIATED_DEFAULT = 10;
export const ASSOCIATED_MAX = 100;

// What a record is associated with: how many records of each object the caller
// may read, and the newest associations first, with names and label names.
// (The REST API's attachAssociations gives ids, oldest first.)
export async function associatedForAi(p: Principal, obj: ObjectDef, id: string, objects: string[], limit = ASSOCIATED_DEFAULT): Promise<Record<string, unknown>> {
  const names = [...new Set(objects)];
  if (names.length > 10) throw badRequest('associations takes at most 10 objects');
  const found = await Promise.all(names.map(async (name) => {
    const other = await objectForWrite(name);
    requireObjectPermission(p, other, 'read');
    const nameProps = NAME_PROPERTIES.map((n) => other.byName.get(n)).filter((x) => x?.record_status === 'active' && propertyAccess(p, x) !== 'hidden') as PropertyDef[];
    const params: unknown[] = [obj.object_type_id, id, other.object_type_id];
    const access = readFilter(p, other, params);
    params.push(limit);
    const otherId = quoteIdent(other.id_column);
    const { rows } = await pool.query(
      `with matching as materialized (
         select t.${otherId} as id, max(a.created_at) as at, array_remove(array_agg(distinct a.label), null) as labels
         from crm.associations_both a
         join crm.${quoteIdent(other.object_type_id)} t on t.${otherId} = a.other_record_id
         where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = $3 and t.record_status = 'active' and ${access}
         group by 1)
       select n.total, m.id as associated_id, m.labels as association_labels, ${selectList(other, nameProps)}
       from (select count(*)::int as total from matching) n
       left join (select * from matching order by at desc, id desc limit $${params.length}) m on true
       left join crm.${quoteIdent(other.object_type_id)} t on t.${otherId} = m.id
       order by m.at desc, m.id desc`,
      params
    );
    const total = rows[0]!.total as number;
    const records = rows.filter((r) => r.associated_id !== null).map((r) => {
      const name = displayName(serialize(other, nameProps, r).properties, r.associated_id);
      return {
        id: r.associated_id,
        name: name === `#${r.associated_id}` ? null : shorten(name),
        ...(r.association_labels.length ? { labels: r.association_labels } : {})
      };
    });
    return [other.api_name, {
      total,
      records,
      // the search_records call that finds all of them
      ...(records.length < total && other.associates_with.includes(obj.api_name) ? {
        all_with_search_records: { object: other.api_name, filter_groups: [{ filters: [{ property: obj.id_column, operator: 'eq', value: id, association: { object: obj.api_name } }] }] }
      } : {})
    }] as const;
  }));
  return Object.fromEntries(found);
}
