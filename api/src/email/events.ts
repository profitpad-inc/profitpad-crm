import type pg from 'pg';
import sanitizeHtml from 'sanitize-html';
import { withTx } from '../db.js';
import { contactIdByEmail } from '../contact-emails.js';
import { SIGNATURE_OPTIONS } from '../signature.js';
import { EMAIL_ACTOR } from './send.js';
import { loadEmailSettings, fromHeader } from './settings.js';
import { REPLY_TOKEN_RE } from './links.js';
import { sendOne } from './postmark.js';

// What Postmark tells us (routes/email.ts receives the calls):
//   Delivery, Open, Click            -> the email record (and the contact's last open/click)
//   Bounce (hard), SpamComplaint     -> the email record, and the contact is opted out
//   SubscriptionChange (suppressed)  -> the contact is opted out
//   inbound mail to reply+<token>@   -> an inbound email record on the same thread
// Every call is kept in auth.email_events first, so a retried call is handled once.

type Payload = Record<string, unknown>;

// Campaigns whose counts need recomputing (the email worker does it in bulk).
export const dirtyCampaigns = new Set<string>();

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const ID = /^[0-9a-f]{10}$/;

export function eventKey(p: Payload, traceId: string | undefined): string {
  if (traceId && /^[A-Za-z0-9-]{8,100}$/.test(traceId)) return `trace:${traceId}`;
  const parts = [p.RecordType, p.MessageID, p.Recipient ?? p.Email, p.ReceivedAt ?? p.DeliveredAt ?? p.BouncedAt ?? p.ChangedAt, p.ID ?? p.OriginalLink ?? '']
    .map((x) => String(x ?? ''));
  return parts.join('|').slice(0, 300);
}

interface EmailRow {
  id: string;
  status: string | null;
  thread_id: string | null;
  owner: string[] | null;
  subject: string | null;
}

async function findEmail(c: pg.PoolClient, p: Payload): Promise<EmailRow | null> {
  const meta = (p.Metadata ?? {}) as Record<string, unknown>;
  const byId = str(meta.email_id);
  const sql = `select pc_0031_id as id, status[1] as status, thread_id, owner, subject from crm.pc_0031 where record_status = 'active' and `;
  if (byId && ID.test(byId)) {
    const { rows } = await c.query(sql + 'pc_0031_id = $1 for update', [byId]);
    if (rows[0]) return rows[0];
  }
  const mid = str(p.MessageID);
  if (!mid) return null;
  const { rows } = await c.query(sql + 'provider_message_id = $1 order by created_at limit 1 for update', [mid]);
  return rows[0] ?? null;
}

async function associatedIds(c: pg.PoolClient, emailId: string, objectCode: string): Promise<string[]> {
  const { rows } = await c.query(
    `select other_record_id as id from crm.associations_both where object_type_id = 'pc_0031' and record_id = $1 and other_object_type_id = $2`,
    [emailId, objectCode]
  );
  return rows.map((r) => r.id);
}

// by primary or additional email
const contactByEmail = (c: pg.PoolClient, address: string | null): Promise<string | null> => contactIdByEmail(c, address);

async function contactsFor(c: pg.PoolClient, email: EmailRow | null, address: string | null): Promise<string[]> {
  if (email) {
    const ids = await associatedIds(c, email.id, 'pc_0010');
    if (ids.length) return ids;
  }
  const one = await contactByEmail(c, address);
  return one ? [one] : [];
}

async function campaignOf(c: pg.PoolClient, email: EmailRow | null): Promise<string | null> {
  if (!email) return null;
  return (await associatedIds(c, email.id, 'pc_0058'))[0] ?? null;
}

// Opens and clicks this soon after the email arrived are a security scanner,
// not a person (seen live: an "open" in the same second as the delivery, from
// an old Edge browser signature scanners use). Measured from the delivery, or
// from the send when the delivery has not been reported yet.
export const MACHINE_AFTER_DELIVERY_MS = 5_000;
export const MACHINE_AFTER_SEND_MS = 10_000;

export function isMachineEvent(at: string | Date, deliveredAt: string | Date | null, sentAt: string | Date | null): boolean {
  const t = new Date(at).getTime();
  if (Number.isNaN(t)) return false;
  if (deliveredAt) return t - new Date(deliveredAt).getTime() < MACHINE_AFTER_DELIVERY_MS;
  if (sentAt) return t - new Date(sentAt).getTime() < MACHINE_AFTER_SEND_MS;
  return false;
}

export type OptOutReason = 'unsubscribed' | 'hard_bounce' | 'spam_complaint' | 'manual' | 'suppressed' | 'soft_bounces';

// Soft bounces in a row (no delivery in between) that opt an address out:
// Postmark's guidance is 3 to 5; mailbox-full and over-quota addresses rarely
// recover once they have failed this often.
export const SOFT_BOUNCE_LIMIT = 3;

// Counts a soft bounce for an address; true when it reached the limit.
export async function countSoftBounce(c: pg.PoolClient, address: string, messageId: string | null): Promise<boolean> {
  const { rows } = await c.query(
    `insert into auth.email_soft_bounces (email, count, last_message_id, last_at) values (lower($1), 1, $2, now())
     on conflict (email) do update set
       count = auth.email_soft_bounces.count + case when auth.email_soft_bounces.last_message_id is not distinct from excluded.last_message_id then 0 else 1 end,
       last_message_id = excluded.last_message_id, last_at = now()
     returning count`,
    [address, messageId]
  );
  return rows[0].count >= SOFT_BOUNCE_LIMIT;
}

// A delivery means the address works again.
export async function clearSoftBounces(c: pg.PoolClient, address: string | null): Promise<void> {
  if (address) await c.query('delete from auth.email_soft_bounces where email = lower($1)', [address]);
}

export async function optOut(c: pg.PoolClient, contactIds: string[], reason: OptOutReason, campaignId: string | null): Promise<void> {
  if (!contactIds.length) return;
  await c.query(
    `update crm.pc_0010 set email_opt_out = '{true}', email_opt_out_reason = array[$2], email_opt_out_at = now()
     where pc_0010_id = any($1) and email_opt_out is distinct from '{true}'`,
    [contactIds, reason]
  );
  if (campaignId) {
    if (reason === 'unsubscribed') {
      await c.query(
        'update auth.email_outbox set unsubscribed_at = coalesce(unsubscribed_at, now()) where campaign_id = $1 and contact_id = any($2)',
        [campaignId, contactIds]
      );
    }
    dirtyCampaigns.add(campaignId);
  }
}

const time = (v: unknown): string => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? s : new Date().toISOString();
};

// One call to the outbound webhook. Returns false when it was seen before.
export async function handleEvent(p: Payload, traceId: string | undefined): Promise<boolean> {
  const type = str(p.RecordType) ?? 'Unknown';
  return withTx({ ...EMAIL_ACTOR, source: 'postmark_webhook' }, async (c) => {
    const { rowCount } = await c.query(
      `insert into auth.email_events (event_key, record_type, message_id, recipient, payload) values ($1, $2, $3, $4, $5)
       on conflict do nothing`,
      [eventKey(p, traceId), type, str(p.MessageID), str(p.Recipient) ?? str(p.Email), p]
    );
    if (!rowCount) return false;
    const email = type === 'SubscriptionChange' && !p.MessageID ? null : await findEmail(c, p);
    const campaign = await campaignOf(c, email);
    if (campaign) dirtyCampaigns.add(campaign);
    // written off for want of an answer from Postmark (campaigns.ts), but here it is
    if (email?.status === 'failed' && campaign && ['Delivery', 'Open', 'Click', 'Bounce', 'SpamComplaint'].includes(type)) {
      const { rows: out } = await c.query(
        `update auth.email_outbox set status = 'sent', sent_at = coalesce(sent_at, handed_at), handed_at = null, error = null
         where campaign_id = $1 and email_id = $2 and status = 'failed' and handed_at is not null returning sent_at`,
        [campaign, email.id]
      );
      if (out[0]) {
        await c.query(
          `update crm.pc_0031 set status = '{sent}', error = null, sent_at = coalesce(sent_at, $2), provider_message_id = coalesce(provider_message_id, $3) where pc_0031_id = $1`,
          [email.id, out[0].sent_at, str(p.MessageID)]
        );
      }
    }

    switch (type) {
      case 'Delivery':
        await clearSoftBounces(c, str(p.Recipient));
        if (email) {
          await c.query(
            `update crm.pc_0031 set delivered_at = coalesce(delivered_at, $2::timestamptz),
               status = case when status <@ '{queued,sent}' then '{delivered}'::text[] else status end
             where pc_0031_id = $1`,
            [email.id, time(p.DeliveredAt)]
          );
        }
        break;
      case 'Open':
      case 'Click': {
        if (!email) break;
        const at = time(p.ReceivedAt);
        const { rows: times } = await c.query('select delivered_at, sent_at from crm.pc_0031 where pc_0031_id = $1', [email.id]);
        // security scanners fetch the tracking image and follow links the moment
        // mail arrives: kept in auth.email_events, not counted
        if (isMachineEvent(at, times[0]?.delivered_at ?? null, times[0]?.sent_at ?? null)) break;
        const [first, count, last] = type === 'Open'
          ? ['first_opened_at', 'open_count', 'email_last_opened_at']
          : ['first_clicked_at', 'click_count', 'email_last_clicked_at'];
        await c.query(
          `update crm.pc_0031 set ${first} = least(coalesce(${first}, $2::timestamptz), $2::timestamptz), ${count} = coalesce(${count}, 0) + 1
           where pc_0031_id = $1`,
          [email.id, at]
        );
        const contacts = await contactsFor(c, email, str(p.Recipient));
        if (contacts.length) {
          await c.query(
            `update crm.pc_0010 set ${last} = greatest(coalesce(${last}, $2::timestamptz), $2::timestamptz) where pc_0010_id = any($1)`,
            [contacts, at]
          );
        }
        break;
      }
      case 'Bounce': {
        // hard bounces (and anything Postmark deactivated the address for) stop marketing email
        const hard = p.Type === 'HardBounce' || p.TypeCode === 1 || p.Inactive === true;
        const why = [str(p.Type), str(p.Description), str(p.Details)].filter(Boolean).join(': ');
        if (email) {
          await c.query(
            `update crm.pc_0031 set error = $2, bounced_at = case when $3 then coalesce(bounced_at, $4::timestamptz) else bounced_at end,
               status = case when $3 then '{bounced}'::text[] else status end
             where pc_0031_id = $1`,
            [email.id, why.slice(0, 2000) || 'bounced', hard, time(p.BouncedAt)]
          );
        }
        if (hard) {
          await optOut(c, await contactsFor(c, email, str(p.Email)), 'hard_bounce', campaign);
        } else if ((p.Type === 'SoftBounce' || p.TypeCode === 4096) && str(p.Email)) {
          // mailbox full, account disabled, over quota: a few in a row and the address stops getting marketing email
          if (await countSoftBounce(c, str(p.Email)!, str(p.MessageID))) {
            await optOut(c, await contactsFor(c, email, str(p.Email)), 'soft_bounces', campaign);
          }
        }
        break;
      }
      case 'SpamComplaint':
        if (email) await c.query(`update crm.pc_0031 set status = '{complained}' where pc_0031_id = $1`, [email.id]);
        await optOut(c, await contactsFor(c, email, str(p.Email)), 'spam_complaint', campaign);
        break;
      case 'SubscriptionChange': {
        // reactivations are left to people: opting someone back in is a decision
        if (p.SuppressSending !== true) break;
        const reason: OptOutReason = p.SuppressionReason === 'HardBounce' ? 'hard_bounce'
          : p.SuppressionReason === 'SpamComplaint' ? 'spam_complaint' : 'unsubscribed';
        await optOut(c, await contactsFor(c, email, str(p.Recipient)), reason, campaign);
        break;
      }
      default:
        break;
    }
    return true;
  });
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const textToHtml = (s: string) => `<p>${escapeHtml(s).replace(/\r?\n/g, '<br>')}</p>`;

// The reply's own Message-ID header, so mailbox logging (mailbox/sync.ts)
// does not log it a second time.
function rfcMessageId(p: Payload): string | null {
  const headers = (Array.isArray(p.Headers) ? p.Headers : []) as Payload[];
  const h = headers.find((x) => typeof x?.Name === 'string' && x.Name.toLowerCase() === 'message-id');
  const v = typeof h?.Value === 'string' ? h.Value.trim() : '';
  return v && v.length <= 900 ? v : null;
}

function replyToken(p: Payload): string | null {
  const all = [p.MailboxHash, ...((Array.isArray(p.ToFull) ? p.ToFull : []) as Payload[]).map((t) => t?.MailboxHash)];
  for (const h of all) if (typeof h === 'string' && REPLY_TOKEN_RE.test(h)) return h;
  return null;
}

// One inbound email (a reply to reply+<token>@). Returns what happened.
export async function handleInbound(p: Payload, traceId: string | undefined): Promise<'logged' | 'forwarded' | 'unmatched' | 'duplicate'> {
  const token = replyToken(p);
  const key = traceId ? `inbound:${traceId}` : `inbound:${str(p.MessageID) ?? eventKey(p, undefined)}`;
  // attachments are not kept (the payload would be large); their names are
  const slim: Payload = { ...p, Attachments: ((Array.isArray(p.Attachments) ? p.Attachments : []) as Payload[]).map((a) => ({ Name: a?.Name, ContentType: a?.ContentType, ContentLength: a?.ContentLength })) };
  const out = await withTx({ ...EMAIL_ACTOR, source: 'postmark_inbound' }, async (c) => {
    const { rowCount } = await c.query(
      `insert into auth.email_events (event_key, record_type, message_id, recipient, payload) values ($1, 'Inbound', $2, $3, $4) on conflict do nothing`,
      [key.slice(0, 300), str(p.MessageID), str(p.From), slim]
    );
    if (!rowCount) return 'duplicate' as const;
    if (!token) return 'unmatched' as const;
    const { rows } = await c.query(
      `select pc_0031_id as id, status[1] as status, thread_id, owner, subject from crm.pc_0031 where reply_token = $1 and record_status = 'active' for update`,
      [token]
    );
    const original: EmailRow | undefined = rows[0];
    if (!original) return 'unmatched' as const;

    const from = str(p.From);
    const html = str(p.HtmlBody);
    const body = html ? sanitizeHtml(html, SIGNATURE_OPTIONS).trim() : textToHtml(str(p.StrippedTextReply) ?? str(p.TextBody) ?? '');
    const subject = str(p.Subject) ?? `Re: ${original.subject ?? ''}`;
    const { rows: made } = await c.query(
      `insert into crm.pc_0031 (name, subject, body, from_address, to_addresses, cc_addresses, direction, status, sent_at, thread_id, owner, message_id, logged_via)
       values ($1, $1, $2, $3, $4, $5, '{inbound}', '{received}', $6, $7, $8, $9, '{postmark}')
       on conflict do nothing returning pc_0031_id as id`,
      [subject.slice(0, 500), body, from, str(p.To), str(p.Cc), time(p.Date), original.thread_id ?? original.id, original.owner, rfcMessageId(p)]
    );
    // already logged from a mailbox (the reply went to a person too)
    if (!made[0]) return 'duplicate' as const;
    const replyId = made[0].id as string;
    if (!original.thread_id) await c.query('update crm.pc_0031 set thread_id = $2 where pc_0031_id = $1', [original.id, original.id]);
    await c.query('update crm.pc_0031 set replied_at = coalesce(replied_at, now()) where pc_0031_id = $1', [original.id]);

    const contacts = await contactsFor(c, original, from);
    const campaign = await campaignOf(c, original);
    for (const id of contacts) await c.query(`select meta.associate('pc_0031', $1, 'pc_0010', $2)`, [replyId, id]);
    for (const code of ['pc_0011', 'pc_0012', 'pc_0013']) {
      for (const id of await associatedIds(c, original.id, code)) await c.query('select meta.associate($1, $2, $3, $4)', ['pc_0031', replyId, code, id]);
    }
    if (campaign) {
      await c.query(`select meta.associate('pc_0031', $1, 'pc_0058', $2)`, [replyId, campaign]);
      dirtyCampaigns.add(campaign);
    }
    return 'logged' as const;
  });
  if (out !== 'unmatched') return out;

  // Mail to the reply domain that matches nothing sent goes to a person.
  const s = await loadEmailSettings();
  // with replies off nothing is forwarded (each forward is another billed email)
  if (!s.replies_enabled || !s.fallback_address || !s.token || !s.from_address) return out;
  const from = str(p.From) ?? 'unknown sender';
  const html = str(p.HtmlBody);
  await sendOne(s.token, {
    From: fromHeader(s.from_name, s.from_address),
    To: s.fallback_address,
    ...(str(p.From) ? { ReplyTo: from } : {}),
    Subject: `Fwd: ${str(p.Subject) ?? '(no subject)'}`,
    HtmlBody: `<p>Forwarded by the CRM: this email came to ${escapeHtml(str(p.OriginalRecipient) ?? str(p.To) ?? 'the reply address')} from ${escapeHtml(from)} and matches no email the CRM sent.</p><hr>`
      + (html ? sanitizeHtml(html, SIGNATURE_OPTIONS) : textToHtml(str(p.TextBody) ?? '')),
    TrackOpens: false,
    TrackLinks: 'None',
    MessageStream: s.transactional_stream
  });
  return 'forwarded';
}
