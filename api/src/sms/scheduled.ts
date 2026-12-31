// Texts written now and sent later (docs/sms.md, "Scheduled texts"). They wait
// in auth.scheduled_texts (migration 0218) and go out through the same sendText
// as the Texts tab, as the person who scheduled them and with the access they
// have at that moment. A text becomes an sms_messages record when it is sent.

import { userPrincipal, USER_CAN_SIGN_IN, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { sandboxTextRules } from '../sandbox-mode.js';
import type { Channel } from './channels.js';
import { checkText, contactRow, HIDDEN_NUMBER, mayCreate, notifyContacts, sendText, shownTo, type SmsMessage } from './send.js';

const TEXTS = 'pc_0069';
const MAX_WAITING = 50;
const MAX_AHEAD_DAYS = 365;
// later than this (the CRM was off), a text may no longer make sense
const TOO_LATE = '1 hour';
const AT_ONCE = 20;
const UNSURE = 'Something went wrong while sending this, so it may or may not have gone out. Check before sending it again.';

export interface ScheduledText {
  id: string;
  channel: Channel;
  body: string;
  to_number: string;
  send_at: string;
  status: 'queued' | 'failed';
  error: string | null;
  sender: { id: string; name: string | null };
  media: { index: number; content_type: string; file_id: string }[];
}

interface Row {
  id: string; channel: Channel; contact_id: string; user_id: string; to_number: string; body: string; send_at: Date; status: string; reason: string | null;
  media: { file_id: string; content_type: string }[]; user_name?: string | null;
}

// Without what the reader's role hides on texts and contacts, as in the
// conversation. What they wrote themselves they see.
type Shown = Awaited<ReturnType<typeof shownTo>>;
export const scheduledOut = (r: Row, p: Principal, shown: Shown): ScheduledText => ({
  id: String(r.id), channel: r.channel, body: r.user_id === p.userId || shown.text('body') ? r.body : '', to_number: shown.phone && shown.text('to_number') ? r.to_number : HIDDEN_NUMBER, send_at: r.send_at.toISOString(), status: r.status === 'failed' ? 'failed' : 'queued', error: r.reason,
  sender: { id: r.user_id, name: r.user_name ?? null },
  media: (r.user_id === p.userId || shown.text('media') ? r.media : []).map((m, index) => ({ index, content_type: m.content_type, file_id: m.file_id }))
});

// When a text is to go out, or why not.
export function sendTime(raw: unknown, now = new Date()): Date {
  // with its time zone: "2026-12-31T09:00" would be read as the server's time
  if (typeof raw !== 'string' || !/(Z|[+-]\d{2}:?\d{2})$/i.test(raw) || Number.isNaN(Date.parse(raw))) throw badRequest('send_at must be a date and time with a time zone, like 2026-12-31T14:30:00Z.');
  const at = new Date(raw);
  if (at.getTime() < now.getTime() + 30_000) throw badRequest('Pick a time at least a minute from now.');
  if (at.getTime() > now.getTime() + MAX_AHEAD_DAYS * 86_400_000) throw badRequest('A text can be scheduled at most a year ahead.');
  return at;
}

// Whose scheduled texts someone sees: as with sent texts, everyone's or their
// own (and their team's). Null: everyone's.
export function visibleSenders(p: Principal): string[] | null {
  if (!p.permissions || p.permissions.objects.get(TEXTS)?.readAll) return null;
  return [...(p.userId ? [p.userId] : []), ...(p.permissions.ownScope === 'team' ? p.permissions.teamUserIds : [])];
}

const SELECT = `select t.*, coalesce(nullif(btrim(u.name), ''), nullif(btrim(concat_ws(' ', u.first_name, u.last_name)), '')) as user_name
  from auth.scheduled_texts t left join crm.pc_0000 u on u.pc_0000_id = t.user_id`;

// The caller has checked that p may read the contact and texts.
export async function scheduledFor(p: Principal, contactId: string): Promise<ScheduledText[]> {
  const { rows } = await pool.query<Row>(
    `${SELECT} where t.contact_id = $1 and t.status in ('queued', 'failed') and ($2::text[] is null or t.user_id = any ($2)) order by t.send_at, t.id limit 100`,
    [contactId, visibleSenders(p)]
  );
  const shown = await shownTo(p);
  return rows.map((r) => scheduledOut(r, p, shown));
}

export async function scheduleText(input: { principal: Principal; contactId: string; body: string; files?: unknown; to?: string; channel?: unknown; sendAt: unknown }): Promise<ScheduledText> {
  const p = input.principal;
  if (!p.userId) throw new ApiError(403, 'Only a user can schedule a text: it is sent as them.', 'forbidden');
  const at = sendTime(input.sendAt);
  const t = await checkText({ ...input, at });
  sandboxTextRules({ userId: p.userId, source: 'sms', body: t.body, files: t.attachments.length + t.pdfs.length });
  const { rows: waiting } = await pool.query("select count(*)::int as n from auth.scheduled_texts where contact_id = $1 and status = 'queued'", [input.contactId]);
  if (waiting[0].n >= MAX_WAITING) throw badRequest(`A contact can have at most ${MAX_WAITING} scheduled texts.`);
  const { rows } = await pool.query<{ id: string }>(
    'insert into auth.scheduled_texts (contact_id, user_id, to_number, body, media, send_at, channel) values ($1, $2, $3, $4, $5, $6, $7) returning id',
    [input.contactId, p.userId, t.to, t.body, JSON.stringify([...t.attachments, ...t.pdfs.map((f) => ({ id: f.id, content_type: 'application/pdf' }))].map((x) => ({ file_id: x.id, content_type: x.content_type }))), at, t.channel]
  );
  await notifyContacts(pool, [input.contactId], null, p.actor);
  return scheduledOut((await load(rows[0]!.id))!, p, await shownTo(p));
}

const load = async (id: string): Promise<Row | null> =>
  /^\d{1,18}$/.test(id) ? (await pool.query<Row>(`${SELECT} where t.id = $1`, [id])).rows[0] ?? null : null;

// One that waits or failed, for someone who may text this contact.
async function changeable(p: Principal, id: string): Promise<Row> {
  if (!mayCreate(p)) throw new ApiError(403, 'Your role cannot send text messages.', 'forbidden');
  const r = await load(id);
  const seen = visibleSenders(p);
  if (!r || (seen && !seen.includes(r.user_id))) throw notFound('This scheduled text was not found.');
  await contactRow(p, r.contact_id);
  if (r.status !== 'queued' && r.status !== 'failed') throw gone();
  return r;
}
const gone = () => new ApiError(409, 'This text was already sent or canceled.', 'conflict');

// Whoever changes it is who it is sent as.
export async function changeScheduled(p: Principal, id: string, change: { body?: unknown; sendAt?: unknown }): Promise<ScheduledText> {
  if (!p.userId) throw new ApiError(403, 'Only a user can change a scheduled text: it is sent as them.', 'forbidden');
  const r = await changeable(p, id);
  const at = change.sendAt === undefined && r.status === 'queued' ? r.send_at : sendTime(change.sendAt);
  const t = await checkText({ principal: p, contactId: r.contact_id, body: change.body === undefined ? r.body : String(change.body ?? ''), to: r.to_number, files: r.media.map((m) => m.file_id), channel: r.channel, at });
  sandboxTextRules({ userId: p.userId, source: 'sms', body: t.body, files: t.attachments.length + t.pdfs.length });
  const { rowCount } = await pool.query(
    `update auth.scheduled_texts set body = $2, send_at = $3, user_id = $4, status = 'queued', reason = null, updated_at = now() where id = $1 and status in ('queued', 'failed')`,
    [r.id, t.body, at, p.userId]
  );
  if (!rowCount) throw gone();
  await notifyContacts(pool, [r.contact_id], null, p.actor);
  return scheduledOut((await load(r.id))!, p, await shownTo(p));
}

export async function cancelScheduled(p: Principal, id: string): Promise<void> {
  const r = await changeable(p, id);
  const { rowCount } = await pool.query("update auth.scheduled_texts set status = 'cancelled', updated_at = now() where id = $1 and status in ('queued', 'failed')", [r.id]);
  if (!rowCount) throw gone();
  await notifyContacts(pool, [r.contact_id], null, p.actor);
}

// Not waiting for its time: sent by whoever presses it.
export async function sendScheduledNow(p: Principal, id: string): Promise<SmsMessage> {
  const r = await changeable(p, id);
  const text = { principal: p, contactId: r.contact_id, body: r.body, to: r.to_number, files: r.media.map((m) => m.file_id), channel: r.channel };
  await checkText(text); // what is wrong is said here, and it stays scheduled
  const { rowCount } = await pool.query("update auth.scheduled_texts set status = 'sending', updated_at = now() where id = $1 and status in ('queued', 'failed')", [r.id]);
  if (!rowCount) throw gone();
  try {
    const m = await sendText({ ...text, source: 'sms' });
    await end(r, 'sent', null, m.id);
    return m;
  } catch (err) {
    await end(r, 'failed', whyFailed(err));
    throw err;
  }
}

// Refused before it went to Twilio, or an error on the way (the database), when
// Twilio may have it already
const whyFailed = (err: unknown): string => (err instanceof ApiError ? err.message : UNSURE);

async function end(r: Row, status: 'sent' | 'failed', reason: string | null, messageId: string | null = null): Promise<void> {
  await pool.query('update auth.scheduled_texts set status = $2, reason = left($3, 500), message_id = $4, updated_at = now() where id = $1', [r.id, status, reason, messageId]);
  await notifyContacts(pool, [r.contact_id], null, 'system:sms');
}

// The person a text is sent as, if they still may use the CRM.
async function senderOf(userId: string): Promise<Principal | null> {
  const { rows } = await pool.query(`select 1 from crm.pc_0000 u where u.pc_0000_id = $1 and ${USER_CAN_SIGN_IN('u')}`, [userId]);
  if (!rows[0]) return null;
  return { ...(await userPrincipal(userId)), scopes: new Set(['read', 'write']) };
}

// Sends what is due. A row is marked before Twilio is called and never picked
// up again by itself, so a crash or a second API process cannot text someone
// twice. A text Twilio refuses is in the conversation as not delivered; one
// that never got that far stays in the list of scheduled texts with the reason.
export async function sendDueTexts(): Promise<number> {
  const { rows: missed } = await pool.query<Row>(
    `update auth.scheduled_texts set status = 'failed', updated_at = now(),
       reason = case when status = 'sending' then $1 else 'The CRM was not running when this was due, so it was not sent.' end
     where (status = 'sending' and updated_at < now() - interval '10 minutes') or (status = 'queued' and send_at < now() - interval '${TOO_LATE}')
     returning *`, [UNSURE]
  );
  for (const r of missed) await notifyContacts(pool, [r.contact_id], null, 'system:sms');
  const { rows } = await pool.query<Row>(
    `with due as (
       select id from auth.scheduled_texts where status = 'queued' and send_at <= now() order by send_at limit ${AT_ONCE} for update skip locked
     )
     update auth.scheduled_texts t set status = 'sending', updated_at = now() from due where t.id = due.id returning t.*`
  );
  let sent = 0;
  for (const r of rows) {
    try {
      const principal = await senderOf(r.user_id);
      if (!principal) { await end(r, 'failed', 'The person who scheduled this can no longer use the CRM.'); continue; }
      const m = await sendText({ principal, contactId: r.contact_id, body: r.body, to: r.to_number, files: r.media.map((x) => x.file_id), channel: r.channel, source: 'sms', automatic: true });
      await end(r, 'sent', null, m.id);
      sent++;
    } catch (err) {
      await end(r, 'failed', whyFailed(err));
    }
  }
  return sent;
}

export function startScheduledTexts(log: { error: (o: unknown, m: string) => void }): () => void {
  let busy = false;
  const every = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await sendDueTexts();
    } catch (err) {
      log.error(err, 'sending scheduled texts failed');
    } finally {
      busy = false;
    }
  }, 10_000);
  return () => clearInterval(every);
}
