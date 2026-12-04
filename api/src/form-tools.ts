import { randomBytes } from 'node:crypto';
import { pool, withTx } from './db.js';
import { badRequest, notFound } from './errors.js';
import { requireObjectPermission, requireScope, type Principal } from './auth.js';
import { getObject } from './registry.js';
import { assertAccessible, createRecord, updateRecord } from './records.js';
import { defaultSurveyDefinition, readDefinition, type FormDefinition, type SurveyType } from './forms.js';

// Forms and booking pages for the MCP (list_forms, list_booking_pages,
// create_form, publish_form, archive_form): what a landing page needs to embed them with
// <div data-pcrm-form="KEY"> / <div data-pcrm-booking="KEY">.

const uiBase = (process.env.UI_URL ?? '').replace(/\/$/, '');

// the address the embed and the hosted page use: the slug if set, else the random key
const embedKey = (r: { slug: string | null; public_key: string | null }) => r.slug || r.public_key || null;

// The fields of a stored definition, and what is wrong with it when it could
// not take answers: a form written straight to the record (not through the
// builder or create_form) can hold fields with no name or type.
export function formFields(raw: string | null) {
  let list: unknown[] = [];
  try {
    const def = raw ? (JSON.parse(raw) as Partial<FormDefinition>) : null;
    if (def && Array.isArray(def.fields)) list = def.fields;
  } catch {
    return { fields: [], problem: 'its definition is not valid JSON' };
  }
  const good = list.filter((f): f is FormDefinition['fields'][number] =>
    !!f && typeof f === 'object' && typeof (f as { name?: unknown }).name === 'string' && typeof (f as { type?: unknown }).type === 'string');
  const fields = good.map((f) => ({
    name: f.name,
    label: f.label,
    type: f.type,
    required: !!f.required,
    ...(f.property ? { property: `${f.property.object}.${f.property.name}` } : {}),
    ...(f.hidden ? { hidden: true } : {}),
    ...(f.from_url ? { from_url: true } : {})
  }));
  const bad = list.length - good.length;
  const problem = bad
    ? `${bad} of its ${list.length} fields ${bad === 1 ? 'is' : 'are'} not set up (no name or type)`
    : fields.length === 0 ? 'it has no fields' : null;
  return { fields, problem };
}

export async function listForms(p: Principal) {
  requireObjectPermission(p, await getObject('forms'), 'read');
  const { rows } = await pool.query(
    `select pc_0052_id as id, name, public_name, description, slug, public_key, status[1] as status, form_type[1] as form_type, definition, html is not null and html <> '' as custom_html, updated_at
     from crm.pc_0052 where record_status = 'active' order by lower(name), pc_0052_id`
  );
  return rows.map((r) => formOut(r));
}

function formOut(r: { id: string; name: string | null; public_name?: string | null; description: string | null; slug: string | null; public_key: string | null; status: string | null; form_type?: string | null; definition: string | null; custom_html?: boolean; updated_at?: Date }) {
  const key = embedKey(r);
  const { fields, problem } = formFields(r.definition);
  return {
    id: r.id,
    name: r.name,
    public_name: r.public_name ?? null,
    description: r.description,
    status: r.status,
    form_type: r.form_type ?? 'standard',
    published: r.status === 'published',
    key,
    embed: key ? `<div data-pcrm-form="${key}"></div>` : null,
    hosted_url: key ? `${uiBase}/p/form/#${key}` : null,
    fields,
    ...(problem ? { usable: false, problem: `This form has no usable fields (${problem}), so it cannot be shown or sent. Do not embed it: make a new form with create_form, or ask the user before repairing this one.` } : {}),
    ...(r.custom_html !== undefined ? { custom_html: r.custom_html } : {}),
    ...(r.updated_at ? { updated_at: r.updated_at } : {}),
    ...(key ? {} : { note: 'No key yet: give it a slug (update_record) before embedding it.' })
  };
}

export async function listBookingPages(p: Principal) {
  requireObjectPermission(p, await getObject('booking_pages'), 'read');
  const { rows } = await pool.query(
    `select pc_0054_id as id, name, public_name, description, slug, public_key, status[1] as status, duration_minutes, location_type[1] as location_type,
       host is not null as has_host, form_before_id, form_after_id, updated_at
     from crm.pc_0054 where record_status = 'active' order by lower(name), pc_0054_id`
  );
  return rows.map((r) => {
    const key = embedKey(r);
    return {
      id: r.id,
      name: r.name,
      public_name: r.public_name,
      description: r.description,
      status: r.status,
      published: r.status === 'published',
      key,
      embed: key ? `<div data-pcrm-booking="${key}"></div>` : null,
      hosted_url: key ? `${uiBase}/p/book/#${key}` : null,
      duration_minutes: r.duration_minutes === null ? null : Number(r.duration_minutes),
      location_type: r.location_type,
      form_before_id: r.form_before_id,
      form_after_id: r.form_after_id,
      updated_at: r.updated_at,
      ...(r.has_host ? {} : { note: 'No host set: it cannot take bookings until a host is picked in the CRM.' })
    };
  });
}

async function loadForm(idOrKey: string) {
  const { rows } = await pool.query(
    `select pc_0052_id as id, name, public_name, description, slug, public_key, status[1] as status, form_type[1] as form_type, definition from crm.pc_0052
     where record_status = 'active' and (pc_0052_id = $1 or lower(slug) = lower($1) or public_key = $1) limit 1`,
    [idOrKey]
  );
  if (!rows[0]) throw notFound(`no form "${idOrKey}"`);
  return rows[0];
}

export interface CreateFormInput {
  name?: string;
  public_name?: string;
  slug?: string;
  description?: string;
  form_type?: 'standard' | 'csat' | 'nps';
  definition?: unknown;
}

// A new form as a draft. definition is checked like the form builder's save.
export async function createForm(p: Principal, input: CreateFormInput) {
  requireScope(p, 'write');
  if (typeof input.name !== 'string' || !input.name.trim()) throw badRequest('a form needs a name');
  const type = input.form_type ?? 'standard';
  if (!['standard', 'csat', 'nps'].includes(type)) throw badRequest('form_type must be standard, csat or nps');
  if (input.definition === undefined && type === 'standard') throw badRequest('definition is required: {"fields": [...], "submit_label": "...", "success_message": "..."}');
  const definition = await readDefinition(input.definition ?? defaultSurveyDefinition(type as SurveyType), true);
  const obj = await getObject('forms');
  const id = await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) =>
    createRecord(c, obj, p, {
      name: input.name!.trim(),
      public_name: input.public_name?.trim() || null,
      description: input.description ?? null,
      ...(input.slug ? { slug: input.slug } : { public_key: randomBytes(16).toString('base64url') }),
      definition: JSON.stringify(definition),
      form_type: type,
      status: 'draft'
    })
  );
  return formOut(await loadForm(id));
}

// Publishing makes the form answerable by anyone who has its page or embed.
export async function setFormPublished(p: Principal, idOrKey: string, published: boolean) {
  requireScope(p, 'write');
  const form = await loadForm(idOrKey);
  if (published) await readDefinition(form.definition ?? '', true);
  const obj = await getObject('forms');
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) => updateRecord(c, obj, p, form.id, { status: published ? 'published' : 'draft' }));
  return formOut(await loadForm(form.id));
}

// Archiving (archive_form) is the same as archiving the form's record in the
// CRM, with the same checks (routes/records.ts): the public routes only serve
// active forms (routes/public.ts byKey, routes/booking.ts), so the hosted
// page, every embed and submissions stop at once, published or not. Its
// status is left as it was, so a restored form is published again if it was.
export async function archiveForm(p: Principal, idOrKey: string) {
  requireScope(p, 'write');
  const form = await loadForm(idOrKey);
  const obj = await getObject('forms');
  requireObjectPermission(p, obj, 'delete');
  await assertAccessible(pool, obj, p, [form.id], 'delete');
  const { rows: booking } = await pool.query<{ name: string | null }>(
    `select name from crm.pc_0054 where record_status = 'active' and (form_before_id = $1 or form_after_id = $1) order by lower(name)`, [form.id]
  );
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) => c.query('select meta.set_record_status($1, $2, $3)', [obj.object_type_id, [form.id], 'archived']));
  const wasPublished = form.status === 'published';
  return {
    archived: embedKey(form) ?? form.id,
    name: form.name,
    was_published: wasPublished,
    ...(booking.length ? { booking_pages_using_it: booking.map((b) => b.name) } : {}),
    note: `${wasPublished ? 'It was published: its page and embeds stopped taking answers.' : 'Archived.'} Answers already received are kept. To undo: in the CRM, the Forms list with "Archived only" on, open it, Restore${wasPublished ? '; it is published again as soon as it is restored' : ''}.`
  };
}
