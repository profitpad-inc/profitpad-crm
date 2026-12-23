import { pool, type Db } from '../db.js';
import { cleanEmailHtml } from './html.js';
import { readCall, gmailBase, type ProviderRow } from './providers.js';

// Replying to and forwarding a logged email: what is quoted under the new
// text, and the headers that keep it in the same conversation.

export type ReplyMode = 'reply' | 'forward';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export interface Quoted {
  subject: string | null;
  body: string | null;
  from_address: string | null;
  to_addresses: string | null;
  cc_addresses: string | null;
  at: Date | null;
}

// "Tue, Dec 22, 2026 at 3:35 PM" in the sender's time zone (UTC when it is not known)
export function quoteDate(at: Date, zone: string | null): string {
  const say = (timeZone: string) => {
    const day = at.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone });
    return `${day} at ${at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone })}`;
  };
  try {
    return say(zone || 'UTC');
  } catch {
    return say('UTC');
  }
}

// The earlier email as it goes under a reply or in a forward, marked up like
// Gmail does (gmail_quote), which mail apps and the CRM fold behind "•••".
// Inline pictures (cid:) are not in the CRM, so they are left out.
export function quoteHtml(q: Quoted, mode: ReplyMode, zone: string | null): string {
  const raw = (q.body ?? '').replace(/<(head|style|script|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<p class="pc-email-attachments">[\s\S]*?<\/p>/, '');
  const body = (/<[a-z][\s\S]*>/i.test(raw) ? cleanEmailHtml(raw) : esc(raw).replace(/\r?\n/g, '<br>'))
    .replace(/<img\b(?![^>]*\ssrc="(?!cid:)[^"])[^>]*>/gi, '');
  const from = q.from_address?.trim() || null;
  if (mode === 'forward') {
    const lines = [
      ['From', from], ['Date', q.at ? quoteDate(q.at, zone) : null], ['Subject', q.subject], ['To', q.to_addresses], ['Cc', q.cc_addresses]
    ].filter((l): l is [string, string] => !!l[1]).map(([k, v]) => `${k}: ${esc(v)}<br>`).join('');
    return `<br><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>${lines}</div><br>${body}</div>`;
  }
  const who = q.at && from ? `On ${quoteDate(q.at, zone)}, ${esc(from)} wrote:` : from ? `${esc(from)} wrote:` : 'Earlier email:';
  return `<br><div class="gmail_quote"><div class="gmail_attr">${who}<br></div>`
    + `<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #cccccc;padding-left:1ex">${body}</blockquote></div>`;
}

export interface ReplyHeaders { inReplyTo: string; references: string[] }

// ids the CRM made up for messages that had none (sync.ts) mean nothing to anyone else
const real = (id: string | null) => !!id && /^<[^<>\s]+>$/.test(id) && !/\.crm\.invalid>$/i.test(id);

// thread: the conversation's emails, oldest first, with the answered one
// among them. In-Reply-To names it (or, when it has no Message-ID, the newest
// one before it that does); References the conversation up to it.
export function replyHeaders(thread: { id: string; message_id: string | null }[], answered: string): ReplyHeaders | null {
  const at = thread.findIndex((e) => e.id === answered);
  if (at < 0) return null;
  const ids = [...new Set(thread.slice(0, at + 1).map((e) => e.message_id).filter(real) as string[])];
  const inReplyTo = ids.at(-1);
  // the first and the newest, as RFC 5322 suggests for long ones
  return inReplyTo ? { inReplyTo, references: ids.length > 20 ? [ids[0]!, ...ids.slice(-19)] : ids } : null;
}

// The emails of the conversation an email belongs to, oldest first.
export async function conversationOf(db: Db, emailId: string): Promise<{ id: string; message_id: string | null }[]> {
  const { rows } = await db.query(
    `select t.pc_0031_id as id, t.message_id from crm.pc_0031 e
     join crm.pc_0031 t on t.pc_0031_id = coalesce(e.thread_id, e.pc_0031_id) or t.thread_id = coalesce(e.thread_id, e.pc_0031_id)
     where e.pc_0031_id = $1 and t.record_status in ('active', 'archived') and coalesce(t.status[1], '') not in ('scheduled', 'sending', 'failed', 'cancelled')
     order by coalesce(t.sent_at, t.created_at), t.pc_0031_id`,
    [emailId]
  );
  return rows;
}

// Gmail's own id for the conversation in the sending mailbox, so the reply
// joins it there too (recipients go by the headers). Known only when that
// mailbox logged or sent one of its emails, and read with the reading
// permission: without it the reply goes out all the same.
export async function gmailThreadId(cfg: ProviderRow, mailbox: string, emailIds: string[]): Promise<string | undefined> {
  if (cfg.provider !== 'google' || !emailIds.length) return undefined;
  try {
    const { rows } = await pool.query<{ pid: string }>(
      `select pid from (
         select email_id, provider_message_id as pid from auth.mailbox_logged where provider = 'google' and mailbox = $1 and email_id = any ($2)
         union all
         select email_id, provider_message_id from auth.mailbox_sends where provider = 'google' and mailbox = $1 and status = 'sent' and email_id = any ($2)
       ) x where pid is not null order by array_position($2::text[], email_id) desc limit 1`,
      [mailbox, emailIds]
    );
    if (!rows[0]) return undefined;
    const res = await readCall(cfg, mailbox, `${gmailBase()}/gmail/v1/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(rows[0].pid)}?format=minimal`);
    if (!res.ok) return undefined;
    return ((await res.json()) as { threadId?: string }).threadId || undefined;
  } catch {
    return undefined;
  }
}
