import { pool, quoteIdent } from './db.js';
import { badRequest } from './errors.js';
import { recordFilter, requireObjectPermission, type Principal } from './auth.js';
import { ACTIVITY_OBJECTS, getRegistry, type ObjectDef } from './registry.js';
import { selectList, serialize, visibleProperties, type RecordOut } from './records.js';
// calls and notes get a readable name on create (registers write hooks)
import './activity-names.js';
import { emailExtras, type EmailExtras } from './email-reads.js';

// A record's activity stream, a page at a time: the calls, emails, texts, notes,
// tasks, signing requests and form submissions associated with it, merged newest first (the record
// page's Activity tab and each type's own tab). Paging has to happen here:
// sorting across types in the browser needs every activity first.

export { ACTIVITY_OBJECTS };

// The time each type sorts by, then created_at when it has none (a draft
// email, a task with no due date).
const TIME_OF: Record<string, string | null> = { calls: 'started_at', emails: 'sent_at', sms_messages: 'sent_at', tasks: 'due_at', signing_requests: 'sent_at', form_submissions: 'submitted_at', notes: null };

// What the stream shows of each type (the web's ACTIVITY_PROPS); missing or
// hidden ones are left out.
const STREAM_PROPS: Record<string, string[]> = {
  calls: ['name', 'call_type', 'direction', 'status', 'call_outcome', 'started_at', 'duration_seconds', 'from_number', 'to_number', 'body', 'ai_summary', 'created_at', 'logged_via', 'recording_sid'],
  emails: ['name', 'subject', 'body', 'direction', 'status', 'from_address', 'to_addresses', 'cc_addresses', 'sent_at', 'scheduled_at', 'created_at',
    'stream', 'delivered_at', 'first_opened_at', 'open_count', 'first_clicked_at', 'click_count', 'replied_at', 'thread_id', 'logged_via'],
  sms_messages: ['name', 'body', 'direction', 'status', 'error', 'from_number', 'to_number', 'sent_at', 'media', 'owner', 'created_at', 'channel', 'read_at'],
  notes: ['name', 'body', 'created_at'],
  tasks: ['name', 'task_type', 'status', 'priority', 'due_at', 'body', 'created_at'],
  signing_requests: ['name', 'owner', 'status', 'sent_at', 'submitted_at', 'completed_at', 'expires_at', 'decline_reason', 'ended_at', 'created_at'],
  form_submissions: ['name', 'submitted_at', 'summary', 'submission_values', 'created_at']
};

// What a search looks through (each one that is there and not hidden).
const SEARCH_PROPS = ['name', 'subject', 'body', 'from_address', 'to_addresses', 'cc_addresses', 'from_number', 'to_number', 'summary', 'submission_values'];

export const PAGE_DEFAULT = 25;
export const PAGE_MAX = 200;
// the preview's length in characters; opening an activity reads it whole
export const PREVIEW_CHARS = 600;

export interface ActivityCursor { at: string; object: string; id: string }

export function encodeCursor(c: ActivityCursor): string {
  return Buffer.from(JSON.stringify([c.at, c.object, c.id])).toString('base64url');
}

export function decodeCursor(s: string): ActivityCursor {
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString());
    if (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'string') && !Number.isNaN(Date.parse(v[0]))) {
      return { at: v[0], object: v[1], id: v[2] };
    }
  } catch {
    // falls through to the error
  }
  throw badRequest('invalid "after" cursor');
}

// A body as short plain text: HTML emails lose their tags, styles and
// scripts, and everything past PREVIEW_CHARS. Entities stay (the web decodes them).
export function previewText(body: unknown): { text: string; cut: boolean } | null {
  if (typeof body !== 'string') return null;
  const text = body
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > PREVIEW_CHARS ? { text: text.slice(0, PREVIEW_CHARS), cut: true } : { text, cut: false };
}

// Search words as ILIKE patterns (wildcards in them taken literally).
export function searchPatterns(q: string | undefined): string[] {
  return (q ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10)
    .map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
}

export interface ActivityQuery {
  types?: string[];
  // only these calls: meetings, or every call that is not one (a call with no type is a call); other types are not filtered
  callType?: string;
  q?: string;
  since?: string;
  after?: string;
  limit?: number;
}

// (emails also say whether the caller has read them, who sent them and what is attached)
export interface ActivityItem extends EmailExtras {
  object: string;
  at: string;
  record: RecordOut;
  // the body is a preview, cut short (opening the activity reads it whole)
  body_cut?: boolean;
}

export interface ActivityPage {
  results: ActivityItem[];
  next: string | null;
  // every associated activity of each type the caller can read, whatever the filters (the tab counts)
  counts: Record<string, number>;
  // for the emails on this page: how many emails of each thread are associated with the record
  thread_sizes: Record<string, number>;
  // whether callType can be used: calls are listed here and the caller may see their type
  call_type_filter: boolean;
}

// The activities associated with one record (already checked readable by the caller).
export async function listActivities(obj: ObjectDef, id: string, principal: Principal, query: ActivityQuery): Promise<ActivityPage> {
  const limit = query.limit ?? PAGE_DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX) throw badRequest(`limit must be 1 to ${PAGE_MAX}`);
  if (query.types) for (const t of query.types) {
    if (!(ACTIVITY_OBJECTS as readonly string[]).includes(t)) throw badRequest(`"${t}" is not an activity (${ACTIVITY_OBJECTS.join(', ')})`);
  }
  if (query.since !== undefined && Number.isNaN(Date.parse(query.since))) throw badRequest('since must be a date');
  if (query.callType !== undefined && query.callType !== 'call' && query.callType !== 'meeting') throw badRequest('call_type must be call or meeting');
  const cursor = query.after ? decodeCursor(query.after) : null;
  const patterns = searchPatterns(query.q);

  // the activity objects this record associates with that the caller may read
  // (a custom object only shows the ones turned on for it)
  const { byKey } = await getRegistry();
  const objects: ObjectDef[] = [];
  for (const name of ACTIVITY_OBJECTS) {
    if (!obj.associates_with.includes(name) || !obj.activity_types.includes(name)) continue;
    const other = byKey.get(name);
    if (!other) continue;
    try {
      requireObjectPermission(principal, other, 'read');
    } catch {
      continue;
    }
    objects.push(other);
  }

  // How many associations the record has to each type: most records have a few
  // types only, and the others need no queries. It is at least the number of
  // activities (archived ones and second labels count here too).
  const associations = new Map<string, number>();
  if (objects.length) {
    const { rows } = await pool.query(
      `select a.other_object_type_id as code, count(*)::int as n from crm.associations_both a
       where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = any ($3) group by 1`,
      [obj.object_type_id, id, objects.map((o) => o.object_type_id)]
    );
    for (const r of rows) associations.set(r.code as string, r.n as number);
  }

  // Each query has its own params ($1 the record's object, $2 its id, $3 the
  // activity object); the types have their own columns, so they run apart
  // and are merged here.
  type Query = { sql: string; params: unknown[]; object: string };
  const countQueries: Query[] = [];
  // types whose page also gives their count
  const wholePages = new Set<string>();
  const pageQueries: Query[] = [];
  const propsOf = new Map<string, ReturnType<typeof visibleProperties>>();
  for (const other of objects) {
    const visible = visibleProperties(other, principal);
    const has = (n: string) => visible.some((p) => p.api_name === n);
    const props = visible.filter((p) => STREAM_PROPS[other.api_name]!.includes(p.api_name));
    propsOf.set(other.api_name, props);
    const table = `crm.${quoteIdent(other.object_type_id)}`;
    const idCol = `t.${quoteIdent(other.id_column)}`;
    const associated = `${idCol} in (select a.other_record_id from crm.associations_both a
      where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = $3)`;
    const countParams: unknown[] = [obj.object_type_id, id, other.object_type_id];
    const listed = !query.types || query.types.includes(other.api_name);
    const total = associations.get(other.object_type_id) ?? 0;
    // the first page without filters has them all when they fit on it: no count needed
    const whole = listed && total <= limit && !cursor && !query.since && !patterns.length && !(query.callType && other.api_name === 'calls');
    if (whole) wholePages.add(other.api_name);
    else if (total > 0) {
      countQueries.push({
        sql: `select count(*)::int as n from ${table} t where t.record_status = 'active' and ${associated} and ${recordFilter(principal, other, countParams)}`,
        params: countParams, object: other.api_name
      });
    }

    if (!listed) continue;
    const params: unknown[] = [obj.object_type_id, id, other.object_type_id];
    const timeCol = TIME_OF[other.api_name];
    // a date hidden from the caller must not show as the entry's time
    const at = timeCol && has(timeCol) ? `coalesce(t.${quoteIdent(timeCol)}, t.created_at)` : 't.created_at';
    const where = [`t.record_status = 'active'`, associated, recordFilter(principal, other, params)];
    if (query.since) {
      params.push(query.since);
      where.push(`${at} >= $${params.length}::timestamptz`);
    }
    if (query.callType && other.api_name === 'calls') {
      if (!has('call_type')) throw badRequest('unknown property "call_type"');
      where.push(`coalesce(t.call_type[1] = 'meeting', false) = ${query.callType === 'meeting'}`);
    }
    if (cursor) {
      params.push(cursor.at, cursor.object, cursor.id);
      const n = params.length;
      where.push(`(${at}, $3::text collate "C", ${idCol} collate "C") < ($${n - 2}::timestamptz, $${n - 1}::text collate "C", $${n}::text collate "C")`);
    }
    if (patterns.length) {
      const cols = SEARCH_PROPS.filter(has).map((c) => `coalesce(t.${quoteIdent(c)}::text, '')`);
      if (cols.length === 0) continue;
      const text = cols.join(` || ' ' || `);
      for (const pat of patterns) {
        params.push(pat);
        where.push(`(${text}) ilike $${params.length}`);
      }
    }
    if (total === 0) continue;
    // each type's own newest first, one more than a page; the time as text
    // to the microsecond, so the cursor loses nothing
    pageQueries.push({
      sql: `select $3::text as "__object", to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "__at", ${selectList(other, props)}
        from ${table} t where ${where.join(' and ')}
        order by ${at} desc, ${idCol} collate "C" desc limit ${limit + 1}`,
      params, object: other.api_name
    });
  }

  const byCode = new Map(objects.map((o) => [o.object_type_id, o]));
  const [countRows, pageRows] = await Promise.all([
    Promise.all(countQueries.map((q) => pool.query(q.sql, q.params))),
    Promise.all(pageQueries.map((q) => pool.query(q.sql, q.params)))
  ]);
  const counts: Record<string, number> = Object.fromEntries(objects.map((o) => [o.api_name, 0]));
  countRows.forEach((r, i) => { counts[countQueries[i]!.object] = r.rows[0].n as number; });
  pageRows.forEach((r, i) => { const o = pageQueries[i]!.object; if (wholePages.has(o)) counts[o] = r.rows.length; });

  // newest first; ties by object code, then id, both descending in byte
  // order (as the cursor compares, collate "C")
  const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
  const merged = pageRows.flatMap((r) => r.rows as Record<string, unknown>[])
    .map((row) => {
      const o = byCode.get(row.__object as string)!;
      return { row, obj: o, at: row.__at as string, rid: String(row[o.id_column]) };
    })
    .sort((x, y) => desc(x.at, y.at) || desc(x.obj.object_type_id, y.obj.object_type_id) || desc(x.rid, y.rid));
  const page = merged.slice(0, limit);
  const results: ActivityItem[] = page.map(({ row, obj: o, at }) => {
    const record = serialize(o, propsOf.get(o.api_name)!, row);
    // milliseconds out (every browser reads those); the cursor keeps microseconds
    const item: ActivityItem = { object: o.api_name, at: `${at.slice(0, 23)}Z`, record };
    const preview = previewText(record.properties.body);
    if (preview) {
      record.properties.body = preview.text;
      if (preview.cut) item.body_cut = true;
    }
    return item;
  });
  const extras = await emailExtras(principal, results.filter((r) => r.object === 'emails')
    .map((r) => ({ id: r.record.id, from: r.record.properties.from_address })));
  for (const r of results) if (r.object === 'emails') Object.assign(r, extras.get(r.record.id));
  const last = page[page.length - 1];
  const next = merged.length > limit && last
    ? encodeCursor({ at: last.at, object: last.obj.object_type_id, id: String(last.row[last.obj.id_column]) })
    : null;

  // thread sizes for this page's emails (a thread is its first email's id)
  const thread_sizes: Record<string, number> = {};
  const emails = objects.find((o) => o.api_name === 'emails');
  const threads = [...new Set(results.filter((r) => r.object === 'emails')
    .map((r) => (typeof r.record.properties.thread_id === 'string' && r.record.properties.thread_id) || r.record.id))];
  if (emails && threads.length && emails.byName.has('thread_id')) {
    const tp: unknown[] = [obj.object_type_id, id, emails.object_type_id, threads];
    const access = recordFilter(principal, emails, tp);
    const idCol = `t.${quoteIdent(emails.id_column)}`;
    const { rows } = await pool.query(
      `select coalesce(nullif(t.thread_id, ''), ${idCol}) as thread, count(*)::int as n
       from crm.${quoteIdent(emails.object_type_id)} t
       where t.record_status = 'active' and coalesce(nullif(t.thread_id, ''), ${idCol}) = any ($4::text[])
         and ${idCol} in (select a.other_record_id from crm.associations_both a
           where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = $3)
         and ${access}
       group by 1`,
      tp
    );
    for (const r of rows) thread_sizes[r.thread as string] = r.n as number;
  }
  const call_type_filter = !!propsOf.get('calls')?.some((p) => p.api_name === 'call_type');
  return { results, next, counts, thread_sizes, call_type_filter };
}
