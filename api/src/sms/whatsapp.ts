import type { FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { requireNotSandbox } from '../sandbox-mode.js';
import { requireVendor, STRICT_MODE } from '../strict-mode.js';
import { checkPhone } from '../phone.js';
import { isWhatsAppId, loadChannel } from './channels.js';
import { accountOf, INBOUND_PATH, loadSmsSettings, smsBaseUrl, STATUS_PATH } from './settings.js';
import { twilioJson, TwilioError, type TwilioAccount } from './twilio.js';

// WhatsApp through the Twilio account texting uses (docs/sms.md). Messages go
// through the same calls as texts, with "whatsapp:" before both numbers.

const PREFIX = 'whatsapp:';
export const toWhatsApp = (number: string): string => `${PREFIX}${number}`;
// Twilio's From and To of an incoming message
export const readAddress = (v: string): { channel: 'sms' | 'whatsapp'; number: string } =>
  (v.toLowerCase().startsWith(PREFIX) ? { channel: 'whatsapp', number: v.slice(PREFIX.length).trim() } : { channel: 'sms', number: v });

// ---- the 24 hours ------------------------------------------------------------------------

// WhatsApp takes free words only for 24 hours after the person's last message.
// Outside them a message must be a template Meta approved.
const WINDOW_MS = 24 * 60 * 60_000;
export const windowEnd = (lastIn: Date | null): Date | null => (lastIn ? new Date(lastIn.getTime() + WINDOW_MS) : null);
export async function windowFor(number: string, ours: string | null): Promise<Date | null> {
  const { rows } = await pool.query<{ at: Date | null }>(
    `select max(coalesce(sent_at, created_at)) as at from crm.pc_0069
     where from_number = $1 and direction[1] = 'inbound' and channel[1] = 'whatsapp' and ($2::text is null or to_number = $2)`, [number, ours]);
  return windowEnd(rows[0]?.at ?? null);
}

// ---- templates -----------------------------------------------------------------------------

export interface Template { sid: string; name: string; language: string | null; category: string | null; body: string; variables: { key: string; example: string }[] }

const contentBase = () => (process.env.TWILIO_API_URL ?? 'https://content.twilio.com').replace(/\/$/, '');
const messagingBase = () => (process.env.TWILIO_API_URL ?? 'https://messaging.twilio.com').replace(/\/$/, '');
const VARIABLE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

// One entry of Twilio's list, when it can be sent from here: approved, words
// only (no pictures of its own), nothing but its body to fill in.
export function readTemplate(raw: unknown): Template | null {
  const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const approval = (t.approval_requests ?? {}) as Record<string, unknown>;
  if (typeof t.sid !== 'string' || !/^HX[0-9a-f]{32}$/.test(t.sid) || String(approval.status).toLowerCase() !== 'approved') return null;
  const types = Object.values((t.types ?? {}) as Record<string, Record<string, unknown> | null>);
  if (types.some((x) => x && 'media' in x)) return null;
  const body = types.map((x) => x?.body).find((x): x is string => typeof x === 'string' && !!x);
  if (!body) return null;
  const examples = (t.variables ?? {}) as Record<string, unknown>;
  const inBody = [...new Set([...body.matchAll(VARIABLE)].map((m) => m[1]!))];
  // one used only elsewhere, such as in a button's link, has no box to fill it in
  if (Object.keys(examples).some((k) => !inBody.includes(k))) return null;
  return {
    sid: t.sid, name: String(t.friendly_name ?? '') || t.sid, language: typeof t.language === 'string' ? t.language : null,
    category: typeof approval.category === 'string' && approval.category ? approval.category : null, body,
    variables: inBody.map((key) => ({ key, example: String(examples[key] ?? '') }))
  };
}

// The words the contact gets
export const fillTemplate = (t: Template, values: Record<string, string>): string => t.body.replace(VARIABLE, (_, key: string) => values[key] ?? '');

export function templateValues(t: Template, given: unknown): Record<string, string> {
  if (given !== undefined && given !== null && (typeof given !== 'object' || Array.isArray(given))) throw badRequest('variables must be an object, like {"1": "Ana"}');
  const values = (given ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const { key } of t.variables) {
    const v = values[key];
    // Meta does not take line breaks in one
    const text = typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim() : '';
    if (!text) throw badRequest(`Fill in {{${key}}} of the template first.`);
    out[key] = text;
  }
  return out;
}

const KEEP_MS = 60_000;
let kept: { at: number; account: string; list: Template[] } | null = null;
export const forgetTemplates = () => { kept = null; };

export async function templates(account: TwilioAccount): Promise<Template[]> {
  if (STRICT_MODE) throw new ApiError(409, 'WhatsApp is off in Strict mode.', 'strict_mode');
  await requireVendor('twilio');
  if (kept && kept.account === account.accountSid && Date.now() - kept.at < KEEP_MS) return kept.list;
  try {
    const r = await twilioJson(account, 'GET', `${contentBase()}/v1/ContentAndApprovals?PageSize=1000`);
    const list = (Array.isArray(r.contents) ? r.contents : []).map(readTemplate).filter((t): t is Template => !!t).sort((a, b) => a.name.localeCompare(b.name));
    kept = { at: Date.now(), account: account.accountSid, list };
    return list;
  } catch (err) {
    throw new ApiError(502, `The WhatsApp templates could not be read from Twilio: ${(err as Error).message}`, 'twilio_unreachable');
  }
}

export async function templateToSend(account: TwilioAccount, raw: unknown): Promise<{ sid: string; variables: Record<string, string>; body: string; category: string | null }> {
  const t = (raw && typeof raw === 'object' ? raw : {}) as { sid?: unknown; variables?: unknown };
  if (typeof t.sid !== 'string') throw badRequest('template must be {"sid": "HX...", "variables": {...}}');
  const found = (await templates(account)).find((x) => x.sid === t.sid);
  if (!found) throw badRequest('This WhatsApp template was not found, is not approved yet, or cannot be sent from the CRM.');
  const variables = templateValues(found, t.variables);
  return { sid: found.sid, variables, body: fillTemplate(found, variables), category: found.category };
}

export const isMarketing = (category: string | null): boolean => category?.toUpperCase() === 'MARKETING';
// Meta delivers no marketing templates to people in the United States
export const inUnitedStates = (to: string): boolean => (isWhatsAppId(to) ? to.startsWith('US.') : checkPhone(to).region === 'US');

// ---- who may be written to first ---------------------------------------------------------------

// Meta wants a yes before the first message. Someone who wrote first needs no
// other. Their number or ID, as in from_number.
export async function wroteFirst(addresses: string[]): Promise<boolean> {
  const { rows } = await pool.query(
    "select 1 from crm.pc_0069 where from_number = any ($1) and direction[1] = 'inbound' and channel[1] = 'whatsapp' limit 1", [addresses]);
  return !!rows[0];
}

// ---- the sender's webhook -------------------------------------------------------------------

export type SenderState = 'ok' | 'missing' | 'not_found' | 'offline';
interface Sender { sid?: string; status?: string; sender_id?: string; webhook?: Record<string, unknown> | null; properties?: { quality_rating?: unknown } | null }

export async function findSender(account: TwilioAccount, number: string): Promise<Sender | null> {
  let url: string | null = `${messagingBase()}/v2/Channels/Senders?Channel=whatsapp&PageSize=100`;
  for (let pages = 0; url && pages < 10; pages++) {
    const r: Record<string, unknown> = await twilioJson(account, 'GET', url);
    const found = (Array.isArray(r.senders) ? r.senders as Sender[] : []).find((s) => s.sender_id === toWhatsApp(number));
    if (found) return found;
    const next: unknown = (r.meta as { next_page_url?: unknown } | undefined)?.next_page_url;
    // the sign-in goes along, so only ever back to Twilio
    url = typeof next === 'string' && next.startsWith(`${messagingBase()}/`) ? next : null;
  }
  return null;
}

const inboundUrl = (req: FastifyRequest) => `${smsBaseUrl(req)}${INBOUND_PATH}`;

// Null: not set up, or Twilio could not be asked
export async function senderState(req: FastifyRequest): Promise<SenderState | null> {
  const account = accountOf(await loadSmsSettings());
  const { number } = await loadChannel('whatsapp');
  if (!account || !number || STRICT_MODE) return null;
  try {
    const s = await findSender(account, number);
    if (!s) return 'not_found';
    if (!String(s.status ?? '').toUpperCase().startsWith('ONLINE')) return 'offline';
    return s.webhook?.callback_url === inboundUrl(req) ? 'ok' : 'missing';
  } catch {
    return null;
  }
}

export async function connectSender(req: FastifyRequest): Promise<void> {
  requireNotSandbox('sms');
  const account = accountOf(await loadSmsSettings());
  const { number } = await loadChannel('whatsapp');
  if (!account || !number) throw badRequest('Save the Twilio account and the WhatsApp number first.');
  const url = inboundUrl(req);
  if (!url.startsWith('https://')) throw badRequest('Twilio can only reach the CRM at a public https address.');
  if (STRICT_MODE) throw new ApiError(409, 'WhatsApp is off in Strict mode.', 'strict_mode');
  await requireVendor('twilio');
  try {
    const s = await findSender(account, number);
    if (!s?.sid) throw new ApiError(400, `${number} is not a WhatsApp sender on this Twilio account yet. Register it in the Twilio Console under WhatsApp senders.`, 'twilio_number_missing');
    // what else is set on it (a fallback address) stays
    const webhook = { ...Object.fromEntries(Object.entries(s.webhook ?? {}).filter(([, v]) => v)), callback_url: url, callback_method: 'POST', status_callback_url: `${smsBaseUrl(req)}${STATUS_PATH}`, status_callback_method: 'POST' };
    await twilioJson(account, 'POST', `${messagingBase()}/v2/Channels/Senders/${encodeURIComponent(s.sid)}`, { webhook });
  } catch (err) {
    if (err instanceof TwilioError) throw new ApiError(502, `Twilio did not take the change: ${err.message}`, 'twilio_failed');
    throw err;
  }
}
