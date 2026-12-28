import { execFile } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { pool, quoteIdent, withTx, type Db } from './db.js';
import { withTxAndLookups } from './lookups.js';
import { ApiError, badRequest, forbidden } from './errors.js';
import { requireNotSandbox, sandboxUse, usageKey } from './sandbox-mode.js';
import { hasPermission, propertyAccess, recordFilter, requireObjectPermission, requireRecentSignIn, requireScope, type Principal } from './auth.js';
import { getObject, getProperty, isSingleValue, type ObjectDef, type PropertyDef } from './registry.js';
import { assertAccessible, assertAssociationTargetReadable, createRecord, drainCalcQueue, updateRecord } from './records.js';
import { readFileBytes } from './files.js';
import { contactIdByEmail } from './contact-emails.js';
import { checkPhone, isRegion } from './phone.js';
import { MAX_LABEL, entriesOf, primaryValue, type MultiEntry } from './multi-values.js';
import { open, seal, secretBoxReady } from './secret-box.js';
import { logEvent } from './audit.js';
import { requireVendor } from './strict-mode.js';
import { parseCard, wordsFromTsv, wordsToLines } from './card-parse.js';
import { BUILT_IN_SCAN_FIELDS, checkScanFieldList, loadScanFields, saveScanFields, scanFieldProblem, usableScanFields, type ScanField } from './card-scan-fields.js';

// Business card scanner (web/src/pages/CardScanner.tsx, migrations 0063 and
// 0065). The page finds the card in the photo and straightens it, uploads
// that as a file (kept on the contact), and asks this API to read it. Then it
// shows what was read next to any contacts and companies that already match,
// and saves: a new contact or blanks filled on an existing one, the card photo
// on the contact, the association with the company, and with Trade Show Mode the contact's
// participation in the event with a follow-up priority.
//
// Two readers, picked in Settings → Card scanner (auth.card_scan_settings):
// - tesseract (default): Tesseract runs on this server (the tesseract
//   program must be installed, docs/deploy.md), and card-parse.ts sorts its
//   text into fields with rules. Nothing leaves the server.
// - claude: the photo goes to Anthropic with the tenant's own API key, and
//   Claude Haiku 5.5 returns the fields. Much better on poor photos
//   (scripts/card-bench, where Opus 5.5 read no better at about 40 times the
//   cost, so there is no model to pick).
// Without either the page still works: the person types the details in.

const MODEL = 'claude-haiku-5-5';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

const clients = new Map<string, Anthropic>();
function anthropic(apiKey: string): Anthropic {
  let c = clients.get(apiKey);
  if (!c) {
    clients.clear();
    c = new Anthropic({ apiKey });
    clients.set(apiKey, c);
  }
  return c;
}

export interface ScanSettings {
  reader: 'tesseract' | 'claude';
  key: string | null;
  key_hint: string | null;
}

export async function scanSettings(): Promise<ScanSettings> {
  const { rows } = await pool.query('select reader, anthropic_key, key_hint from auth.card_scan_settings');
  const r = rows[0];
  if (!r) return { reader: 'tesseract', key: null, key_hint: null };
  let key: string | null = null;
  if (r.anthropic_key && secretBoxReady()) {
    try {
      key = open(r.anthropic_key);
    } catch {
      key = null; // sealed with another MASTER_ENCRYPTION_KEY
    }
  }
  return { reader: r.reader, key, key_hint: r.key_hint };
}

// ---- Tesseract ------------------------------------------------------------------

let tesseractVersion: Promise<string | null> | null = null;
function tesseractAvailable(): Promise<string | null> {
  tesseractVersion ??= new Promise((resolve) => {
    execFile('tesseract', ['--version'], { timeout: 5000 }, (err, stdout, stderr) => {
      if (err) {
        tesseractVersion = null; // look again next time (it may be installed later)
        return resolve(null);
      }
      resolve(/tesseract\s+v?([\d.]+)/i.exec(`${stdout}${stderr}`)?.[1] ?? 'unknown');
    });
  });
  return tesseractVersion;
}

// Reads the image with the tesseract program (sparse text mode: cards have
// short lines scattered about) and returns its words as TSV.
function runTesseract(image: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('tesseract', ['stdin', 'stdout', '-l', 'eng', '--psm', '11', 'tsv'], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          tesseractVersion = null;
          return reject(new ApiError(503, 'Card reading is not set up on this server (Tesseract is not installed). Type the details in instead.', 'card_reading_off'));
        }
        return reject(new ApiError(502, 'Card reading failed. Try again, or type the details in.', 'card_reading_failed'));
      }
      resolve(stdout);
    });
    child.stdin?.end(image);
  });
}

export async function readWithTesseract(image: Buffer): Promise<CardFields> {
  const words = wordsFromTsv(await runTesseract(image));
  return parseCard(wordsToLines(words));
}

// What is read off a card. Every field is always present; an empty string
// means the card does not show it.
export interface CardFields {
  is_business_card: boolean;
  first_name: string;
  last_name: string;
  job_title: string;
  department: string;
  company: string;
  email: string;
  phone: string;
  // the main number's label as printed (Mobile, C, Office), '' if none
  phone_label: string;
  other_phones: { label: string; number: string }[];
  website: string;
  linkedin_url: string;
  address_street_1: string;
  address_street_2: string;
  address_city: string;
  address_province: string;
  address_postalcode: string;
  address_country: string;
  other_text: string;
  // the tenant's extra fields (card-scan-fields.ts), keyed by property
  // api_name; Tesseract leaves them empty
  extra?: Record<string, string>;
  // Claude only: everyone else on a card that lists several people (two
  // partners on one card), each with their own name, title, email and
  // phones; the company, website and address above are theirs too. The
  // read route turns them into full fields (peopleOnCard).
  more_people?: PersonFields[];
  // Claude only: where the card sits in the photo, as fractions of the
  // photo's width (x) and height (y) from its top left; taken out of the
  // fields and checked by cardCorners before the page gets it
  card_corners?: CardCorners | null;
}

// The details that belong to one person on a card (not the company's).
export type PersonFields = Pick<CardFields, 'first_name' | 'last_name' | 'job_title' | 'department' | 'email' | 'phone' | 'phone_label' | 'other_phones' | 'linkedin_url' | 'extra'>;
const PERSON_KEYS = ['first_name', 'last_name', 'job_title', 'department', 'email', 'phone', 'phone_label', 'other_phones', 'linkedin_url'] as const;

// Each further person on the card as full fields: the card's shared details
// (company, website, address, other text) with their own personal ones.
export function peopleOnCard(fields: CardFields): CardFields[] {
  const more = Array.isArray(fields.more_people) ? fields.more_people : [];
  const shared: CardFields = { ...fields, more_people: undefined, card_corners: undefined };
  return more
    .filter((m) => m && (m.first_name?.trim() || m.last_name?.trim() || m.email?.trim()))
    .slice(0, 5)
    .map((m) => {
      const one: CardFields = { ...shared, extra: m.extra ?? {} };
      for (const k of PERSON_KEYS) (one as unknown as Record<string, unknown>)[k] = k === 'other_phones' ? (Array.isArray(m.other_phones) ? m.other_phones : []) : typeof m[k] === 'string' ? m[k] : '';
      return one;
    });
}

export interface CardCorners {
  top_left: { x: number; y: number };
  top_right: { x: number; y: number };
  bottom_right: { x: number; y: number };
  bottom_left: { x: number; y: number };
}

const str = { type: 'string' } as const;
const point = { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: { type: 'number' }, y: { type: 'number' } } } as const;
const phoneList = {
  type: 'array',
  items: { type: 'object', additionalProperties: false, required: ['label', 'number'], properties: { label: str, number: str } }
} as const;
const personSchema = (extra?: object) => ({
  type: 'object',
  additionalProperties: false,
  required: [...PERSON_KEYS, ...(extra ? ['extra'] : [])],
  properties: { first_name: str, last_name: str, job_title: str, department: str, email: str, phone: str, phone_label: str, other_phones: phoneList, linkedin_url: str, ...(extra ? { extra } : {}) }
});
const BASE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'is_business_card', 'first_name', 'last_name', 'job_title', 'department', 'company', 'email', 'phone', 'phone_label', 'other_phones',
    'website', 'linkedin_url', 'address_street_1', 'address_street_2', 'address_city', 'address_province',
    'address_postalcode', 'address_country', 'other_text', 'more_people', 'card_corners'
  ],
  properties: {
    is_business_card: { type: 'boolean' },
    first_name: str,
    last_name: str,
    job_title: str,
    department: str,
    company: str,
    email: str,
    phone: str,
    phone_label: str,
    other_phones: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['label', 'number'], properties: { label: str, number: str } }
    },
    website: str,
    linkedin_url: str,
    address_street_1: str,
    address_street_2: str,
    address_city: str,
    address_province: str,
    address_postalcode: str,
    address_country: str,
    other_text: str,
    more_people: { type: 'array', items: personSchema() },
    card_corners: {
      type: 'object',
      additionalProperties: false,
      required: ['top_left', 'top_right', 'bottom_right', 'bottom_left'],
      properties: { top_left: point, top_right: point, bottom_right: point, bottom_left: point }
    }
  }
};

// An extra field as the prompt describes it: options are a dropdown's choice
// labels, so the model picks one of them when the card matches.
export interface PromptField extends ScanField {
  options?: string[];
}

// The schema with the tenant's extra fields as an "extra" object keyed by
// property api_name (left out when there are none).
export function cardSchema(extra: PromptField[] = []) {
  if (!extra.length) return BASE_SCHEMA;
  const extraSchema = { type: 'object', additionalProperties: false, required: extra.map((f) => f.property), properties: Object.fromEntries(extra.map((f) => [f.property, str])) };
  return {
    ...BASE_SCHEMA,
    required: [...BASE_SCHEMA.required, 'extra'],
    properties: {
      ...BASE_SCHEMA.properties,
      more_people: { type: 'array', items: personSchema(extraSchema) },
      extra: extraSchema
    }
  };
}

const isRankField = (f: ScanField) => /\brank\b/i.test(f.property.replace(/_/g, ' ')) || /\brank\b/i.test(f.label);

const INSTRUCTIONS_TEXT = `Read the business card in the photo and return the person's contact details.

- Copy text exactly as printed; fix only obvious OCR-style breaks (a word split over two lines). Do not guess anything the card does not show: leave the field as an empty string.
- first_name and last_name: the person's own name, without honorifics or post-nominals (put a military rank, "Dr." or "Col." in job_title only if the card shows no other title).
- job_title: the title or rank as printed. department: a division, unit or office under the organization.
- company: the organization's name as printed (spell out only what the card spells out).
- phone: the person's main number, preferring a direct line or mobile over a switchboard, and phone_label its label as printed (Mobile, Cell, Office, or the single letter a card uses, such as C for cell), empty if the card gives none. Put every other number in other_phones with a short label (Mobile, Office, Fax, ...). Keep extensions as "ext 123".
- website: the organization's site, without the protocol. linkedin_url: only if printed.
- address: address_province is the two-letter code for a US state or Canadian province, otherwise the region's name; address_country is the ISO 3166-1 alpha-2 code (US, CA, GB, ...), inferred from the address or phone country code when the card itself does not print a country.
- Several people on one card (partners, a team): the first person printed (top, or the most prominent) goes in the main fields, and each other person goes in more_people with their own first_name, last_name, job_title, department, email, phone, phone_label, other_phones and linkedin_url. Never mix one person's email or phone into another's. The company, website, address and other_text are shared and stay in the main fields only. A card with one person has an empty more_people list.
- other_text: anything else on the card worth keeping (certifications, clearances, a second language side, a handwritten note), one item per line.
- card_corners: the four corners of the card itself in the photo, as fractions of the photo's width (x) and height (y) measured from the photo's top-left corner (0 to 1). Name them as the card reads upright: top_left is the card's own top-left corner even if the photo is rotated. Place them on the card's edges, not on the text. If the card fills the whole photo, use 0 and 1.
- If the photo is not a business card, or is too blurry to read, set is_business_card to false, leave the rest empty, and give card_corners as the whole photo (0 and 1).`;

// The instructions with the tenant's extra fields. When one of them is the
// person's rank, rank goes there and never into job_title.
export function cardInstructions(extra: PromptField[] = []): string {
  if (!extra.length) return INSTRUCTIONS_TEXT;
  const rank = extra.find(isRankField);
  let text = INSTRUCTIONS_TEXT;
  if (rank) {
    text = text
      .replace('(put a military rank, "Dr." or "Col." in job_title only if the card shows no other title)', `(a military rank such as "Col." goes in extra.${rank.property}, never in job_title or the name; put "Dr." in job_title only if the card shows no other title)`)
      .replace('- job_title: the title or rank as printed.', '- job_title: the title as printed, without the rank.');
  }
  const lines = extra.map((f) => {
    const choices = f.options?.length ? ` Use one of these values when the card matches one: ${f.options.join(', ')}; otherwise copy what the card shows.` : '';
    return `  - ${f.property} (${f.label}): ${f.hint || `the person's ${f.label.toLowerCase()} as printed`}.${choices}`;
  });
  return `${text}\n- extra: these fields too, each an empty string when the card does not show it (each person in more_people has their own extra with the same fields):\n${lines.join('\n')}`;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
}

// A read that got an answer but no usable fields: the tokens were still spent.
export class CardReadError extends ApiError {
  constructor(status: number, message: string, code: string, public usage: TokenUsage, public model: string) {
    super(status, message, code);
  }
}

function usageOf(m: Anthropic.Beta.Messages.BetaMessage): TokenUsage {
  return {
    input_tokens: m.usage.input_tokens ?? 0,
    output_tokens: m.usage.output_tokens ?? 0,
    cache_read_tokens: m.usage.cache_read_input_tokens ?? 0,
    cache_write_tokens: m.usage.cache_creation_input_tokens ?? 0
  };
}

// US dollars per million tokens, Anthropic list prices (November 2026) for
// the models the scanner offers. Haiku 5.5's are its rates for prompts up to
// 100K tokens, which a card always is. Cache tokens are not priced: the
// scanner sends nothing cacheable. A model not listed (a fallback model that
// answered instead) gets no estimate.
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-opus-5-5': { input: 4, output: 20 }
};

export function estimateCost(model: string, u: TokenUsage): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return Math.round(((u.input_tokens * p.input + u.output_tokens * p.output) / 1e6) * 1e6) / 1e6;
}

// Reads a card with Claude Haiku 5.5 (model: only scripts/card-bench, to compare models).
// model in the answer is the one that actually replied (a fallback may have).
// extra: the tenant's extra fields (card-scan-fields.ts), read into fields.extra.
export async function readCard(image: Buffer, mediaType: ImageType, opts: { apiKey: string; model?: string; extra?: PromptField[] }): Promise<{ fields: CardFields; usage: TokenUsage; model: string }> {
  await requireVendor('anthropic');
  sandboxUse('claude');
  const ai = anthropic(opts.apiKey);
  const model = opts.model ?? MODEL;
  let message: Anthropic.Beta.Messages.BetaMessage;
  try {
    message = await ai.beta.messages.create({
      model,
      max_tokens: 16000,
      // reading a card is simple; low effort keeps a trade show line moving
      output_config: { effort: 'low', format: { type: 'json_schema', schema: cardSchema(opts.extra) } },
      // a declined request is re-run on Anthropic's recommended fallback model
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: image.toString('base64') } },
          { type: 'text', text: cardInstructions(opts.extra) }
        ]
      }]
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      throw new ApiError(502, 'Anthropic did not accept the API key in Settings > Card scanner. Ask an admin to check it, or type the details in.', 'card_reading_failed');
    }
    if (err instanceof Anthropic.RateLimitError) throw new ApiError(429, 'Card reading is busy. Try again in a moment.', 'rate_limited');
    if (err instanceof Anthropic.APIError) throw new ApiError(502, `Card reading failed (${err.status ?? 'no response'}). Try again, or type the details in.`, 'card_reading_failed');
    throw err;
  }
  const usage = usageOf(message);
  const answered = message.model || model;
  if (message.stop_reason === 'refusal') throw new CardReadError(422, 'This photo could not be read. Type the details in instead.', 'card_unreadable', usage, answered);
  if (message.stop_reason === 'max_tokens') throw new CardReadError(502, 'Card reading stopped early. Try again.', 'card_reading_failed', usage, answered);
  const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  try {
    return { fields: JSON.parse(text) as CardFields, usage, model: answered };
  } catch {
    throw new CardReadError(502, 'Card reading returned something unexpected. Try again, or type the details in.', 'card_reading_failed', usage, answered);
  }
}

// Claude's corners, kept only when they make a card-sized four-sided shape
// inside the photo (each point clamped to 0..1); otherwise the page keeps
// the whole photo. Corners are [top left, top right, bottom right, bottom
// left] as {x, y} fractions.
export function cardCorners(c: CardCorners | null | undefined): { x: number; y: number }[] | null {
  if (!c) return null;
  const pts = [c.top_left, c.top_right, c.bottom_right, c.bottom_left];
  if (pts.some((q) => !q || !Number.isFinite(q.x) || !Number.isFinite(q.y))) return null;
  const clamped = pts.map((q) => ({ x: Math.min(1, Math.max(0, q.x)), y: Math.min(1, Math.max(0, q.y)) }));
  // shoelace area: the card covers at least 4% of the photo, its corners go
  // clockwise (a mirrored order would flip the image) and the shape is convex
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = clamped[i];
    const b = clamped[(i + 1) % 4];
    area += a.x * b.y - b.x * a.y;
  }
  if (area / 2 < 0.04) return null;
  for (let i = 0; i < 4; i++) {
    const [a, b, d] = [clamped[i], clamped[(i + 1) % 4], clamped[(i + 2) % 4]];
    if ((b.x - a.x) * (d.y - b.y) - (b.y - a.y) * (d.x - b.x) <= 0) return null;
  }
  // the whole photo: nothing to crop
  const whole = clamped.every((q, i) => Math.abs(q.x - [0, 1, 1, 0][i]) < 0.01 && Math.abs(q.y - [0, 0, 1, 1][i]) < 0.01);
  return whole ? null : clamped;
}

// Phones as the CRM shows them (+1 888-706-7227 ext703), so the review form
// starts formatted: read as the card's country first, then as the CRM's
// default (+1), since cards abroad often list North American numbers.
// Numbers that do not check out either way are left as read.
export function formatPhones(fields: CardFields): void {
  const country = fields.address_country?.toUpperCase() ?? '';
  const regions = isRegion(country) ? [country, undefined] : [undefined];
  const format = (n: string) => {
    for (const region of regions) {
      const c = checkPhone(n, region);
      if (c.valid && c.display) return c.display;
    }
    return n;
  };
  if (fields.phone) fields.phone = format(fields.phone);
  fields.other_phones = (fields.other_phones ?? []).map((p) => ({ ...p, number: p.number ? format(p.number) : p.number }));
}

// ---- matching -----------------------------------------------------------------

// Mail providers whose domain says nothing about the company.
const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.ca', 'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'shaw.ca', 'rogers.com', 'sympatico.ca', 'bell.net', 'telus.net', 'comcast.net', 'att.net', 'verizon.net']);

export function companyDomain(email: string, website: string): string | null {
  const fromSite = website.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0];
  if (fromSite && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(fromSite)) return fromSite;
  const fromMail = email.trim().toLowerCase().split('@')[1] ?? '';
  if (fromMail && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(fromMail) && !FREE_MAIL.has(fromMail)) return fromMail;
  return null;
}

interface ContactMatch { id: string; name: string | null; email: string | null; job_title: string | null; phone: string | null; company: string | null; why: 'email' | 'name' }
interface CompanyMatch { id: string; name: string | null; domain: string | null; why: 'domain' | 'name' }

const canRead = (p: Principal, obj: ObjectDef) => !p.permissions || p.permissions.objects.get(obj.object_type_id)?.read === true;
// a property the caller's role hides is neither matched on nor returned
const sees = (p: Principal, obj: ObjectDef, name: string) => {
  const prop = getProperty(obj, name);
  return !!prop && propertyAccess(p, prop) !== 'hidden';
};
async function canReadRecord(db: Db, p: Principal, obj: ObjectDef, id: string): Promise<boolean> {
  try {
    await assertAssociationTargetReadable(db, obj, p, [id]);
    return true;
  } catch (err) {
    if (err instanceof ApiError) return false;
    throw err;
  }
}

async function matchContacts(p: Principal, fields: { email: string; first_name: string; last_name: string }): Promise<ContactMatch[]> {
  const contacts = await getObject('contacts');
  if (canRead(p, contacts)) {
    const email = sees(p, contacts, 'email') ? fields.email.trim().toLowerCase() : '';
    const byName = sees(p, contacts, 'first_name') && sees(p, contacts, 'last_name');
    const first = byName ? fields.first_name.trim().toLowerCase() : '';
    const last = byName ? fields.last_name.trim().toLowerCase() : '';
    if (!email && !(first && last)) return [];
    const params: unknown[] = [email || null, first || null, last || null];
    const access = recordFilter(p, contacts, params);
    const show = (name: string, sql: string) => (sees(p, contacts, name) ? sql : 'null::text');
    const companies = await getObject('companies');
    // the company's name only when the caller may read that company
    const company = canRead(p, companies) && sees(p, companies, 'name')
      ? `(select c.name from crm.associations_both a join crm.pc_0011 c on c.pc_0011_id = a.other_record_id
          where a.object_type_id = 'pc_0010' and a.record_id = t.pc_0010_id and a.other_object_type_id = 'pc_0011' and c.record_status = 'active'
            and ${recordFilter(p, companies, params, 'c')}
          order by a.created_at limit 1)` : 'null::text';
    const { rows } = await pool.query(
      `select t.pc_0010_id as id, ${show('name', 't.name')} as name, ${show('email', "t.email -> 0 ->> 'value'")} as email,
         ${show('job_title', 't.job_title')} as job_title, ${show('phone', "t.phone -> 0 ->> 'value'")} as phone,
         case when $1::text is not null and t.email @> jsonb_build_array(jsonb_build_object('value', $1::text)) then 'email' else 'name' end as why,
         ${company} as company
       from crm.pc_0010 t
       where t.record_status = 'active' and ${access}
         and (($1::text is not null and t.email @> jsonb_build_array(jsonb_build_object('value', $1::text)))
           or ($2::text is not null and $3::text is not null and lower(t.first_name) = $2 and lower(t.last_name) = $3))
       order by ($1::text is not null and t.email @> jsonb_build_array(jsonb_build_object('value', $1::text))) desc, t.row_updated_at desc
       limit 5`,
      params
    );
    return rows;
  }
  return [];
}

async function matchCompanies(p: Principal, name: string, domain: string | null): Promise<CompanyMatch[]> {
  const companies = await getObject('companies');
  if (!canRead(p, companies)) return [];
  const [seesName, seesDomain] = [sees(p, companies, 'name'), sees(p, companies, 'domain')];
  const n = seesName ? name.trim().toLowerCase() : '';
  if (!seesDomain) domain = null;
  if (!n && !domain) return [];
  const params: unknown[] = [domain, n || null];
  const access = recordFilter(p, companies, params);
  const { rows } = await pool.query(
    `select t.pc_0011_id as id, ${seesName ? 't.name' : 'null::text'} as name, ${seesDomain ? 't.domain' : 'null::text'} as domain,
       case when $1::text is not null and lower(t.domain) = $1 then 'domain' else 'name' end as why
     from crm.pc_0011 t
     where t.record_status = 'active' and ${access}
       and (($1::text is not null and lower(t.domain) = $1) or ($2::text is not null and lower(t.name) = $2))
     order by (lower(t.domain) = $1) desc nulls last, t.row_updated_at desc
     limit 5`,
    params
  );
  return rows;
}

// ---- saving -------------------------------------------------------------------

// The contact properties the scanner may set, plus the tenant's extra fields
// (contact.extra). Anything else in the request is ignored.
const CONTACT_FIELDS = BUILT_IN_SCAN_FIELDS;

interface SaveBody {
  // from /read: the scan record, marked saved and associated with what it became
  scan_id?: string | null;
  file_id?: string | null;
  contact_id?: string | null;
  contact?: Record<string, unknown>;
  company?: { id?: string; name?: string; domain?: string | null } | null;
  event?: { id?: string; name?: string } | null;
  priority?: 'hot' | 'warm' | 'cold' | null;
  follow_up_date?: string | null;
  note?: string | null;
}

const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

// Dropdown values the card gave that the property does not offer are dropped
// rather than refused (a region name where only codes exist, say).
function knownOption(obj: ObjectDef, prop: string, value: string): string | null {
  const def = getProperty(obj, prop);
  if (!def || !value) return null;
  const hit = def.dropdown_options?.find((o) => o.record_status === 'active' && (o.api_value.toLowerCase() === value.toLowerCase() || o.label.toLowerCase() === value.toLowerCase()));
  return hit?.api_value ?? null;
}

// A card's label for a number as a phone entry label: Mobile -> cell,
// Office -> work, anything else kept as written (Fax, Toll free).
export function phoneLabel(label: string): string | undefined {
  const l = label.trim().replace(/\s+/g, ' ').slice(0, MAX_LABEL);
  if (!l) return undefined;
  const k = l.toLowerCase();
  if (/^(mobile|mob|cell|cellular|m|c)$/.test(k)) return 'cell';
  if (/^(office|work|direct|direct line|business|o|w|d|p|t|tel|telephone|phone|main)$/.test(k)) return 'work';
  if (/^(landline|home|h)$/.test(k)) return k === 'landline' ? 'landline' : 'Home';
  return l;
}

// The review form's phone list (phone: [{value, label}]), numbers read in
// the card's country first. Numbers that do not check out are dropped.
function phoneEntries(input: Record<string, unknown>): MultiEntry[] {
  const country = clean(input.address_country).toUpperCase();
  const read = (n: string) => {
    for (const region of isRegion(country) ? [country, undefined] : [undefined]) {
      const c = checkPhone(n, region);
      if (c.valid) return c.value!;
    }
    return null;
  };
  const out: MultiEntry[] = [];
  const add = (number: unknown, label: unknown) => {
    const v = read(clean(number));
    if (!v || out.some((e) => e.value === v)) return;
    const l = phoneLabel(clean(label));
    out.push(l ? { value: v, label: l } : { value: v });
  };
  // the review form sends its edited list ([{value, label}])
  if (Array.isArray(input.phone)) {
    for (const e of input.phone.slice(0, 20)) if (e && typeof e === 'object') add((e as { value?: unknown }).value, (e as { label?: unknown }).label);
  }
  return out;
}

// An extra field's value as the property takes it: a dropdown's choice
// (api_value or label; unknown ones dropped), a number, or text. A dropdown
// that takes several values gets them as a list ("a;b" from the review form).
function extraValue(contacts: ObjectDef, prop: PropertyDef, v: string): unknown {
  if (prop.type === 'dropdown') {
    const picked = v.split(';').map((x) => knownOption(contacts, prop.api_name, x.trim())).filter((x): x is string => !!x);
    if (!picked.length) return undefined;
    return isSingleValue(prop) ? picked[0] : [...new Set(picked)];
  }
  if (prop.type === 'number') {
    const n = Number(v.replace(/,/g, ''));
    return Number.isFinite(n) ? n : undefined;
  }
  return v;
}

function contactProperties(contacts: ObjectDef, input: Record<string, unknown>, extra: ScanField[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const given = input.extra && typeof input.extra === 'object' ? input.extra as Record<string, unknown> : {};
  for (const f of usableScanFields(contacts, extra)) {
    const v = clean(given[f.property]);
    if (!v) continue;
    const value = extraValue(contacts, f.prop, v);
    if (value !== undefined) out[f.prop.api_name] = value;
  }
  if (getProperty(contacts, 'phone')) {
    const phones = phoneEntries(input);
    if (phones.length) out.phone = phones;
  }
  for (const key of CONTACT_FIELDS) {
    if (key === 'phone') continue; // phoneEntries
    const v = clean(input[key]);
    if (!v || !getProperty(contacts, key)) continue;
    if (key === 'address_province' || key === 'address_country') {
      const opt = knownOption(contacts, key, v);
      if (opt) out[key] = opt;
    } else if (key === 'email') {
      out.email = [{ value: v.toLowerCase() }];
    } else {
      out[key] = v;
    }
  }
  return out;
}

async function rowById(c: Db, obj: ObjectDef, id: string): Promise<Record<string, unknown>> {
  const { rows } = await c.query(`select * from crm.${quoteIdent(obj.object_type_id)} where ${quoteIdent(obj.id_column)} = $1`, [id]);
  return rows[0] ?? {};
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

async function associate(c: pg.PoolClient, from: ObjectDef, fromId: string, to: ObjectDef, toId: string) {
  await c.query('select meta.associate($1, $2, $3, $4, null)', [from.object_type_id, fromId, to.object_type_id, toId]);
}

async function save(p: Principal, b: SaveBody) {
  const contacts = await getObject('contacts');
  const companies = await getObject('companies');
  const events = await getObject('marketing_events');
  const participations = await getObject('marketing_event_participations');
  const notes = await getObject('notes');

  const props = contactProperties(contacts, b.contact ?? {}, await loadScanFields());
  const fileId = clean(b.file_id);
  const existingId = clean(b.contact_id);
  if (!existingId && !props.first_name && !props.last_name && !props.email) throw badRequest('Give the contact a name or an email.');
  if (existingId) {
    requireObjectPermission(p, contacts, 'edit');
    await assertAccessible(pool, contacts, p, [existingId], 'edit');
  } else {
    requireObjectPermission(p, contacts, 'create');
    if (props.email && sees(p, contacts, 'email')) {
      const existing = await contactIdByEmail(pool, primaryValue(props.email), ['active', 'archived']);
      if (existing && !(await canReadRecord(pool, p, contacts, existing))) {
        throw new ApiError(409, 'A contact with this email already exists, and you do not have access to it. Ask an admin.', 'contact_exists');
      }
      if (existing) throw new ApiError(409, 'A contact with this email already exists. Update that contact instead.', 'contact_exists', { contact_id: existing });
    }
  }

  const company = b.company && (clean(b.company.id) || clean(b.company.name)) ? b.company : null;
  if (company && clean(company.id)) await assertAssociationTargetReadable(pool, companies, p, [clean(company.id)]);
  else if (company) requireObjectPermission(p, companies, 'create');
  const event = b.event && (clean(b.event.id) || clean(b.event.name)) ? b.event : null;
  if (event && clean(event.id)) await assertAssociationTargetReadable(pool, events, p, [clean(event.id)]);
  else if (event) requireObjectPermission(p, events, 'create');
  if (event) requireObjectPermission(p, participations, 'create');
  const noteText = clean(b.note);
  if (noteText && !event) requireObjectPermission(p, notes, 'create');
  const priority = b.priority && ['hot', 'warm', 'cold'].includes(b.priority) ? b.priority : null;
  const followUp = clean(b.follow_up_date) || null;
  if (followUp && !/^\d{4}-\d{2}-\d{2}$/.test(followUp)) throw badRequest('follow_up_date must look like 2026-11-30');

  const result = await withTxAndLookups({ principal: p, source: 'card_scanner' }, async (c) => {
    let contactId: string;
    let created = false;
    if (existingId) {
      // an existing contact keeps what it has: only blanks are filled, and
      // the card's addresses and numbers it lacks are added after its own
      contactId = existingId;
      const row = await rowById(c, contacts, contactId);
      const fill: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) {
        if (k === 'email' || k === 'phone') {
          const had = entriesOf(row[k]);
          const added = entriesOf(v).filter((e) => !had.some((h) => h.value === e.value));
          if (added.length) fill[k] = [...had, ...added];
        } else if (isEmpty(row[k])) fill[k] = v;
      }
      if (fileId && getProperty(contacts, 'business_card')) {
        const cards = (row.business_card as string[] | null) ?? [];
        if (!cards.includes(fileId) && cards.length < 5) fill.business_card = [...cards, fileId];
      }
      if (Object.keys(fill).length) await updateRecord(c, contacts, p, contactId, fill);
    } else {
      const extra: Record<string, unknown> = {};
      if (fileId && getProperty(contacts, 'business_card')) extra.business_card = [fileId];
      if (knownOption(contacts, 'contact_source', 'business_card')) extra.contact_source = 'business_card';
      if (p.userId && knownOption(contacts, 'owner', p.userId)) extra.owner = p.userId;
      contactId = await createRecord(c, contacts, p, { ...props, ...extra });
      created = true;
    }

    let companyId: string | null = null;
    if (company) {
      companyId = clean(company.id) || null;
      if (!companyId) {
        // a role that hides the domain neither matches on it nor sets it
        const domain = (sees(p, companies, 'domain') && clean(company.domain).toLowerCase()) || null;
        if (domain) {
          const { rows } = await c.query("select pc_0011_id as id from crm.pc_0011 where lower(domain) = $1 and record_status = 'active' limit 1", [domain]);
          companyId = rows[0]?.id ?? null;
          if (companyId && !(await canReadRecord(c, p, companies, companyId))) {
            throw new ApiError(409, 'A company with this domain already exists, and you do not have access to it. Save the contact without a company, or ask an admin.', 'company_exists');
          }
        }
        if (!companyId) companyId = await createRecord(c, companies, p, { name: clean(company.name), ...(domain ? { domain } : {}) });
      }
      await associate(c, contacts, contactId, companies, companyId);
    }

    let participationId: string | null = null;
    let eventId: string | null = null;
    if (event) {
      eventId = clean(event.id) || null;
      if (!eventId) {
        eventId = await createRecord(c, events, p, {
          name: clean(event.name),
          ...(knownOption(events, 'event_type', 'trade_show') ? { event_type: 'trade_show' } : {})
        });
      }
      // a new contact's name is a calculation, filled in after this commits
      const contactName = (await rowById(c, contacts, contactId)).name
        || [props.first_name, props.last_name].filter(Boolean).join(' ') || (primaryValue(props.email) ?? '');
      const eventName = (await rowById(c, events, eventId)).name ?? '';
      participationId = await createRecord(c, participations, p, {
        name: [contactName, eventName].filter(Boolean).join(' at ') || 'Card scan',
        ...(knownOption(participations, 'status', 'attended') ? { status: 'attended' } : {}),
        ...(priority && getProperty(participations, 'priority') ? { priority } : {}),
        ...(getProperty(participations, 'follow_up_status') ? { follow_up_status: 'pending' } : {}),
        ...(followUp && getProperty(participations, 'follow_up_date') ? { follow_up_date: followUp } : {}),
        ...(noteText && getProperty(participations, 'notes') ? { notes: noteText } : {})
      }, [{ object: 'contacts', id: contactId }, { object: 'marketing_events', id: eventId }]);
    } else if (noteText) {
      await createRecord(c, notes, p, { body: noteText }, [{ object: 'contacts', id: contactId }]);
    }
    // the scan record (only the person's own): what it was saved as, and associations with it all
    const scanId = clean(b.scan_id);
    if (/^[0-9a-f]{10}$/.test(scanId)) {
      const { rows } = await c.query(
        `update crm.pc_0056 set saved_as = array[$2] where pc_0056_id = $1 and created_by = $3 and record_status = 'active' returning pc_0056_id`,
        [scanId, created ? 'new_contact' : 'updated_contact', p.actor]
      );
      if (rows.length) {
        const scans = await getObject('card_scans');
        await associate(c, scans, scanId, contacts, contactId);
        if (companyId) await associate(c, scans, scanId, companies, companyId);
        if (eventId) await associate(c, scans, scanId, events, eventId);
        if (participationId) await associate(c, scans, scanId, participations, participationId);
      }
    }
    return { contact_id: contactId, created, company_id: companyId, event_id: eventId, participation_id: participationId };
  });
  await drainCalcQueue([
    { object_type_id: 'pc_0010', ids: [result.contact_id] },
    { object_type_id: 'pc_0011', ids: result.company_id ? [result.company_id] : [] },
    { object_type_id: 'pc_0060', ids: result.event_id ? [result.event_id] : [] },
    { object_type_id: 'pc_0061', ids: result.participation_id ? [result.participation_id] : [] }
  ]);
  return result;
}

// ---- usage records (card_scans, pc_0056) -------------------------------------------

interface ScanRecord {
  name: string;
  reader: 'tesseract' | 'claude';
  model: string | null;
  outcome: 'read' | 'not_a_card' | 'failed';
  error: string | null;
  usage: TokenUsage | null;
  seconds: number;
  fileId: string;
}

// Written straight to the table: every card_scans property is read-only (only
// the scanner sets them), and a scan is logged whatever the person's roles
// say about card_scans. created_by is the person scanning (crm.actor).
async function recordScan(p: Principal, s: ScanRecord): Promise<string> {
  const cost = s.usage && s.model ? estimateCost(s.model, s.usage) : null;
  return withTx({ principal: p, source: 'card_scanner' }, async (c) => {
    const { rows } = await c.query(
      `insert into crm.pc_0056 (name, reader, model, outcome, error, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, estimated_cost, seconds, card_image)
       values ($1, array[$2], $3, array[$4], $5, $6, $7, $8, $9, $10, $11, array[$12]) returning pc_0056_id as id`,
      [s.name.slice(0, 200), s.reader, s.model, s.outcome, s.error?.slice(0, 1000) ?? null,
        s.usage?.input_tokens ?? 0, s.usage?.output_tokens ?? 0, s.usage?.cache_read_tokens ?? 0, s.usage?.cache_write_tokens ?? 0,
        cost, Math.round(s.seconds * 100) / 100, s.fileId]
    );
    return rows[0].id as string;
  });
}

const scanName = (f: Pick<CardFields, 'first_name' | 'last_name' | 'email' | 'company'>) =>
  [[f.first_name, f.last_name].filter(Boolean).join(' ') || f.email, f.company].filter(Boolean).join(', ') || 'Unreadable card';

// ---- settings -----------------------------------------------------------------

// The extra fields as the reader gets them: the stored ones whose property
// still works, a dropdown with its choices (at most 60) to pick from.
async function promptFields(): Promise<PromptField[]> {
  const contacts = await getObject('contacts');
  return usableScanFields(contacts, await loadScanFields()).map(({ prop, ...f }) => {
    const options = prop.type === 'dropdown' ? (prop.dropdown_options ?? []).filter((o) => o.record_status === 'active').map((o) => o.label) : [];
    return options.length && options.length <= 60 ? { ...f, options } : f;
  });
}

// Checks an extra field list against the CRM's contacts properties (Settings
// > Card scanner). The label and hint are the admin's; the property must work.
export async function checkScanFields(raw: unknown): Promise<ScanField[]> {
  const fields = checkScanFieldList(raw, (msg) => { throw badRequest(msg); }, 'extra_fields');
  const contacts = await getObject('contacts');
  for (const f of fields) {
    const why = scanFieldProblem(getProperty(contacts, f.property));
    if (why) throw badRequest(`extra_fields: contacts.${f.property} ${why}`);
  }
  return fields;
}

// The reader cards go to: Claude when picked and a key can be read, otherwise
// Tesseract when it is installed, otherwise none (people type the details in).
async function activeReader(s: ScanSettings): Promise<'claude' | 'tesseract' | 'none'> {
  if (s.reader === 'claude' && s.key) return 'claude';
  return (await tesseractAvailable()) ? 'tesseract' : 'none';
}

function settingsOut(s: ScanSettings, tesseract: string | null, extra: ScanField[]) {
  return {
    extra_fields: extra,
    reader: s.reader,
    model: MODEL,
    has_key: s.key_hint !== null,
    // a key is stored but cannot be opened (MASTER_ENCRYPTION_KEY changed or missing)
    key_unreadable: s.key_hint !== null && s.key === null,
    key_hint: s.key_hint,
    tesseract_version: tesseract,
    can_store_secrets: secretBoxReady()
  };
}

// Asks Anthropic about the model with the key: cheap, and fails on a bad key.
async function checkKey(apiKey: string): Promise<void> {
  await requireVendor('anthropic');
  try {
    await anthropic(apiKey).models.retrieve(MODEL);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      throw badRequest('Anthropic did not accept this API key.');
    }
    if (err instanceof Anthropic.APIError) throw new ApiError(502, `Could not check the key with Anthropic (${err.status ?? 'no response'}). Try again.`, 'key_check_failed');
    throw err;
  }
}

// ---- routes -------------------------------------------------------------------

export async function cardScanRoutes(app: FastifyInstance) {
  // What the page needs to start: whether cards can be read, and the events
  // to pick from in Trade Show Mode (newest first; trade shows on top).
  app.get('/v1/card-scans/setup', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const events = await getObject('marketing_events');
    let recent: { id: string; name: string | null; start_at: string | null; trade_show: boolean }[] = [];
    if (!p.permissions || p.permissions.objects.get(events.object_type_id)?.read) {
      const params: unknown[] = [];
      const access = recordFilter(p, events, params);
      const { rows } = await pool.query(
        `select t.${quoteIdent(events.id_column)} as id, t.name, t.start_at, coalesce('trade_show' = any (t.event_type), false) as trade_show
         from crm.${quoteIdent(events.object_type_id)} t
         where t.record_status = 'active' and ${access}
           and (coalesce(t.status, '{}') && '{planned,live}' or t.start_at > now() - interval '60 days' or t.start_at is null)
         order by trade_show desc, t.start_at desc nulls first
         limit 50`,
        params
      );
      recent = rows.map((r) => ({ ...r, start_at: r.start_at ? new Date(r.start_at).toISOString() : null }));
    }
    // the admin scope includes write (an admin's browser session has only admin)
    const writes = p.scopes.has('admin') || p.scopes.has('write');
    const can = async (api: string, action: 'create' | 'edit') => {
      const obj = await getObject(api);
      return writes && (!p.permissions || !!p.permissions.objects.get(obj.object_type_id)?.[action]);
    };
    return {
      reader: await activeReader(await scanSettings()),
      // the tenant's extra fields for the review form (the properties come from the contacts schema)
      extra_fields: usableScanFields(await getObject('contacts'), await loadScanFields()).map(({ prop: _prop, ...f }) => f),
      events: recent,
      can_create_contacts: await can('contacts', 'create'),
      can_create_events: await can('marketing_events', 'create')
    };
  });

  // Reads an uploaded card photo and lists contacts and companies that
  // already match. ocr_image: the page's black-and-white copy of the card for
  // Tesseract (base64 PNG or JPEG, not stored); Claude reads the colour photo.
  app.post<{ Body: { file_id?: string; ocr_image?: string } }>('/v1/card-scans/read', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    requireObjectPermission(p, await getObject('contacts'), 'create');
    const fileId = clean(req.body?.file_id);
    if (!/^[0-9a-f]{10}$/.test(fileId)) throw badRequest('file_id must be the id of the uploaded card photo');
    const file = await readFileBytes(pool, p, fileId, MAX_IMAGE_BYTES);
    const type = (file.mime_type ?? '').toLowerCase();
    if (!(IMAGE_TYPES as readonly string[]).includes(type)) throw badRequest('The card photo must be a JPEG, PNG, WebP or GIF image.');
    const settings = await scanSettings();
    const reader = await activeReader(settings);
    if (reader === 'none') throw new ApiError(503, 'Card reading is not set up on this server. Type the details in instead.', 'card_reading_off');
    if (reader === 'claude') sandboxUse('claude', usageKey(req), req.log);
    let ocr: Buffer | null = null;
    if (reader === 'tesseract') {
      ocr = typeof req.body?.ocr_image === 'string' && req.body.ocr_image ? Buffer.from(req.body.ocr_image, 'base64') : file.bytes;
      if (ocr.length > MAX_IMAGE_BYTES) throw badRequest('ocr_image is too large (at most 5 MB)');
    }

    // every read is recorded, failed ones too (a failed Claude read may still have used tokens)
    const started = Date.now();
    const seconds = () => (Date.now() - started) / 1000;
    let fields: CardFields;
    let usage: TokenUsage | null = null;
    let model: string | null = null;
    const extra = await promptFields();
    try {
      if (reader === 'claude') {
        const r = await readCard(file.bytes, type as ImageType, { apiKey: settings.key!, extra });
        ({ fields, usage, model } = r);
      } else {
        fields = await readWithTesseract(ocr!);
      }
    } catch (err) {
      const e = err as Error;
      await recordScan(p, {
        name: 'Unreadable card', reader, model: err instanceof CardReadError ? err.model : reader === 'claude' ? MODEL : null,
        outcome: 'failed', error: e.message, usage: err instanceof CardReadError ? err.usage : null, seconds: seconds(), fileId
      }).catch((logErr) => req.log.error(logErr, 'could not record a failed card scan'));
      throw err;
    }
    const scanId = await recordScan(p, {
      name: scanName(fields) + (peopleOnCard(fields).length ? ` and ${peopleOnCard(fields).length} more` : ''), reader, model, outcome: fields.is_business_card ? 'read' : 'not_a_card', error: null, usage, seconds: seconds(), fileId
    });
    // everyone else on the card (two partners on one card), before the shared fields are cleaned
    const others = peopleOnCard(fields);
    delete fields.more_people;
    // every extra field present, as text (Tesseract reads none of them)
    const tidy = (f: CardFields) => {
      formatPhones(f);
      const readExtra = f.extra ?? {};
      f.extra = Object.fromEntries(extra.map((x) => [x.property, typeof readExtra[x.property] === 'string' ? readExtra[x.property].trim() : '']));
    };
    tidy(fields);
    others.forEach(tidy);
    // where to crop: the page straightens the photo with these (Claude only)
    const corners = cardCorners(fields.card_corners);
    delete fields.card_corners;
    const domain = companyDomain(fields.email, fields.website);
    const [contacts, companies] = await Promise.all([matchContacts(p, fields), matchCompanies(p, fields.company, domain)]);
    // the others are reviewed after the first is saved; the page looks up their matches then (/match),
    // when a company the first one created can be found
    return { scan_id: scanId, reader, fields, more_people: others, corners, company_domain: domain, matches: { contacts, companies } };
  });

  // ---- admin: Settings → Card scanner ----

  app.get('/v1/card-scans/settings', async (req) => {
    const p = req.principal!;
    if (!hasPermission(p, 'integrations', { write: false })) throw forbidden('card scanner settings need the Integrations permission');
    const s = await scanSettings();
    return settingsOut(s, await tesseractAvailable(), await loadScanFields());
  });

  // anthropic_key: a new key (checked with Anthropic before it is stored), or
  // null to remove it (which also switches the reader back to Tesseract).
  // extra_fields: the whole list of extra fields wanted (card-scan-fields.ts).
  app.put<{ Body: { reader?: unknown; anthropic_key?: unknown; extra_fields?: unknown } }>('/v1/card-scans/settings', async (req) => {
    const p = req.principal!;
    if (!hasPermission(p, 'integrations')) throw forbidden('card scanner settings need the Integrations permission');
    requireRecentSignIn(p);
    const b = req.body ?? {};
    const extraFields = b.extra_fields === undefined ? undefined : await checkScanFields(b.extra_fields);
    const cur = await scanSettings();
    const next = { reader: cur.reader };
    if (b.reader !== undefined) {
      if (b.reader !== 'tesseract' && b.reader !== 'claude') throw badRequest('reader must be "tesseract" or "claude"');
      next.reader = b.reader;
    }
    if (b.anthropic_key !== undefined) requireNotSandbox('anthropic_key');
    let keyChange: { sealed: Buffer | null; hint: string | null } | undefined;
    if (b.anthropic_key === null || b.anthropic_key === '') {
      keyChange = { sealed: null, hint: null };
      next.reader = 'tesseract';
    } else if (b.anthropic_key !== undefined) {
      const key = typeof b.anthropic_key === 'string' ? b.anthropic_key.trim() : '';
      if (!/^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(key)) throw badRequest('That does not look like an Anthropic API key (they start with sk-ant-).');
      if (!secretBoxReady()) throw new ApiError(503, 'The server cannot store secrets: MASTER_ENCRYPTION_KEY is not set.', 'not_configured');
      await checkKey(key);
      keyChange = { sealed: seal(key), hint: key.slice(-4) };
    }
    if (next.reader === 'claude' && !(keyChange ? keyChange.sealed : cur.key)) throw badRequest('Add an Anthropic API key before switching to Claude.');
    // An update, not an insert-or-update: Postgres checks the table's rule
    // (Claude needs a key) on the insert's own values first, which carry no
    // key when only the reader changes. Migration 0065 makes the row.
    const params = [next.reader, keyChange?.sealed ?? null, keyChange?.hint ?? null, p.actor, keyChange !== undefined];
    const { rowCount } = await pool.query(
      `update auth.card_scan_settings set reader = $1,
         anthropic_key = case when $5 then $2 else anthropic_key end,
         key_hint = case when $5 then $3 else key_hint end,
         updated_by = $4, updated_at = now()
       where id`,
      params
    );
    if (!rowCount) {
      await pool.query(
        'insert into auth.card_scan_settings (id, reader, anthropic_key, key_hint, updated_by) values (true, $1, $2, $3, $4)',
        params.slice(0, 4)
      );
    }
    if (extraFields) await saveScanFields(pool, extraFields, p.actor);
    await logEvent(req, 'settings.updated', {
      target: { type: 'setting', id: 'card_scanner' },
      details: {
        reader: next.reader,
        ...(keyChange ? { anthropic_key: keyChange.sealed ? 'replaced' : 'removed' } : {}),
        ...(extraFields ? { extra_fields: extraFields.map((f) => f.property) } : {})
      }
    });
    return settingsOut(await scanSettings(), await tesseractAvailable(), await loadScanFields());
  });

  // Looks up matches again after the person edits the details.
  app.post<{ Body: { email?: string; first_name?: string; last_name?: string; company?: string; website?: string } }>('/v1/card-scans/match', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const b = req.body ?? {};
    const fields = { email: clean(b.email), first_name: clean(b.first_name), last_name: clean(b.last_name) };
    const domain = companyDomain(fields.email, clean(b.website));
    const [contacts, companies] = await Promise.all([matchContacts(p, fields), matchCompanies(p, clean(b.company), domain)]);
    return { company_domain: domain, matches: { contacts, companies } };
  });

  app.post<{ Body: SaveBody }>('/v1/card-scans/save', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const out = await save(p, req.body ?? {});
    reply.code(out.created ? 201 : 200);
    return out;
  });
}
