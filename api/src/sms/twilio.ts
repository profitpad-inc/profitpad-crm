import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../errors.js';

// The few Twilio calls texting and calling (../calling) need, over plain HTTP (no SDK). The account's
// Auth Token signs in and is also what Twilio signs its webhook calls with.

export interface TwilioAccount { accountSid: string; authToken: string }

const TIMEOUT_MS = 15_000;
// the settings page waits for these
const STATUS_TIMEOUT_MS = 6_000;
const messagingBase = () => (process.env.TWILIO_API_URL ?? 'https://messaging.twilio.com').replace(/\/$/, '');
const apiBase = () => (process.env.TWILIO_API_URL ?? 'https://api.twilio.com').replace(/\/$/, '');
const authHeader = (a: TwilioAccount) => `Basic ${Buffer.from(`${a.accountSid}:${a.authToken}`).toString('base64')}`;

// What went wrong, in words for the person texting. Twilio's own message is
// used for every code that is not here.
const REASONS: Record<number, string> = {
  21211: 'This is not a phone number Twilio can text.',
  21408: 'Your Twilio account is not allowed to text this country. Turn it on in Twilio under Messaging > Settings > Geo permissions.',
  21608: 'Twilio trial accounts can only text numbers verified in Twilio. Upgrade the Twilio account.',
  21610: 'This person replied STOP, so Twilio does not deliver texts to them. They can text START to your number to opt back in.',
  21614: 'This number cannot receive texts.',
  30003: 'The phone is off or out of reach.',
  30004: 'The carrier or the person blocks texts from your number.',
  30005: 'This number does not exist or is no longer in service.',
  30006: 'This is a landline, or its carrier cannot receive texts.',
  30007: 'The carrier filtered this text as unwanted.',
  30034: 'Your Twilio number is not registered to text US numbers yet (A2P 10DLC registration).',
  63003: 'WhatsApp could not find this number. They may not use WhatsApp.',
  63007: 'The WhatsApp number in Settings > Text messages is not a WhatsApp sender on your Twilio account.',
  63016: 'WhatsApp only takes a template here: more than 24 hours have passed since their last message.',
  63051: 'Meta locked the WhatsApp number or its account. WhatsApp templates are paused until an admin looks at it in Settings > Text messages.',
  63112: 'Meta disabled the WhatsApp business account. WhatsApp templates are paused until an admin looks at it in Settings > Text messages.',
  63049: 'Meta chose not to deliver this template. It does not deliver marketing templates to US numbers.'
};

export function reasonFor(code: unknown, message?: unknown): string {
  const n = Number(code);
  const known = REASONS[n];
  if (known) return known;
  const text = typeof message === 'string' && message.trim() ? message.trim().slice(0, 400) : 'Twilio could not deliver this text.';
  return Number.isInteger(n) && n > 0 ? `${text} (Twilio error ${n})` : text;
}

export class TwilioError extends Error {
  constructor(message: string, readonly status: number, readonly code: number | null) {
    super(message);
  }
}

type Form = Record<string, string | string[]>; // a list repeats the field
type Method = 'GET' | 'POST' | 'DELETE';
export const call = (a: TwilioAccount, method: Method, path: string, form?: Form, timeout?: number) =>
  request(a, method, `${apiBase()}/2010-04-01/Accounts/${encodeURIComponent(a.accountSid)}${path}`, form, timeout);

// Twilio's newer addresses take and give JSON
export const twilioJson = (a: TwilioAccount, method: Method, url: string, body?: unknown) =>
  request(a, method, url, undefined, STATUS_TIMEOUT_MS, body);

async function request(a: TwilioAccount, method: Method, url: string, form?: Form, timeout = TIMEOUT_MS, json?: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  let data: Record<string, unknown> | null;
  try {
    res = await fetch(url, {
      method,
      headers: { authorization: authHeader(a), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : json !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: json !== undefined ? JSON.stringify(json) : form ? new URLSearchParams(Object.entries(form).flatMap(([k, v]) => [v].flat().map((x) => [k, x]))).toString() : undefined,
      signal: AbortSignal.timeout(timeout)
    });
    data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  } catch {
    throw new TwilioError('Twilio did not answer.', 0, null);
  }
  if (!res.ok) {
    const code = Number(data?.code) || null;
    throw new TwilioError(reasonFor(code, data?.message), res.status, code);
  }
  return data ?? {};
}

// Checks the Account SID and Auth Token by reading the account.
export async function checkAccount(a: TwilioAccount): Promise<void> {
  try {
    await call(a, 'GET', '.json');
  } catch (err) {
    if (err instanceof TwilioError && (err.status === 401 || err.status === 403 || err.status === 404)) {
      throw new ApiError(400, 'Twilio did not accept this Account SID and Auth Token. Copy both from the Twilio Console home page.', 'twilio_rejected');
    }
    throw new ApiError(502, `Could not check the account with Twilio: ${(err as Error).message}`, 'twilio_unreachable');
  }
}

// What became of a text. Null: Twilio does not have it (any more).
export async function messageStatus(a: TwilioAccount, sid: string): Promise<{ status: string; errorCode: string; errorMessage: string; at: Date | null } | null> {
  try {
    const r = await call(a, 'GET', `/Messages/${encodeURIComponent(sid)}.json`);
    const at = new Date(String(r.date_updated ?? ''));
    return { status: String(r.status ?? ''), errorCode: String(r.error_code ?? ''), errorMessage: String(r.error_message ?? ''), at: Number.isNaN(at.getTime()) ? null : at };
  } catch (err) {
    if (err instanceof TwilioError && err.status === 404) return null;
    throw err;
  }
}

export async function sendMessage(a: TwilioAccount, m: { to: string; from: string | null; serviceSid: string | null; body: string; mediaUrls?: string[]; statusCallback: string | null; template?: { sid: string; variables: Record<string, string> } | null }): Promise<{ sid: string; status: string }> {
  const form: Form = { To: m.to };
  // a WhatsApp template: Twilio puts the words together itself, and takes no others with it
  if (m.template) {
    form.ContentSid = m.template.sid;
    if (Object.keys(m.template.variables).length) form.ContentVariables = JSON.stringify(m.template.variables);
  } else if (m.body) form.Body = m.body;
  if (m.mediaUrls?.length) form.MediaUrl = m.mediaUrls;
  if (m.from) form.From = m.from;
  if (m.serviceSid) form.MessagingServiceSid = m.serviceSid;
  if (m.statusCallback) form.StatusCallback = m.statusCallback;
  const r = await call(a, 'POST', '/Messages.json', form);
  return { sid: String(r.sid ?? ''), status: String(r.status ?? 'queued') };
}

// Where incoming texts go now. A Messaging Service with
// use_inbound_webhook_on_number off sends them to its own address instead of
// the number's. An address of null: Twilio does not pass them on.
export interface InboundSetup {
  number: { url: string | null } | null; // null: no number saved, or not on this account
  service: { url: string | null; uses_number: boolean } | null; // null: no Messaging Service saved
}
// ok: they come to the CRM. number_missing: the saved number is not on this
// account. service: the Messaging Service sends them elsewhere or nowhere.
// unknown: a Messaging Service that leaves it to its numbers, with none saved here.
export type InboundState = 'ok' | 'missing' | 'number_missing' | 'service' | 'unknown';

export function inboundState(s: InboundSetup, hasNumber: boolean, want: string): InboundState {
  if (hasNumber && !s.number) return 'number_missing';
  if (s.service && !s.service.uses_number) return s.service.url === want ? 'ok' : 'service';
  if (!s.number) return 'unknown';
  return s.number.url === want ? 'ok' : 'missing';
}

export async function inboundSetup(a: TwilioAccount, number: string | null, serviceSid: string | null): Promise<InboundSetup> {
  const [list, service] = await Promise.all([
    number ? call(a, 'GET', `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(number)}`, undefined, STATUS_TIMEOUT_MS) : null,
    serviceSid ? request(a, 'GET', `${messagingBase()}/v1/Services/${encodeURIComponent(serviceSid)}`, undefined, STATUS_TIMEOUT_MS) : null
  ]);
  const found = (Array.isArray(list?.incoming_phone_numbers) ? list.incoming_phone_numbers as { phone_number?: string; sms_url?: string | null }[] : [])
    .find((n) => n.phone_number === number);
  return {
    number: found ? { url: found.sms_url || null } : null,
    service: service ? { url: (service.inbound_request_url as string | null) || null, uses_number: service.use_inbound_webhook_on_number === true } : null
  };
}

// The Messaging Service's A2P 10DLC campaign, which texting US numbers needs.
export type UsRegistration = 'verified' | 'in_review' | 'failed' | 'none';
export function usRegistrationOf(list: unknown): UsRegistration {
  const all = (Array.isArray(list) ? list as { campaign_status?: unknown }[] : []).map((c) => String(c.campaign_status ?? '').toUpperCase());
  if (!all.length) return 'none';
  if (all.includes('VERIFIED')) return 'verified';
  return all.every((c) => c === 'FAILED') ? 'failed' : 'in_review';
}
export async function usRegistration(a: TwilioAccount, serviceSid: string): Promise<UsRegistration> {
  const r = await request(a, 'GET', `${messagingBase()}/v1/Services/${encodeURIComponent(serviceSid)}/Compliance/Usa2p`, undefined, STATUS_TIMEOUT_MS);
  return usRegistrationOf(r.compliance);
}

// Points a number's incoming texts at the CRM.
export async function setNumberWebhook(a: TwilioAccount, number: string, url: string): Promise<void> {
  const list = await call(a, 'GET', `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(number)}`);
  const found = (Array.isArray(list.incoming_phone_numbers) ? list.incoming_phone_numbers as { sid?: string; phone_number?: string }[] : [])
    .find((n) => n.phone_number === number);
  if (!found?.sid) throw new ApiError(400, `${number} is not a number on this Twilio account.`, 'twilio_number_missing');
  await call(a, 'POST', `/IncomingPhoneNumbers/${encodeURIComponent(found.sid)}.json`, { SmsUrl: url, SmsMethod: 'POST' });
}

// ---- calling ----------------------------------------------------------------------------

export interface TwilioNumber { sid: string; phone_number: string; voice: boolean; voice_url: string | null; app: string | null; trunk: string | null }
export async function findNumber(a: TwilioAccount, number: string): Promise<TwilioNumber | null> {
  const list = await call(a, 'GET', `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(number)}`, undefined, STATUS_TIMEOUT_MS);
  const n = (Array.isArray(list.incoming_phone_numbers) ? list.incoming_phone_numbers as Record<string, unknown>[] : []).find((x) => x.phone_number === number);
  if (!n) return null;
  return {
    sid: String(n.sid), phone_number: number, voice: (n.capabilities as { voice?: boolean } | undefined)?.voice !== false,
    voice_url: (n.voice_url as string | null) || null, app: (n.voice_application_sid as string | null) || null, trunk: (n.trunk_sid as string | null) || null
  };
}

// Points a number's incoming calls at the CRM. An application or a trunk on
// the number would be used instead of the address, so both are taken off.
export async function setNumberVoice(a: TwilioAccount, sid: string, url: string, statusUrl: string): Promise<void> {
  await call(a, 'POST', `/IncomingPhoneNumbers/${encodeURIComponent(sid)}.json`,
    { VoiceApplicationSid: '', TrunkSid: '', VoiceUrl: url, VoiceMethod: 'POST', StatusCallback: statusUrl, StatusCallbackMethod: 'POST' });
}

// Media sits behind the account's sign-in. Only ever fetched from Twilio: the
// address came in on a webhook. fetch drops the sign-in when Twilio redirects
// to its file store on another host.
export function isTwilioMedia(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'api.twilio.com' && !u.port && !u.username;
  } catch {
    return false;
  }
}

const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
// A file of any size, as it arrives
export async function mediaStream(a: TwilioAccount, url: string): Promise<AsyncIterable<Uint8Array>> {
  if (!isTwilioMedia(url)) throw new Error('not a Twilio file');
  const res = await fetch(url, { headers: { authorization: authHeader(a) }, signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`Twilio did not return the recording (${res.status})`);
  return res.body as unknown as AsyncIterable<Uint8Array>;
}

// why: gone or too_big, when asking again would not help
export class MediaError extends ApiError {
  constructor(public why: 'gone' | 'too_big' | null) {
    super(502, 'Twilio did not return this attachment.', 'twilio_unreachable');
  }
}

export async function fetchMedia(a: TwilioAccount, url: string): Promise<Buffer> {
  if (!isTwilioMedia(url)) throw new ApiError(404, 'This attachment cannot be opened.', 'not_found');
  let bytes: Buffer;
  try {
    const res = await fetch(url, { headers: { authorization: authHeader(a) }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 404 || res.status === 410) throw new MediaError('gone');
    if (!res.ok || !res.body) throw new Error(`status ${res.status}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += c.length;
      if (size > MAX_MEDIA_BYTES) throw new MediaError('too_big');
      chunks.push(c);
    }
    bytes = Buffer.concat(chunks);
  } catch (err) {
    throw err instanceof MediaError ? err : new MediaError(null);
  }
  return bytes;
}

// X-Twilio-Signature: the full address Twilio called, then every form field
// sorted by name as name+value, HMAC-SHA1 with the Auth Token, in base64.
export function signatureFor(authToken: string, url: string, params: Record<string, string>): string {
  const text = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return createHmac('sha1', authToken).update(Buffer.from(text, 'utf8')).digest('base64');
}

export function signatureOk(authToken: string | null, url: string, params: Record<string, string>, given: unknown): boolean {
  if (!authToken || typeof given !== 'string') return false;
  const want = Buffer.from(signatureFor(authToken, url, params));
  const got = Buffer.from(given);
  return want.length === got.length && timingSafeEqual(want, got);
}
