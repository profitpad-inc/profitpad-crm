import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { pool, quoteIdent, withTx } from './db.js';
import { withTxAndLookups } from './lookups.js';
import { ApiError, badRequest, forbidden, notFound } from './errors.js';
import { requireNotSandboxAutomation } from './sandbox-mode.js';
import { propertyAccess, recordFilter, requireObjectPermission, requireScope, type Principal } from './auth.js';
import { getObject, type ObjectDef } from './registry.js';
import { agreedToTexts, recordSmsConsent } from './sms/consent.js';
import { cleanAnswers, publicDefinition, readDefinition, summarize, type FormDefinition } from './forms.js';
import { loadTemplate, renderData, renderPdf, signingSigners, templateData, type TemplateRow } from './templates.js';
import { saveFileBytesIn } from './files.js';
import { assertAssociationTargetReadable, canEditRecord, createRecord, updateRecord } from './records.js';
import { queueSigningNotice } from './notifications/emails.js';
import { primaryValue } from './multi-values.js';
import { readSignature, readSignedFields, readSigningFields, type SigningField } from './routes/public.js';
import { isAdmin } from './routes/ui.js';
import { noReminders, readReminders, type ReminderSettings } from './signing-reminder-rules.js';

// Document signing (migration 0192, docs/signing.md). A signing flow is a
// recipe: an optional form, a document template, an optional review of the
// answers, and signer roles in order. A signing request is one send of a flow:
//
//   awaiting_form > (awaiting_review > changes_requested ...) > awaiting_signatures > completed
//                                                     declined, voided, expired
//
// The document is fixed (the template code copied onto the request) when the
// answers are final, so later template edits never change what was signed. The
// record data in it is kept when the first signer signs (migration 0235), so
// later record edits do not either.
// Each signer signs the document as it stands (earlier signatures included);
// a fingerprint of exactly what they saw is kept with their signature. When
// the last one signs, the PDF is printed with a certificate page, saved as a
// file, fingerprinted, and associated with the records the flow names; form
// answers mapped to properties are written to those records.
//
// Everything here is written with plain SQL in a transaction (the columns are
// read-only to the generic record API), with the caller's actor so record
// history shows who did it.

export type SaveTo = 'contacts' | 'companies' | 'deals';
export const SAVE_TO: SaveTo[] = ['contacts', 'companies', 'deals'];
const SAVE_TO_CODE: Record<SaveTo, string> = { contacts: 'pc_0010', companies: 'pc_0011', deals: 'pc_0012' };

export interface SignerRole {
  key: string;
  label: string;
  kind: 'external' | 'internal';
  order: number;
  fills_form: boolean;
  signing_fields: SigningField[];
}

export interface FieldMapping {
  field: string;
  object: SaveTo;
  property: string;
}

export interface FlowConfig {
  form_id: string | null;
  template_id: string | null;
  review_required: boolean;
  link_expiry_days: number;
  save_to: SaveTo[];
  roles: SignerRole[];
  prefill_fields: string[];
  mappings: FieldMapping[];
  email_subject: string;
  email_body: string;
  consent_text: string;
  reminders: ReminderSettings;
}

// Not legal advice: the usual wording, to be reviewed for each place the CRM
// is used (docs/signing.md).
export const DEFAULT_CONSENT =
  'I agree to sign this document electronically, and I agree that my electronic signature is as valid as my handwritten signature.';
export const DEFAULT_SUBJECT = 'Please review and sign: {{r.name}}';
export const DEFAULT_BODY = 'Hi,\n\nPlease use this link to fill in and sign the document:\n\n{{link}}\n\nThank you.';

const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;
const ID_RE = /^[0-9a-f]{10}$/;
const FINAL = ['completed', 'declined', 'voided', 'expired'];

export const emptyConfig = (): FlowConfig => ({
  form_id: null, template_id: null, review_required: false, link_expiry_days: 30, save_to: ['contacts'],
  roles: [{ key: 'customer', label: 'Customer', kind: 'external', order: 1, fills_form: false, signing_fields: [] }],
  prefill_fields: [], mappings: [], email_subject: DEFAULT_SUBJECT, email_body: DEFAULT_BODY, consent_text: DEFAULT_CONSENT,
  reminders: noReminders()
});

// ---- flow settings ---------------------------------------------------------------

// Reads a flow's settings. Every problem is an error with a message the
// builder (a person or the AI) can act on. Form and template ids are checked
// against the database separately (checkFlowRefs).
export function readFlowConfig(raw: unknown): FlowConfig {
  let v = raw;
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw);
    } catch {
      throw badRequest('The flow settings are not valid JSON.');
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest('The flow settings must be an object.');
  const c = v as Record<string, unknown>;
  const optId = (x: unknown, what: string): string | null => {
    if (x === undefined || x === null || x === '') return null;
    if (typeof x !== 'string' || !ID_RE.test(x)) throw badRequest(`${what} must be a record ID (10 characters).`);
    return x;
  };
  const form_id = optId(c.form_id, 'form_id');
  const template_id = optId(c.template_id, 'template_id');
  const review_required = c.review_required === true;
  if (review_required && !form_id) throw badRequest('A review needs a form: pick a form, or turn the review off.');
  const days = c.link_expiry_days === undefined ? 30 : Number(c.link_expiry_days);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw badRequest('Links can last from 1 to 365 days.');

  const saveRaw = c.save_to === undefined ? ['contacts'] : c.save_to;
  if (!Array.isArray(saveRaw) || !saveRaw.every((s) => SAVE_TO.includes(s as SaveTo))) throw badRequest('save_to lists any of contacts, companies and deals.');
  const save_to = [...new Set(saveRaw as SaveTo[])];

  if (!Array.isArray(c.roles) || c.roles.length === 0) throw badRequest('A flow needs at least one signer.');
  if (c.roles.length > 10) throw badRequest('A flow can have at most 10 signers.');
  const seen = new Set<string>();
  const roles: SignerRole[] = c.roles.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw badRequest(`Signer ${i + 1} must be an object.`);
    const x = r as Record<string, unknown>;
    const key = x.key;
    if (typeof key !== 'string' || !KEY_RE.test(key)) throw badRequest(`Signer ${i + 1} needs a key of lowercase letters, digits and underscores, starting with a letter, like "customer".`);
    if (seen.has(key)) throw badRequest(`Two signers use the key "${key}". Give each signer its own key.`);
    seen.add(key);
    const label = typeof x.label === 'string' ? x.label.trim() : '';
    if (!label || label.length > 100) throw badRequest(`Signer "${key}" needs a name of 1 to 100 characters, like "Customer".`);
    const kind = x.kind === 'internal' ? 'internal' : x.kind === 'external' || x.kind === undefined ? 'external' : null;
    if (!kind) throw badRequest(`Signer "${key}": kind is external (signs through a link) or internal (a CRM user).`);
    const order = x.order === undefined ? 1 : Number(x.order);
    if (!Number.isInteger(order) || order < 1 || order > 10) throw badRequest(`Signer "${key}": order is a whole number from 1 to 10.`);
    const fills_form = x.fills_form === true;
    if (fills_form && kind !== 'external') throw badRequest(`Signer "${key}": only an outside signer can fill in the form.`);
    const signing_fields = x.signing_fields === undefined || x.signing_fields === null ? [] : readSigningFields(x.signing_fields);
    return { key, label, kind, order, fills_form, signing_fields };
  });
  const fillers = roles.filter((r) => r.fills_form);
  if (form_id && fillers.length !== 1) throw badRequest('With a form, exactly one outside signer fills it in: set fills_form on one signer.');
  if (!form_id && fillers.length) throw badRequest('No form is picked, so no signer can fill one in: turn fills_form off.');
  if (fillers.length && Math.min(...roles.map((r) => r.order)) !== fillers[0].order) {
    throw badRequest('The signer who fills in the form must be among the first to sign.');
  }

  const strList = (x: unknown, what: string): string[] => {
    if (x === undefined || x === null) return [];
    if (!Array.isArray(x) || !x.every((s) => typeof s === 'string' && KEY_RE.test(s))) throw badRequest(`${what} must be a list of form field names.`);
    return [...new Set(x as string[])];
  };
  const prefill_fields = strList(c.prefill_fields, 'prefill_fields');
  if (prefill_fields.length && !form_id) throw badRequest('Fields filled in before sending need a form.');

  const mapRaw = c.mappings === undefined || c.mappings === null ? [] : c.mappings;
  if (!Array.isArray(mapRaw)) throw badRequest('mappings must be a list.');
  if (mapRaw.length && !form_id) throw badRequest('Answers can only be saved to properties when the flow has a form.');
  const mapped = new Set<string>();
  const mappings: FieldMapping[] = mapRaw.map((m, i) => {
    const x = (m ?? {}) as Record<string, unknown>;
    if (typeof x.field !== 'string' || !KEY_RE.test(x.field)) throw badRequest(`Mapping ${i + 1} needs the form field's name.`);
    if (!SAVE_TO.includes(x.object as SaveTo)) throw badRequest(`Mapping ${i + 1}: object is contacts, companies or deals.`);
    if (typeof x.property !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/.test(x.property)) throw badRequest(`Mapping ${i + 1} needs a property name.`);
    const k = `${x.object}.${x.property}`;
    if (mapped.has(k)) throw badRequest(`Two form fields are saved to ${k}. Pick one.`);
    mapped.add(k);
    return { field: x.field, object: x.object as SaveTo, property: x.property };
  });

  const text = (x: unknown, fallback: string, max: number, what: string): string => {
    if (x === undefined || x === null || x === '') return fallback;
    if (typeof x !== 'string' || x.length > max) throw badRequest(`${what} must be text of at most ${max} characters.`);
    return x;
  };
  return {
    form_id, template_id, review_required, link_expiry_days: days, save_to, roles, prefill_fields, mappings,
    email_subject: text(c.email_subject, DEFAULT_SUBJECT, 300, 'The email subject'),
    email_body: text(c.email_body, DEFAULT_BODY, 10_000, 'The email body'),
    consent_text: text(c.consent_text, DEFAULT_CONSENT, 2000, 'The consent wording').trim(),
    reminders: readReminders(c.reminders)
  };
}

// The form's fields and the properties the mappings name must exist and fit.
export async function checkFlowRefs(cfg: FlowConfig): Promise<void> {
  if (cfg.template_id) {
    const t = await loadTemplate(pool, cfg.template_id).catch(() => null);
    if (!t) throw badRequest('The document template was not found.');
    if (t.object !== 'signing_requests') throw badRequest(`"${t.name}" is a template for ${t.object}. Pick a template made for signing requests.`);
  }
  if (!cfg.form_id) return;
  const def = await loadFormDefinition(cfg.form_id);
  const names = new Set(def.fields.filter((f) => !f.hidden).map((f) => f.name));
  for (const f of cfg.prefill_fields) if (!names.has(f)) throw badRequest(`The form has no field "${f}" to fill in before sending.`);
  for (const m of cfg.mappings) {
    if (!def.fields.some((f) => f.name === m.field)) throw badRequest(`The form has no field "${m.field}" to save.`);
    const obj = await getObject(m.object);
    const p = obj.byName.get(m.property);
    if (!p || p.record_status !== 'active' || p.read_only || (p.is_base && p.api_name !== 'name') || p.type === 'calculation' || p.type === 'file') {
      throw badRequest(`${m.object} has no property "${m.property}" that can be written.`);
    }
  }
}

export async function loadFormDefinition(formId: string): Promise<FormDefinition> {
  const { rows } = await pool.query(
    `select definition from crm.pc_0052 where pc_0052_id = $1 and record_status = 'active'`, [formId]
  );
  if (!rows[0]) throw badRequest('The form was not found. It may have been archived.');
  return readDefinition(rows[0].definition ?? '', false);
}

// ---- signing order ---------------------------------------------------------------

export interface OrderRow { id: string; order: number; status: string }

// Who should be able to sign now: the lowest order still unsigned, all of
// them together. Nobody once anyone declined.
export function readyNow(rows: OrderRow[]): string[] {
  if (rows.some((r) => r.status === 'declined')) return [];
  const open = rows.filter((r) => r.status !== 'signed');
  if (!open.length) return [];
  const first = Math.min(...open.map((r) => r.order));
  return open.filter((r) => r.order === first && r.status === 'waiting').map((r) => r.id);
}
export const allSigned = (rows: OrderRow[]) => rows.length > 0 && rows.every((r) => r.status === 'signed');

// ---- the fixed document ------------------------------------------------------------

export interface RequestRow {
  id: string;
  name: string | null;
  owner: string | null;
  status: string;
  flow_id: string | null;
  flow_config: string | null;
  prefill: string | null;
  answers: string | null;
  review_note: string | null;
  template_id: string | null;
  template_source: string | null;
  template_queries: string | null;
  template_page: string | null;
  sent_at: Date | null;
  submitted_at: Date | null;
  fixed_at: Date | null;
  completed_at: Date | null;
  expires_at: Date | null;
  final_file_id: string | null;
  final_sha256: string | null;
  decline_reason: string | null;
  ended_by: string | null;
  ended_at: Date | null;
  record_status: string;
}

const REQUEST_COLUMNS = `pc_0067_id as id, name, owner[1] as owner, status[1] as status, flow_id, flow_config, prefill, answers,
  review_note, template_id, template_source, template_queries, template_page, sent_at, submitted_at, fixed_at, completed_at,
  expires_at, final_file_id, final_sha256, decline_reason, ended_by, ended_at, record_status`;

export interface RecipientRow {
  id: string;
  request_id: string;
  role: string;
  role_label: string | null;
  kind: 'external' | 'internal';
  order: number;
  fills_form: boolean;
  contact_id: string | null;
  user_id: string | null;
  name: string | null;
  email: string | null;
  status: 'waiting' | 'ready' | 'signed' | 'declined';
  public_key: string | null;
  signing_fields: string | null;
  signed_fields: string | null;
  signature: string | null;
  signed_name: string | null;
  viewed_at: Date | null;
  signed_at: Date | null;
  signer_ip: string | null;
  user_agent: string | null;
  consent_text: string | null;
  document_sha256: string | null;
  decline_reason: string | null;
}

const RECIPIENT_COLUMNS = `pc_0068_id as id, request_id, role, role_label, kind[1] as kind, coalesce(signing_order, 1)::int as "order",
  fills_form[1] = 'true' as fills_form, contact_id, user_id[1] as user_id, name, signer_email as email, status[1] as status,
  public_key, signing_fields, signed_fields, signature, signed_name, viewed_at, signed_at, signer_ip, user_agent, consent_text,
  document_sha256, decline_reason`;

export async function loadRequest(db: pg.PoolClient | typeof pool, id: string, lock = false): Promise<RequestRow> {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw notFound('signing request not found');
  const { rows } = await db.query(
    `select ${REQUEST_COLUMNS} from crm.pc_0067 where pc_0067_id = $1 and record_status in ('active', 'archived') ${lock ? 'for update' : ''}`,
    [id]
  );
  if (!rows[0]) throw notFound('signing request not found');
  return rows[0];
}

export async function loadRecipients(db: pg.PoolClient | typeof pool, requestId: string, lock = false): Promise<RecipientRow[]> {
  const { rows } = await db.query(
    `select ${RECIPIENT_COLUMNS} from crm.pc_0068 where request_id = $1 and record_status = 'active'
     order by signing_order, pc_0068_id ${lock ? 'for update' : ''}`,
    [requestId]
  );
  return rows;
}

const parse = <T>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};
// Settings saved before reminders (migration 0220) have none: off.
const readStored = (raw: string | null): FlowConfig => {
  const c = parse<FlowConfig>(raw, emptyConfig());
  return { ...c, reminders: c.reminders ?? noReminders() };
};
export const requestConfig = (r: Pick<RequestRow, 'flow_config'>): FlowConfig => readStored(r.flow_config);

// The template as it was when the document was fixed, drawn like a published one.
export function snapshotTemplate(r: RequestRow): TemplateRow {
  if (!r.template_source) throw new ApiError(409, 'the document has not been fixed yet', 'conflict');
  const page = parse<{ page_size?: TemplateRow['page_size']; orientation?: TemplateRow['orientation']; page_margin?: string | null; name?: string | null }>(r.template_page, {});
  return {
    id: r.template_id ?? 'snapshot', name: page.name ?? null, description: null, object: 'signing_requests', status: 'published',
    is_default: false, page_size: page.page_size ?? 'letter', orientation: page.orientation ?? 'portrait', page_margin: page.page_margin ?? null,
    draft_source: null, draft_queries: null, source: r.template_source, queries: r.template_queries, published_at: r.fixed_at, updated_at: r.fixed_at ?? new Date()
  };
}

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

// The document as it stands now (signatures so far included). Until someone
// signs, its data is read from the records, as the request's owner sees them.
// The first signature keeps that data (keepData), and from then on the
// document is drawn from it: only the signers still change. data is what this
// page was drawn from, kept whether it is the stored one.
export interface CurrentDocument { html: string; sha: string; template: TemplateRow; data: string; kept: boolean }
export async function currentDocument(r: RequestRow): Promise<CurrentDocument> {
  const template = snapshotTemplate(r);
  const { rows } = await pool.query('select data from auth.signing_document_data where request_id = $1', [r.id]);
  const kept = rows.length > 0;
  let data: string;
  if (kept) data = rows[0].data;
  else {
    const { signers: _s, signer_list: _l, ...rest } = (await templateData(template, r.id, false, null)).data;
    data = JSON.stringify(rest);
  }
  const { html } = await renderData(template.source!, { ...JSON.parse(data), ...(await signingSigners(r.id)) });
  return { html, sha: sha256(html), template, data, kept };
}

// Keeps the data of the document being signed, unless an earlier signer's is
// there already. Call with the request locked. A signer who read the document
// just before someone else's first signature may have seen other data: they
// reload and read it again.
export async function keepData(c: pg.PoolClient, requestId: string, doc: CurrentDocument): Promise<void> {
  if (doc.kept) return;
  const { rowCount } = await c.query(
    'insert into auth.signing_document_data (request_id, data) values ($1, $2) on conflict (request_id) do nothing', [requestId, doc.data]
  );
  if (!rowCount) throw documentChanged();
}

const documentChanged = () =>
  new ApiError(409, 'The document changed since you opened it (someone else may have just signed). Reload the page to see it as it is now.', 'document_changed');

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const iso = (d: Date | null) => (d ? new Date(d).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : '');

// The certificate of completion: one page after the document listing every
// signer and what was kept when they signed.
export function certificateHtml(r: RequestRow, signers: RecipientRow[], documentSha: string): string {
  const rows = signers.map((s) => `
    <tr>
      <td><strong>${esc(s.signed_name ?? s.name)}</strong><br>${esc(s.role_label ?? s.role)}${s.email ? `<br>${esc(s.email)}` : ''}</td>
      <td>${s.signature ? `<img src="${esc(s.signature)}" alt="" style="max-height:48px;max-width:180px">` : ''}</td>
      <td>Viewed: ${esc(iso(s.viewed_at))}<br>Signed: ${esc(iso(s.signed_at))}<br>IP: ${esc(s.signer_ip)}</td>
      <td style="word-break:break-all;font-family:monospace;font-size:9px">${esc(s.document_sha256)}<br><span style="font-family:sans-serif">${esc(s.user_agent)}</span></td>
    </tr>`).join('');
  return `
<section style="page-break-before:always;break-before:page;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:11px;color:#1f2328">
  <h2 style="font-size:16px;margin:0 0 8px">Certificate of completion</h2>
  <p style="margin:0 0 4px">${esc(r.name ?? 'Document')} &middot; request ${esc(r.id)}</p>
  <p style="margin:0 0 4px">Sent: ${esc(iso(r.sent_at))} &middot; Document fixed: ${esc(iso(r.fixed_at))} &middot; Completed: ${esc(iso(new Date()))}</p>
  <p style="margin:0 0 12px;word-break:break-all">Fingerprint of the signed document (SHA-256 of its page before this certificate): <code>${esc(documentSha)}</code></p>
  <table style="width:100%;border-collapse:collapse" cellpadding="6">
    <thead><tr style="text-align:left;border-bottom:1px solid #d0d7de"><th>Signer</th><th>Signature</th><th>When and where</th><th>Document seen (SHA-256) and browser</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p style="margin:12px 0 0;color:#57606a">Each signer agreed to sign electronically: "${esc(signers.find((s) => s.consent_text)?.consent_text ?? '')}"</p>
</section>`;
}

export function withCertificate(html: string, certificate: string): string {
  const at = html.toLowerCase().lastIndexOf('</body>');
  return at === -1 ? html + certificate : html.slice(0, at) + certificate + html.slice(at);
}

// ---- writing ---------------------------------------------------------------------

const newKey = () => randomBytes(32).toString('base64url');
const SYSTEM: Principal = { keyId: null, name: 'Signing', scopes: new Set(['write']), userId: null, actor: 'system:signing', permissions: null };
// a signer on their link (the form submission they make is theirs, as a public form's is)
const SIGNER: Principal = { ...SYSTEM, name: 'Signer', actor: 'public' };

type Notice = Parameters<typeof queueSigningNotice>[1] & { userId: string | null };
const sendNotices = (notices: Notice[]) => Promise.all(notices.map(({ userId, ...n }) => queueSigningNotice(userId, n)));

// Copies the template onto the request and opens signing for the first signers.
async function fixDocument(client: pg.PoolClient, r: RequestRow, cfg: FlowConfig, notices: Notice[]): Promise<void> {
  if (!cfg.template_id) throw badRequest('The flow has no document template. Pick one in Settings > Signing flows.');
  const t = await loadTemplate(client, cfg.template_id).catch(() => null);
  if (!t || t.status !== 'published' || !t.source) throw badRequest('The document template is not published, so the document cannot be made. Publish it and try again.');
  await client.query(
    `update crm.pc_0067 set template_id = $2, template_source = $3, template_queries = $4, template_page = $5,
       fixed_at = now(), status = '{awaiting_signatures}' where pc_0067_id = $1`,
    [r.id, t.id, t.source, t.queries, JSON.stringify({ name: t.name, page_size: t.page_size, orientation: t.orientation, page_margin: t.page_margin })]
  );
  await openNext(client, r, notices);
}

// Makes the next signers ready, and tells CRM users when it is their turn.
async function openNext(client: pg.PoolClient, r: RequestRow, notices: Notice[]): Promise<void> {
  const recips = await loadRecipients(client, r.id, true);
  const ids = readyNow(recips);
  if (!ids.length) return;
  await client.query(`update crm.pc_0068 set status = '{ready}' where pc_0068_id = any ($1)`, [ids]);
  for (const s of recips.filter((x) => ids.includes(x.id) && x.kind === 'internal')) {
    notices.push({ userId: s.user_id, requestId: r.id, subject: `Your signature is needed: ${r.name ?? 'document'}`,
      text: `It is your turn to sign "${r.name ?? 'the document'}" as ${s.role_label ?? s.role}. Open the request in the CRM to read and sign it.`, linkLabel: 'Read and sign' });
  }
}

// A request past its expiry date is marked expired the first time anyone
// looks (and by the hourly sweep).
async function expireIfDue(r: RequestRow): Promise<RequestRow> {
  if (FINAL.includes(r.status) || !r.expires_at || new Date(r.expires_at).getTime() > Date.now()) return r;
  await withTx({ actor: 'system:signing' }, (c) =>
    c.query(`update crm.pc_0067 set status = '{expired}' where pc_0067_id = $1 and status[1] <> all ($2)`, [r.id, FINAL])
  );
  return { ...r, status: 'expired' };
}

export async function sweepExpired(): Promise<number> {
  const { rowCount } = await withTx({ actor: 'system:signing' }, (c) =>
    c.query(`update crm.pc_0067 set status = '{expired}' where record_status = 'active' and expires_at < now() and status[1] <> all ($1)`, [FINAL])
  );
  return rowCount ?? 0;
}

// When everyone has signed: print the PDF with its certificate, save it, and
// finish the request. Safe to call again: a failed print is retried by the
// next call. Calls for one request take turns, so two signers who finish
// together print once. Nothing is held in the database meanwhile (printing
// takes seconds and asks for connections of its own): between two servers, the
// lock on the request decides, and only the one that finishes it saves a file.
const finishing = new Map<string, Promise<unknown>>();
export async function completeIfDone(requestId: string): Promise<{ completed: boolean; warnings: string[] }> {
  const before = finishing.get(requestId) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(() => finishRequest(requestId));
  finishing.set(requestId, mine);
  try {
    return await mine;
  } finally {
    if (finishing.get(requestId) === mine) finishing.delete(requestId);
  }
}

async function finishRequest(requestId: string): Promise<{ completed: boolean; warnings: string[] }> {
  const r = await loadRequest(pool, requestId);
  if (r.status !== 'awaiting_signatures' || r.final_file_id) return { completed: false, warnings: [] };
  const signers = await loadRecipients(pool, r.id);
  if (!allSigned(signers)) return { completed: false, warnings: [] };
  const cfg = requestConfig(r);
  const doc = await currentDocument(r);
  const pdf = await renderPdf(doc.template, withCertificate(doc.html, certificateHtml(r, signers, doc.sha)));
  const fileName = `${(r.name ?? 'signed-document').replace(/[^A-Za-z0-9 _.-]+/g, '').trim().replace(/\s+/g, '-') || 'signed-document'}-signed.pdf`;
  const linked = await associatedRecords(pool, r.id);
  const finished = await withTx({ actor: 'system:signing' }, async (c) => {
    const now = await loadRequest(c, r.id, true);
    // finished, voided or declined while this was printing
    if (now.status !== 'awaiting_signatures' || now.final_file_id) return false;
    const fileId = await saveFileBytesIn(c, fileName, 'application/pdf', pdf);
    await c.query(
      `update crm.pc_0067 set status = '{completed}', completed_at = now(), final_file_id = $2, final_sha256 = $3 where pc_0067_id = $1`,
      [r.id, fileId, sha256(pdf)]
    );
    await c.query('select meta.associate($1, $2, $3, $4)', ['pc_0067', r.id, 'pc_0050', fileId]);
    for (const to of cfg.save_to) {
      for (const id of linked[to]) await c.query('select meta.associate($1, $2, $3, $4)', ['pc_0050', fileId, SAVE_TO_CODE[to], id]);
    }
    return true;
  });
  if (!finished) return { completed: false, warnings: [] };
  const warnings = await writeMappings(r, cfg, signers, linked);
  await queueSigningNotice(r.owner, {
    requestId: r.id, subject: `Signed by everyone: ${r.name ?? 'document'}`,
    text: `Everyone has signed "${r.name ?? 'the document'}". The signed PDF, with its certificate of completion, is saved on the request${cfg.save_to.length ? ` and on the ${cfg.save_to.join(', ')} it belongs to` : ''}.` +
      (warnings.length ? `\n\nSome answers could not be saved to properties:\n${warnings.join('\n')}` : ''),
    linkLabel: 'Open the request'
  });
  return { completed: true, warnings };
}

export async function associatedRecords(db: pg.PoolClient | typeof pool, requestId: string): Promise<Record<SaveTo, string[]>> {
  const { rows } = await db.query(
    `select a.other_object_type_id as code, a.other_record_id as id from crm.associations_both a
     where a.object_type_id = 'pc_0067' and a.record_id = $1 and a.other_object_type_id in ('pc_0010', 'pc_0011', 'pc_0012')
     order by a.other_record_id`,
    [requestId]
  );
  const out: Record<SaveTo, string[]> = { contacts: [], companies: [], deals: [] };
  for (const row of rows) {
    const k = (Object.keys(SAVE_TO_CODE) as SaveTo[]).find((x) => SAVE_TO_CODE[x] === row.code)!;
    out[k].push(row.id);
  }
  return out;
}

// Answers saved to properties: the form-filler's contact (else the first
// contact), the first company, the first deal. One transaction each, so one
// bad value does not stop the others; problems are reported, never thrown.
async function writeMappings(r: RequestRow, cfg: FlowConfig, signers: RecipientRow[], linked: Record<SaveTo, string[]>): Promise<string[]> {
  const answers = parse<Record<string, unknown>>(r.answers, {});
  const warnings: string[] = [];
  const target: Record<SaveTo, string | undefined> = {
    contacts: signers.find((s) => s.fills_form)?.contact_id ?? linked.contacts[0],
    companies: linked.companies[0],
    deals: linked.deals[0]
  };
  for (const m of cfg.mappings) {
    const value = answers[m.field];
    const id = target[m.object];
    if (value === undefined || !id) continue;
    try {
      const obj = await getObject(m.object);
      await withTxAndLookups({ actor: 'system:signing', source: 'signing' }, (c) => updateRecord(c, obj, SYSTEM, id, { [m.property]: value }));
    } catch (err) {
      warnings.push(`${m.field} to ${m.object}.${m.property}: ${(err as Error).message}`);
    }
  }
  return warnings;
}

// ---- the public page ------------------------------------------------------------------

export interface PublicSigning {
  step: 'form' | 'review' | 'waiting' | 'sign' | 'signed' | 'completed' | 'declined' | 'voided' | 'expired';
  name: string | null;
  signer: { name: string | null; email: string | null; role: string | null };
  waiting_for: string[];
  review_note: string | null;
  form: ReturnType<typeof publicDefinition> | null;
  initial_values: Record<string, unknown>;
  locked_fields: string[];
  document_html: string | null;
  document_sha256: string | null;
  signing_fields: SigningField[];
  consent_text: string | null;
  has_pdf: boolean;
}

export async function findByKey(key: string): Promise<{ r: RequestRow; me: RecipientRow }> {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{22,64}$/.test(key)) throw notFound('not found');
  const { rows } = await pool.query(
    `select pc_0068_id as id, request_id from crm.pc_0068 where public_key = $1 and record_status = 'active' and kind[1] = 'external'`, [key]
  );
  if (!rows[0]) throw notFound('This link is not valid. It may have been replaced by a newer one.');
  const r = await expireIfDue(await loadRequest(pool, rows[0].request_id).catch(() => { throw notFound('not found'); }));
  if (r.record_status !== 'active') throw notFound('This request was withdrawn.');
  const me = (await loadRecipients(pool, r.id)).find((x) => x.id === rows[0].id)!;
  return { r, me };
}

// A stored property value as a form answer: dates as text, the main email or
// phone, a single-choice dropdown as its one value
function formValue(prop: { type: string; options: Record<string, unknown> }, raw: unknown): unknown {
  if (raw instanceof Date) return prop.type === 'date' ? raw.toISOString().slice(0, 10) : raw.toISOString();
  if (prop.type === 'email' || prop.type === 'phone') return primaryValue(raw);
  if (prop.type === 'dropdown' && Array.isArray(raw)) return prop.options.single_value === true ? raw[0] : raw;
  if (typeof raw === 'string' && prop.type === 'number') return Number(raw);
  return raw;
}

// What the CRM already knows for the form, so the filler only checks it: each
// field the flow maps to a property (else a field tied to a contact property)
// is read from the record the answer would be saved to (the filler's contact,
// the first company, the first deal), and an email field with neither gets
// the address the link was sent to. Empty values are left out.
async function knownValues(r: RequestRow, me: RecipientRow, cfg: FlowConfig, def: FormDefinition): Promise<Record<string, unknown>> {
  const linked = await associatedRecords(pool, r.id);
  const target: Record<SaveTo, string | undefined> = {
    contacts: me.contact_id ?? linked.contacts[0], companies: linked.companies[0], deals: linked.deals[0]
  };
  const wanted = new Map<SaveTo, { field: string; property: string }[]>();
  const out: Record<string, unknown> = {};
  for (const f of def.fields) {
    if (f.hidden) continue;
    const m = cfg.mappings.find((x) => x.field === f.name);
    const src = m ? { object: m.object, property: m.property } : f.property?.object === 'contacts' ? { object: 'contacts' as SaveTo, property: f.property.name } : null;
    if (src && target[src.object]) wanted.set(src.object, [...(wanted.get(src.object) ?? []), { field: f.name, property: src.property }]);
    else if (!src && f.format === 'email' && me.email) out[f.name] = me.email;
  }
  for (const [object, list] of wanted) {
    try {
      const obj = await getObject(object);
      const props = list.filter((x) => obj.byName.has(x.property));
      if (!props.length) continue;
      const cols = props.map((x, i) => `${quoteIdent(x.property)} as c${i}`).join(', ');
      const { rows } = await pool.query(`select ${cols} from crm.${obj.object_type_id} where ${obj.id_column} = $1 and record_status = 'active'`, [target[object]]);
      if (!rows[0]) continue;
      props.forEach((x, i) => {
        const value = formValue(obj.byName.get(x.property)!, rows[0][`c${i}`]);
        if (value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && !value.length)) out[x.field] = value;
      });
    } catch (err) {
      console.error(`signing request ${r.id}: known ${object} values could not be read: ${(err as Error).message}`);
    }
  }
  return out;
}

const prefillOf = (r: RequestRow) => parse<{ values: Record<string, unknown>; locked: string[] }>(r.prefill, { values: {}, locked: [] });

export async function publicView(key: string): Promise<PublicSigning> {
  const { r, me } = await findByKey(key);
  if (!me.viewed_at) {
    await withTx({ actor: 'public', source: 'public_page' }, (c) =>
      c.query('update crm.pc_0068 set viewed_at = now() where pc_0068_id = $1 and viewed_at is null', [me.id])
    );
    me.viewed_at = new Date();
  }
  const cfg = requestConfig(r);
  const all = await loadRecipients(pool, r.id);
  const base: PublicSigning = {
    step: 'waiting', name: r.name, signer: { name: me.name, email: me.email, role: me.role_label }, waiting_for: [], review_note: null,
    form: null, initial_values: {}, locked_fields: [], document_html: null, document_sha256: null, signing_fields: [], consent_text: null,
    has_pdf: r.status === 'completed' && !!r.final_file_id
  };
  if (FINAL.includes(r.status)) return { ...base, step: r.status as PublicSigning['step'] };
  if (r.status === 'awaiting_form' || r.status === 'changes_requested') {
    if (!me.fills_form || !cfg.form_id) return { ...base, waiting_for: all.filter((s) => s.fills_form).map((s) => s.name ?? s.role_label ?? s.role) };
    const def = await loadFormDefinition(cfg.form_id);
    const pre = prefillOf(r);
    return {
      ...base, step: 'form', review_note: r.status === 'changes_requested' ? r.review_note : null, form: publicDefinition(def),
      initial_values: { ...(await knownValues(r, me, cfg, def)), ...pre.values, ...parse<Record<string, unknown>>(r.answers, {}) }, locked_fields: pre.locked
    };
  }
  if (r.status === 'awaiting_review') return { ...base, step: me.fills_form ? 'review' : 'waiting' };
  // awaiting_signatures
  if (me.status === 'signed') return { ...base, step: 'signed', waiting_for: all.filter((s) => s.status !== 'signed').map((s) => s.name ?? s.role_label ?? s.role) };
  if (me.status !== 'ready') return { ...base, waiting_for: all.filter((s) => s.status === 'ready').map((s) => s.name ?? s.role_label ?? s.role) };
  const doc = await currentDocument(r).catch((err: Error) => {
    console.error(`signing request ${r.id}: the document could not be drawn: ${err.message}`);
    return null;
  });
  return {
    ...base, step: 'sign', document_html: doc?.html ?? null, document_sha256: doc?.sha ?? null,
    signing_fields: parse<SigningField[]>(me.signing_fields, []), consent_text: cfg.consent_text
  };
}

const text = (v: unknown, what: string, max: number, required: boolean): string | null => {
  if (v === undefined || v === null || v === '') {
    if (required) throw badRequest(`${what} is required`);
    return null;
  }
  if (typeof v !== 'string') throw badRequest(`${what} must be text`);
  const s = v.trim();
  if (required && !s) throw badRequest(`${what} is required`);
  if (s.length > max) throw badRequest(`${what} must be at most ${max} characters`);
  return s || null;
};

// The form-filler sends their answers. Locked prefilled fields keep the
// values staff gave, whatever the page sent.
export async function submitAnswers(key: string, values: unknown, ev?: Evidence & { origin?: string | null }): Promise<void> {
  const { r, me } = await findByKey(key);
  const cfg = requestConfig(r);
  if (!me.fills_form || !cfg.form_id) throw forbidden('this signer does not fill in the form');
  if (r.status !== 'awaiting_form' && r.status !== 'changes_requested') throw new ApiError(409, 'the form was already sent', 'conflict');
  const formId = cfg.form_id;
  const def = await loadFormDefinition(formId);
  const pre = prefillOf(r);
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw badRequest('values must be an object');
  const merged: Record<string, unknown> = { ...(values as Record<string, unknown>) };
  for (const f of pre.locked) if (pre.values[f] !== undefined) merged[f] = pre.values[f];
  const answers = cleanAnswers(def, merged);
  const notices: Notice[] = [];
  await withTx({ actor: 'public', source: 'public_page' }, async (c) => {
    const now = await loadRequest(c, r.id, true);
    if (now.status !== 'awaiting_form' && now.status !== 'changes_requested') throw new ApiError(409, 'the form was already sent', 'conflict');
    await c.query('update crm.pc_0067 set answers = $2, submitted_at = now(), review_note = null where pc_0067_id = $1', [r.id, JSON.stringify(answers)]);
    await recordSubmission(c, formId, def, answers, me.contact_id, ev);
    if (cfg.review_required) {
      await c.query(`update crm.pc_0067 set status = '{awaiting_review}' where pc_0067_id = $1`, [r.id]);
      notices.push({ userId: r.owner, requestId: r.id, subject: `Answers to review: ${r.name ?? 'signing request'}`,
        text: `${me.name ?? 'The customer'} filled in the form for "${r.name ?? 'the signing request'}". Review the answers, then approve them to send the document for signature, or ask for changes.`,
        linkLabel: 'Review the answers' });
    } else {
      await fixDocument(c, now, cfg, notices);
    }
  });
  await sendNotices(notices);
}

// Each time the form is sent from a signing link it is also kept as a form
// submission, so it shows on the form's Form submissions tab and on the
// signer's contact like any other. Only the submission is made: contact
// properties are written by the flow's mappings once everyone has signed, so
// fields tied to a property are not applied here.
async function recordSubmission(
  c: pg.PoolClient, formId: string, def: FormDefinition, answers: Record<string, unknown>,
  contactId: string | null, ev?: Evidence & { origin?: string | null }
): Promise<void> {
  // agreeing to texts counts at once, unlike the mapped properties
  if (contactId && agreedToTexts(def.fields, answers)) await recordSmsConsent(c, contactId);
  const submissions = await getObject('form_submissions').catch(() => null);
  if (!submissions) return;
  const { rows } = await c.query('select name from crm.pc_0052 where pc_0052_id = $1', [formId]);
  const formName = (rows[0]?.name as string | null | undefined) ?? 'Form';
  const email = def.fields.find((f) => f.format === 'email' && typeof answers[f.name] === 'string');
  const props: Record<string, unknown> = {
    name: `${formName}: ${email ? answers[email.name] : new Date().toISOString().slice(0, 10)}`.slice(0, 200),
    form_id: formId,
    submitted_at: new Date().toISOString(),
    submission_values: JSON.stringify(answers),
    summary: JSON.stringify(summarize(def, answers)),
    ...(ev?.origin ? { origin: ev.origin } : {}),
    ...(ev?.ip ? { ip_address: ev.ip } : {}),
    ...(ev?.userAgent ? { user_agent: ev.userAgent.slice(0, 500) } : {})
  };
  const known = Object.fromEntries(Object.entries(props).filter(([k]) => submissions.byName.has(k)));
  await createRecord(c, submissions, SIGNER, known, [
    { object: 'forms', id: formId },
    ...(contactId ? [{ object: 'contacts', id: contactId }] : [])
  ]);
}

export interface SignInput { name?: unknown; signature_png?: unknown; fields?: unknown; consent?: unknown; document_sha256?: unknown }
interface Evidence { ip: string; userAgent: string | null }

// One signer signs: the document must be the one they were shown.
async function sign(r: RequestRow, me: RecipientRow, b: SignInput, ev: Evidence, actor: { actor: string; source?: string } | { principal: Principal }): Promise<void> {
  const name = text(b.name, 'Your name', 200, true)!;
  const signature = readSignature(b.signature_png);
  if (b.consent !== true) throw badRequest('Agree to sign electronically before signing.');
  if (r.status !== 'awaiting_signatures') throw new ApiError(409, 'this document is not open for signing', 'conflict');
  if (me.status !== 'ready') throw new ApiError(409, me.status === 'signed' ? 'you have already signed' : 'it is not your turn to sign yet', 'conflict');
  const fields = readSignedFields(parse<SigningField[]>(me.signing_fields, []), b.fields);
  const doc = await currentDocument(r);
  if (typeof b.document_sha256 !== 'string' || b.document_sha256 !== doc.sha) {
    throw documentChanged();
  }
  const cfg = requestConfig(r);
  const notices: Notice[] = [];
  await withTx('principal' in actor ? { principal: actor.principal } : actor, async (c) => {
    const now = await loadRequest(c, r.id, true);
    const mine = (await loadRecipients(c, r.id, true)).find((x) => x.id === me.id);
    if (now.status !== 'awaiting_signatures' || mine?.status !== 'ready') throw new ApiError(409, 'this was already signed or changed; reload the page', 'conflict');
    await keepData(c, r.id, doc);
    await c.query(
      `update crm.pc_0068 set status = '{signed}', signature = $2, signed_name = $3, signed_fields = $4, signed_at = now(),
         signer_ip = $5, user_agent = $6, consent_text = $7, document_sha256 = $8 where pc_0068_id = $1`,
      [me.id, signature, name, Object.keys(fields).length ? JSON.stringify(fields) : null, ev.ip, ev.userAgent?.slice(0, 500) ?? null, cfg.consent_text, doc.sha]
    );
    await openNext(c, now, notices);
  });
  await sendNotices(notices);
  // finishing can take a few seconds (the PDF); a failure leaves it to retry
  await completeIfDone(r.id).catch((err: Error) => console.error(`signing request ${r.id} could not be finished yet: ${err.message}`));
}

export async function publicSign(key: string, b: SignInput, ev: Evidence): Promise<void> {
  const { r, me } = await findByKey(key);
  await sign(r, me, b, ev, { actor: 'public', source: 'public_page' });
}

export async function publicDecline(key: string, reason: unknown): Promise<void> {
  const { r, me } = await findByKey(key);
  const why = text(reason, 'The reason', 2000, false);
  if (FINAL.includes(r.status)) throw new ApiError(409, `this request is already ${r.status}`, 'conflict');
  if (me.status === 'signed') throw new ApiError(409, 'you have already signed', 'conflict');
  await withTx({ actor: 'public', source: 'public_page' }, async (c) => {
    const now = await loadRequest(c, r.id, true);
    if (FINAL.includes(now.status)) throw new ApiError(409, `this request is already ${now.status}`, 'conflict');
    await c.query(`update crm.pc_0068 set status = '{declined}', decline_reason = $2 where pc_0068_id = $1`, [me.id, why]);
    await c.query(
      `update crm.pc_0067 set status = '{declined}', decline_reason = $2, ended_by = $3, ended_at = now() where pc_0067_id = $1`,
      [r.id, why, `${me.name ?? me.role_label ?? 'Signer'} (${me.role_label ?? me.role})`]
    );
  });
  await queueSigningNotice(r.owner, {
    requestId: r.id, subject: `Declined: ${r.name ?? 'signing request'}`,
    text: `${me.name ?? 'A signer'} declined "${r.name ?? 'the signing request'}".${why ? `\n\nTheir reason: ${why}` : ''}`
  });
}

// The signed PDF, for signers once everything is signed.
export async function publicPdf(key: string): Promise<{ fileId: string; name: string | null }> {
  const { r } = await findByKey(key);
  if (r.status !== 'completed' || !r.final_file_id) throw notFound('the signed document is not ready');
  return { fileId: r.final_file_id, name: r.name };
}

// ---- staff ------------------------------------------------------------------------------

async function requestsObj(): Promise<ObjectDef> {
  return getObject('signing_requests');
}

// A request the caller may read (row-level access as for any record).
export async function readableRequest(p: Principal, id: string): Promise<RequestRow> {
  requireScope(p, 'read');
  const obj = await requestsObj();
  requireObjectPermission(p, obj, 'read');
  const params: unknown[] = [id];
  const allowed = recordFilter(p, obj, params, 't');
  const { rows } = await pool.query(`select 1 from crm.pc_0067 t where t.pc_0067_id = $1 and ${allowed}`, params);
  if (!rows[0]) throw notFound('This signing request was not found, or you do not have access to it.');
  return loadRequest(pool, id);
}

export async function editableRequest(p: Principal, id: string): Promise<RequestRow> {
  requireScope(p, 'write');
  const r = await readableRequest(p, id);
  if (!(await canEditRecord(pool, await requestsObj(), p, id))) throw forbidden('you cannot change this signing request');
  return r;
}

export const publicLink = (key: string | null) => (key ? `${(process.env.UI_URL ?? '').replace(/\/$/, '')}/p/sign/#${key}` : null);

export async function requestDetail(p: Principal, id: string) {
  const r = await expireIfDue(await readableRequest(p, id));
  const canEdit = await canEditRecord(pool, await requestsObj(), p, id);
  const cfg = requestConfig(r);
  const recips = await loadRecipients(pool, r.id);
  let answers: ReturnType<typeof summarize> = [];
  if (cfg.form_id && r.answers) {
    try {
      answers = summarize(await loadFormDefinition(cfg.form_id), parse<Record<string, unknown>>(r.answers, {}));
    } catch {
      answers = Object.entries(parse<Record<string, unknown>>(r.answers, {})).map(([name, v]) => ({ name, label: name, value: String(v) }));
    }
  }
  const linked = await associatedRecords(pool, r.id);
  return {
    id: r.id, name: r.name, owner: r.owner, status: r.status, flow_id: r.flow_id, review_required: cfg.review_required,
    has_form: !!cfg.form_id, review_note: r.review_note, answers, sent_at: r.sent_at, submitted_at: r.submitted_at, fixed_at: r.fixed_at,
    completed_at: r.completed_at, expires_at: r.expires_at, final_file_id: r.final_file_id, final_sha256: r.final_sha256,
    decline_reason: r.decline_reason, ended_by: r.ended_by, ended_at: r.ended_at, can_edit: canEdit, associated: linked,
    email_subject: cfg.email_subject, email_body: cfg.email_body, consent_text: cfg.consent_text,
    signers: recips.map((s) => ({
      id: s.id, role: s.role, role_label: s.role_label, kind: s.kind, order: s.order, fills_form: s.fills_form, contact_id: s.contact_id,
      user_id: s.user_id, name: s.name, email: s.email, status: s.status, signed_name: s.signed_name, viewed_at: s.viewed_at,
      signed_at: s.signed_at, signer_ip: s.signer_ip, user_agent: s.user_agent, document_sha256: s.document_sha256, decline_reason: s.decline_reason,
      signature: s.status === 'signed' ? s.signature : null,
      signing_fields: parse<SigningField[]>(s.signing_fields, []),
      // links only for people who may change the request
      link: canEdit && s.kind === 'external' ? publicLink(s.public_key) : null,
      key: canEdit && s.kind === 'external' ? s.public_key : null,
      my_turn: s.kind === 'internal' && s.status === 'ready' && s.user_id !== null && s.user_id === p.userId && r.status === 'awaiting_signatures'
    }))
  };
}

// The document as it stands, for staff (the CRM shows it in a sandboxed frame).
export async function staffDocument(p: Principal, id: string): Promise<{ html: string; sha: string }> {
  const r = await readableRequest(p, id);
  const { html, sha } = await currentDocument(r);
  return { html, sha };
}

export async function approve(p: Principal, id: string): Promise<void> {
  requireNotSandboxAutomation(p, 'automation_emails');
  const r = await editableRequest(p, id);
  if (r.status !== 'awaiting_review') throw new ApiError(409, 'this request is not waiting for review', 'conflict');
  const cfg = requestConfig(r);
  const notices: Notice[] = [];
  await withTx({ principal: p }, async (c) => {
    const now = await loadRequest(c, id, true);
    if (now.status !== 'awaiting_review') throw new ApiError(409, 'this request is not waiting for review', 'conflict');
    await c.query(`update crm.pc_0067 set approved_at = now(), approved_by = $2 where pc_0067_id = $1`, [id, p.userId ? [p.userId] : null]);
    await fixDocument(c, now, cfg, notices);
  });
  await sendNotices(notices);
}

export async function requestChanges(p: Principal, id: string, note: unknown): Promise<void> {
  const r = await editableRequest(p, id);
  const why = text(note, 'What to change', 2000, true);
  if (r.status !== 'awaiting_review') throw new ApiError(409, 'this request is not waiting for review', 'conflict');
  await withTx({ principal: p }, async (c) => {
    const now = await loadRequest(c, id, true);
    if (now.status !== 'awaiting_review') throw new ApiError(409, 'this request is not waiting for review', 'conflict');
    await c.query(`update crm.pc_0067 set status = '{changes_requested}', review_note = $2, changes_requested_at = now() where pc_0067_id = $1`, [id, why]);
  });
}

// Staff end a request: declined (after review) or voided (withdrawn).
export async function endRequest(p: Principal, id: string, how: 'declined' | 'voided', reason: unknown): Promise<void> {
  const r = await editableRequest(p, id);
  const why = text(reason, 'The reason', 2000, false);
  if (FINAL.includes(r.status)) throw new ApiError(409, `this request is already ${r.status}`, 'conflict');
  if (how === 'declined' && r.status !== 'awaiting_review') throw new ApiError(409, 'only answers waiting for review can be declined; void the request instead', 'conflict');
  await withTx({ principal: p }, async (c) => {
    const now = await loadRequest(c, id, true);
    if (FINAL.includes(now.status)) throw new ApiError(409, `this request is already ${now.status}`, 'conflict');
    await c.query(
      `update crm.pc_0067 set status = $2, decline_reason = $3, ended_by = $4, ended_at = now() where pc_0067_id = $1`,
      [id, [how], why, p.actor]
    );
  });
}

// A CRM user signs their part inside the CRM.
export async function internalSign(p: Principal, id: string, b: SignInput, ev: Evidence): Promise<void> {
  requireScope(p, 'write');
  const r = await readableRequest(p, id);
  const me = (await loadRecipients(pool, id)).find((s) => s.kind === 'internal' && s.status === 'ready' && s.user_id !== null && s.user_id === p.userId);
  if (!me) throw forbidden('there is nothing for you to sign on this request right now');
  await sign(r, me, b, ev, { principal: p });
}

export async function newLink(p: Principal, id: string, signerId: string): Promise<string> {
  const r = await editableRequest(p, id);
  if (FINAL.includes(r.status)) throw new ApiError(409, `this request is already ${r.status}`, 'conflict');
  const key = newKey();
  await withTx({ principal: p }, async (c) => {
    const { rowCount } = await c.query(
      `update crm.pc_0068 set public_key = $3 where pc_0068_id = $2 and request_id = $1 and kind[1] = 'external' and record_status = 'active'`,
      [id, signerId, key]
    );
    if (!rowCount) throw notFound('signer not found');
  });
  return publicLink(key)!;
}

export async function retryComplete(p: Principal, id: string) {
  await editableRequest(p, id);
  return completeIfDone(id);
}

// ---- flows -------------------------------------------------------------------------------

export interface FlowRow { id: string; name: string | null; description: string | null; state: string | null; config: FlowConfig; updated_at: Date }

const flowOut = (row: Record<string, unknown>): FlowRow => ({
  id: row.id as string, name: row.name as string | null, description: row.description as string | null, state: row.state as string | null,
  config: readStored(row.config as string | null), updated_at: row.updated_at as Date
});

export async function listFlows(p: Principal, onlyOn = false): Promise<FlowRow[]> {
  requireScope(p, 'read');
  requireObjectPermission(p, await getObject('signing_flows'), 'read');
  const { rows } = await pool.query(
    `select pc_0066_id as id, name, description, state[1] as state, config, updated_at from crm.pc_0066
     where record_status = 'active' and ($1::boolean is false or state[1] = 'on') order by lower(name), pc_0066_id`,
    [onlyOn]
  );
  return rows.map(flowOut);
}

export async function loadFlow(p: Principal, id: string): Promise<FlowRow> {
  requireScope(p, 'read');
  requireObjectPermission(p, await getObject('signing_flows'), 'read');
  if (!ID_RE.test(id)) throw notFound('signing flow not found');
  const { rows } = await pool.query(
    `select pc_0066_id as id, name, description, state[1] as state, config, updated_at from crm.pc_0066 where pc_0066_id = $1 and record_status = 'active'`, [id]
  );
  if (!rows[0]) throw notFound('signing flow not found');
  return flowOut(rows[0]);
}

// What a signing flow's own page shows (web SigningFlowCard): the flow, its
// form and template by name, the properties its mappings write by label, how
// many requests it has sent in each status and the latest ones. Requests are
// counted and listed only as far as the caller may read them.
export async function flowOverview(p: Principal, id: string) {
  const flow = await loadFlow(p, id);
  const cfg = flow.config;
  let form: { id: string; name: string | null; slug: string | null; fields: { name: string; label: string; type: string; required: boolean }[] } | null = null;
  if (cfg.form_id) {
    const { rows } = await pool.query(`select pc_0052_id as id, name, slug, definition from crm.pc_0052 where pc_0052_id = $1 and record_status = 'active'`, [cfg.form_id]);
    if (rows[0]) {
      const def = await readDefinition(rows[0].definition ?? '', false).catch(() => null);
      form = {
        id: rows[0].id, name: rows[0].name, slug: rows[0].slug ?? null,
        fields: (def?.fields ?? []).filter((f) => !f.hidden).map((f) => ({ name: f.name, label: f.label, type: f.type, required: f.required === true }))
      };
    }
  }
  let template: { id: string; name: string | null; status: string | null } | null = null;
  if (cfg.template_id) {
    const { rows } = await pool.query(`select pc_0057_id as id, name, status[1] as status from crm.pc_0057 where pc_0057_id = $1 and record_status = 'active'`, [cfg.template_id]);
    if (rows[0]) template = { id: rows[0].id, name: rows[0].name, status: rows[0].status };
  }
  const mappings = await Promise.all(cfg.mappings.map(async (m) => {
    const obj = await getObject(m.object).catch(() => null);
    return { ...m, field_label: form?.fields.find((f) => f.name === m.field)?.label ?? m.field, property_label: obj?.byName.get(m.property)?.label ?? m.property };
  }));

  const obj = await requestsObj();
  let counts: Record<string, number> = {};
  let recent: unknown[] = [];
  let total = 0;
  try {
    requireObjectPermission(p, obj, 'read');
    const params: unknown[] = [id];
    const allowed = recordFilter(p, obj, params, 't');
    const [c, r] = await Promise.all([
      pool.query(`select t.status[1] as status, count(*)::int as n from crm.pc_0067 t where t.flow_id = $1 and t.record_status = 'active' and ${allowed} group by 1`, params),
      pool.query(
        `select t.pc_0067_id as id, t.name, t.status[1] as status, t.sent_at, t.completed_at, t.created_at,
                (select count(*) from crm.pc_0068 s where s.request_id = t.pc_0067_id and s.record_status = 'active')::int as signers,
                (select count(*) from crm.pc_0068 s where s.request_id = t.pc_0067_id and s.record_status = 'active' and s.status[1] = 'signed')::int as signed
         from crm.pc_0067 t where t.flow_id = $1 and t.record_status = 'active' and ${allowed}
         order by t.created_at desc, t.pc_0067_id desc limit 10`,
        params
      )
    ]);
    counts = Object.fromEntries(c.rows.map((x) => [x.status as string, x.n as number]));
    total = c.rows.reduce((n, x) => n + (x.n as number), 0);
    recent = r.rows;
  } catch {
    // no access to signing requests: the flow alone
  }
  return { flow, form, template, mappings, counts, total, recent, can_edit: isAdmin(p) };
}

export interface FlowInput { name?: unknown; description?: unknown; state?: unknown; config?: unknown }

function requireFlowAdmin(p: Principal): void {
  requireScope(p, 'write');
  if (!isAdmin(p)) throw forbidden('only admins can change signing flows');
}

export async function saveFlow(p: Principal, id: string | null, input: FlowInput): Promise<FlowRow> {
  requireFlowAdmin(p);
  const before = id ? await loadFlow(p, id) : null;
  const name = input.name === undefined && before ? before.name : text(input.name, 'The name', 200, true);
  const description = input.description === undefined ? before?.description ?? null : text(input.description, 'The description', 2000, false);
  const state = input.state === undefined ? before?.state ?? 'on' : input.state;
  if (state !== 'on' && state !== 'off') throw badRequest('state is on or off');
  const cfg = input.config === undefined && before ? before.config : readFlowConfig(input.config ?? {});
  await checkFlowRefs(cfg);
  if (state === 'on' && !cfg.template_id) throw badRequest('Pick a document template before turning the flow on.');
  const obj = await getObject('signing_flows');
  const newId = await withTx({ principal: p }, async (c) => {
    const flowId = id ?? (await createRecord(c, obj, p, { name, description, state }));
    if (id) await updateRecord(c, obj, p, id, { name, description, state });
    await c.query('update crm.pc_0066 set config = $2 where pc_0066_id = $1', [flowId, JSON.stringify(cfg)]);
    return flowId;
  });
  return loadFlow(p, newId);
}

// ---- sending -------------------------------------------------------------------------------

export interface SendInput {
  flow_id?: unknown;
  name?: unknown;
  contacts?: unknown;
  companies?: unknown;
  deals?: unknown;
  signers?: unknown;   // { [role key]: { contact_id } | { user_id } }
  prefill?: unknown;   // { values: {...}, locked: [...] }
}

const idList = (v: unknown, what: string): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && ID_RE.test(x))) throw badRequest(`${what} must be a list of record IDs`);
  if (v.length > 20) throw badRequest(`at most 20 ${what}`);
  return [...new Set(v as string[])];
};

// What the send dialog starts with, from the record it was opened on: the
// deal, company and contacts around it, and staff prefill values read from
// the properties the flow maps those fields to. Only what the caller may read:
// records of an object their role cannot read and hidden properties are left
// out (email_hidden: the contact has an address the caller may not see, so
// they can still be picked to sign).
export async function prepareSend(p: Principal, flowId: string, object: string, recordId: string) {
  const flow = await loadFlow(p, flowId);
  if (!SAVE_TO.includes(object as SaveTo)) throw badRequest('send for signature from a contact, company or deal');
  const anchorObj = await getObject(object);
  await assertAssociationTargetReadable(pool, anchorObj, p, [recordId]);
  const ids: Record<SaveTo, string[]> = { contacts: [], companies: [], deals: [] };
  ids[object as SaveTo].push(recordId);
  const { rows } = await pool.query(
    `select other_object_type_id as code, other_record_id as id from crm.associations_both
     where object_type_id = $1 and record_id = $2 and other_object_type_id in ('pc_0010', 'pc_0011', 'pc_0012') order by other_record_id limit 200`,
    [anchorObj.object_type_id, recordId]
  );
  for (const row of rows) {
    const k = (Object.keys(SAVE_TO_CODE) as SaveTo[]).find((x) => SAVE_TO_CODE[x] === row.code)!;
    if (!ids[k].includes(row.id)) ids[k].push(row.id);
  }
  const out: Record<SaveTo, { id: string; name: string | null; email?: string | null; email_hidden?: boolean }[]> = { contacts: [], companies: [], deals: [] };
  for (const k of SAVE_TO) {
    if (!ids[k].length) continue;
    const obj = await getObject(k);
    if (p.permissions && !p.permissions.objects.get(obj.object_type_id)?.read) continue;
    const hidden = (name: string) => { const prop = obj.byName.get(name); return !prop || propertyAccess(p, prop) === 'hidden'; };
    const params: unknown[] = [ids[k]];
    const allowed = recordFilter(p, obj, params, 't');
    const { rows: found } = await pool.query(
      `select t.${obj.id_column} as id, ${hidden('name') ? 'null as name' : 't.name'}${k !== 'contacts' ? '' : hidden('email')
        ? ", null as email, t.email -> 0 ->> 'value' is not null as email_hidden" : ", t.email -> 0 ->> 'value' as email"} from crm.${obj.object_type_id} t
       where t.${obj.id_column} = any ($1) and t.record_status = 'active' and ${allowed}`,
      params
    );
    out[k] = ids[k].map((id) => found.find((f) => f.id === id)).filter(Boolean);
  }
  const prefill: Record<string, unknown> = {};
  for (const field of flow.config.prefill_fields) {
    const m = flow.config.mappings.find((x) => x.field === field);
    const target = m ? out[m.object][0]?.id : undefined;
    if (!m || !target) continue;
    const obj = await getObject(m.object);
    const prop = obj.byName.get(m.property);
    if (!prop || propertyAccess(p, prop) === 'hidden') continue;
    const { rows: v } = await pool.query(`select ${quoteIdent(m.property)} as v from crm.${obj.object_type_id} where ${obj.id_column} = $1`, [target]);
    const value = formValue(prop, v[0]?.v);
    if (value !== null && value !== undefined) prefill[field] = value;
  }
  let fields: { name: string; label: string; type: string; options?: { value: string; label: string }[] }[] = [];
  if (flow.config.form_id) {
    const def = await loadFormDefinition(flow.config.form_id);
    fields = def.fields.filter((f) => flow.config.prefill_fields.includes(f.name)).map((f) => ({ name: f.name, label: f.label, type: f.type, options: f.options }));
  }
  return { flow, records: out, prefill, prefill_fields: fields };
}

export async function sendRequest(p: Principal, b: SendInput): Promise<{ id: string; signers: { role: string; name: string | null; email: string | null; link: string | null }[] }> {
  requireNotSandboxAutomation(p, 'automation_emails');
  requireScope(p, 'write');
  const flow = await loadFlow(p, typeof b.flow_id === 'string' ? b.flow_id : '');
  if (flow.state !== 'on') throw badRequest('This signing flow is turned off.');
  const cfg = flow.config;
  if (!cfg.template_id) throw badRequest('This flow has no document template yet.');
  const obj = await requestsObj();
  requireObjectPermission(p, obj, 'create');
  const linked: Record<SaveTo, string[]> = { contacts: idList(b.contacts, 'contacts'), companies: idList(b.companies, 'companies'), deals: idList(b.deals, 'deals') };
  for (const k of SAVE_TO) if (linked[k].length) await assertAssociationTargetReadable(pool, await getObject(k), p, linked[k]);

  // signers
  const given = (b.signers && typeof b.signers === 'object' && !Array.isArray(b.signers) ? b.signers : {}) as Record<string, { contact_id?: unknown; user_id?: unknown }>;
  const contacts = await getObject('contacts');
  const signers: { role: SignerRole; contact_id: string | null; user_id: string | null; name: string | null; email: string | null }[] = [];
  for (const role of cfg.roles) {
    const g = given[role.key] ?? {};
    if (role.kind === 'external') {
      const cid = typeof g.contact_id === 'string' && ID_RE.test(g.contact_id) ? g.contact_id : null;
      if (!cid) throw badRequest(`Pick a contact to sign as ${role.label}.`);
      await assertAssociationTargetReadable(pool, contacts, p, [cid]);
      const { rows } = await pool.query(`select name, email -> 0 ->> 'value' as email from crm.pc_0010 where pc_0010_id = $1`, [cid]);
      if (!rows[0]?.email) throw badRequest(`${rows[0]?.name ?? 'That contact'} has no email address. Add one before sending.`);
      signers.push({ role, contact_id: cid, user_id: null, name: rows[0].name, email: rows[0].email });
      if (!linked.contacts.includes(cid)) linked.contacts.push(cid);
    } else {
      const uid = typeof g.user_id === 'string' && ID_RE.test(g.user_id) ? g.user_id : p.userId;
      if (!uid) throw badRequest(`Pick a CRM user to sign as ${role.label}.`);
      const { rows } = await pool.query(
        `select trim(concat_ws(' ', first_name, last_name)) as name, email -> 0 ->> 'value' as email from crm.pc_0000
         where pc_0000_id = $1 and record_status = 'active' and not coalesce(status, '{}') @> '{deactivated}' and not coalesce(user_type, '{}') @> '{automation}'`,
        [uid]
      );
      if (!rows[0]) throw badRequest(`The user picked to sign as ${role.label} is not an active CRM user.`);
      signers.push({ role, contact_id: null, user_id: uid, name: rows[0].name || rows[0].email, email: rows[0].email });
    }
  }

  // staff prefill: only the flow's prefill fields, checked as answers would be
  const pre = (b.prefill && typeof b.prefill === 'object' && !Array.isArray(b.prefill) ? b.prefill : {}) as { values?: unknown; locked?: unknown };
  const rawValues = (pre.values && typeof pre.values === 'object' && !Array.isArray(pre.values) ? pre.values : {}) as Record<string, unknown>;
  const values: Record<string, unknown> = {};
  let locked: string[] = [];
  if (cfg.form_id) {
    const def = await loadFormDefinition(cfg.form_id);
    for (const [k, v] of Object.entries(rawValues)) {
      if (!cfg.prefill_fields.includes(k)) throw badRequest(`"${k}" is not a field staff fill in for this flow`);
      const f = def.fields.find((x) => x.name === k);
      if (!f || v === undefined || v === null || v === '') continue;
      // checked like the customer's answer would be (one field at a time)
      const one = cleanAnswers({ ...def, fields: [{ ...f, required: false, conditions: [] }] }, { [k]: v });
      if (one[k] !== undefined) values[k] = one[k];
    }
    locked = Array.isArray(pre.locked) ? (pre.locked as unknown[]).filter((k): k is string => typeof k === 'string' && k in values) : [];
  }

  const name = text(b.name, 'The name', 200, false) ?? flow.name ?? 'Signing request';
  const expires = new Date(Date.now() + cfg.link_expiry_days * 86_400_000).toISOString();
  const notices: Notice[] = [];
  const id = await withTx({ principal: p }, async (c) => {
    const assoc = SAVE_TO.flatMap((k) => linked[k].map((rid) => ({ object: SAVE_TO_CODE[k], id: rid })));
    const reqId = await createRecord(c, obj, p, { name, ...(p.userId ? { owner: p.userId } : {}) }, assoc);
    await c.query(
      `update crm.pc_0067 set flow_id = $2, flow_config = $3, prefill = $4, sent_at = now(), expires_at = $5, status = $6 where pc_0067_id = $1`,
      [reqId, flow.id, JSON.stringify(cfg), JSON.stringify({ values, locked }), expires, [cfg.form_id ? 'awaiting_form' : 'awaiting_signatures']]
    );
    for (const s of signers) {
      await c.query(
        `insert into crm.pc_0068 (name, request_id, role, role_label, kind, signing_order, fills_form, contact_id, user_id, signer_email,
           status, public_key, signing_fields)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, '{waiting}', $11, $12)`,
        [s.name, reqId, s.role.key, s.role.label, [s.role.kind], s.role.order, [s.role.fills_form ? 'true' : 'false'], s.contact_id,
          s.user_id ? [s.user_id] : null, s.email, s.role.kind === 'external' ? newKey() : null,
          s.role.signing_fields.length ? JSON.stringify(s.role.signing_fields) : null]
      );
    }
    if (!cfg.form_id) await fixDocument(c, await loadRequest(c, reqId, true), cfg, notices);
    return reqId;
  });
  await sendNotices(notices);
  const recips = await loadRecipients(pool, id);
  return { id, signers: recips.map((s) => ({ role: s.role, name: s.name, email: s.email, link: s.kind === 'external' ? publicLink(s.public_key) : null })) };
}

// The signing requests on a contact, company or deal, newest first.
export async function requestsFor(p: Principal, object: string, recordId: string) {
  if (!SAVE_TO.includes(object as SaveTo)) throw badRequest('signing requests are listed on contacts, companies and deals');
  const obj = await requestsObj();
  requireScope(p, 'read');
  requireObjectPermission(p, obj, 'read');
  const params: unknown[] = [SAVE_TO_CODE[object as SaveTo], recordId];
  const allowed = recordFilter(p, obj, params, 't');
  const { rows } = await pool.query(
    `select t.pc_0067_id as id, t.name, t.status[1] as status, t.sent_at, t.completed_at, t.final_file_id,
            (select count(*) from crm.pc_0068 s where s.request_id = t.pc_0067_id and s.record_status = 'active')::int as signers,
            (select count(*) from crm.pc_0068 s where s.request_id = t.pc_0067_id and s.record_status = 'active' and s.status[1] = 'signed')::int as signed
     from crm.pc_0067 t join crm.associations_both a on a.object_type_id = 'pc_0067' and a.record_id = t.pc_0067_id
     where a.other_object_type_id = $1 and a.other_record_id = $2 and t.record_status = 'active' and ${allowed}
     order by t.created_at desc limit 50`,
    params
  );
  return rows;
}

export function startSigningSweep(log: { error: (o: unknown, m: string) => void }) {
  const run = () => sweepExpired().catch((err) => log.error(err, 'signing expiry sweep failed'));
  const first = setTimeout(run, 90_000);
  const every = setInterval(run, 3600_000);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
