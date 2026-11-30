import { pool, quoteIdent } from './db.js';
import { badRequest } from './errors.js';
import { recordFilter, requireObjectPermission, type Principal } from './auth.js';
import { getRegistry, type ObjectDef } from './registry.js';
import { selectList, serialize, visibleProperties, type RecordOut } from './records.js';

// The records associated with one record, for its page's association cards: how
// many of each object (summary), then one object's a page at a time. Only
// active records the caller may read count or come back; an object the
// caller cannot read is left out. Pages run in the order the records were
// first associated.

export const ASSOCIATED_DEFAULT = 10;
export const ASSOCIATED_MAX = 1000;
const OFFSET_MAX = 100_000;

export function encodeOffset(n: number): string {
  return Buffer.from(String(n)).toString('base64url');
}

export function decodeOffset(s: string | undefined): number {
  if (!s) return 0;
  const n = Number(Buffer.from(s, 'base64url').toString());
  if (!Number.isInteger(n) || n < 0 || n > OFFSET_MAX) throw badRequest('invalid "after" cursor');
  return n;
}

export function pageLimit(raw: string | number | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > ASSOCIATED_MAX) throw badRequest(`limit must be 1 to ${ASSOCIATED_MAX}`);
  return n;
}

function readable(principal: Principal, o: ObjectDef): boolean {
  try {
    requireObjectPermission(principal, o, 'read');
    return true;
  } catch {
    return false;
  }
}

// $1 the record's object, $2 its id, $3 the other object; the other
// object's records associated with it, once each, with when they were first associated.
const ASSOCIATED_IDS = `select a.other_record_id as rid, min(a.created_at) as first_at,
    jsonb_agg(jsonb_build_object('label_id', a.label_id, 'label', a.label, 'side', a.side) order by a.created_at, a.association_id) as associations
  from crm.associations_both a
  where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = $3
  group by a.other_record_id`;

// How many readable, active records of each object are associated with this one.
export async function associatedSummary(obj: ObjectDef, id: string, principal: Principal): Promise<{ object: string; total: number }[]> {
  const { rows } = await pool.query(
    `select distinct other_object_type_id as code from crm.associations_both where object_type_id = $1 and record_id = $2`,
    [obj.object_type_id, id]
  );
  const reg = await getRegistry();
  const others = rows.map((r) => reg.objects.find((o) => o.object_type_id === r.code))
    .filter((o): o is ObjectDef => !!o && readable(principal, o));
  const counts = await Promise.all(others.map(async (other) => {
    const params: unknown[] = [obj.object_type_id, id, other.object_type_id];
    const access = recordFilter(principal, other, params);
    const { rows: c } = await pool.query(
      `with l as (${ASSOCIATED_IDS})
       select count(*)::int as n from l join crm.${quoteIdent(other.object_type_id)} t on t.${quoteIdent(other.id_column)} = l.rid
       where t.record_status = 'active' and ${access}`,
      params
    );
    return { object: other.api_name, total: c[0].n as number };
  }));
  return counts.filter((c) => c.total > 0).sort((a, b) => a.object.localeCompare(b.object));
}

export interface AssociatedRecord {
  record: RecordOut;
  associations: { label_id: string; label: string | null; side: 'from' | 'to' }[];
}

// One page of one object's records associated with this one.
export async function associatedPage(
  obj: ObjectDef, id: string, other: ObjectDef, principal: Principal,
  opts: { properties?: string[]; limit?: number; after?: string }
): Promise<{ total: number; results: AssociatedRecord[]; next: string | null }> {
  requireObjectPermission(principal, other, 'read');
  const props = visibleProperties(other, principal, opts.properties);
  const limit = opts.limit ?? ASSOCIATED_DEFAULT;
  const offset = decodeOffset(opts.after);
  const params: unknown[] = [obj.object_type_id, id, other.object_type_id];
  const access = recordFilter(principal, other, params);
  const from = `from l join crm.${quoteIdent(other.object_type_id)} t on t.${quoteIdent(other.id_column)} = l.rid
    where t.record_status = 'active' and ${access}`;
  const [page, count] = await Promise.all([
    pool.query(
      `with l as (${ASSOCIATED_IDS})
       select l.associations as "__associations", ${selectList(other, props)} ${from}
       order by l.first_at, l.rid collate "C" limit ${limit + 1} offset ${offset}`,
      params
    ),
    pool.query(`with l as (${ASSOCIATED_IDS}) select count(*)::int as n ${from}`, params)
  ]);
  const rows = page.rows.slice(0, limit);
  return {
    total: count.rows[0].n as number,
    results: rows.map((r) => ({ record: serialize(other, props, r), associations: r.__associations })),
    next: page.rows.length > limit && offset + limit <= OFFSET_MAX ? encodeOffset(offset + limit) : null
  };
}
