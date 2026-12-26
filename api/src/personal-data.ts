import { pool, quoteIdent, withTx, type Db } from './db.js';
import { badRequest, notFound } from './errors.js';
import { recordFilter, type Principal } from './auth.js';
import { getObject, type ObjectDef } from './registry.js';
import { selectList, serialize, visibleProperties, type RecordOut } from './records.js';
import { readFileBytes } from './files.js';
import { zip, type ZipEntry } from './zip.js';

// One person's data under the GDPR (docs/gdpr.md): what erasing a contact
// does (meta.erase_contact_plan, migration 0182), the erase itself, and a
// ZIP of everything the CRM holds about them (right of access and
// portability). Admins only; the routes log both in the security log.

const HEX_ID = /^[0-9a-f]{10}$/;
// files in the export: each up to 25 MB, all together up to 250 MB; larger
// ones are listed with a reason, to download from their file page
const FILE_MAX = 25 * 1024 ** 2;
const FILES_TOTAL_MAX = 250 * 1024 ** 2;

interface PlanRow {
  object_type_id: string;
  record_id: string;
  action: 'erase' | 'keep_shared' | 'unassociate';
}

export interface PlanGroup {
  object: string;
  label: string;
  count: number;
}

export interface ErasePreview {
  contact: { id: string; name: string | null };
  erase: PlanGroup[];
  keep_shared: PlanGroup[];
  unassociate: PlanGroup[];
  addresses: number;
  page_views: number;
  campaign_sends: number;
  email_events: number;
}

function checkId(id: string): void {
  if (!HEX_ID.test(id)) throw badRequest('the contact ID is 10 hex characters');
}

async function contactRow(db: Db, id: string): Promise<{ id: string; name: string | null; status: string }> {
  checkId(id);
  const { rows } = await db.query('select pc_0010_id as id, name, record_status as status from crm.pc_0010 where pc_0010_id = $1', [id]);
  const r = rows[0];
  if (!r || r.status === 'deleted') throw notFound('This contact was not found. It may have been deleted already.');
  if (r.status === 'merged') throw badRequest('this contact was merged into another one: use that contact instead');
  return r as { id: string; name: string | null; status: string };
}

async function plan(db: Db, id: string): Promise<PlanRow[]> {
  const { rows } = await db.query('select object_type_id, record_id, action from meta.erase_contact_plan($1)', [id]);
  return rows as PlanRow[];
}

async function groups(rows: PlanRow[], action: PlanRow['action']): Promise<PlanGroup[]> {
  const counts = new Map<string, number>();
  for (const r of rows) if (r.action === action) counts.set(r.object_type_id, (counts.get(r.object_type_id) ?? 0) + 1);
  const out: PlanGroup[] = [];
  for (const [code, count] of counts) {
    const obj = await getObject(code);
    out.push({ object: obj.api_name, label: count === 1 ? obj.label_singular : obj.label_plural, count });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

// every address the person (and contacts merged into them) had
async function addresses(db: Db, people: string[]): Promise<string[]> {
  const { rows } = await db.query(
    `select distinct x.addr from (
       select lower(btrim(j ->> 'value')) as addr
       from crm.pc_0010 c, jsonb_array_elements(coalesce(c.email, '[]'::jsonb)) j where c.pc_0010_id = any ($1)
       union
       select lower(btrim(o.email)) from auth.email_outbox o where o.contact_id = any ($1)
     ) x where coalesce(x.addr, '') <> '' order by 1`,
    [people]
  );
  return rows.map((r) => r.addr as string);
}

const people = (rows: PlanRow[]) => rows.filter((r) => r.object_type_id === 'pc_0010' && r.action === 'erase').map((r) => r.record_id);

export async function erasePreview(id: string): Promise<ErasePreview> {
  const c = await contactRow(pool, id);
  const rows = await plan(pool, id);
  const ids = people(rows);
  const emails = await addresses(pool, ids);
  const { rows: [n] } = await pool.query(
    `select (select count(*) from auth.page_views where contact_id = any ($1)
               or visitor_id in (select visitor_id from auth.web_visitors where contact_id = any ($1)))::int as page_views,
            (select count(*) from auth.email_outbox where contact_id = any ($1))::int as campaign_sends,
            (select count(*) from auth.email_events where lower(btrim(recipient)) = any ($2))::int as email_events`,
    [ids, emails]
  );
  return {
    contact: { id: c.id, name: c.name },
    // the contact itself is not a "record about them"
    erase: (await groups(rows.filter((r) => !(r.object_type_id === 'pc_0010' && r.record_id === id)), 'erase')),
    keep_shared: await groups(rows, 'keep_shared'),
    unassociate: await groups(rows, 'unassociate'),
    addresses: emails.length,
    page_views: n.page_views,
    campaign_sends: n.campaign_sends,
    email_events: n.email_events
  };
}

// Erases the contact; returns counts (no personal data) for the security log.
export async function eraseContact(p: Principal, id: string): Promise<Record<string, unknown>> {
  await contactRow(pool, id);
  return withTx({ principal: p, source: 'erase' }, async (c) => {
    const { rows } = await c.query('select meta.erase_contact($1) as counts', [id]);
    return rows[0].counts as Record<string, unknown>;
  });
}

// ---- export -------------------------------------------------------------------

const FILES = 'pc_0050';

// The files the caller may open: one that contains PHI, and that they may not
// open, is left out of every part of the archive (only counted).
async function openFiles(db: Db, p: Principal, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const params: unknown[] = [ids];
  const access = recordFilter(p, await getObject(FILES), params);
  const { rows } = await db.query(`select t.pc_0050_id as id from crm.pc_0050 t where t.pc_0050_id = any ($1) and t.record_status <> 'deleted' and ${access} order by 1`, params);
  return rows.map((r) => r.id as string);
}

async function readRecords(db: Db, obj: ObjectDef, p: Principal, ids: string[]): Promise<RecordOut[]> {
  if (ids.length === 0) return [];
  const props = visibleProperties(obj, p);
  if (obj.object_type_id === FILES) ids = await openFiles(db, p, ids);
  const out: RecordOut[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const { rows } = await db.query(
      `select ${selectList(obj, props)} from crm.${quoteIdent(obj.object_type_id)} t
       where t.${quoteIdent(obj.id_column)} = any ($1) and t.record_status <> 'deleted' order by 1`,
      [ids.slice(i, i + 500)]
    );
    out.push(...rows.map((r) => serialize(obj, props, r)));
  }
  return out;
}

function labels(obj: ObjectDef, p: Principal): Record<string, string> {
  return Object.fromEntries(visibleProperties(obj, p).map((x) => [x.api_name, x.label]));
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 120) || 'file';

const README = `This archive holds the personal data a ProfitPad CRM keeps about one person.

data.json
  contact            the contact's properties (property_labels names each one)
  merged_contacts    contacts that were merged into this one
  records            calls, emails, notes, tasks, form submissions and other
                     records about the person, by object
  associated_records companies, deals and other records the person is
                     associated with (names only; they belong to the business)
  page_views         website and landing page visits
  campaign_sends     marketing emails sent to the person
  email_events       deliveries, opens, clicks, bounces and unsubscribes
  list_memberships   lists the person is on
  history            changes made to the contact, who made them and when
  files              files about the person; the ones in files/ are included
  files_left_out     how many files are not listed here because they contain
                     health information (PHI) that the person who made this
                     archive may not open

All dates are in UTC (ISO 8601).
`;

export interface PersonalExport {
  filename: string;
  bytes: Buffer;
  counts: Record<string, number>;
}

export async function exportContact(p: Principal, id: string): Promise<PersonalExport> {
  const c = await contactRow(pool, id);
  const rows = await plan(pool, id);
  const ids = people(rows);
  const emails = await addresses(pool, ids);
  const contacts = await getObject('contacts');

  const all = await readRecords(pool, contacts, p, ids);
  const contact = all.find((r) => r.id === id) ?? null;
  const merged = all.filter((r) => r.id !== id);

  // records about the person: what erasing would remove, and personal records
  // shared with other contacts
  const byObject = new Map<string, string[]>();
  const refs = new Map<string, string[]>();
  for (const r of rows) {
    if (r.object_type_id === 'pc_0010') continue;
    const target = r.action === 'unassociate' ? refs : byObject;
    target.set(r.object_type_id, [...(target.get(r.object_type_id) ?? []), r.record_id]);
  }
  const records: Record<string, { property_labels: Record<string, string>; records: RecordOut[] }> = {};
  for (const [code, list] of byObject) {
    const obj = await getObject(code);
    records[obj.api_name] = { property_labels: labels(obj, p), records: await readRecords(pool, obj, p, list) };
  }
  const associated: { object: string; id: string; name: string | null }[] = [];
  for (const [code, list] of refs) {
    const obj = await getObject(code);
    const { rows: named } = await pool.query(
      `select ${quoteIdent(obj.id_column)} as id, name from crm.${quoteIdent(code)} where ${quoteIdent(obj.id_column)} = any ($1) and record_status <> 'deleted' order by 1`,
      [code === FILES ? await openFiles(pool, p, list) : list]
    );
    for (const n of named) associated.push({ object: obj.api_name, id: n.id, name: n.name });
  }

  const q = async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows;
  const pageViews = await q(
    `select viewed_at, source, url, title, referrer, utm_source, utm_medium, utm_campaign, utm_term, utm_content
     from auth.page_views
     where contact_id = any ($1) or visitor_id in (select visitor_id from auth.web_visitors where contact_id = any ($1))
     order by viewed_at`, [ids]);
  const sends = await q(
    `select o.created_at, o.sent_at, o.status, o.email, o.unsubscribed_at, c.name as campaign
     from auth.email_outbox o left join crm.pc_0058 c on c.pc_0058_id = o.campaign_id
     where o.contact_id = any ($1) order by o.created_at`, [ids]);
  const events = await q(
    `select received_at, record_type as event, recipient, message_id, payload
     from auth.email_events where lower(btrim(recipient)) = any ($1) order by received_at`, [emails]);
  const lists = await q(
    `select l.name as list, m.added_at from meta.list_members m join crm.pc_0064 l on l.pc_0064_id = m.list_id
     where l.list_object = 'contacts' and m.record_id = any ($1) order by m.added_at`, [ids]);
  const history = await q(
    `select changed_at, record_id as contact_id, property, old_value, new_value, changed_by, source
     from meta.record_history where object_type_id = 'pc_0010' and record_id = any ($1) order by changed_at, id`, [ids]);

  // files: metadata for all, bytes while they fit
  const allFiles = rows.filter((r) => r.object_type_id === FILES).map((r) => r.record_id);
  const { rows: kept } = await pool.query("select count(*)::int as n from crm.pc_0050 where pc_0050_id = any ($1) and record_status <> 'deleted'", [allFiles]);
  const filesLeftOut = (kept[0].n as number) - (await openFiles(pool, p, allFiles)).length;
  const fileIds = await openFiles(pool, p, rows.filter((r) => r.object_type_id === FILES && r.action !== 'unassociate').map((r) => r.record_id));
  const entries: ZipEntry[] = [];
  const files: { id: string; name: string | null; mime_type: string | null; size_bytes: number | null; in_archive: string | null; note?: string }[] = [];
  let total = 0;
  if (fileIds.length) {
    const { rows: meta } = await pool.query(
      "select pc_0050_id as id, name, mime_type, size_bytes from crm.pc_0050 where pc_0050_id = any ($1) and record_status <> 'deleted' order by 1",
      [fileIds]
    );
    for (const f of meta) {
      const size = f.size_bytes == null ? null : Number(f.size_bytes);
      const item = { id: f.id as string, name: f.name as string | null, mime_type: f.mime_type as string | null, size_bytes: size, in_archive: null as string | null } as (typeof files)[number];
      if (size != null && (size > FILE_MAX || total + size > FILES_TOTAL_MAX)) {
        item.note = 'too large for the archive: download it from its file page';
      } else {
        try {
          const read = await readFileBytes(pool, p, f.id, FILE_MAX);
          const path = `files/${f.id}-${safe(read.name ?? f.id)}`;
          entries.push({ name: path, data: read.bytes });
          total += read.bytes.length;
          item.in_archive = path;
        } catch (err) {
          item.note = `not included: ${(err as Error).message}`;
        }
      }
      files.push(item);
    }
  }

  const data = {
    exported_at: new Date().toISOString(),
    contact: contact && { property_labels: labels(contacts, p), ...contact },
    merged_contacts: merged,
    records,
    associated_records: associated,
    page_views: pageViews,
    campaign_sends: sends,
    email_events: events,
    list_memberships: lists,
    history,
    files,
    files_left_out: filesLeftOut
  };
  entries.unshift(
    { name: 'README.txt', data: Buffer.from(README, 'utf8') },
    { name: 'data.json', data: Buffer.from(JSON.stringify(data, null, 2), 'utf8') }
  );
  const recordCount = Object.values(records).reduce((n, r) => n + r.records.length, 0);
  return {
    filename: `personal-data-contact-${c.id}.zip`,
    bytes: zip(entries),
    counts: { records: recordCount, page_views: pageViews.length, email_events: events.length, files: files.filter((f) => f.in_archive).length }
  };
}
