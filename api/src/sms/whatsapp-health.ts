import { pool } from '../db.js';
import { queueChannelNotice } from '../notifications/emails.js';
import { STRICT_MODE, vendorAllowed } from '../strict-mode.js';
import { loadChannel, type ChannelSettings } from './channels.js';
import { accountOf, loadSmsSettings } from './settings.js';
import { findSender } from './whatsapp.js';

// Meta rates each WhatsApp number by how people take its messages, and limits
// or locks one that does badly (docs/sms.md). The CRM asks Twilio every hour,
// stops what it starts by itself (templates, booking reminders) while
// something is wrong, and tells the admins once. Answers within the 24 hours
// still go, since those people wrote first.

export type Pause = 'offline' | 'quality' | 'locked';
const WHY: Record<Pause, string> = {
  offline: 'Twilio says the WhatsApp number is offline. Look at the sender in the Twilio Console for the reason.',
  quality: 'Meta rates the WhatsApp number as low quality, which means people block or report its messages.',
  locked: 'Meta locked or disabled the WhatsApp number or its business account.'
};
const NEXT: Record<Pause, string> = {
  offline: 'Templates and booking reminders on WhatsApp go out again by themselves once it is back online.',
  quality: 'Templates and booking reminders on WhatsApp go out again by themselves once the rating is better. Until then, only answer people who write to you.',
  locked: 'Look in Meta Business Suite under Business Support Home for the reason, and ask for a review there or through Twilio Support. When it is solved, press Check again in Settings > Text messages > WhatsApp.'
};
// Twilio's codes for a locked number or account, and a disabled one
const LOCKED = new Set([63051, 63112]);

// What a sender Twilio describes should be paused for, or null
export function pauseFor(status: string | null, quality: string | null): Exclude<Pause, 'locked'> | null {
  if (status?.toUpperCase() === 'OFFLINE') return 'offline';
  return quality && /^(low|red)$/i.test(quality.trim()) ? 'quality' : null;
}

async function pause(kind: Pause): Promise<void> {
  const { rowCount } = await pool.query(
    `update auth.message_channels set paused = $1, paused_reason = $2, paused_at = now() where channel = 'whatsapp' and paused is distinct from $1 and paused is distinct from 'locked'`,
    [kind, WHY[kind]]);
  // once for each pause
  if (rowCount) await queueChannelNotice('whatsapp', 'WhatsApp messages are paused', `${WHY[kind]} ${NEXT[kind]}`);
}

// A message was refused or not delivered, with Twilio's code
export async function noteWhatsAppError(code: unknown): Promise<void> {
  if (LOCKED.has(Number(code))) await pause('locked');
}

export const IDLE_DAYS = 21;
// Twilio: Meta can lock a number without traffic for 30 days (error 63051)
async function tellIdle(s: ChannelSettings): Promise<void> {
  const { rows } = await pool.query<{ tell: boolean }>(
    `select greatest(c.idle_told_at, c.updated_at, (select max(coalesce(t.sent_at, t.created_at)) from crm.pc_0069 t
         where t.channel[1] = 'whatsapp' and t.status[1] <> 'failed' and (t.from_number = $1 or t.to_number = $1))) < now() - make_interval(days => $2) as tell
     from auth.message_channels c where c.channel = 'whatsapp'`, [s.number, IDLE_DAYS]);
  if (!rows[0]?.tell) return;
  await pool.query("update auth.message_channels set idle_told_at = now() where channel = 'whatsapp'");
  await queueChannelNotice('whatsapp', 'The WhatsApp number is not being used',
    `Nothing was sent or received on WhatsApp for ${IDLE_DAYS} days. Meta can lock a number after 30 days without messages. Send it a WhatsApp message from your own phone and answer that from the CRM.`);
}

// again: an admin says a lock is solved
export async function checkWhatsApp(again = false): Promise<void> {
  const s = await loadChannel('whatsapp');
  const account = accountOf(await loadSmsSettings());
  if (STRICT_MODE || !account || !s.number || !s.enabled || !(await vendorAllowed('twilio'))) return;
  const sender = await findSender(account, s.number);
  // not there says nothing about its standing; the settings page tells
  if (!sender) return;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 50) : null);
  const status = text(sender.status);
  const quality = text(sender.properties?.quality_rating);
  const wrong = pauseFor(status, quality);
  await pool.query(
    `update auth.message_channels set sender_status = $1, quality = $2, checked_at = now(),
       paused = case when $3 then null else paused end, paused_reason = case when $3 then null else paused_reason end, paused_at = case when $3 then null else paused_at end
     where channel = 'whatsapp'`, [status, quality, again || (!wrong && s.paused !== 'locked')]);
  if (wrong) await pause(wrong);
  else await tellIdle(s);
}

export function startWhatsAppCheck(log: { error: (o: unknown, m: string) => void }): () => void {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await checkWhatsApp();
    } catch (err) {
      log.error(err, 'checking the WhatsApp number failed');
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(run, 60_000);
  const every = setInterval(run, 60 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
