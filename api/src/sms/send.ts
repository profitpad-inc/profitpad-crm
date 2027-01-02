import type pg from 'pg';
import { pool, withTx, type Db } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { propertyAccess, recordFilter, requireObjectPermission, requireScope, type Principal } from '../auth.js';
import { makeFilePublic, mediaToText, pdfsToText, readFileBytes, textMediaLink, withPdfLinks } from '../files.js';
import { assertAccessible, canEditRecord, objectForWrite, visibleProperties } from '../records.js';
import { getObject, type ObjectDef } from '../registry.js';
import { requireNotSandboxAutomation, SANDBOX_MODE, sandboxText, sandboxTextRules } from '../sandbox-mode.js';
import { requireVendor } from '../strict-mode.js';
import { fillSurveyLinks } from '../survey-links.js';
import {
  channelOf, channelReady, CHANNEL_NAMES, CHANNELS, contactNumbers, isWhatsAppId, loadChannels, notReady, numberFor, OPT_OUT, readChannel, startingChannel,
  type AllChannels, type Channel, type ChannelUse, type ContactNumber
} from './channels.js';
import { recordWhatsAppConsent } from './consent.js';
import { noteWhatsAppError } from './whatsapp-health.js';
import { asksToStop, saysHowToStop, STOP_LINE, withStopLine } from './opt-out.js';
import { accountOf, loadSmsSettings, missingSettings, northAmerican, smsBaseUrl, smsReady, STATUS_PATH } from './settings.js';
import { sendSignal, SignalError, type SignalMessage, type SignalReceipt } from './signal.js';
import { reasonFor, sendMessage, TwilioError } from './twilio.js';
import { inUnitedStates, isMarketing, readAddress, templateToSend, toWhatsApp, windowFor, wroteFirst } from './whatsapp.js';

export { contactNumbers, type ContactNumber };

// Texts with contacts through Twilio (docs/sms.md), and their WhatsApp and
// Signal messages (channels.ts): each one is an
// sms_messages record (pc_0069, migration 0207) associated with its contact.
// Its properties are read only, so only this file writes them.

export const MAX_BODY = 1600;
// Twilio's limits for one text: ten attachments, 5 MB in all with the words
export const MAX_MEDIA = 10;
export const MAX_MEDIA_BYTES = 4_900_000;
// files.ts allows a PDF as much
const MAX_SIGNAL_FILE_BYTES = 25_000_000;
const FILES = 'pc_0050';
const CONTACTS = 'pc_0010';
const TEXTS = 'pc_0069';

export interface SmsMessage {
  id: string;
  channel: Channel;
  direction: 'inbound' | 'outbound';
  // null when the reader's role hides it, as for the fields below
  body: string | null;
  status: 'queued' | 'sent' | 'delivered' | 'failed' | 'received';
  error: string | null;
  from_number: string | null;
  to_number: string | null;
  sent_at: string;
  delivered_at: string | null;
  read_at: string | null;
  sender: { id: string; name: string | null } | null;
  // file_id: its CRM file, for one that was sent or is saved
  media: { index: number; content_type: string; file_id?: string }[];
}

// url: at Twilio (incoming). file_id: a CRM file (sent from here, or an
// incoming one once it is saved, save-media.ts). unsaved: why it could not be
export type StoredMedia = { content_type: string } & ({ url: string; file_id?: undefined; unsaved?: 'gone' | 'too_big' } | { file_id: string; url?: string; unsaved?: undefined });
export function mediaOf(raw: unknown): StoredMedia[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((m): m is StoredMedia => !!m && (typeof m.url === 'string' || typeof m.file_id === 'string') && typeof m.content_type === 'string') : [];
  } catch {
    return [];
  }
}

// Pictures that came in as HEIC or WebP are shown as JPEG, a phone's voice
// notes (Ogg from WhatsApp, AAC from Signal) play as MP3 and its videos as MP4 (routes.ts). Null: shown as it came
export function convertedType(type: string): 'image/jpeg' | 'audio/mpeg' | 'video/mp4' | null {
  const t = type.trim().toLowerCase();
  if (/^image\/(hei[cf](-sequence)?|webp)$/.test(t)) return 'image/jpeg';
  if (/^video\/(3gpp2?|quicktime)$/.test(t)) return 'video/mp4';
  return /^audio\/(x-)?(amr(-[nw]b)?|3gpp2?|aac|ogg|opus)(\s*;.*)?$/.test(t) ? 'audio/mpeg' : null;
}

const COLUMNS = `t.pc_0069_id as id, t.channel[1] as channel, t.direction[1] as direction, t.body, t.status[1] as status, t.error, t.from_number, t.to_number,
  coalesce(t.sent_at, t.created_at) as sent_at, t.created_at, t.delivered_at, t.read_at, t.media, t.owner[1] as owner,
  (select coalesce(nullif(btrim(u.name), ''), nullif(btrim(concat_ws(' ', u.first_name, u.last_name)), '')) from crm.pc_0000 u where u.pc_0000_id = t.owner[1]) as owner_name`;

// What of a text the reader's role shows. Hiding a contact's phone property
// hides their number on the texts too. direction and status are always given:
// the conversation cannot be drawn without them.
interface Shown { text: (property: string) => boolean; phone: boolean }
export async function shownTo(p: Principal): Promise<Shown> {
  const texts = new Set(visibleProperties(await getObject('sms_messages'), p).map((x) => x.api_name));
  return { text: (property) => texts.has(property), phone: visibleProperties(await getObject('contacts'), p).some((x) => x.api_name === 'phone') };
}

export function messageOut(r: Record<string, unknown>, shown: Shown): SmsMessage {
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);
  const outbound = r.direction === 'outbound';
  const see = (property: string, v: unknown) => (shown.text(property) ? v : null) as string | null ?? null;
  return {
    id: String(r.id), channel: channelOf(r.channel), direction: outbound ? 'outbound' : 'inbound', body: shown.text('body') ? String(r.body ?? '') : null, status: r.status as SmsMessage['status'],
    error: see('error', r.error), from_number: outbound || shown.phone ? see('from_number', r.from_number) : null, to_number: !outbound || shown.phone ? see('to_number', r.to_number) : null,
    sent_at: iso(shown.text('sent_at') ? r.sent_at : r.created_at)!, delivered_at: iso(see('delivered_at', r.delivered_at)), read_at: iso(see('read_at', r.read_at)),
    // an incoming text's owner is the contact's owner, not who wrote it
    sender: outbound && r.owner && shown.text('owner') ? { id: String(r.owner), name: (r.owner_name as string | null) ?? null } : null,
    media: mediaOf(see('media', r.media)).map((m, index) => ({ index, content_type: (!m.file_id && convertedType(m.content_type)) || m.content_type, ...(m.file_id ? { file_id: m.file_id } : {}) }))
  };
}

async function readMessage(db: Db, p: Principal, id: string): Promise<SmsMessage> {
  const { rows } = await db.query(`select ${COLUMNS} from crm.pc_0069 t where t.pc_0069_id = $1`, [id]);
  if (!rows[0]) throw new ApiError(404, 'This text message was not found.', 'not_found');
  return messageOut(rows[0], await shownTo(p));
}

// Tells open pages of the contacts, and of the others with this number (they
// show the same texts), to read them again (live.ts). Sent when the
// transaction commits. At most 100: a notice holds 8000 bytes.
export async function notifyContacts(c: Db, ids: string[], number: string | null, actor: string): Promise<void> {
  const contactIds = [...new Set([...ids, ...(number ? (await contactsWithNumber(c, number)).map((x) => x.id) : [])])].slice(0, 100);
  if (contactIds.length) await c.query("select pg_notify('record_changes', $1)", [JSON.stringify({ c: contactIds.map((id) => [CONTACTS, id, actor]) })]);
}

const contactsOf = async (c: Db, messageId: string): Promise<string[]> =>
  (await c.query('select other_record_id as id from crm.associations_both where object_type_id = $1 and record_id = $2 and other_object_type_id = $3', [TEXTS, messageId, CONTACTS]))
    .rows.map((r) => r.id as string);

const shortName = (body: string): string => {
  const t = body.replace(/\s+/g, ' ').trim();
  return !t ? 'Text message' : t.length > 60 ? `${t.slice(0, 59).trimEnd()}…` : t;
};

// For someone whose role hides the phone property: one entry that says only
// whether the contact can be texted. Sent back as "to", it is the number
// checkText picks by itself.
export const HIDDEN_NUMBER = 'hidden';
export function hiddenNumbers(numbers: ContactNumber[]): ContactNumber[] {
  const n = numbers.find((x) => x.ok) ?? numbers[0];
  return n ? [{ value: HIDDEN_NUMBER, label: null, ok: n.ok, reason: n.reason, ...(n.first_text === undefined ? {} : { first_text: n.first_text }), ...(n.window_until === undefined ? {} : { window_until: n.window_until }) }] : [];
}

// ---- reading a contact's texts ------------------------------------------------------

function decodeCursor(s: string): [string, string] {
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString()) as unknown;
    if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'string') && !Number.isNaN(Date.parse(v[0]))) return v as [string, string];
  } catch {
    // falls through to the error
  }
  throw badRequest('invalid "before" cursor');
}

export const mayCreate = (p: Principal) => (p.scopes.has('admin') || p.scopes.has('write')) && (!p.permissions || p.permissions.objects.get(TEXTS)?.create === true);

export async function contactRow(p: Principal, id: string) {
  const contacts = await getObject('contacts');
  requireObjectPermission(p, contacts, 'read');
  await assertAccessible(pool, contacts, p, [id]);
  const { rows } = await pool.query(`select phone, coalesce(sms_opt_out[1] = 'true', false) as sms_out, coalesce(whatsapp_opt_out[1] = 'true', false) as whatsapp_out,
    coalesce(signal_opt_out[1] = 'true', false) as signal_out, signal_id, whatsapp_id, coalesce(whatsapp_opt_in[1] = 'true', false) as whatsapp_in, message_channel[1] as preferred, coalesce(sms_stop_asked[1] = 'true', false) as stop_asked, record_status from crm.pc_0010 where pc_0010_id = $1`, [id]);
  const r = rows[0] as { phone: unknown; sms_out: boolean; whatsapp_out: boolean; signal_out: boolean; signal_id: string | null; whatsapp_id: string | null; whatsapp_in: boolean; preferred: string | null; stop_asked: boolean; record_status: string };
  return {
    phone: r.phone, signal_id: r.signal_id, whatsapp_id: r.whatsapp_id, whatsapp_in: r.whatsapp_in, preferred: r.preferred ? channelOf(r.preferred) : null, stop_asked: r.stop_asked, record_status: r.record_status,
    opted_out: { sms: r.sms_out, whatsapp: r.whatsapp_out, signal: r.signal_out } as Record<Channel, boolean>
  };
}

// The texts with the numbers of the contacts in `people` (a query or CTE with
// id and phone) that are on another contact who has the number now: contacts
// with one number share its conversation. Rows are contact_id, text_id. A text
// on a contact the reader may not see is left out (access is for alias s).
const sharedTexts = (people: string, access: string) => `
  select p.id as contact_id, x.pc_0069_id as text_id
  from ${people} p
  cross join lateral (
    select distinct regexp_replace(e->>'value', 'ext.*$', '') as number
    from jsonb_array_elements(case when jsonb_typeof(p.phone) = 'array' then p.phone else '[]'::jsonb end) e) n
  join crm.pc_0069 x on (x.to_number = n.number and x.direction[1] = 'outbound') or (x.from_number = n.number and x.direction[1] = 'inbound')
  join crm.associations_both a on a.object_type_id = '${TEXTS}' and a.record_id = x.pc_0069_id and a.other_object_type_id = '${CONTACTS}'
  join crm.pc_0010 s on s.pc_0010_id = a.other_record_id
  where s.record_status = 'active' and s.pc_0010_id <> p.id
    and s.phone @> jsonb_build_array(jsonb_build_object('value', n.number)) and ${access}`;

export async function contactThread(p: Principal, contactId: string, opts: { limit?: number; before?: string }) {
  requireScope(p, 'read');
  const texts = await getObject('sms_messages');
  requireObjectPermission(p, texts, 'read');
  const contact = await contactRow(p, contactId);
  const limit = opts.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw badRequest('limit must be 1 to 200');
  const params: unknown[] = [CONTACTS, contactId, TEXTS];
  const shown = await shownTo(p);
  const at = shown.text('sent_at') ? 'coalesce(t.sent_at, t.created_at)' : 't.created_at';
  let older = '';
  if (opts.before) {
    params.push(...decodeCursor(opts.before));
    older = `and (${at}, t.pc_0069_id collate "C") < ($4::timestamptz, $5::text collate "C")`;
  }
  const access = recordFilter(p, texts, params);
  const others = recordFilter(p, await getObject('contacts'), params, 's');
  const theirs = `t.record_status = 'active' and t.pc_0069_id in (select a.other_record_id from crm.associations_both a
       where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = $3
       union select text_id from (${sharedTexts('(select pc_0010_id as id, phone from crm.pc_0010 where pc_0010_id = $2)', others)}) shared) ${older} and ${access}`;
  const { rows } = await pool.query(
    `select ${COLUMNS}, to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
     from crm.pc_0069 t
     where ${theirs}
     order by ${at} desc, t.pc_0069_id collate "C" desc limit ${limit + 1}`,
    params
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const all = await loadChannels();
  const s = all.sms;
  const numbers = contactNumbers(contact.phone);
  let channels: ChannelToUse[] = [];
  let channel: Channel = 'sms';
  if (!opts.before) {
    if (shown.phone) await addSharedWith(p, contactId, numbers);
    await Promise.all(numbers.filter((n) => n.ok).map(async (n) => { n.first_text = await isFirstText(n.value, s.from_number); }));
    // which channels they were in touch on, for where the message box starts
    const used = CHANNELS.some((x) => x !== 'sms' && channelReady(x, all)) ? (await pool.query<ChannelUse>(
      `select coalesce(t.channel[1], 'sms') as channel, max(${at}) filter (where t.direction[1] = 'inbound') as last_in,
         max(${at}) filter (where t.direction[1] = 'outbound' and t.status[1] <> 'failed') as last_out
       from crm.pc_0069 t where ${theirs} group by 1`, params)).rows : [];
    channels = await channelsFor(p, contactId, contact, all, used, numbers, shown.phone);
    channel = startingChannel(channels.filter((x) => !x.opted_out && x.numbers.some((n) => n.ok)).map((x) => x.channel), contact.preferred, used);
  }
  return {
    results: page.map((r) => messageOut(r, shown)).reverse(),
    next: rows.length > limit && last ? Buffer.from(JSON.stringify([last.at, last.id])).toString('base64url') : null,
    numbers: shown.phone ? numbers : hiddenNumbers(numbers),
    opted_out: contact.opted_out.sms,
    // the ones that are set up, and the one to start on; with the newest page only
    channels, channel,
    // a reply seems to ask for no more texts; can_decide: may opt them out or say otherwise
    stop_asked: contact.stop_asked && !(contact.opted_out.sms && contact.opted_out.whatsapp && contact.opted_out.signal),
    can_decide: contact.stop_asked && mayDecideStop(p, await getObject('contacts')) && await canEditRecord(pool, await getObject('contacts'), p, contactId),
    ready: smsReady(s),
    can_send: mayCreate(p) && contact.record_status === 'active',
    // new pictures and voice notes are uploaded as files
    can_send_pictures: !SANDBOX_MODE && (!p.permissions || p.permissions.objects.get(FILES)?.create === true),
    from: s.from_number
  };
}

// ask: nobody said yet that they agreed to WhatsApp messages, and they never
// wrote there. paused: why WhatsApp takes no templates now (whatsapp-health.ts)
export interface ChannelToUse { channel: Channel; numbers: ContactNumber[]; opted_out: boolean; used: boolean; ask?: boolean; paused?: string | null }
const addressesOf = (contact: { phone: unknown; whatsapp_id: string | null }) => contactNumbers(contact.phone, 'whatsapp', contact).filter((n) => n.ok).map((n) => n.value);
async function channelsFor(p: Principal, contactId: string, contact: Awaited<ReturnType<typeof contactRow>>, all: AllChannels, used: ChannelUse[], sms: ContactNumber[], phoneShown: boolean): Promise<ChannelToUse[]> {
  const idsShown = new Set(visibleProperties(await getObject('contacts'), p).map((x) => x.api_name));
  return Promise.all(CHANNELS.filter((x) => channelReady(x, all)).map(async (channel) => {
    let numbers = channel === 'sms' ? sms : contactNumbers(contact.phone, channel, contact);
    if (channel !== 'sms' && phoneShown) await addSharedWith(p, contactId, numbers);
    let whatsapp = {};
    if (channel === 'whatsapp') {
      await Promise.all(numbers.filter((n) => n.ok).map(async (n) => { n.window_until = (await windowFor(n.value, all.whatsapp.number))?.toISOString() ?? null; }));
      // the ID only when it is the way to reach them: no number, or they wrote with it last
      const newest = (n: ContactNumber) => n.window_until ?? '';
      const byId = numbers.find((n) => isWhatsAppId(n.value));
      const byPhone = numbers.filter((n) => n.ok && n !== byId);
      if (byId && byPhone.length) numbers = byPhone.some((n) => newest(n) >= newest(byId)) ? numbers.filter((n) => n !== byId) : [byId, ...numbers.filter((n) => n !== byId)];
      whatsapp = { ask: !contact.whatsapp_in && !(await wroteFirst(addressesOf(contact))), paused: all.whatsapp.paused ? all.whatsapp.paused_reason ?? 'WhatsApp is paused.' : null };
    }
    const shown = phoneShown && (channel === 'sms' || idsShown.has(`${channel}_id`));
    return { ...whatsapp, channel, numbers: shown ? numbers : hiddenNumbers(numbers), opted_out: contact.opted_out[channel], used: used.some((u) => u.channel === channel && u.last_in) };
  }));
}

// Two contacts can have one number (a couple, an office line). Each text is
// saved on one of them (a reply on the one last texted) and shows on both
// (sharedTexts), so the page says who else has the number.
async function addSharedWith(p: Principal, contactId: string, numbers: ContactNumber[]): Promise<void> {
  const contacts = await getObject('contacts');
  const named = visibleProperties(contacts, p).some((x) => x.api_name === 'name');
  await Promise.all(numbers.filter((n) => n.ok).map(async (n) => {
    const params: unknown[] = [n.value, contactId];
    const access = recordFilter(p, contacts, params);
    const { rows } = await pool.query(
      `select t.pc_0010_id as id, ${named ? 't.name' : 'null'} as name from crm.pc_0010 t
       where t.record_status = 'active' and t.phone @> jsonb_build_array(jsonb_build_object('value', $1::text)) and t.pc_0010_id <> $2 and ${access}
       order by t.created_at, t.pc_0010_id limit 3`,
      params
    );
    if (rows.length) n.shared_with = rows.map((r) => ({ id: String(r.id), name: (r.name as string | null) ?? null }));
  }));
}

// ---- the Texts tab on other records ----------------------------------------------------

export const CONTACTS_SHOWN = 100;
export interface ContactToText { id: string; name: string | null; texts: number; last_text_at: string | null }

// The contacts associated with a company, deal, ticket, service or custom
// object record, for its Texts tab: the one with the newest text first, then
// the newest contacts. Contacts with one number share its texts; the one they
// were last saved on comes first. Only contacts and texts the caller may read count.
// contact: one to include wherever it falls (the one being looked at).
export async function contactsToText(p: Principal, objectKey: string, id: string, opts: { q?: string; contact?: string }):
  Promise<{ results: ContactToText[]; total: number; unlisted_number: string | null }> {
  requireScope(p, 'read');
  const obj = await objectForWrite(objectKey);
  requireObjectPermission(p, obj, 'read');
  const contacts = await getObject('contacts');
  const texts = await getObject('sms_messages');
  requireObjectPermission(p, contacts, 'read');
  requireObjectPermission(p, texts, 'read');
  await assertAccessible(pool, obj, p, [id]);
  const named = visibleProperties(contacts, p).some((x) => x.api_name === 'name');
  const params: unknown[] = [obj.object_type_id, id, CONTACTS, TEXTS, opts.contact ?? null, CONTACTS_SHOWN];
  const contactAccess = recordFilter(p, contacts, params, 'c');
  const textAccess = recordFilter(p, texts, params, 't');
  const sharedAccess = recordFilter(p, contacts, params, 's');
  let search = '';
  if (opts.q?.trim() && named) {
    params.push(`%${opts.q.trim().replace(/[\\%_]/g, (x) => `\\${x}`)}%`);
    search = `and c.name ilike $${params.length}`;
  }
  const { rows } = await pool.query(
    `with people as (
       select c.pc_0010_id as id, ${named ? 'c.name' : 'null::text'} as name, c.phone, c.created_at from crm.pc_0010 c
       where c.record_status = 'active' and c.pc_0010_id in (select a.other_record_id from crm.associations_both a
         where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = $3) and ${contactAccess} ${search}
     ), shown as (
       select a.record_id as contact_id, a.other_record_id as text_id, true as own
       from people join crm.associations_both a on a.object_type_id = $3 and a.record_id = people.id and a.other_object_type_id = $4
       union all select contact_id, text_id, false from (${sharedTexts('people', sharedAccess)}) shared
     ), said as (
       select shown.contact_id as id, count(distinct t.pc_0069_id)::int as texts, max(coalesce(t.sent_at, t.created_at)) as last_at,
         max(coalesce(t.sent_at, t.created_at)) filter (where shown.own) as own_last_at
       from shown join crm.pc_0069 t on t.pc_0069_id = shown.text_id
       where t.record_status = 'active' and ${textAccess} group by 1
     ), ranked as (
       select people.id, people.name, coalesce(said.texts, 0) as texts, said.last_at, count(*) over ()::int as total,
         row_number() over (order by said.last_at desc nulls last, said.own_last_at desc nulls last, people.created_at desc, people.id desc) as place
       from people left join said on said.id = people.id
     )
     select * from ranked where place <= $6 or id = $5 order by place`,
    params
  );
  return {
    results: rows.map((r) => ({ id: String(r.id), name: (r.name as string | null) || null, texts: r.texts as number, last_text_at: r.last_at instanceof Date ? r.last_at.toISOString() : null })),
    total: (rows[0]?.total as number | undefined) ?? 0,
    unlisted_number: obj.api_name === 'companies' && visibleProperties(obj, p).some((x) => x.api_name === 'phone') ? await unlistedNumber(id) : null
  };
}

// A company's own number when it can be texted and no contact has it: only
// contacts are texted, so the page offers to make one.
async function unlistedNumber(companyId: string): Promise<string | null> {
  const { rows } = await pool.query('select phone from crm.pc_0011 where pc_0011_id = $1', [companyId]);
  const number = contactNumbers(rows[0]?.phone).find((n) => n.ok)?.value;
  if (!number) return null;
  const taken = await pool.query("select 1 from crm.pc_0010 where record_status = 'active' and phone @> jsonb_build_array(jsonb_build_object('value', $1::text)) limit 1", [number]);
  return taken.rows[0] ? null : number;
}

export async function messageMedia(p: Principal, id: string, index: number): Promise<StoredMedia | null> {
  requireScope(p, 'read');
  const texts = await getObject('sms_messages');
  requireObjectPermission(p, texts, 'read');
  await assertAccessible(pool, texts, p, [id]);
  if (!(await shownTo(p)).text('media')) return null;
  const { rows } = await pool.query('select media from crm.pc_0069 where pc_0069_id = $1', [id]);
  return mediaOf(rows[0]?.media)[index] ?? null;
}

export const UNSURE_IF_SENT = 'Twilio did not answer in time, so this text may or may not have gone out. Check before sending it again.';
export const UNSURE_SIGNAL = 'Signal did not answer in time, so this message may or may not have gone out. Check on the phone before sending it again.';

// ---- sending --------------------------------------------------------------------------

// Whether nobody was texted at this number from ours yet. One that failed did
// not reach them, so it does not count.
async function isFirstText(to: string, from: string | null): Promise<boolean> {
  const { rows } = await pool.query(
    `select 1 from crm.pc_0069 where to_number = $1 and direction[1] = 'outbound' and status[1] <> 'failed' and coalesce(channel[1], 'sms') = 'sms'
       and ($2::text is null or from_number = $2) limit 1`,
    [to, from]
  );
  return !rows[0];
}

// Everything that can be wrong with a text before it goes out: checked when it
// is sent, and when it is scheduled (scheduled.ts). automatic: nobody pressed
// Send just now, so it waits while the contact may want texts to stop. Always so
// for an automation, also when its code calls the contact page's own route.
export async function checkText(input: { principal: Principal; contactId: string; body: string; files?: unknown; to?: string; channel?: unknown; template?: unknown; at?: Date; automatic?: boolean; agreed?: boolean; booking?: boolean }) {
  const p = input.principal;
  const channel = readChannel(input.channel);
  const name = CHANNEL_NAMES[channel];
  requireScope(p, 'write');
  // also when its code calls the contact page's own route
  requireNotSandboxAutomation(p, 'automation_texts');
  requireObjectPermission(p, await getObject('sms_messages'), 'create');
  // Meta restricts businesses over automatic messages (docs/sms.md): a person
  // signed in writes them. The one exception: reminders of a meeting whose
  // visitor picked WhatsApp (calendar/booking-texts.ts)
  if (channel === 'whatsapp' && !input.booking && (p.automation || !p.userId || p.keyId !== null)) {
    throw new ApiError(403, 'WhatsApp messages can only be sent by someone signed in, not by automations or API keys.', 'whatsapp_by_hand');
  }
  let body = typeof input.body === 'string' ? input.body.trim() : '';
  const files = input.files ?? [];
  if (!Array.isArray(files) || files.some((f) => typeof f !== 'string')) throw badRequest('files must be a list of file ids');
  const fileIds = [...new Set(files as string[])];
  if (fileIds.length > MAX_MEDIA) throw badRequest(`A text can have at most ${MAX_MEDIA} attachments.`);
  const templated = input.template !== undefined && input.template !== null;
  if (templated && channel !== 'whatsapp') throw badRequest('Only WhatsApp messages have a template.');
  if (templated && fileIds.length) throw badRequest('A WhatsApp template cannot have attachments.');
  if (templated) body = '';
  else if (!body && !fileIds.length) throw badRequest('Write a message first.');
  // Signal forbids automatic messages (docs/sms.md): somebody signed in presses Send
  if (channel === 'signal' && (input.automatic || p.automation || !p.userId || p.keyId !== null || input.at)) {
    throw new ApiError(403, 'Signal messages can only be sent by hand by someone signed in: Signal does not allow automatic messages.', 'signal_by_hand');
  }
  if (body.length > MAX_BODY) throw badRequest(`A text can have at most ${MAX_BODY} characters (this one has ${body.length}).`);
  const contact = await contactRow(p, input.contactId);
  if (contact.record_status !== 'active') throw badRequest('This contact is archived, so it cannot be texted.');
  if (contact.opted_out[channel]) throw new ApiError(409, `This contact opted out of ${channel === 'sms' ? 'text' : name} messages.`, 'sms_opted_out');
  if (contact.stop_asked && (input.automatic || p.automation)) {
    throw new ApiError(409, 'This contact may have asked to stop getting texts. Automated texts to them are paused until someone picks Opt out or Keep texting on their Texts tab.', 'sms_paused');
  }
  // {{ survey.<form>.url }}: this contact's own link, so the length is counted with it
  try {
    body = await fillSurveyLinks(body, input.contactId);
  } catch (err) {
    throw badRequest((err as Error).message);
  }
  if (body.length > MAX_BODY) throw badRequest(`A text can have at most ${MAX_BODY} characters (this one has ${body.length} with its survey link).`);
  const numbers = contactNumbers(contact.phone, channel, contact);
  let to: string;
  if (input.to && input.to !== HIDDEN_NUMBER) {
    // a Signal ID is not a number
    const same = numbers.find((n) => n.ok && n.value === input.to);
    const wanted = same ? { ok: true as const, e164: same.value } : numberFor(channel, input.to);
    if (!wanted.ok) throw badRequest(wanted.reason);
    if (!numbers.some((n) => n.ok && n.value === wanted.e164)) throw badRequest('That is not one of this contact\'s phone numbers.');
    to = wanted.e164;
  } else {
    const first = numbers.find((n) => n.ok);
    if (!first) throw badRequest(numbers[0]?.reason ?? 'This contact has no phone number.');
    to = first.value;
  }
  const all = await loadChannels();
  const s = all.sms;
  const account = accountOf(s);
  if (channel === 'sms' && (!smsReady(s) || !account)) throw new ApiError(503, `Text messages are not set up yet. They need ${missingSettings(s).join(', ')} (Settings > Text messages).`, 'sms_not_configured');
  if (channel !== 'sms' && !channelReady(channel, all)) throw notReady(channel, all);
  if (channel !== 'signal') await requireVendor('twilio');
  const from = channel === 'sms' ? s.from_number : channel === 'whatsapp' ? all.whatsapp.number : all.signal.number ?? all.signal.account_id;

  let template: Awaited<ReturnType<typeof templateToSend>> | null = null;
  if (channel === 'whatsapp') {
    if (templated) {
      template = await templateToSend(account!, input.template);
      body = template.body;
      if (all.whatsapp.paused) throw new ApiError(409, `WhatsApp templates are paused. ${all.whatsapp.paused_reason ?? ''}`.trim(), 'whatsapp_paused');
      if (isMarketing(template.category)) {
        if (input.booking) throw badRequest('A meeting reminder needs a template Meta approved as Utility.');
        if (inUnitedStates(to)) throw badRequest('This is a marketing template, and Meta does not deliver those to people in the United States. Pick a utility template, or write to them another way.');
      }
      if (!contact.whatsapp_in && !input.agreed && !(await wroteFirst(addressesOf(contact)))) {
        throw new ApiError(409, 'Nobody said yet that this contact agreed to WhatsApp messages. Confirm that they did, or wait until they write first.', 'whatsapp_permission');
      }
    } else {
      const until = await windowFor(to, from);
      if (!until || until <= (input.at ?? new Date())) {
        throw new ApiError(409, until && input.at && until > new Date()
          ? 'WhatsApp takes your own words only until 24 hours after their last message, which is before this time. Pick an earlier one.'
          : 'WhatsApp takes your own words only for 24 hours after their last message. Send an approved template instead.', 'whatsapp_window');
      }
    }
  }

  // By SMS PDFs go as links in the words, the rest as attachments. WhatsApp and Signal take the PDF itself
  const found = fileIds.length ? await pdfsToText(p, fileIds, channel !== 'sms') : [];
  const pdfs = channel === 'sms' ? found : [];
  if (pdfs.length && !smsBaseUrl().startsWith('https://')) throw new ApiError(503, 'PDFs are sent as a link, which needs a CRM with a public https address.', 'sms_not_configured');
  // the length with links as long as the real ones, which are made when it is sent
  const linked = withPdfLinks(body, pdfs.map((f) => ({ token: 'x'.repeat(22), name: f.name })));
  if (linked.length > MAX_BODY) throw badRequest(`A text can have at most ${MAX_BODY} characters (this one has ${linked.length} with its links).`);
  // the first text to someone says how to opt out
  const addStop = channel === 'sms' && !saysHowToStop(body) && await isFirstText(to, s.from_number);
  if (addStop && withStopLine(linked).length > MAX_BODY) {
    throw badRequest(`The first text to someone ends with "${STOP_LINE}", which makes this one ${withStopLine(linked).length} characters. A text can have at most ${MAX_BODY}.`);
  }
  const media = fileIds.filter((id) => !found.some((f) => f.id === id));
  const attachments = [
    ...(media.length ? await mediaToText(p, media, MAX_MEDIA_BYTES) : []),
    ...(channel === 'sms' ? [] : found.map((f) => ({ id: f.id, content_type: 'application/pdf', phi: false })))
  ];
  if (channel === 'whatsapp') {
    if (attachments.length > 1) throw badRequest('A WhatsApp message can have one attachment. Send the others on their own.');
    if (attachments.some((x) => x.content_type === 'image/gif')) throw badRequest('WhatsApp does not take GIFs. Send a JPEG or PNG picture.');
    if (body && attachments.some((x) => x.content_type.startsWith('audio/'))) throw badRequest('A voice note goes without words on WhatsApp. Send the words on their own.');
  }
  const mediaUrls = channel === 'signal' ? [] : attachments.map((x) => textMediaLink(x.id, x.phi)).filter((x): x is string => !!x);
  if (channel !== 'signal' && mediaUrls.length !== attachments.length) throw new ApiError(503, 'Attachments cannot be sent: Twilio can only read them from a CRM with a public https address.', 'sms_not_configured');
  return { channel, from, body, to, pdfs, attachments, mediaUrls, addStop, template, settings: s, account, newlyAgreed: !!template && !!input.agreed && !contact.whatsapp_in };
}

// Texts one contact. The record is saved before Twilio is called, so nothing
// goes out without a trace; when Twilio refuses, the record says why.
export async function sendText(input: { principal: Principal; contactId: string; body: string; files?: unknown; to?: string; channel?: unknown; template?: unknown; ownerId?: string | null; source: string; automatic?: boolean; agreed?: boolean; booking?: boolean }): Promise<SmsMessage> {
  const p = input.principal;
  const { channel, from, body: typed, to, pdfs, attachments, mediaUrls, addStop, template, settings: s, account, newlyAgreed } = await checkText(input);

  // the sandbox puts what it is in front, and refuses what it should not send
  sandboxTextRules({ userId: p.userId, source: input.source, body: typed, files: pdfs.length });
  const links = [];
  for (const f of pdfs) links.push({ token: await makeFilePublic(p, f.id), name: f.name });
  const linked = withPdfLinks(typed, links);
  const body = addStop ? withStopLine(linked) : linked;
  // the sandbox's own limits are on what was typed, not on the line added here
  const checked = sandboxText({ userId: p.userId, source: input.source, to, body: linked, files: attachments.length });
  const words = addStop ? withStopLine(checked) : checked;
  const owner = input.ownerId === undefined ? p.userId : input.ownerId;
  const id = await withTx({ principal: p, source: input.source }, async (c) => {
    const { rows } = await c.query(
      `insert into crm.pc_0069 (name, body, direction, status, from_number, to_number, sent_at, owner, media, channel)
       values ($1, $2, '{outbound}', '{queued}', $3, $4, now(), $5, $6, $7) returning pc_0069_id as id`,
      [typed ? shortName(typed) : pdfs.length || attachments.some((x) => x.content_type === 'application/pdf') ? 'PDF' : attachments.every((x) => x.content_type === 'audio/mpeg') ? 'Voice note' : 'Picture', body, from, to, owner ? [owner] : null,
        attachments.length ? JSON.stringify(attachments.map((x) => ({ file_id: x.id, content_type: x.content_type }))) : null, [channel]]
    );
    await c.query('select meta.associate($1, $2, $3, $4)', [TEXTS, rows[0].id, CONTACTS, input.contactId]);
    // on the contact's files too, so erasing the contact finds them
    for (const x of [...attachments, ...pdfs]) await c.query('select meta.associate($1, $2, $3, $4)', [FILES, x.id, CONTACTS, input.contactId]);
    if (newlyAgreed) await recordWhatsAppConsent(c, input.contactId, `${p.name} said the contact agreed`);
    await notifyContacts(c, [input.contactId], to, p.actor);
    return rows[0].id as string;
  });

  // m: the status call can arrive before Twilio's answer to this one is saved
  const base = smsBaseUrl();
  const statusCallback = base.startsWith('https://') ? `${base}${STATUS_PATH}?m=${id}` : null;
  let sid: string | null = null;
  let signalId: string | null = null;
  let status = 'queued';
  let error: string | null = null;
  try {
    if (channel === 'signal') {
      const files = [];
      for (const x of attachments) {
        const f = await readFileBytes(pool, p, x.id, MAX_SIGNAL_FILE_BYTES);
        files.push({ content_type: x.content_type, name: f.name ?? 'file', bytes: f.bytes });
      }
      signalId = (await sendSignal({ to, body: words, files })).messageId;
      status = 'sent';
    } else {
      const r = channel === 'whatsapp'
        ? await sendMessage(account!, { to: toWhatsApp(to), from: toWhatsApp(from!), serviceSid: null, body: words, mediaUrls, statusCallback, template })
        : await sendMessage(account!, { to, from, serviceSid: s.messaging_service_sid, body: words, mediaUrls, statusCallback });
      sid = r.sid || null;
      status = statusFor(r.status) ?? 'queued';
    }
  } catch (err) {
    status = 'failed';
    if (channel === 'whatsapp' && err instanceof TwilioError) await noteWhatsAppError(err.code).catch(() => undefined);
    error = err instanceof SignalError && err.unsure ? UNSURE_SIGNAL
      : err instanceof TwilioError && err.status === 0
      ? UNSURE_IF_SENT
      : (err as Error).message;
  }
  await withTx({ actor: 'system:sms', source: 'sms' }, async (c) => {
    // a status call that came first is not set back
    await c.query(
      `update crm.pc_0069 set twilio_sid = coalesce(twilio_sid, $2),
         status = case when status[1] = 'queued' then $3::text[] else status end,
         error = case when status[1] = 'queued' then $4 else error end, signal_message_id = $5 where pc_0069_id = $1`,
      [id, sid, [status], error, signalId]
    );
    await notifyContacts(c, [input.contactId], to, p.actor);
  });
  return readMessage(pool, p, id);
}

// ---- texts from before ------------------------------------------------------------------

export const MAX_HISTORY = 200;
export interface PastText { contact_id: string; direction: 'inbound' | 'outbound'; body: string; status: 'delivered' | 'failed' | 'received'; sent_at: Date; to: string | null; error: string | null }

// Checks one text of POST /v1/sms/history. Only ended statuses: one left
// queued or sent would be asked about at Twilio (status-check.ts).
export function pastText(raw: unknown, now = new Date()): PastText {
  const m = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (typeof m.contact_id !== 'string' || !m.contact_id) throw badRequest('contact_id is required');
  if (m.direction !== 'inbound' && m.direction !== 'outbound') throw badRequest('direction must be inbound or outbound');
  const body = typeof m.body === 'string' ? m.body.trim() : '';
  if (!body) throw badRequest('body is required');
  if (body.length > MAX_BODY) throw badRequest(`body can have at most ${MAX_BODY} characters`);
  const sentAt = typeof m.sent_at === 'string' ? new Date(m.sent_at) : null;
  if (!sentAt || Number.isNaN(sentAt.getTime())) throw badRequest('sent_at must be a date and time');
  if (sentAt > now) throw badRequest('sent_at must be in the past');
  const status = m.status ?? (m.direction === 'inbound' ? 'received' : 'delivered');
  if (m.direction === 'inbound' ? status !== 'received' : status !== 'delivered' && status !== 'failed') {
    throw badRequest('status must be received for an inbound text, delivered or failed for an outbound one');
  }
  return {
    contact_id: m.contact_id, direction: m.direction, body, status: status as PastText['status'], sent_at: sentAt,
    to: typeof m.contact_number === 'string' && m.contact_number ? m.contact_number : null,
    error: status === 'failed' && typeof m.error === 'string' ? m.error.trim().slice(0, 500) || null : null
  };
}

// Saves texts that were already sent or received elsewhere (the sample data
// script uses it). Nothing goes to Twilio and nobody is texted. All or none
// are saved. Admin keys only: what a text says is otherwise never written by hand.
export async function saveHistory(p: Principal, messages: unknown): Promise<{ results: { id: string }[] }> {
  requireScope(p, 'admin');
  requireNotSandboxAutomation(p, 'automation_texts');
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_HISTORY) throw badRequest(`messages must be a list of 1 to ${MAX_HISTORY} texts`);
  const now = new Date();
  const texts = messages.map((m) => pastText(m, now));
  const ours = (await loadSmsSettings()).from_number;
  return withTx({ principal: p, source: 'sms_history' }, async (c) => {
    const { rows: people } = await c.query(
      "select pc_0010_id as id, phone, owner from crm.pc_0010 where record_status = 'active' and pc_0010_id = any ($1)",
      [[...new Set(texts.map((t) => t.contact_id))]]
    );
    const byId = new Map(people.map((r) => [String(r.id), r]));
    const results: { id: string }[] = [];
    for (const t of texts) {
      const contact = byId.get(t.contact_id);
      if (!contact) throw badRequest(`contact ${t.contact_id} was not found`);
      const wanted = t.to ? northAmerican(t.to) : null;
      if (wanted && !wanted.ok) throw badRequest(wanted.reason);
      const theirs = contactNumbers(contact.phone).find((n) => n.ok && (!wanted?.ok || n.value === wanted.e164))?.value;
      if (!theirs) throw badRequest(`contact ${t.contact_id} has no such phone number that can be texted`);
      const inbound = t.direction === 'inbound';
      const { rows } = await c.query(
        `insert into crm.pc_0069 (name, body, direction, status, from_number, to_number, sent_at, delivered_at, error, owner, channel)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, '{sms}') returning pc_0069_id as id`,
        [shortName(t.body), t.body, [t.direction], [t.status], inbound ? theirs : ours, inbound ? ours : theirs, t.sent_at,
          t.status === 'delivered' ? t.sent_at : null, t.error, contact.owner]
      );
      await c.query('select meta.associate($1, $2, $3, $4)', [TEXTS, rows[0].id, CONTACTS, t.contact_id]);
      results.push({ id: String(rows[0].id) });
    }
    return { results };
  });
}

// ---- what Twilio tells us ----------------------------------------------------------------

export function statusFor(twilio: unknown): 'queued' | 'sent' | 'delivered' | 'failed' | null {
  switch (twilio) {
    case 'accepted': case 'scheduled': case 'queued': case 'sending': return 'queued';
    case 'sent': return 'sent';
    case 'delivered': case 'read': return 'delivered';
    case 'failed': case 'undelivered': case 'canceled': return 'failed';
    default: return null;
  }
}

// Twilio's calls can come out of order: queued, then sent, then one of the
// two ends, never back. A text marked failed because Twilio did not answer
// (it has no SID) may still turn out to have gone.
export function movesOn(from: string, to: string, hasSid: boolean): boolean {
  if (from === 'failed' && !hasSid) return true;
  const rank: Record<string, number> = { queued: 0, sent: 1, delivered: 2, failed: 2 };
  return (rank[to] ?? -1) > (rank[from] ?? 3);
}

// at: when it happened, when that was not just now (status-check.ts)
export async function handleStatus(params: Record<string, string>, messageId: string | null, at: Date | null = null): Promise<boolean> {
  const said = params.MessageStatus ?? params.SmsStatus;
  const status = statusFor(said);
  const sid = params.MessageSid ?? params.SmsSid;
  if (!status || !sid) return false;
  if (status === 'failed') await noteWhatsAppError(params.ErrorCode).catch(() => undefined);
  return withTx({ actor: 'system:sms', source: 'sms' }, async (c) => {
    const { rows } = await c.query(
      `select pc_0069_id as id, status[1] as status, twilio_sid, to_number from crm.pc_0069
       where record_status in ('active', 'archived') and direction[1] = 'outbound'
         and (twilio_sid = $1 or (pc_0069_id = $2 and twilio_sid is null)) for update`,
      [sid, messageId]
    );
    const m = rows[0];
    if (!m) return false;
    const on = movesOn(m.status, status, !!m.twilio_sid);
    await c.query(
      `update crm.pc_0069 set twilio_sid = $2, status = case when $3 then $4::text[] else status end,
         delivered_at = case when $3 and $4::text[] = '{delivered}' then coalesce($6::timestamptz, now()) else delivered_at end,
         error = case when $3 then $5 else error end,
         read_at = case when $7 and read_at is null and status[1] <> 'failed' then coalesce($6::timestamptz, now()) else read_at end where pc_0069_id = $1`,
      [m.id, sid, on, [status], status === 'failed' ? reasonFor(params.ErrorCode, params.ErrorMessage) : null, at, said === 'read']
    );
    if (on || said === 'read') await notifyContacts(c, await contactsOf(c, m.id), m.to_number, 'system:sms');
    return on;
  });
}

const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT']);
// not YES, which Twilio also takes: here it is usually an answer to a question
const START_WORDS = new Set(['START', 'UNSTOP']);
export function optOutWord(params: Record<string, string>): 'stop' | 'start' | null {
  const type = params.OptOutType?.toUpperCase();
  if (type === 'STOP') return 'stop';
  if (type === 'START') return 'start';
  const word = (params.Body ?? '').trim().toUpperCase();
  return STOP_WORDS.has(word) ? 'stop' : START_WORDS.has(word) ? 'start' : null;
}

export function inboundMedia(params: Record<string, string>): StoredMedia[] {
  const n = Math.min(Math.max(Number(params.NumMedia) || 0, 0), 10);
  return Array.from({ length: n }, (_, i) => ({ url: params[`MediaUrl${i}`] ?? '', content_type: (params[`MediaContentType${i}`] ?? 'application/octet-stream').slice(0, 100) }))
    .filter((m) => m.url);
}

async function contactsWithNumber(c: Db, number: string): Promise<{ id: string; owner: string | null }[]> {
  const { rows } = await c.query(
    `select pc_0010_id as id, owner[1] as owner from crm.pc_0010
     where record_status = 'active' and phone @> jsonb_build_array(jsonb_build_object('value', $1::text)) order by created_at, pc_0010_id`,
    [number]
  );
  return rows;
}

async function contactsOnWhatsApp(c: Db, id: string): Promise<{ id: string; owner: string | null }[]> {
  return (await c.query("select pc_0010_id as id, owner[1] as owner from crm.pc_0010 where record_status = 'active' and btrim(whatsapp_id) = $1 order by created_at, pc_0010_id", [id])).rows;
}

// Signal often names someone only by their account: whoever has it in Signal
// ID, else whoever had a Signal message with that account before.
async function contactsOnSignal(c: Db, uuid: string): Promise<{ id: string; owner: string | null }[]> {
  const { rows } = await c.query("select pc_0010_id as id, owner[1] as owner from crm.pc_0010 where record_status = 'active' and lower(btrim(signal_id)) = $1 order by created_at, pc_0010_id", [uuid]);
  if (rows.length) return rows;
  return (await c.query(
    `select p.pc_0010_id as id, p.owner[1] as owner from crm.pc_0069 t
     join crm.associations_both a on a.object_type_id = $2 and a.record_id = t.pc_0069_id and a.other_object_type_id = $3
     join crm.pc_0010 p on p.pc_0010_id = a.other_record_id and p.record_status = 'active'
     where split_part(t.signal_message_id, ':', 1) = $1 and t.signal_message_id is not null
     order by t.sent_at desc nulls last limit 1`, [uuid, TEXTS, CONTACTS])).rows;
}

// Of several contacts with one number, the one last messaged at it, else the oldest
async function lastMessaged(c: Db, contacts: { id: string; owner: string | null }[], number: string) {
  if (contacts.length < 2) return contacts[0];
  const { rows } = await c.query(
    `select a.other_record_id as id from crm.pc_0069 t
     join crm.associations_both a on a.object_type_id = $1 and a.record_id = t.pc_0069_id and a.other_object_type_id = $2
     where t.to_number = $3 and a.other_record_id = any ($4) order by t.sent_at desc nulls last limit 1`,
    [TEXTS, CONTACTS, number, contacts.map((x) => x.id)]
  );
  return contacts.find((x) => x.id === rows[0]?.id) ?? contacts[0];
}

// What an incoming message says about wanting more of them: STOP and START
// count for the channel they came on, other words are left to a person.
async function readConsent(c: Db, channel: Channel, word: 'stop' | 'start' | null, body: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const out = OPT_OUT[channel];
  if (word) {
    await c.query(`update crm.pc_0010 set ${out} = $2, ${out}_at = $3${word === 'stop' && channel === 'whatsapp' ? ", whatsapp_opt_in = case when whatsapp_opt_in is null then null else '{false}'::text[] end" : ''}${word === 'stop' && channel === 'sms' ? ", sms_opt_in = case when sms_opt_in is null then null else '{false}'::text[] end" : ''},
        sms_stop_asked = case when sms_stop_asked is null then null else '{false}'::text[] end where pc_0010_id = any ($1)`,
      [ids, [word === 'stop' ? 'true' : 'false'], word === 'stop' ? new Date() : null]);
  } else if (asksToStop(body)) {
    // in their own words: a person decides (decideStop)
    await c.query(`update crm.pc_0010 set sms_stop_asked = '{true}' where pc_0010_id = any ($1) and ${out}[1] is distinct from 'true'`, [ids]);
  }
}

// Saves an incoming text on the contact with that number. When several have
// it, the one last texted at it, else the oldest. With none it is kept in the
// Text messages table without a contact. False: this text was saved already.
export async function handleInbound(params: Record<string, string>): Promise<boolean> {
  const sid = params.MessageSid ?? params.SmsMessageSid ?? params.SmsSid;
  if (!sid || !params.From) throw badRequest('not a Twilio message');
  const { channel, number: theirs } = readAddress(params.From);
  const from = numberFor(channel, theirs);
  const number = from.ok ? from.e164 : theirs.slice(0, 40);
  const body = (params.Body ?? '').slice(0, 4000);
  const media = inboundMedia(params);
  return withTx({ actor: 'system:sms', source: 'sms' }, async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtext('pcrm.sms_inbound'), hashtext($1))", [sid]);
    if ((await c.query('select 1 from crm.pc_0069 where twilio_sid = $1', [sid])).rows[0]) return false;
    // ExternalUserId: their WhatsApp ID, also while the number still shows
    const hidden = channel === 'whatsapp' ? readAddress(params.ExternalUserId ?? '').number : '';
    const whatsappId = isWhatsAppId(number) ? number : isWhatsAppId(hidden) ? hidden : null;
    let contacts = isWhatsAppId(number) ? [] : await contactsWithNumber(c, number);
    if (!contacts.length && whatsappId) contacts = await contactsOnWhatsApp(c, whatsappId);
    // kept, so they are known when they hide the number later
    else if (whatsappId && contacts.length === 1) await c.query('update crm.pc_0010 set whatsapp_id = $2 where pc_0010_id = $1 and whatsapp_id is distinct from $2', [contacts[0]!.id, whatsappId]);
    const contact = await lastMessaged(c, contacts, number);
    const { rows } = await c.query(
      `insert into crm.pc_0069 (name, body, direction, status, from_number, to_number, sent_at, twilio_sid, media, owner, channel)
       values ($1, $2, '{inbound}', '{received}', $3, $4, now(), $5, $6, $7, $8) returning pc_0069_id as id`,
      [body.trim() ? shortName(body) : media.length ? 'Picture or attachment' : 'Text message', body, number, params.To ? readAddress(params.To).number.slice(0, 40) : null, sid,
        media.length ? JSON.stringify(media) : null, contact?.owner ? [contact.owner] : null, [channel]]
    );
    if (contact) await c.query('select meta.associate($1, $2, $3, $4)', [TEXTS, rows[0].id, CONTACTS, contact.id]);
    await readConsent(c, channel, optOutWord(params), body, contacts.map((x) => x.id));
    if (contact) await notifyContacts(c, [contact.id], number, 'system:sms');
    return true;
  });
}

// Saves what signal-cli received (signal.ts): a message from someone, or one
// sent to them from the phone the CRM is linked to. False: saved already.
export async function handleSignalMessage(m: SignalMessage): Promise<boolean> {
  const ours = (await loadChannels()).signal;
  const inbound = m.direction === 'inbound';
  return withTx({ actor: 'system:signal', source: 'sms' }, async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtext('pcrm.sms_inbound'), hashtext($1))", [m.key]);
    if ((await c.query('select 1 from crm.pc_0069 where signal_message_id = $1', [m.key])).rows[0]) return false;
    let contacts = m.number ? await contactsWithNumber(c, m.number) : [];
    if (!contacts.length && m.uuid) contacts = await contactsOnSignal(c, m.uuid);
    const contact = await lastMessaged(c, contacts, m.address);
    const mine = ours.number ?? ours.account_id;
    const { rows } = await c.query(
      `insert into crm.pc_0069 (name, body, direction, status, from_number, to_number, sent_at, signal_message_id, media, owner, channel)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, '{signal}') returning pc_0069_id as id`,
      [m.body.trim() ? shortName(m.body) : 'Picture or attachment', m.body, [m.direction], [inbound ? 'received' : 'sent'], inbound ? m.address : mine, inbound ? mine : m.address, m.at, m.key,
        m.media.length ? JSON.stringify(m.media) : null, inbound && contact?.owner ? [contact.owner] : null]
    );
    if (contact) await c.query('select meta.associate($1, $2, $3, $4)', [TEXTS, rows[0].id, CONTACTS, contact.id]);
    if (inbound) await readConsent(c, 'signal', optOutWord({ Body: m.body }), m.body, contacts.map((x) => x.id));
    if (contact) await notifyContacts(c, [contact.id], m.number, 'system:signal');
    return true;
  });
}

// Delivered or read, for messages sent on Signal. How many it named were found.
export async function handleSignalReceipt(r: SignalReceipt): Promise<number> {
  return withTx({ actor: 'system:signal', source: 'sms' }, async (c) => {
    const { rows } = await c.query(
      `update crm.pc_0069 set status = '{delivered}', delivered_at = coalesce(delivered_at, $2), read_at = case when $3 then coalesce(read_at, $2) else read_at end
       where signal_message_id = any ($1) and direction[1] = 'outbound' and record_status in ('active', 'archived') returning pc_0069_id as id, to_number`,
      [r.keys, r.at, r.read]
    );
    for (const m of rows) await notifyContacts(c, await contactsOf(c, m.id), m.to_number, 'system:signal');
    return rows.length;
  });
}

// Deciding changes the contact's consent, so the role must let them change it
// by hand as well.
const mayDecideStop = (p: Principal, contacts: ObjectDef): boolean => [...Object.values(OPT_OUT), 'sms_stop_asked'].every((name) => {
  const prop = contacts.byName.get(name);
  return !!prop && propertyAccess(p, prop) === 'full';
});

// What a person decided about a reply that seems to ask for no more texts:
// opt them out of every channel, or keep texting. It counts for every marked
// contact with the number, since the reply was marked on all of them.
export async function decideStop(p: Principal, contactId: string, optOut: unknown): Promise<void> {
  requireScope(p, 'write');
  if (typeof optOut !== 'boolean') throw badRequest('opt_out must be true or false');
  const contact = await contactRow(p, contactId);
  const contacts = await getObject('contacts');
  if (!mayDecideStop(p, contacts)) throw new ApiError(403, 'Your role cannot change whether contacts get texts.', 'forbidden');
  if (!(await canEditRecord(pool, contacts, p, contactId))) throw new ApiError(403, 'You cannot edit this contact.', 'forbidden');
  if (!contact.stop_asked) throw new ApiError(409, 'Someone already decided this.', 'conflict');
  const numbers = contactNumbers(contact.phone).filter((n) => n.ok).map((n) => n.value);
  await withTx({ principal: p, source: 'sms' }, async (c) => {
    const ids = new Set([contactId]);
    for (const n of numbers) for (const x of await contactsWithNumber(c, n)) ids.add(x.id);
    await c.query(
      `update crm.pc_0010 set sms_stop_asked = '{false}'${optOut ? ", sms_opt_out = '{true}', sms_opt_out_at = now(), whatsapp_opt_out = '{true}', whatsapp_opt_out_at = now(), signal_opt_out = '{true}', signal_opt_out_at = now(), sms_opt_in = case when sms_opt_in is null then null else '{false}'::text[] end" : ''}
       where pc_0010_id = any ($1) and sms_stop_asked[1] = 'true'`,
      [[...ids]]
    );
    await notifyContacts(c, [...ids], null, p.actor);
  });
}
