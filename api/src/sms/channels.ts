import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { entriesOf } from '../multi-values.js';
import { checkPhone } from '../phone.js';
import { requireNotSandbox, SANDBOX_MODE } from '../sandbox-mode.js';
import { STRICT_MODE } from '../strict-mode.js';
import { accountOf, loadSmsSettings, northAmerican, smsReady, type SmsSettings } from './settings.js';

// What a message goes through: SMS, WhatsApp (the same Twilio account, its own
// number) or Signal (signal.ts). All of them are sms_messages records with a
// channel (migration 0264, docs/sms.md, "WhatsApp and Signal").

export const CHANNELS = ['sms', 'whatsapp', 'signal'] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_NAMES: Record<Channel, string> = { sms: 'SMS', whatsapp: 'WhatsApp', signal: 'Signal' };
export const isChannel = (v: unknown): v is Channel => typeof v === 'string' && (CHANNELS as readonly string[]).includes(v);
// texts from before channels have none
export const channelOf = (v: unknown): Channel => (isChannel(v) ? v : 'sms');
export function readChannel(v: unknown): Channel {
  if (v === undefined || v === null || v === '') return 'sms';
  if (!isChannel(v)) throw badRequest(`channel must be ${CHANNELS.join(', ')}`);
  return v;
}

// contacts' opt-out property of each channel
export const OPT_OUT: Record<Channel, string> = { sms: 'sms_opt_out', whatsapp: 'whatsapp_opt_out', signal: 'signal_opt_out' };

// ---- settings ----------------------------------------------------------------------

export interface ChannelSettings { enabled: boolean; number: string | null; account_id: string | null; last_event_id: string | null; registered_here: boolean; quality: string | null; checked_at: Date | null; paused: string | null; paused_reason: string | null; client_version: string | null; client_newest: string | null; client_behind_since: Date | null; client_refused: string | null }
export interface AllChannels { sms: SmsSettings; whatsapp: ChannelSettings; signal: ChannelSettings }

const NONE: ChannelSettings = { enabled: false, number: null, account_id: null, last_event_id: null, registered_here: false, quality: null, checked_at: null, paused: null, paused_reason: null, client_version: null, client_newest: null, client_behind_since: null, client_refused: null };
export async function loadChannel(channel: 'whatsapp' | 'signal'): Promise<ChannelSettings> {
  const { rows } = await pool.query<ChannelSettings>('select enabled, number, account_id, last_event_id, registered_here, quality, checked_at, paused, paused_reason, client_version, client_newest, client_behind_since, client_refused from auth.message_channels where channel = $1', [channel]);
  return rows[0] ?? NONE;
}
export async function loadChannels(): Promise<AllChannels> {
  const [sms, whatsapp, signal] = await Promise.all([loadSmsSettings(), loadChannel('whatsapp'), loadChannel('signal')]);
  return { sms, whatsapp, signal };
}

// Where signal-cli listens, from the install's .env and never from the
// browser: the API calls whatever address stands here.
export const signalUrl = (): string | null => (process.env.PCRM_SIGNAL_URL ?? '').trim().replace(/\/+$/, '') || null;

// What it still needs, in words. Neither may be used in Strict mode: Meta and
// Signal are not covered by the agreement with Twilio.
export function missingFor(channel: Channel, s: AllChannels): string[] {
  if (channel === 'sms') return smsReady(s.sms) ? [] : ['text messages to be set up'];
  if (STRICT_MODE) return ['Strict mode to be off'];
  if (SANDBOX_MODE) return ['a CRM that is not the sandbox'];
  const out: string[] = [];
  if (channel === 'whatsapp') {
    if (!accountOf(s.sms)) out.push('the Twilio Account SID and Auth Token');
    if (!s.whatsapp.number) out.push('a WhatsApp number');
  } else {
    if (!signalUrl()) out.push('signal-cli on the server (PCRM_SIGNAL_URL)');
    if (!s.signal.account_id && !s.signal.number) out.push('a linked Signal account');
  }
  if (!s[channel].enabled) out.push(`${CHANNEL_NAMES[channel]} to be turned on`);
  return out;
}
export const channelReady = (channel: Channel, s: AllChannels): boolean => missingFor(channel, s).length === 0;

export async function saveChannel(p: Principal, channel: 'whatsapp' | 'signal', b: Record<string, unknown>): Promise<void> {
  requireNotSandbox('sms');
  const all = await loadChannels();
  const next = { ...all[channel] };
  if (b.number !== undefined) {
    if (channel === 'signal') throw badRequest('The Signal number comes from the linked account.');
    if (b.number === null || b.number === '') next.number = null;
    else {
      const c = checkPhone(String(b.number));
      if (!c.valid || !c.e164) throw badRequest('The WhatsApp number: this is not a valid phone number.');
      next.number = c.e164;
    }
  }
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') throw badRequest('enabled must be true or false');
    next.enabled = b.enabled;
  }
  // removing something it needs turns it off
  const gaps = missingFor(channel, { ...all, [channel]: { ...next, enabled: true } });
  if (gaps.length) {
    if (b.enabled === true) throw badRequest(`${CHANNEL_NAMES[channel]} still needs ${gaps.join(', ')}.`);
    next.enabled = false;
  }
  // what was wrong with another number says nothing about this one
  if (next.number !== all[channel].number) {
    await pool.query('update auth.message_channels set sender_status = null, quality = null, checked_at = null, paused = null, paused_reason = null, paused_at = null where channel = $1', [channel]);
  }
  await pool.query('update auth.message_channels set enabled = $2, number = $3, updated_by = $4, updated_at = now() where channel = $1', [channel, next.enabled, next.number, p.actor]);
}

// ---- a contact's addresses -----------------------------------------------------------

// shared_with: the other active contacts with this number that the reader may see.
// first_text: nothing was texted to it yet, so how to opt out is added (checkText)
// window_until: WhatsApp takes free words until then (whatsapp.ts), null when it takes none
export interface ContactNumber { value: string; label: string | null; ok: boolean; reason: string | null; shared_with?: { id: string; name: string | null }[]; first_text?: boolean; window_until?: string | null }

export const isSignalId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);

// How Twilio names someone who hides their number behind a WhatsApp username:
// their country and an ID that is theirs with this business only
export const isWhatsAppId = (v: unknown): v is string => typeof v === 'string' && /^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/.test(v);

// Which numbers a channel reaches: SMS only the US and Canada, the others any
export function numberFor(channel: Channel, input: string): { ok: true; e164: string } | { ok: false; reason: string } {
  if (channel === 'sms') return northAmerican(input);
  if (channel === 'whatsapp' && isWhatsAppId(input.trim())) return { ok: true, e164: input.trim() };
  const c = checkPhone(input);
  return c.valid && c.e164 ? { ok: true, e164: c.e164 } : { ok: false, reason: 'This is not a valid phone number.' };
}

// ids: for someone who hides their number on Signal or WhatsApp
export function contactNumbers(phone: unknown, channel: Channel = 'sms', ids: { signal_id?: string | null; whatsapp_id?: string | null } = {}): ContactNumber[] {
  const out: ContactNumber[] = [];
  for (const e of entriesOf(phone)) {
    const n = numberFor(channel, e.value);
    const value = n.ok ? n.e164 : e.value;
    if (out.some((x) => x.value === value)) continue;
    out.push({ value, label: e.label ?? null, ok: n.ok, reason: n.ok ? null : n.reason });
  }
  const id = ids.signal_id?.trim().toLowerCase();
  if (channel === 'signal' && isSignalId(id)) out.push({ value: id, label: 'Signal ID', ok: true, reason: null });
  const wa = ids.whatsapp_id?.trim();
  if (channel === 'whatsapp' && isWhatsAppId(wa)) out.push({ value: wa, label: 'WhatsApp ID', ok: true, reason: null });
  return out;
}

// ---- which channel the message box starts on ---------------------------------------------

export interface ChannelUse { channel: Channel; last_in: Date | null; last_out: Date | null }

// The one they prefer, else the one they wrote on last, else the one last used
// to write to them, else SMS. usable: what can be sent on right now, in order.
export function startingChannel(usable: Channel[], preferred: Channel | null, use: ChannelUse[]): Channel {
  if (preferred && usable.includes(preferred)) return preferred;
  const newest = (key: 'last_in' | 'last_out') => use.filter((u) => u[key] && usable.includes(u.channel)).sort((a, b) => b[key]!.getTime() - a[key]!.getTime())[0]?.channel;
  return newest('last_in') ?? newest('last_out') ?? usable[0] ?? 'sms';
}

export const notReady = (channel: Channel, s: AllChannels) =>
  new ApiError(503, `${CHANNEL_NAMES[channel]} is not set up yet. It needs ${missingFor(channel, s).join(', ')} (Settings > Text messages).`, 'sms_not_configured');
