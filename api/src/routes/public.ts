import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { pool, withTx } from '../db.js';
import { withTxAndLookups } from '../lookups.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { sandboxUse } from '../sandbox-mode.js';
import { browserOrigins, propertyAccess, requireScope, type Principal } from '../auth.js';
import { getObject } from '../registry.js';
import { cleanSlug, onWrite, SLUG_RE, updateRecord, type CreateContext } from '../records.js';
import { checkPhone } from '../phone.js';
import { addressBlocks, addressFields, applySubmission, cleanAnswers, publicDefinition, readDefinition, type FormDefinition } from '../forms.js';
import { placeAddress, suggestAddresses } from '../address.js';
import { renderPdf, renderTemplate, templateFor, withoutFonts, type TemplateRow } from '../templates.js';
import { invoicePayable, publicPayment, quotePayable, type PublicPayment } from '../payments/state.js';
import { invoiceTotal } from '../payments/amounts.js';
import { GMAIL_TYPO_MESSAGE, isGmailTypo } from '../email-typo.js';
import { readVisitorId } from '../page-views.js';
import { nextInvoiceNumber, splitInvoiceNumber } from '../invoice-number.js';
import { draftEmbedsForm, pageForFormPreview } from '../landing-pages.js';
import { personalSkip, personalSurvey, updateSurveySubmission } from '../surveys.js';
import { editToken, readEditToken } from '../survey-links.js';

// Public pages: customers open quotes (/p/quote/#key) and fill in forms
// (/p/form/#key, or the embed snippet on an allowed website) without signing
// in. The server's auth hook skips /v1/public/; these routes find the record
// by its random public_key and write through a fixed principal that can only
// do what they need.

const PUBLIC_PRINCIPAL: Principal = {
  keyId: null,
  name: 'Public page',
  scopes: new Set(['write']),
  userId: null,
  actor: 'public',
  permissions: {
    objects: new Map([
      ['pc_0022', { read: true, create: false, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false }],
      ['pc_0053', { read: false, create: true, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false }],
      // forms upsert contacts by email and create tickets
      ['pc_0010', { read: true, create: true, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false }],
      ['pc_0013', { read: false, create: true, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false }]
    ]),
    propertyAccess: new Map(),
    ownScope: 'own',
    granted: new Set(),
    teamUserIds: [],
    sharingRules: [],
    knowledgeAccess: 'none'
  }
};

// ---- keys --------------------------------------------------------------------

// 32 random bytes for quotes (the key is the only thing protecting the quote),
// 16 for forms (a form key is not secret, it only has to be unguessable).
export const newQuoteKey = () => randomBytes(32).toString('base64url');
export const newFormKey = () => randomBytes(16).toString('base64url');

// A survey's one-click score is completed later on the same submission
// (PATCH .../submissions/:edit_token): only that, nothing else.
const SURVEY_EDIT_PRINCIPAL: Principal = {
  ...PUBLIC_PRINCIPAL,
  permissions: {
    ...PUBLIC_PRINCIPAL.permissions!,
    objects: new Map([['pc_0053', { read: true, create: false, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false }]])
  }
};

const KEY_RE = /^[A-Za-z0-9_-]{22,64}$/;
export function checkKey(key: string): string {
  if (!KEY_RE.test(key) && !SLUG_RE.test(key.toLowerCase())) throw notFound('not found');
  return key;
}
// SQL that finds a record by its random key or its slug; a key match wins.
const byKey = `(public_key = $1 or lower(slug) = lower($1)) and record_status = 'active'`;
const keyFirst = 'order by public_key = $1 desc nulls last limit 1';
// a form has only its page address (migration 0204)
const bySlug = `lower(slug) = lower($1) and record_status = 'active' limit 1`;

// ---- allowed origins ---------------------------------------------------------

// Websites allowed to post forms (ui.settings key 'forms'), plus the UI's own
// origins (CORS_ORIGINS), which host /p/form/. Cached briefly; the settings
// route clears the cache on change.
let originCache: { at: number; origins: Set<string> } | null = null;

export function clearAllowedOriginsCache(): void {
  originCache = null;
}

export async function allowedOrigins(): Promise<Set<string>> {
  if (originCache && Date.now() - originCache.at < 30_000) return originCache.origins;
  const { rows } = await pool.query("select value from ui.settings where key = 'forms'");
  const listed = (rows[0]?.value?.allowed_origins ?? []) as string[];
  originCache = { at: Date.now(), origins: new Set([...browserOrigins, ...listed]) };
  return originCache.origins;
}

// "https://www.Example.com/contact" -> "https://www.example.com"
export function normalizeOrigin(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

// ---- rate limit --------------------------------------------------------------

// Per IP, per bucket, in memory. nginx limit_req is the main limit in
// production (docs/deploy.md); this one also covers local runs.
const hits = new Map<string, number[]>();
export function rateLimit(req: FastifyRequest, bucket: string, max: number, windowMs = 60_000): void {
  const key = `${bucket}:${req.ip}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) throw new ApiError(429, 'too many requests, try again in a minute', 'rate_limited');
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (v.every((t) => now - t >= windowMs)) hits.delete(k);
  }
}

// ---- quotes ------------------------------------------------------------------

export interface SigningField {
  key: string;
  label: string;
  type: 'text' | 'email' | 'date';
  required: boolean;
}

export interface PublicQuote {
  id: string;
  name: string | null;
  status: string;
  expiration_date: string | null;
  amount: number | null;
  currency: string | null;
  responded_at: string | null;
  responder_name: string | null;
  decline_reason: string | null;
  company: string | null;
  contact: { name: string | null; email: string | null } | null;
  lines: { name: string | null; sku: string | null; quantity: number | null; unit_price: number | null; discount: number | null; amount: number | null }[];
  // the quote drawn by its document template (templates.ts) as a whole HTML
  // page, shown in a sandboxed iframe; null: no template could draw it (the
  // page says so; there is no built-in layout any more)
  document_html: string | null;
  signing_fields: SigningField[];
  signed_fields: Record<string, string> | null;
  customer_signature: string | null;
  customer_signed_at: string | null;
  requires_countersign: boolean;
  countersigner_name: string | null;
  countersigner_signature: string | null;
  countersigned_at: string | null;
  payment: PublicPayment | null;
}

export interface PublicInvoice {
  id: string;
  name: string | null;
  invoice_number: string | null;
  status: string;
  due_date: string | null;
  amount: number | null;
  currency: string | null;
  company: string | null;
  contact: { name: string | null; email: string | null } | null;
  lines: PublicQuote['lines'];
  payment: PublicPayment | null;
}

// ---- signing -----------------------------------------------------------------

const SIGNING_FIELD_TYPES = ['text', 'email', 'date'];

// Staff configure the fields a customer fills in before signing as a JSON
// array on the quote. Checked strictly on every write; stored normalized.
export function readSigningFields(raw: unknown): SigningField[] {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw badRequest('The signing fields are not a valid field list. Check the brackets, commas and quotes.', { property: 'signing_fields' });
    }
  }
  const fail = (msg: string) => badRequest(msg, { property: 'signing_fields' });
  if (!Array.isArray(parsed)) throw fail('The signing fields must be a list in square brackets, like [ { "key": "po_number", ... } ].');
  if (parsed.length > 20) throw fail('A quote can ask for at most 20 signing fields. Remove some and save again.');
  const seen = new Set<string>();
  return parsed.map((f, i) => {
    if (!f || typeof f !== 'object' || Array.isArray(f)) throw fail(`Signing field ${i + 1} must be written in curly braces, like { "key": "po_number", "label": "PO number", "type": "text", "required": true }.`);
    const { key, label, type, required } = f as Record<string, unknown>;
    if (typeof key !== 'string' || !/^[a-z0-9_]{1,64}$/.test(key)) throw fail(`Signing field ${i + 1} needs a key of up to 64 lowercase letters, digits or underscores, like "po_number".`);
    if (seen.has(key)) throw fail(`Two signing fields use the key "${key}". Give each field its own key.`);
    seen.add(key);
    if (typeof label !== 'string' || !label.trim() || label.length > 200) throw fail(`Signing field ${i + 1} needs a label of 1 to 200 characters, like "PO number".`);
    if (typeof type !== 'string' || !SIGNING_FIELD_TYPES.includes(type)) throw fail(`Signing field ${i + 1} needs a type of text, email or date.`);
    if (typeof required !== 'boolean') throw fail(`Signing field ${i + 1} needs required set to true or false.`);
    return { key, label: label.trim(), type: type as SigningField['type'], required };
  });
}

// New quotes and invoices with no currency get the workspace's base currency,
// when the record's currency dropdown offers it (Settings > Currencies keeps the
// choices in step, so it normally does).
async function withBaseCurrency(client: pg.PoolClient, objectKey: string, properties: Record<string, unknown>, create: CreateContext | undefined): Promise<Record<string, unknown>> {
  const given = properties.currency;
  const empty = given === undefined || given === null || given === '' || (Array.isArray(given) && given.length === 0);
  if (!empty || !create) return properties;
  const prop = (await getObject(objectKey)).byName.get('currency');
  // only where the creator may write it (a read-only one would refuse the create)
  if (!prop || prop.type !== 'dropdown' || prop.record_status !== 'active' || propertyAccess(create.principal, prop) !== 'full') return properties;
  const { rows } = await client.query<{ code: string }>('select code from meta.pc_0007 where is_base');
  const base = rows[0]?.code;
  if (!base || !prop.dropdown_options.some((o) => o.api_value === base && o.record_status === 'active')) return properties;
  return { ...properties, currency: base };
}

// New invoices get the next invoice number unless one is given. It follows the
// newest numbered invoice (sample data uses INV-<run>-0001, a fresh workspace
// starts at INV-0001). A transaction lock keeps two creates from taking the
// same number; the unique index on invoice_number is the backstop.
async function withInvoiceNumber(client: pg.PoolClient, properties: Record<string, unknown>, create: CreateContext | undefined): Promise<Record<string, unknown>> {
  const given = properties.invoice_number;
  if (typeof given === 'string' ? given.trim() !== '' : given !== undefined && given !== null) return properties;
  const prop = (await getObject('invoices')).byName.get('invoice_number');
  if (!create || !prop || prop.record_status !== 'active' || propertyAccess(create.principal, prop) !== 'full') return properties;
  await client.query(`select pg_advisory_xact_lock(hashtext('profitpad:invoice_number'))`);
  const { rows: latest } = await client.query<{ n: string }>(
    `select invoice_number as n from crm.pc_0023 where invoice_number ~ '[0-9]$'
     order by created_at desc, pc_0023_id desc limit 1`
  );
  const parts = latest[0] ? splitInvoiceNumber(latest[0].n) : null;
  let highest: string | null = null;
  if (parts) {
    const { rows } = await client.query<{ n: string | null }>(
      `select max(substring(invoice_number from length($1) + 1)::numeric)::text as n from crm.pc_0023
       where left(invoice_number, length($1)) = $1 and substring(invoice_number from length($1) + 1) ~ '^[0-9]+$'`,
      [parts.prefix]
    );
    highest = rows[0]?.n ?? null;
  }
  return { ...properties, invoice_number: nextInvoiceNumber(latest[0]?.n ?? null, highest) };
}

onWrite('invoices', async (client, input, existing, create) => {
  let properties = cleanSlug(input);
  if (!existing) properties = await withInvoiceNumber(client, await withBaseCurrency(client, 'invoices', properties, create), create);
  return properties;
});

// The earliest date it is anywhere on Earth right now (UTC-12). The UI blocks
// days before the user's own today; the API refuses only days that are past
// everywhere, so a user in any time zone can still pick their today.
function earliestToday(): string {
  return new Date(Date.now() - 12 * 3600_000).toISOString().slice(0, 10);
}

const dayOf = (v: unknown): string | null => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
};
const statusOf = (v: unknown): string | null => (Array.isArray(v) ? (v[0] ?? null) : typeof v === 'string' && v !== '' ? v : null);

// Quotes: a new expiration date can't be in the past, and a quote whose
// expiration date has passed can't be published (moved to Sent).
function checkQuoteDates(properties: Record<string, unknown>, existing: Record<string, unknown> | null): void {
  const today = earliestToday();
  const had = dayOf(existing?.expiration_date);
  const given = 'expiration_date' in properties ? dayOf(properties.expiration_date) : had;
  if ('expiration_date' in properties && given && given !== had && given < today) {
    throw badRequest('The expiration date can\'t be in the past.', { property: 'expiration_date' });
  }
  const before = statusOf(existing?.status);
  const after = 'status' in properties ? statusOf(properties.status) : before;
  if (after === 'sent' && before !== 'sent' && given && given < today) {
    throw badRequest('This quote\'s expiration date has passed. Set a new expiration date before publishing it.', { property: 'expiration_date' });
  }
}

onWrite('quotes', async (client, input, existing, create) => {
  let properties = cleanSlug(input);
  if (!existing) properties = await withBaseCurrency(client, 'quotes', properties, create);
  checkQuoteDates(properties, existing);
  const raw = properties.signing_fields;
  if (raw === undefined || raw === null || raw === '') return properties;
  const fields = readSigningFields(raw);
  return { ...properties, signing_fields: fields.length ? JSON.stringify(fields) : null };
});

const SIGNATURE_PREFIX = 'data:image/png;base64,';
const MAX_SIGNATURE = 200 * 1024;

// A drawn signature from the canvas: a PNG data URL, at most 200 KB.
export function readSignature(v: unknown): string {
  if (typeof v !== 'string' || !v.startsWith(SIGNATURE_PREFIX)) throw badRequest('signature_png must be a PNG data URL');
  if (v.length > MAX_SIGNATURE) throw badRequest('signature_png is too large');
  const png = Buffer.from(v.slice(SIGNATURE_PREFIX.length), 'base64');
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) throw badRequest('signature_png is not a PNG image');
  return v;
}

// The customer's answers to the quote's signing fields.
export function readSignedFields(defs: SigningField[], raw: unknown): Record<string, string> {
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) throw badRequest('fields must be an object');
  const given = (raw ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const f of defs) {
    const v = text(given[f.key], f.label, 2000, f.required);
    if (v === null) continue;
    if (f.type === 'email' && !EMAIL_RE.test(v)) throw badRequest(`${f.label} must be an email address`);
    if (f.type === 'email' && isGmailTypo(v)) throw badRequest(`${f.label}: did you mean @gmail.com? Please check the address.`);
    if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest(`${f.label} must be a date (YYYY-MM-DD)`);
    out[f.key] = v;
  }
  return out;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

// Customers see quotes once they are sent. A sent quote past its expiration
// date shows as expired.
export async function loadPublicQuote(key: string): Promise<PublicQuote> {
  const { rows } = await pool.query(
    `select pc_0022_id as id, name, status[1] as status, to_char(expiration_date, 'YYYY-MM-DD') as expiration_date,
            expiration_date < current_date as past_expiry, amount, currency[1] as currency, responded_at,
            responder_name, decline_reason, signing_fields, signed_fields, customer_signature, customer_signed_at,
            requires_countersign[1] = 'true' as requires_countersign, countersigner_name, countersigner_signature, countersigned_at,
            online_payment[1] as online_payment, deposit_type[1] as deposit_type, deposit_value
     from crm.pc_0022 where ${byKey} ${keyFirst}`,
    [checkKey(key)]
  );
  const q = rows[0];
  if (!q || !['sent', 'pending_countersign', 'accepted', 'rejected', 'expired'].includes(q.status)) throw notFound('quote not found');
  const status = q.status === 'sent' && q.past_expiry ? 'expired' : q.status;

  const { lines: withIds, company, contact } = await associatedParts('pc_0022', q.id);
  const outLines = withIds.map(({ id: _id, ...l }) => l);
  const lineTotal = outLines.reduce((s, l) => s + (l.amount ?? 0), 0);
  const amount = q.amount !== null ? Number(q.amount) : outLines.length ? lineTotal : null;
  const payable = quotePayable({
    id: q.id, name: q.name, status, amount, currency: q.currency,
    online_payment: q.online_payment, deposit_type: q.deposit_type, deposit_value: num(q.deposit_value)
  });
  return {
    id: q.id,
    name: q.name,
    status,
    expiration_date: q.expiration_date,
    amount,
    currency: q.currency,
    responded_at: q.responded_at ? new Date(q.responded_at).toISOString() : null,
    responder_name: q.responder_name,
    decline_reason: q.decline_reason,
    company,
    contact,
    lines: outLines,
    document_html: (await quoteDocument(q.id))?.html ?? null,
    signing_fields: parseJson<SigningField[]>(q.signing_fields, []),
    signed_fields: parseJson<Record<string, string> | null>(q.signed_fields, null),
    customer_signature: q.customer_signature,
    customer_signed_at: q.customer_signed_at ? new Date(q.customer_signed_at).toISOString() : null,
    requires_countersign: q.requires_countersign === true,
    countersigner_name: q.countersigner_name,
    countersigner_signature: q.countersigner_signature,
    countersigned_at: q.countersigned_at ? new Date(q.countersigned_at).toISOString() : null,
    payment: payable ? await publicPayment(payable) : null
  };
}

// The quote drawn by its document template (the one associated with it, else the
// default; migration 0080 keeps an active default for quotes), or null when
// none can draw it. The error goes to the log.
async function quoteDocument(quoteId: string): Promise<{ template: TemplateRow; html: string } | null> {
  const template = await templateFor(await getObject('quotes'), quoteId);
  if (!template) return null;
  try {
    return { template, html: (await renderTemplate(template, quoteId, false)).html };
  } catch (err) {
    console.error(`document template ${template.id} failed for quote ${quoteId}: ${(err as Error).message}`);
    return null;
  }
}

// Lines, the first company and the first contact associated with a quote or invoice.
async function associatedParts(table: 'pc_0022' | 'pc_0023', id: string) {
  const associated = async (otherType: string, select: string, idCol: string) =>
    (
      await pool.query(
        `select ${select} from crm.associations_both a
         join crm.${otherType} o on o.${idCol} = a.other_record_id and o.record_status = 'active'
         where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = $3
         order by o.${idCol}`,
        [table, id, otherType]
      )
    ).rows;
  const lines = await associated('pc_0020', 'o.pc_0020_id as id, o.name, o.sku, o.quantity, o.unit_price, o.discount, o.amount', 'pc_0020_id');
  const companies = await associated('pc_0011', 'o.name', 'pc_0011_id');
  const contacts = await associated('pc_0010', "o.name, o.email -> 0 ->> 'value' as email", 'pc_0010_id');
  return {
    lines: lines.map((l) => ({
      id: l.id as string,
      name: l.name, sku: l.sku, quantity: num(l.quantity), unit_price: num(l.unit_price), discount: num(l.discount), amount: num(l.amount)
    })),
    company: (companies[0]?.name ?? null) as string | null,
    contact: contacts[0] ? { name: contacts[0].name as string | null, email: contacts[0].email as string | null } : null
  };
}

// Customers see invoices once they are open (and after they are paid).
export async function loadPublicInvoice(key: string): Promise<PublicInvoice> {
  const { rows } = await pool.query(
    `select pc_0023_id as id, name, invoice_number, status[1] as status, to_char(due_date, 'YYYY-MM-DD') as due_date,
            amount, currency[1] as currency
     from crm.pc_0023 where ${byKey} ${keyFirst}`,
    [checkKey(key)]
  );
  const i = rows[0];
  if (!i || !['open', 'paid'].includes(i.status)) throw notFound('invoice not found');
  const { lines: withIds, company, contact } = await associatedParts('pc_0023', i.id);
  const lines = withIds.map(({ id: _id, ...l }) => l);
  const amount = invoiceTotal(i.amount, lines.map((l) => l.amount));
  return {
    id: i.id,
    name: i.name,
    invoice_number: i.invoice_number,
    status: i.status,
    due_date: i.due_date,
    amount,
    currency: i.currency,
    company,
    contact,
    lines,
    payment: await publicPayment(invoicePayable({ id: i.id, invoice_number: i.invoice_number, status: i.status, amount, currency: i.currency }))
  };
}

export async function theme(): Promise<Record<string, string>> {
  const { rows } = await pool.query("select value from ui.settings where key = 'theme'");
  return rows[0]?.value ?? {};
}

function text(v: unknown, field: string, max: number, required: boolean): string | null {
  if (v === undefined || v === null || v === '') {
    if (required) throw badRequest(`${field} is required`);
    return null;
  }
  if (typeof v !== 'string') throw badRequest(`${field} must be a string`);
  const s = v.trim();
  if (required && !s) throw badRequest(`${field} is required`);
  if (s.length > max) throw badRequest(`${field} must be at most ${max} characters`);
  return s || null;
}

const EMAIL_RE = /^(?!.*\.\.)[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---- forms -------------------------------------------------------------------

// name is what visitors see: the Public name, or the Name when that is empty.
async function loadPublishedForm(key: string): Promise<{ id: string; name: string | null; description: string | null; html: string | null; definition: FormDefinition }> {
  const { rows } = await pool.query(
    `select pc_0052_id as id, coalesce(nullif(btrim(public_name), ''), name) as name, description, html, definition from crm.pc_0052
     where status @> '{published}' and ${bySlug}`,
    [checkKey(key)]
  );
  if (!rows[0]) throw notFound('form not found');
  return { id: rows[0].id, name: rows[0].name, description: rows[0].description, html: rows[0].html, definition: await readDefinition(rows[0].definition ?? '', false) };
}

// A draft form, for the draft of a landing page that embeds it (the admin's
// draft view, a preview link, render_landing_page). Needs the page's signed
// form preview value (landing-pages.ts formPreviewToken) and the form's embed
// in that page's draft HTML; anything else is "not found", as for any draft
// form. Reading only: submissions and phone checks still need a published form.
async function loadDraftFormForPage(key: string, pageSlug: unknown, token: unknown): Promise<Awaited<ReturnType<typeof loadPublishedForm>> | null> {
  if (typeof pageSlug !== 'string' || typeof token !== 'string' || !pageSlug || !token) return null;
  const page = await pageForFormPreview(pageSlug, token);
  if (!page) return null;
  const { rows } = await pool.query(
    `select pc_0052_id as id, coalesce(nullif(btrim(public_name), ''), name) as name, description, html, definition, slug from crm.pc_0052
     where ${bySlug}`,
    [checkKey(key)]
  );
  const r = rows[0];
  if (!r || !draftEmbedsForm(page.draft_html, [r.slug])) return null;
  return { id: r.id, name: r.name, description: r.description, html: r.html, definition: await readDefinition(r.definition ?? '', false) };
}

// Submissions faster than this are treated as bots.
export const MIN_FILL_MS = 2000;

// ---- routes ------------------------------------------------------------------

export async function publicRoutes(app: FastifyInstance) {
  // fonts=link: the page has the document's fonts itself (templates.ts withoutFonts)
  app.get<{ Params: { key: string }; Querystring: { fonts?: string } }>('/v1/public/quotes/:key', async (req, reply) => {
    rateLimit(req, 'quote-read', 60);
    const quote = await loadPublicQuote(req.params.key);
    reply.header('cache-control', 'no-store');
    const { id: _id, ...shown } = quote;
    if (req.query.fonts === 'link') shown.document_html = withoutFonts(shown.document_html);
    return { quote: shown, theme: await theme() };
  });

  app.get<{ Params: { key: string } }>('/v1/public/invoices/:key', async (req, reply) => {
    rateLimit(req, 'quote-read', 60);
    const invoice = await loadPublicInvoice(req.params.key);
    reply.header('cache-control', 'no-store');
    const { id: _id, ...shown } = invoice;
    return { invoice: shown, theme: await theme() };
  });

  app.get<{ Params: { key: string } }>('/v1/public/quotes/:key/pdf', async (req, reply) => {
    rateLimit(req, 'quote-read', 60);
    const quote = await loadPublicQuote(req.params.key);
    // the template's page printed by Chromium
    const template = quote.document_html ? await templateFor(await getObject('quotes'), quote.id) : null;
    const pdf = template
      ? await renderPdf(template, quote.document_html!).catch((err: Error) => {
          req.log.error({ err }, 'document template PDF failed');
          return null;
        })
      : null;
    if (!pdf) throw new ApiError(503, 'The PDF of this quote could not be made right now. Please try again later or contact us.', 'unavailable');
    const file = (quote.name ?? 'quote').replace(/[^A-Za-z0-9 _.-]+/g, '').trim().replace(/\s+/g, '-') || 'quote';
    reply
      .header('cache-control', 'no-store')
      .header('content-disposition', `attachment; filename="${file}.pdf"`)
      .type('application/pdf');
    return pdf;
  });

  // Accepting needs a drawn signature and the quote's signing fields. When the
  // quote requires a countersignature it waits as pending_countersign until
  // staff sign; otherwise it is accepted right away.
  for (const action of ['accept', 'decline'] as const) {
    app.post<{ Params: { key: string }; Body: { name?: unknown; email?: unknown; reason?: unknown; fields?: unknown; signature_png?: unknown } }>(
      `/v1/public/quotes/:key/${action}`,
      { bodyLimit: action === 'accept' ? 320 * 1024 : 16 * 1024 },
      async (req) => {
        rateLimit(req, 'quote-respond', 10);
        const b = req.body ?? {};
        const name = text(b.name, 'name', 200, true)!;
        const email = text(b.email, 'email', 254, true)!;
        if (!EMAIL_RE.test(email)) throw badRequest('email must be an email address');
        if (isGmailTypo(email)) throw badRequest(GMAIL_TYPO_MESSAGE);
        const reason = action === 'decline' ? text(b.reason, 'reason', 2000, false) : null;
        const signature = action === 'accept' ? readSignature(b.signature_png) : null;
        const quote = await loadPublicQuote(req.params.key);
        if (quote.status !== 'sent') {
          throw new ApiError(409, quote.status === 'expired' ? 'this quote has expired' : `this quote was already ${quote.status}`, 'conflict');
        }
        const fields = action === 'accept' ? readSignedFields(quote.signing_fields, b.fields) : null;
        const obj = await getObject('quotes');
        await withTx({ actor: PUBLIC_PRINCIPAL.actor, source: 'public_page' }, async (client) => {
          // re-check under the row lock so two clicks cannot both win
          const { rows } = await client.query("select status[1] as status from crm.pc_0022 where pc_0022_id = $1 for update", [quote.id]);
          if (rows[0]?.status !== 'sent') throw new ApiError(409, `this quote was already ${rows[0]?.status ?? 'changed'}`, 'conflict');
          const now = new Date().toISOString();
          const waits = action === 'accept' && quote.requires_countersign;
          await updateRecord(client, obj, PUBLIC_PRINCIPAL, quote.id, {
            status: action === 'decline' ? 'rejected' : waits ? 'pending_countersign' : 'accepted',
            ...(waits ? {} : { responded_at: now }),
            responder_name: name,
            responder_email: email,
            ...(action === 'decline'
              ? { decline_reason: reason }
              : {
                  customer_signature: signature,
                  customer_signed_at: now,
                  customer_ip: req.ip,
                  signed_fields: Object.keys(fields!).length ? JSON.stringify(fields) : null
                })
          });
        });
        const { id: _id, ...shown } = await loadPublicQuote(req.params.key);
        return { quote: shown };
      }
    );
  }

  // Staff: countersign a quote the customer has signed (signed in, needs edit
  // access to the quote). This is what makes it accepted.
  app.post<{ Params: { id: string }; Body: { name?: unknown; signature_png?: unknown } }>(
    '/v1/objects/quotes/:id/countersign',
    { bodyLimit: 320 * 1024 },
    async (req) => {
      const p = req.principal!;
      requireScope(p, 'write');
      const b = req.body ?? {};
      const name = text(b.name, 'name', 200, true)!;
      const signature = readSignature(b.signature_png);
      const obj = await getObject('quotes');
      await withTx({ principal: p }, async (client) => {
        const { rows } = await client.query(
          "select status[1] as status from crm.pc_0022 where pc_0022_id = $1 and record_status = 'active' for update",
          [req.params.id]
        );
        if (!rows[0]) throw notFound('quote not found');
        if (rows[0].status !== 'pending_countersign') throw new ApiError(409, 'this quote is not waiting for a countersignature', 'conflict');
        const now = new Date().toISOString();
        await updateRecord(client, obj, p, req.params.id, {
          status: 'accepted',
          responded_at: now,
          countersigner_name: name,
          countersigner_signature: signature,
          countersigned_at: now
        });
      });
      return { ok: true };
    }
  );

  // preview_page + preview_token: sent by the page shell of a landing page's
  // draft, so a draft form embedded in that draft can be seen (draft: true;
  // it cannot be sent). Without them, or for a published form, as always.
  app.get<{ Params: { key: string }; Querystring: { preview_page?: string; preview_token?: string; t?: string } }>('/v1/public/forms/:key', async (req, reply) => {
    rateLimit(req, 'form-read', 120);
    reply.header('cache-control', 'no-store');
    let draft = false;
    const form = await loadPublishedForm(req.params.key).catch(async (err) => {
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
      const found = await loadDraftFormForPage(req.params.key, req.query.preview_page, req.query.preview_token);
      if (!found) throw err;
      draft = true;
      return found;
    });
    // a survey's personal link (survey-links.ts): the page skips the Email
    // question, greets the contact, or only thanks them inside the re-survey window
    const personal = draft ? null : await personalSurvey(form, req.query.t);
    const addressParts = draft ? null : await addressFields(form.definition).catch(() => null);
    const blocks = await addressBlocks(form.definition).catch(() => []);
    return {
      name: form.name, description: form.description, html: form.html || null, definition: publicDefinition(form.definition), theme: await theme(),
      ...(addressParts ? { address_fields: addressParts } : {}),
      ...(blocks.length ? { address_blocks: blocks } : {}),
      ...(draft ? { draft: true } : {}),
      ...(personal
        ? { personal: { first_name: personal.firstName, answered_at: personal.answeredAt, skip: [...personalSkip(form.definition)] } }
        : {})
    };
  });

  app.post<{ Params: { key: string }; Body: { values?: unknown; page_url?: unknown; visitor_id?: unknown; token?: unknown; one_click?: unknown; _hp?: unknown; _elapsed?: unknown } }>(
    '/v1/public/forms/:key/submissions',
    { bodyLimit: 32 * 1024 },
    async (req, reply) => {
      // Only browsers on allowed websites. This stops other sites from posting
      // the form, not scripts (which can fake Origin): rate limits, the
      // honeypot and the fill time deal with those.
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      if (!origin || !(await allowedOrigins()).has(origin)) {
        throw new ApiError(403, 'this website is not allowed to send this form', 'origin_not_allowed');
      }
      rateLimit(req, 'form-submit', 10);
      const form = await loadPublishedForm(req.params.key);
      const b = req.body ?? {};
      // Bots fill the hidden _hp field or post instantly. They get the same
      // answer as people, but nothing is stored.
      // A survey's personal link names the contact (and what the survey is
      // about). Its one-click score (from the buttons in an email) is sent as
      // soon as the page opens, so it skips the fill time check; the honeypot
      // and the signed token still apply.
      const personal = await personalSurvey(form, b.token);
      const oneClick = b.one_click === true && !!personal;
      const elapsed = Number(b._elapsed);
      if ((b._hp !== undefined && b._hp !== '') || (!oneClick && (!Number.isFinite(elapsed) || elapsed < MIN_FILL_MS))) {
        reply.code(201);
        return { ok: true, message: form.definition.success_message };
      }
      if (personal?.answeredAt) {
        reply.code(201);
        return { ok: true, message: form.definition.success_message, already_answered: personal.answeredAt };
      }
      const values = cleanAnswers(form.definition, b.values, personal ? personalSkip(form.definition) : undefined);
      const pageUrl = typeof b.page_url === 'string' && /^https?:\/\//.test(b.page_url) ? b.page_url.slice(0, 2000) : null;
      const done = await withTxAndLookups({ actor: PUBLIC_PRINCIPAL.actor, source: 'public_form' }, (client) =>
        applySubmission(client, PUBLIC_PRINCIPAL, form.definition, values, {
          form: { id: form.id, name: form.name },
          pageUrl,
          origin,
          ip: req.ip,
          userAgent: (req.headers['user-agent'] ?? '').slice(0, 500) || null,
          visitorId: readVisitorId(b.visitor_id),
          contactId: personal?.claims.contactId ?? null,
          associations: personal?.about ? [personal.about] : []
        })
      );
      reply.code(201);
      const edit = personal ? editToken(done.submission) : null;
      // a form with territory routing: the booking page to show next (forms.ts FormRouting)
      const next = done.bookingKey ? { next: { booking_key: done.bookingKey } } : {};
      return { ok: true, message: form.definition.success_message, ...(edit ? { edit_token: edit } : {}), ...next };
    }
  );

  // After a one-click score, the survey page sends the comment and the other
  // answers to the same submission (edit token from the POST, 24 hours).
  app.patch<{ Params: { key: string; edit: string }; Body: { values?: unknown } }>(
    '/v1/public/forms/:key/submissions/:edit',
    { bodyLimit: 32 * 1024 },
    async (req) => {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      if (!origin || !(await allowedOrigins()).has(origin)) {
        throw new ApiError(403, 'this website is not allowed to send this form', 'origin_not_allowed');
      }
      rateLimit(req, 'form-submit', 10);
      const form = await loadPublishedForm(req.params.key);
      const id = readEditToken(req.params.edit);
      if (!id || !form.definition.survey) throw new ApiError(410, 'this answer can no longer be changed', 'survey_edit_expired');
      const ok = await withTx({ actor: PUBLIC_PRINCIPAL.actor, source: 'public_form' }, (client) =>
        updateSurveySubmission(client, SURVEY_EDIT_PRINCIPAL, form, id, req.body?.values)
      );
      if (!ok) throw new ApiError(410, 'this answer can no longer be changed', 'survey_edit_expired');
      return { ok: true, message: form.definition.success_message };
    }
  );

  // The form page checks phone answers here when the visitor leaves the box
  // (Google's libphonenumber only runs in the API). Same origin rule as
  // submissions; only says whether it is valid and how to show it.
  app.post<{ Params: { key: string }; Body: { number?: unknown } }>(
    '/v1/public/forms/:key/phone',
    { bodyLimit: 4 * 1024 },
    async (req, reply) => {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      if (!origin || !(await allowedOrigins()).has(origin)) {
        throw new ApiError(403, 'this website is not allowed to use this form', 'origin_not_allowed');
      }
      rateLimit(req, 'form-phone', 60);
      await loadPublishedForm(req.params.key);
      if (typeof req.body?.number !== 'string') throw badRequest('number must be a string');
      const phone = checkPhone(req.body.number);
      reply.header('cache-control', 'no-store');
      return { valid: phone.valid, display: phone.display, region: phone.region, reason: phone.reason };
    }
  );

  // A form with address lookup: suggestions for its street box, and the full
  // address of the one the visitor picks, from Google Places with the CRM's
  // own key. Same origin rule as submissions, and only for a published form
  // that has the lookup switched on.
  const addressForm = async (req: FastifyRequest<{ Params: { key: string } }>, bucket: string, max: number) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (!origin || !(await allowedOrigins()).has(origin)) {
      throw new ApiError(403, 'this website is not allowed to use this form', 'origin_not_allowed');
    }
    rateLimit(req, bucket, max);
    const form = await loadPublishedForm(req.params.key);
    if (!(await addressFields(form.definition))) throw notFound('this form does not look up addresses');
  };
  app.post<{ Params: { key: string }; Body: { query?: unknown; session?: unknown } }>(
    '/v1/public/forms/:key/address/autocomplete', { bodyLimit: 4 * 1024 }, async (req, reply) => {
      await addressForm(req, 'form-address', 90);
      reply.header('cache-control', 'no-store');
      const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 200) : '';
      if (query.length < 4) return { suggestions: [] };
      sandboxUse('maps', `ip:${req.ip}`, req.log);
      return { suggestions: await suggestAddresses(query, req.body?.session, 'street_1') };
    });
  app.post<{ Params: { key: string }; Body: { place_id?: unknown; session?: unknown } }>(
    '/v1/public/forms/:key/address/details', { bodyLimit: 4 * 1024 }, async (req, reply) => {
      await addressForm(req, 'form-address-pick', 15);
      reply.header('cache-control', 'no-store');
      sandboxUse('maps', `ip:${req.ip}`, req.log);
      return { address: await placeAddress(typeof req.body?.place_id === 'string' ? req.body.place_id : '', req.body?.session) };
    });

  // Staff: create or regenerate a record's public key (signed in, needs edit
  // access to the record). Regenerating a quote key revokes the old link.
  // Booking pages use form-sized keys (the page is public once published).
  // Forms have no key, only their page address (migration 0204).
  for (const [object, newKey] of [['quotes', newQuoteKey], ['invoices', newQuoteKey], ['booking_pages', newFormKey]] as const) {
    app.post<{ Params: { id: string } }>(`/v1/objects/${object}/:id/public-link`, async (req) => {
      const p = req.principal!;
      requireScope(p, 'write');
      const obj = await getObject(object);
      const key = newKey();
      await withTx({ principal: p }, (client) => updateRecord(client, obj, p, req.params.id, { public_key: key }));
      return { public_key: key };
    });
  }

  // Staff: save a form's definition from the builder. Checked strictly
  // (readDefinition), then stored on the form record.
  app.put<{ Params: { id: string }; Body: unknown }>('/v1/objects/forms/:id/definition', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const definition = await readDefinition(req.body, true);
    const obj = await getObject('forms');
    await withTx({ principal: p }, (client) => updateRecord(client, obj, p, req.params.id, { definition: JSON.stringify(definition) }));
    return definition;
  });
}
