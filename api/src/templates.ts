import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import bwipjs from 'bwip-js';
import { Liquid, type LiquidOptions } from 'liquidjs';
import { pool, withTx, type Db } from './db.js';
import { ApiError, badRequest, forbidden, notFound } from './errors.js';
import { recordFilter, requireScope, userPrincipal, type Principal } from './auth.js';
import { isAdmin } from './routes/ui.js';
import { getRegistry, type ObjectDef, type PropertyDef } from './registry.js';
import { createRecord } from './records.js';
import { applyEdits, parseQueries, runQuery, analyzeQuery, type Queries, type SourceEdit } from './views.js';
import { guardedLookup } from './url-guard.js';
import { isBlockedAddress } from './oauth.js';
import { formatProperty } from './format.js';
import { documentSlots, withContext } from './render.js';
import { primaryValue } from './multi-values.js';
import { hostAllowed, strictImageSources, STRICT_MODE } from './strict-mode.js';

// Document templates (migration 0075, pc_0057): how a record is drawn as a
// document. Each template is for one object type (quotes for now) and is an
// HTML page with Liquid tags, filled in here (React templates were dropped in
// migration 0078: documents are not interactive, and Liquid needs no browser
// to show the page). The template gets templateData: the record, its associated
// records, the template's SQL queries (run read-only over view_data, with
// :record_id bound to the record) and read-only automation runs. The result is one
// static HTML page: shown to the customer in a sandboxed iframe, and printed
// to PDF by Chromium with scripts off, so the page and the PDF match.
//
// Only admins write templates: their queries see every record (no viewer, no
// row-level security) and what they show goes to customers.

export const TEMPLATE_OBJECTS = ['quotes', 'signing_requests'] as const;
const MAX_SOURCE = 300_000;
const MAX_HTML = 12 * 1024 * 1024;
const RENDER_TIMEOUT = 15_000;
// one page drawn, everything included; its place then goes to the next one
const DRAW_LIMIT_MS = 60_000;

// the principal a template runs as when no one is behind it: no viewer, no
// row-level security (only for a record with no owner and no user who made it)
const TEMPLATE_PRINCIPAL: Principal = {
  keyId: null, name: 'Document template', scopes: new Set(['read']), userId: null, actor: 'system:document_template', permissions: null
};

export interface TemplateRow {
  id: string;
  name: string | null;
  description: string | null;
  object: string;
  status: 'draft' | 'published';
  is_default: boolean;
  page_size: 'letter' | 'legal' | 'a4';
  orientation: 'portrait' | 'landscape';
  page_margin: string | null;
  draft_source: string | null;
  draft_queries: string | null;
  source: string | null;
  queries: string | null;
  published_at: Date | null;
  updated_at: Date;
}

const COLUMNS = `pc_0057_id as id, name, description, object[1] as object, status[1] as status,
  is_default[1] = 'true' as is_default, page_size[1] as page_size, orientation[1] as orientation, page_margin,
  draft_source, draft_queries, source, queries, published_at, updated_at`;

export async function loadTemplate(db: Db, id: string): Promise<TemplateRow> {
  if (typeof id !== 'string' || !/^[0-9a-f]{10}$/.test(id)) throw notFound('document template not found');
  const { rows } = await db.query(`select ${COLUMNS} from crm.pc_0057 where pc_0057_id = $1 and record_status = 'active'`, [id]);
  if (!rows[0]) throw notFound('document template not found');
  return rows[0];
}

export async function listTemplates(object?: string): Promise<TemplateRow[]> {
  const { rows } = await pool.query(
    `select ${COLUMNS} from crm.pc_0057 where record_status = 'active' and ($1::text is null or object[1] = $1) order by lower(name), pc_0057_id`,
    [object ?? null]
  );
  return rows;
}

// The template a record uses: the one associated with it, else the default for its
// object type; published ones only. null: none (migration 0080 keeps an
// active, published default for quotes, so only a broken setup gets here).
export async function templateFor(obj: ObjectDef, recordId: string): Promise<TemplateRow | null> {
  const { rows } = await pool.query(
    `select ${COLUMNS} from crm.pc_0057 t
     where t.record_status = 'active' and t.status[1] = 'published' and t.source is not null and t.object[1] = $3
       and (exists (select 1 from crm.associations_both a where a.object_type_id = $1 and a.record_id = $2
                      and a.other_object_type_id = 'pc_0057' and a.other_record_id = t.pc_0057_id)
            or t.is_default[1] = 'true')
     order by exists (select 1 from crm.associations_both a where a.object_type_id = $1 and a.record_id = $2
                        and a.other_object_type_id = 'pc_0057' and a.other_record_id = t.pc_0057_id) desc, t.pc_0057_id
     limit 1`,
    [obj.object_type_id, recordId, obj.api_name]
  );
  return rows[0] ?? null;
}

// ---- who may change them -------------------------------------------------------

export function requireTemplateAdmin(p: Principal): void {
  if (!isAdmin(p)) throw forbidden('only admins can change document templates');
  if (p.oauth && !p.scopes.has('schema')) throw forbidden('connected apps need the schema scope to change document templates');
}

// ---- sources and data sources ---------------------------------------------------

// Data sources: {"name": {"sql": "...", "params"?: {...}}} as in views, where
// :record_id is the record being drawn, or {"name": {"automation": "key",
// "input": {...}}}, a read-only automation whose answer is the data; the
// input's string values may hold Liquid ({{ record.name }}).
export interface AutomationSource {
  automation: string;
  input: unknown;
}
export interface TemplateSources {
  queries: Queries;
  automations: Record<string, AutomationSource>;
}

const NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;

export function parseSources(raw: unknown): TemplateSources {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = value.trim() === '' ? {} : JSON.parse(value);
    } catch {
      throw badRequest('queries must be JSON: {"name": {"sql": "select ... where id = :record_id"}}');
    }
  }
  if (value === null || value === undefined) return { queries: {}, automations: {} };
  if (typeof value !== 'object' || Array.isArray(value)) throw badRequest('queries must be an object of named queries');
  const sql: Record<string, unknown> = {};
  const automations: Record<string, AutomationSource> = {};
  for (const [name, spec] of Object.entries(value as Record<string, unknown>)) {
    if (!NAME_RE.test(name)) throw badRequest(`query name "${name}" must be lowercase letters, digits and underscores`);
    if (spec && typeof spec === 'object' && 'automation' in spec) {
      const key = (spec as { automation: unknown }).automation;
      if (typeof key !== 'string' || !key) throw badRequest(`"${name}": automation must be an automation key`);
      automations[name] = { automation: key, input: (spec as { input?: unknown }).input ?? null };
      continue;
    }
    if (spec && typeof spec === 'object' && 'integration' in spec) throw badRequest(`"${name}": integrations were removed; use a read-only automation: {"automation": "key", "input": {...}}`);
    // :record_id is built in, like :me in views
    const s = typeof spec === 'string' ? { sql: spec } : (spec as Record<string, unknown>);
    const params = { ...((s?.params as Record<string, unknown>) ?? {}) };
    if (typeof s?.sql === 'string' && /:record_id\b/.test(s.sql)) params.record_id = 'text';
    sql[name] = { ...s, params };
  }
  if (Object.keys(sql).length + Object.keys(automations).length > 30) throw badRequest('a template can have at most 30 queries');
  return { queries: parseQueries(sql), automations };
}

export function sourcesText(s: TemplateSources): string | null {
  const out: Record<string, unknown> = {};
  for (const [name, q] of Object.entries(s.queries)) {
    const params = Object.fromEntries(Object.entries(q.params).filter(([k]) => k !== 'record_id'));
    out[name] = Object.keys(params).length ? { sql: q.sql, params } : { sql: q.sql };
  }
  for (const [name, a] of Object.entries(s.automations)) out[name] = a;
  return Object.keys(out).length ? JSON.stringify(out, null, 2) : null;
}

// CRM templates come from records and settings. They must not load server files.
export function inlineLiquid(options: LiquidOptions): Liquid {
  const engine = new Liquid(options);
  for (const tag of ['include', 'render', 'layout']) delete engine.tags[tag];
  return engine;
}

const liquid = inlineLiquid({
  outputEscape: 'escape',
  ownPropertyOnly: true,
  strictFilters: true,
  timezoneOffset: 0,
  parseLimit: 2_000_000,
  renderLimit: 5_000,
  memoryLimit: 64 * 1024 * 1024
});

// Barcodes and QR codes are drawn here (bwip-js), so a template needs no
// outside service: {{ quote.name | barcode }} in Liquid, or the address
// https://barcode.invalid/<type>?text=...&height=10 anywhere in the page.
export function barcodeDataUrl(type: string, text: string, height?: number): string {
  if (!/^[a-z0-9]{2,20}$/.test(type)) throw badRequest(`unknown barcode type "${type}"`);
  let svg: string;
  const square = ['qrcode', 'datamatrix', 'azteccode', 'pdf417'].includes(type);
  try {
    svg = bwipjs.toSVG({ bcid: type, text: String(text), scale: 2, includetext: false, ...(square ? {} : { height: height ?? 10 }) });
  } catch (err) {
    throw badRequest(`barcode ${type} of "${String(text).slice(0, 40)}": ${(err as Error).message}`);
  }
  // linear barcodes stretch to the box they are given, like a bitmap would;
  // 2D codes keep their shape
  if (!square) svg = svg.replace('<svg ', '<svg preserveAspectRatio="none" ');
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

liquid.registerFilter('barcode', (text: unknown, type = 'code128', height?: number) => barcodeDataUrl(String(type), String(text ?? ''), height));
liquid.registerFilter('qrcode', (text: unknown) => barcodeDataUrl('qrcode', String(text ?? '')));
liquid.registerFilter('money', (v: unknown, currency?: string) => {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).format(n);
  } catch {
    return n.toFixed(2);
  }
});
// a JSON string as data: {% assign answers = quote.signed_fields | parse_json %}
liquid.registerFilter('parse_json', (v: unknown) => {
  if (typeof v !== 'string' || !v) return v ?? null;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
});
liquid.registerFilter('number', (v: unknown, decimals?: number) => {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) return '';
  return n.toLocaleString('en-US', decimals === undefined ? { maximumFractionDigits: 6 } : { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
});

// 15895.5 | fixed: 3 -> 15895.500 (no thousands separators, like printed forms)
liquid.registerFilter('fixed', (v: unknown, decimals = 2) => {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) return '';
  return n.toFixed(Math.max(0, Math.min(10, Number(decimals) || 0)));
});
// a time zone's short name at that moment: {{ now | zone_abbr: "America/Chicago" }} -> CST
liquid.registerFilter('zone_abbr', (v: unknown, zone = 'UTC') => {
  try {
    const d = new Date(String(v ?? new Date().toISOString()));
    return new Intl.DateTimeFormat('en-US', { timeZone: String(zone), timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
});

const parsed = new Map<string, ReturnType<Liquid['parse']>>();
function parseLiquid(source: string) {
  const key = createHash('sha256').update(source).digest('hex');
  const hit = parsed.get(key);
  if (hit) return hit;
  let tpl;
  try {
    tpl = liquid.parse(source);
  } catch (err) {
    throw badRequest(`the template does not parse: ${(err as Error).message}`);
  }
  if (parsed.size > 200) parsed.clear();
  parsed.set(key, tpl);
  return tpl;
}

// Checks code and queries before saving or publishing.
export async function checkTemplate(source: string | null, sources: TemplateSources): Promise<void> {
  if (source !== null) {
    if (source.length > MAX_SOURCE) throw badRequest(`the template is longer than ${MAX_SOURCE} characters`);
    parseLiquid(source);
  }
  for (const [name, spec] of Object.entries(sources.queries)) await analyzeQuery(name, spec);
}

// ---- writing --------------------------------------------------------------------

export interface TemplateInput {
  name?: string;
  description?: string | null;
  object?: string;
  source?: string | null;
  edits?: SourceEdit[];
  queries?: unknown;
  page_size?: string;
  orientation?: string;
  page_margin?: string | null;
}

export async function createTemplate(p: Principal, input: TemplateInput): Promise<TemplateRow> {
  requireTemplateAdmin(p);
  if (typeof input.name !== 'string' || !input.name.trim()) throw badRequest('a template needs a name');
  const object = input.object ?? 'quotes';
  if (!(TEMPLATE_OBJECTS as readonly string[]).includes(object)) throw badRequest(`templates can be made for ${TEMPLATE_OBJECTS.join(', ')}`);
  const sources = parseSources(input.queries ?? {});
  const source = input.source ?? null;
  await checkTemplate(source, sources);
  const obj = (await getRegistry()).byKey.get('document_templates')!;
  const id = await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, async (c) => {
    const props: Record<string, unknown> = { name: input.name!.trim(), description: input.description ?? null };
    for (const k of ['page_size', 'orientation', 'page_margin'] as const) if (input[k] !== undefined) props[k] = input[k];
    const newId = await createRecord(c, obj, p, props);
    await c.query('update crm.pc_0057 set object = $2, draft_source = $3, draft_queries = $4 where pc_0057_id = $1',
      [newId, [object], source, sourcesText(sources)]);
    return newId;
  });
  return loadTemplate(pool, id);
}

export async function saveTemplateDraft(p: Principal, id: string, input: TemplateInput): Promise<TemplateRow> {
  requireTemplateAdmin(p);
  const t = await loadTemplate(pool, id);
  if (input.source !== undefined && input.edits !== undefined) throw badRequest('send either source or edits, not both');
  let source = t.draft_source;
  if (input.source !== undefined) source = input.source;
  else if (input.edits !== undefined) {
    if (!t.draft_source) throw badRequest('the draft has no code yet; send the whole source');
    source = applyEdits(t.draft_source, input.edits);
  }
  const sources = parseSources(input.queries !== undefined ? input.queries : t.draft_queries);
  await checkTemplate(source, sources);
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) =>
    c.query('update crm.pc_0057 set draft_source = $2, draft_queries = $3 where pc_0057_id = $1', [t.id, source, sourcesText(sources)])
  );
  return loadTemplate(pool, t.id);
}

export async function publishTemplate(p: Principal, id: string): Promise<TemplateRow> {
  requireTemplateAdmin(p);
  const t = await loadTemplate(pool, id);
  if (!t.draft_source) throw badRequest('the draft has no code to publish');
  await checkTemplate(t.draft_source, parseSources(t.draft_queries));
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) =>
    c.query(`update crm.pc_0057 set source = draft_source, queries = draft_queries, status = '{published}', published_at = now() where pc_0057_id = $1`, [t.id])
  );
  return loadTemplate(pool, t.id);
}

export async function revertTemplate(p: Principal, id: string): Promise<TemplateRow> {
  requireTemplateAdmin(p);
  const t = await loadTemplate(pool, id);
  if (t.status !== 'published' || !t.source) throw badRequest('this template has never been published, so there is nothing to go back to');
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) =>
    c.query('update crm.pc_0057 set draft_source = source, draft_queries = queries where pc_0057_id = $1', [t.id])
  );
  return loadTemplate(pool, t.id);
}

// Exactly one default per object type: making one the default clears the
// others. The default can't be turned off on its own (migration 0080 refuses
// it): make another template the default instead.
export async function setDefaultTemplate(p: Principal, id: string, on: boolean): Promise<TemplateRow> {
  requireTemplateAdmin(p);
  const t = await loadTemplate(pool, id);
  if (on && t.status !== 'published') throw badRequest('publish the template before making it the default');
  if (!on && t.is_default) throw badRequest('there must always be a default template: make another template the default instead');
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, async (c) => {
    // the new default first, so there is never a moment without one
    await c.query('update crm.pc_0057 set is_default = $2 where pc_0057_id = $1', [t.id, [on ? 'true' : 'false']]);
    if (on) {
      await c.query(`update crm.pc_0057 set is_default = '{false}' where object[1] = $1 and is_default[1] = 'true' and pc_0057_id <> $2`, [t.object, t.id]);
    }
  });
  return loadTemplate(pool, t.id);
}

// ---- the data a template gets ------------------------------------------------------

// Never handed to templates: the quote's secret key and the customer's IP,
// and a signing request's own workings (its signers come as `signers`).
const HIDDEN = new Set(['public_key', 'customer_ip', 'flow_config', 'prefill', 'template_source', 'template_queries', 'template_page']);

type Row = Record<string, unknown>;

// A record as a template sees it: its properties (a single-value dropdown as
// its value, numbers as numbers, dates as YYYY-MM-DD, times as ISO), its id,
// and _text: each property as the CRM shows it (labels, money, dates).
function recordOut(obj: ObjectDef, row: Row, currency: string | null): Row {
  const out: Row = { id: row[obj.id_column] };
  const text: Record<string, string> = {};
  for (const p of obj.properties) {
    if (HIDDEN.has(p.api_name) || p.type === 'file' || p.record_status !== 'active' || !(p.api_name in row)) continue;
    out[p.api_name] = plain(p, row[p.api_name]);
    text[p.api_name] = formatProperty(p, row[p.api_name], row, currency);
  }
  out._text = text;
  return out;
}

function plain(p: PropertyDef, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  const t = p.type === 'calculation' ? p.calc_output_type : p.type;
  if (p.type === 'dropdown' && Array.isArray(v) && p.options.single_value === true) return v[0] ?? null;
  // email and phone lists: the primary ({{ contact.email }} is an address)
  if (p.type === 'email' || p.type === 'phone') return primaryValue(v);
  if (t === 'number' && typeof v === 'string' && Number.isFinite(Number(v))) return Number(v);
  return v;
}

const currencyOf = (row: Row): string | null => {
  const c = row.currency;
  return (Array.isArray(c) ? c[0] : c) as string | null ?? null;
};

export interface TemplateData {
  [key: string]: unknown;
}

// The record, everything associated with it (by object api name, first-of shortcuts
// like company and contact), the template's queries and automation answers,
// the portal's logo and theme, and today's date.
// Who a template reads as. `viewer` is the person looking (preview, admin
// tools, MCP); null is the customer's page and PDF, which read as the record's
// owner (else the user who made it). Data sources and associated records are
// limited to what that person may see, like a custom view; hidden properties
// are left out of the record and associated records.
async function readerFor(viewer: Principal | null, row: Row): Promise<Principal> {
  if (viewer) return viewer;
  const owner = Array.isArray(row.owner) ? row.owner[0] : row.owner;
  const made = typeof row.created_by === 'string' ? /^user:([0-9a-f]{10})$/.exec(row.created_by)?.[1] : undefined;
  const id = (typeof owner === 'string' && /^[0-9a-f]{10}$/.test(owner) ? owner : null) ?? made ?? null;
  return id ? userPrincipal(id) : TEMPLATE_PRINCIPAL;
}

const withoutHidden = (p: Principal, obj: ObjectDef, r: Row): Row => {
  if (!p.permissions) return r;
  const hidden = obj.properties.filter((prop) => p.permissions!.propertyAccess.get(prop.pc_0002_id) === 'hidden').map((prop) => prop.api_name);
  if (!hidden.length) return r;
  const out: Row = { ...r };
  const text = { ...(r._text as Record<string, string> | undefined) };
  for (const name of hidden) {
    delete out[name];
    delete text[name];
  }
  out._text = text;
  return out;
};

export async function templateData(t: TemplateRow, recordId: string, draft: boolean, viewer: Principal | null = null): Promise<{ data: TemplateData; warnings: string[] }> {
  const reg = await getRegistry();
  const obj = reg.byKey.get(t.object);
  if (!obj) throw badRequest(`unknown object "${t.object}"`);
  const { rows } = await pool.query(`select * from crm.${obj.object_type_id} where ${obj.id_column} = $1 and record_status in ('active', 'archived')`, [recordId]);
  if (!rows[0]) throw notFound(`This ${obj.label_singular.toLowerCase()} was not found. It may have been deleted.`);
  const currency = currencyOf(rows[0]);
  const reader = await readerFor(viewer, rows[0]);
  const record = withoutHidden(reader, obj, recordOut(obj, rows[0], currency));
  const warnings: string[] = [];

  // associated records, grouped by object
  const { rows: groups } = await pool.query(
    `select other_object_type_id as code, array_agg(other_record_id order by other_record_id) as ids
     from crm.associations_both where object_type_id = $1 and record_id = $2 group by 1`,
    [obj.object_type_id, recordId]
  );
  const associated: Record<string, Row[]> = {};
  for (const l of groups) {
    const other = reg.byKey.get(l.code);
    if (!other || other.object_type_id === 'pc_0057' || other.object_type_id === 'pc_0000') continue;
    // the customer's page and PDF always keep the record's own lines, whatever
    // the owner's role may read: the total would not add up without them
    const ownLines = !viewer && other.api_name === 'lines';
    if (!ownLines && reader.permissions && !reader.permissions.objects.get(other.object_type_id)?.read) continue;
    const params: unknown[] = [l.ids];
    const allowed = ownLines ? 'true' : recordFilter(reader, other, params, 'o');
    const { rows: others } = await pool.query(
      `select * from crm.${other.object_type_id} o where o.${other.id_column} = any($1) and o.record_status = 'active' and ${allowed} order by o.${other.id_column} limit 500`,
      params
    );
    associated[other.api_name] = others.map((r) => withoutHidden(reader, other, recordOut(other, r, currency)));
  }

  const sources = parseSources(draft ? t.draft_queries : t.queries);
  const queries: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(sources.queries)) {
    try {
      const params = spec.params.record_id ? { record_id: recordId } : {};
      queries[name] = (await runQuery(reader, name, spec, params, 2000, undefined, Infinity)).rows.map((r) => {
        for (const [k, v] of Object.entries(r)) if (v instanceof Date) r[k] = v.toISOString();
        return r;
      });
    } catch (err) {
      warnings.push((err as Error).message);
      queries[name] = [];
    }
  }

  const { rows: settings } = await pool.query("select key, value from ui.settings where key in ('theme', 'logo')");
  const s = Object.fromEntries(settings.map((r) => [r.key, r.value]));
  const single = obj.label_singular.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const data: TemplateData = {
    record,
    [single]: record,
    associated,
    lines: associated.lines ?? [],
    company: associated.companies?.[0] ?? null,
    contact: associated.contacts?.[0] ?? null,
    deal: associated.deals?.[0] ?? null,
    queries,
    org: { logo: s.logo?.image ?? null, theme: s.theme ?? {} },
    today: new Date().toISOString().slice(0, 10),
    now: new Date().toISOString()
  };

  if (obj.api_name === 'signing_requests') Object.assign(data, await signingData(rows[0], recordId));

  for (const [name, a] of Object.entries(sources.automations)) {
    try {
      const input = await fillStrings(a.input, data);
      const { runForTemplate } = await import('./automations/engine.js');
      queries[name] = await runForTemplate(a.automation, input, { id: t.id, draft });
    } catch (err) {
      warnings.push(`${name}: ${(err as Error).message}`);
      queries[name] = null;
    }
  }
  return { data, warnings };
}

// A signing request also gets its form answers and its signers:
// {{ answers.legal_name }}.
async function signingData(row: Row, requestId: string): Promise<TemplateData> {
  let answers: unknown = {};
  try {
    answers = typeof row.answers === 'string' && row.answers ? JSON.parse(row.answers) : {};
  } catch {
    answers = {};
  }
  return { answers, ...(await signingSigners(requestId)) };
}

// The signers as they stand now, by role key and as a list in signing order:
// <img src="{{ signers.customer.signature }}">, {{ signers.customer.signed_at }}.
// A signer who has not signed yet has a null signature.
export async function signingSigners(requestId: string): Promise<{ signers: Record<string, unknown>; signer_list: unknown[] }> {
  const { rows } = await pool.query(
    `select role, role_label, kind[1] as kind, signing_order, name, signer_email, status[1] as status, signature, signed_name,
            signed_fields, signed_at
     from crm.pc_0068 where request_id = $1 and record_status = 'active' order by signing_order, pc_0068_id`,
    [requestId]
  );
  const list = rows.map((r) => {
    let fields: unknown = {};
    try {
      fields = typeof r.signed_fields === 'string' && r.signed_fields ? JSON.parse(r.signed_fields) : {};
    } catch {
      fields = {};
    }
    return {
      role: r.role as string,
      label: r.role_label as string | null,
      kind: r.kind as string | null,
      order: r.signing_order === null ? null : Number(r.signing_order),
      name: (r.signed_name ?? r.name) as string | null,
      email: r.signer_email as string | null,
      status: r.status as string | null,
      signed: r.status === 'signed',
      signature: r.status === 'signed' ? (r.signature as string | null) : null,
      signed_at: r.signed_at ? new Date(r.signed_at).toISOString() : null,
      fields
    };
  });
  return { signers: Object.fromEntries(list.map((s) => [s.role, s])), signer_list: list };
}

// Liquid in the string values of an automation source's input
async function fillStrings(v: unknown, data: TemplateData): Promise<unknown> {
  if (typeof v === 'string') return v.includes('{') ? liquid.parseAndRender(v, data) : v;
  if (Array.isArray(v)) return Promise.all(v.map((x) => fillStrings(x, data)));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = await fillStrings(x, data);
    return out;
  }
  return v;
}

// ---- images ---------------------------------------------------------------------------

// Outside images (logos, product photos) and web fonts are fetched here and written into the
// page as data URLs, so the page, the PDF and the sandboxed iframe all show
// them without the browser reaching out. Same address rules as webhooks
// (no private networks), 3 MB each, kept 30 minutes.
const MAX_IMAGE = 3 * 1024 * 1024;
const images = new Map<string, { url: string | null; at: number }>();

async function fetchImage(url: string, redirects = 2): Promise<string | null> {
  // Strict mode: only allowed domains, redirects included
  if (!(await hostAllowed(url))) return null;
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return resolve(null);
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return resolve(null);
    // an address written as numbers is never looked up, so guardedLookup
    // does not see it
    const bare = u.hostname.replace(/^\[|\]$/g, '');
    const family = isIP(bare);
    if (family && isBlockedAddress(bare, family)) return resolve(null);
    const get = u.protocol === 'https:' ? https.get : http.get;
    const req = get(u, { lookup: guardedLookup as never, timeout: 8000, headers: { 'user-agent': 'ProfitPad-CRM-documents', accept: 'image/*' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        let next: string;
        try {
          next = new URL(res.headers.location, u).href;
        } catch {
          return resolve(null);
        }
        return resolve(fetchImage(next, redirects - 1));
      }
      const type = String(res.headers['content-type'] ?? '').split(';')[0].trim();
      if (res.statusCode !== 200 || !/^(image\/(png|jpeg|gif|webp|svg\+xml|avif)|font\/(woff2?|ttf|otf)|application\/(font-woff2?|x-font-woff|x-font-ttf))$/.test(type)) {
        res.resume();
        return resolve(null);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_IMAGE) req.destroy();
        else chunks.push(c);
      });
      res.on('end', () => resolve(size > MAX_IMAGE ? null : `data:${type};base64,${Buffer.concat(chunks).toString('base64')}`));
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

const BARCODE_RE = /^https:\/\/barcode\.invalid\/([a-z0-9]+)\?(.*)$/;

// Fonts that ship with the CRM (assets/fonts, @fontsource 5.3.0, SIL Open Font
// License), so documents need no font service: https://fonts.invalid/<file>,
// and the same files' jsDelivr addresses, which older templates (the Standard
// quote from migration 0080, the defense quote) still use, are served from here
// rather than fetched.
export const LOCAL_FONTS = new Set([
  'inter-latin-400-normal.woff2', 'inter-latin-500-normal.woff2', 'inter-latin-600-normal.woff2',
  'inter-latin-700-normal.woff2', 'montserrat-latin-700-normal.woff2'
]);
const FONT_RE = /^https:\/\/(?:fonts\.invalid|cdn\.jsdelivr\.net\/npm\/@fontsource\/(?:inter|montserrat)@5\.3\.0\/files)\/([a-z0-9-]+\.woff2)$/;
const fontCache = new Map<string, string>();

export function localFont(url: string): string | null {
  const m = FONT_RE.exec(url);
  if (!m || !LOCAL_FONTS.has(m[1])) return null;
  let data = fontCache.get(m[1]);
  if (!data) {
    data = `data:font/woff2;base64,${readFileSync(new URL(`./assets/fonts/${m[1]}`, import.meta.url)).toString('base64')}`;
    fontCache.set(m[1], data);
  }
  return data;
}

// The same page with its bundled fonts as addresses again (100 KB less or
// more): the quote and signing pages have these files already, and put their
// own addresses there (web/src/public/doc-fonts.ts). Not in Strict mode, where
// the page's own policy only takes fonts written into it.
export function withoutFonts(html: string | null): string | null {
  if (!html || STRICT_MODE) return html;
  let out = html;
  for (const [file, data] of fontCache) out = out.replaceAll(data, `https://fonts.invalid/${file}`);
  return out;
}

// A data URL for an address in a template, or null when it can't be had.
export async function imageData(raw: string): Promise<string | null> {
  const url = raw.replace(/&amp;/g, '&');
  const font = localFont(url);
  if (font) return font;
  const bar = BARCODE_RE.exec(url);
  if (bar) {
    const q = new URLSearchParams(bar[2]);
    try {
      return barcodeDataUrl(bar[1], q.get('text') ?? '', q.get('height') ? Number(q.get('height')) : undefined);
    } catch {
      return null;
    }
  }
  const hit = images.get(url);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.url;
  const data = await fetchImage(url);
  if (images.size > 300) images.clear();
  images.set(url, { url: data, at: Date.now() });
  return data;
}

const IMG_SRC = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(https?:\/\/[^"']+)\2/gi;
const CSS_URL = /url\(\s*(["']?)(https?:\/\/[^"')\s]+)\1\s*\)/gi;

// In Strict mode an image on a domain that is not allowed (Settings >
// Security) is neither fetched by the server nor left for the reader's
// browser: its address becomes an empty image, since a template may put
// record values in an image address (a barcode service, say).
const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

export async function inlineImages(html: string, warnings: string[]): Promise<string> {
  const urls = new Set<string>();
  for (const m of html.matchAll(IMG_SRC)) urls.add(m[3]);
  for (const m of html.matchAll(CSS_URL)) urls.add(m[2]);
  if (urls.size > 60) warnings.push(`the page has ${urls.size} outside images; only the first 60 are shown`);
  const found = new Map<string, string | null>();
  await Promise.all([...urls].map(async (u, i) => {
    const raw = u.replace(/&amp;/g, '&');
    // bundled fonts and barcodes are drawn here, never fetched
    if (STRICT_MODE && !localFont(raw) && !BARCODE_RE.test(raw) && !(await hostAllowed(raw))) {
      warnings.push(`image not loaded: Strict mode is on and ${hostOf(u)} is not an allowed domain (Settings > Security): ${u.slice(0, 200)}`);
      found.set(u, BLANK_IMAGE);
      return;
    }
    if (i >= 60) return;
    const d = await imageData(u);
    if (!d) warnings.push(`image could not be loaded: ${u.slice(0, 200)}`);
    found.set(u, d);
  }));
  return html
    .replace(IMG_SRC, (all, pre, q, u) => (found.get(u) ? `${pre}${q}${found.get(u)}${q}` : all))
    .replace(CSS_URL, (all, _q, u) => (found.get(u) ? `url("${found.get(u)}")` : all));
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url.slice(0, 100);
  }
};

// ---- drawing ---------------------------------------------------------------------------

export interface Rendered {
  html: string;
  warnings: string[];
}

const withDocument = (html: string) =>
  /<html[\s>]/i.test(html) ? html : `<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`;

// Strict mode: the page itself says where it may load from, so an address
// inlineImages does not find (srcset, a src without quotes) cannot send
// record values to a domain that is not allowed. It goes before anything the
// template wrote: the browser puts it in the head.
async function strictPolicy(html: string): Promise<string> {
  const sources = await strictImageSources();
  if (!sources) return html;
  const from = ['data:', ...sources].join(' ');
  const policy = `default-src 'none'; img-src ${from}; font-src ${from}; media-src ${from}; style-src 'unsafe-inline' ${sources.join(' ')}; base-uri 'none'; form-action 'none'`;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0];
  if (doctype) return doctype + meta + html.slice(doctype.length);
  // something is written before the doctype: give the page one of its own
  return (/<!doctype/i.test(html) ? '<!doctype html>' : '') + meta + html;
}

// one rendered page per (template code, data): fetching images is the slow part
const renderedCache = new Map<string, { at: number; out: Rendered }>();

export async function renderTemplate(t: TemplateRow, recordId: string, draft: boolean, viewer: Principal | null = null): Promise<Rendered & { data: TemplateData }> {
  const source = draft ? t.draft_source : t.source;
  if (!source) throw badRequest(draft ? 'the draft has no code yet' : 'the template has not been published');
  const { data, warnings } = await templateData(t, recordId, draft, viewer);
  const out = await renderData(source, data);
  return { html: out.html, warnings: [...warnings, ...out.warnings], data };
}

// The page for template code and data already read (a signing request's
// document is drawn from the data its first signer saw).
export async function renderData(source: string, data: TemplateData): Promise<Rendered> {
  const key = createHash('sha256').update(`${source}\n${JSON.stringify(data)}`).digest('hex');
  const hit = renderedCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.out;
  const own: string[] = [];
  let html: string;
  try {
    html = await liquid.render(parseLiquid(source), data);
  } catch (err) {
    throw badRequest(`the template failed: ${(err as Error).message}`);
  }
  html = withDocument(html);
  html = await strictPolicy(await inlineImages(html, own));
  if (html.length > MAX_HTML) throw badRequest('the document is too large (over 12 MB)');
  const out = { html, warnings: own };
  if (renderedCache.size > 50) renderedCache.clear();
  renderedCache.set(key, { at: Date.now(), out });
  return out;
}

// ---- PDF -------------------------------------------------------------------------------

function margins(raw: string | null): { top: string; right: string; bottom: string; left: string } {
  const parts = (raw || '0.4in').trim().split(/\s+/);
  const [top, right = top, bottom = top, left = right] = parts;
  return { top, right, bottom, left };
}

// The page printed by Chromium with scripts off and no network (images are
// already in the page). A CSS @page rule in the template wins over the
// template's page size and margins. check: someone is trying a template, so
// customers' documents go first (render.ts).
export async function renderPdf(t: TemplateRow, html: string, check = false): Promise<Buffer> {
  return withContext({ javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false }, DRAW_LIMIT_MS, async (context) => {
    await context.route('**/*', (route) => route.abort('blockedbyclient'));
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: RENDER_TIMEOUT });
    const pdf = await page.pdf({
      format: t.page_size === 'a4' ? 'A4' : t.page_size === 'legal' ? 'Legal' : 'Letter',
      landscape: t.orientation === 'landscape',
      margin: margins(t.page_margin),
      printBackground: true,
      preferCSSPageSize: true
    });
    return Buffer.from(pdf);
  }, undefined, check ? undefined : documentSlots);
}

// A picture of the page at the paper's width, for the AI building a template.
export async function renderScreenshot(t: TemplateRow, html: string, fullPage: boolean): Promise<{ image: string; height: number }> {
  const width = t.orientation === 'landscape' ? (t.page_size === 'a4' ? 1123 : t.page_size === 'legal' ? 1344 : 1056) : t.page_size === 'a4' ? 794 : 816;
  return withContext({ javaScriptEnabled: false, viewport: { width, height: 1056 }, serviceWorkers: 'block' }, DRAW_LIMIT_MS, async (context) => {
    await context.route('**/*', (route) => route.abort('blockedbyclient'));
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: RENDER_TIMEOUT });
    const height = await page.evaluate('document.documentElement.scrollHeight') as number;
    const shot = await page.screenshot({ type: 'png', fullPage, clip: fullPage ? { x: 0, y: 0, width, height: Math.min(height, 8000) } : undefined });
    return { image: shot.toString('base64'), height };
  });
}

// pages in a PDF Chromium wrote
export const pdfPages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length;

// ---- output ----------------------------------------------------------------------------

export function templateOut(t: TemplateRow, withCode = true) {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    object: t.object,
    status: t.status,
    is_default: t.is_default,
    page_size: t.page_size,
    orientation: t.orientation,
    page_margin: t.page_margin,
    published_at: t.published_at,
    updated_at: t.updated_at,
    unpublished_changes: t.status !== 'published' || t.draft_source !== t.source || t.draft_queries !== t.queries,
    ...(withCode ? { draft_source: t.draft_source, draft_queries: t.draft_queries, source: t.source, queries: t.queries } : {})
  };
}

// A record to draw when none is given: the newest active one of the object.
export async function sampleRecord(object: string): Promise<string> {
  const obj = (await getRegistry()).byKey.get(object);
  if (!obj) throw badRequest(`unknown object "${object}"`);
  const { rows } = await pool.query(`select ${obj.id_column} as id from crm.${obj.object_type_id} where record_status = 'active' order by created_at desc limit 1`);
  if (!rows[0]) throw badRequest(`there are no ${obj.label_plural.toLowerCase()} to draw; pass a record_id`);
  return rows[0].id;
}

export function requireTemplateRead(p: Principal): void {
  requireScope(p, 'read');
}

// ---- Liquid for other users (email templates, api/src/email/render.ts) ----

// The same Liquid (filters, limits, escaping) for any source and data.
export async function renderLiquid(source: string, data: object): Promise<string> {
  return liquid.render(parseLiquid(source), data);
}
// A record as Liquid sees it (see recordOut).
export const liquidRecord = (obj: ObjectDef, row: Record<string, unknown>): Record<string, unknown> => recordOut(obj, row, null);
