import { requireObjectPermission, USER_CAN_SIGN_IN, type Principal } from './auth.js';
import { pool, withTx } from './db.js';
import { ApiError, badRequest } from './errors.js';
import { listSenders } from './mailbox/senders.js';
import { wakeMailWorker } from './mailbox/send.js';
import { createRecord } from './records.js';
import { getObject } from './registry.js';
import { requireNotSandboxAutomation, SANDBOX_MODE } from './sandbox-mode.js';
import { daytime, dueSlots, reminderEmail, reminderText, type ReminderSettings } from './signing-reminder-rules.js';
import { editableRequest, publicLink, readableRequest, requestConfig } from './signing.js';
import { loadSmsConsentSettings } from './sms/consent.js';
import { sendText } from './sms/send.js';
import { loadSmsSettings, smsReady } from './sms/settings.js';

// Reminders to outside signers whose turn it is (migration 0220,
// docs/signing.md). Automatic ones follow the flow's settings as they were
// when the request was sent; anyone who may change a request can also send one
// by hand. Emails go out from the mailbox of the request's owner (by hand: of
// whoever pressed it) through the mailbox worker, texts through the same
// sendText as the Texts tab and only to contacts who agreed to texts. Each one
// is a row in auth.signing_reminders, written before it is sent.

export type Channel = 'email' | 'text';
const CHANNELS: Channel[] = ['email', 'text'];

const all = { read: true, create: true, edit: false, delete: false, readAll: true, editAll: false, deleteAll: false };
const SYSTEM: Principal = { keyId: null, name: 'Signing', scopes: new Set(['write']), userId: null, actor: 'system:signing', permissions: null };
const TEXT_PRINCIPAL: Principal = {
  ...SYSTEM,
  name: 'Signing reminders',
  permissions: {
    objects: new Map([['pc_0010', { ...all, create: false }], ['pc_0069', all]]),
    propertyAccess: new Map(), ownScope: 'own', granted: new Set(), teamUserIds: [], sharingRules: [], knowledgeAccess: 'none'
  }
};

interface Turn {
  request_id: string;
  signer_id: string;
  name: string | null;
  owner: string | null;
  flow_config: string | null;
  expires_at: Date | null;
  turn_started_at: Date;
  public_key: string | null;
  email: string | null;
  contact_id: string | null;
  agreed: boolean;
  opted_out: boolean;
}

// The outside signers who can do something now: whoever fills in the form
// while it is awaited, or everyone ready to sign. Their turn started when the
// request was sent, when changes were asked for, or when the document was fixed
// and the signers before them had signed. A merged contact is the one it was merged into.
async function turns(only: { request: string } | { reminding: true }): Promise<Turn[]> {
  const one = 'request' in only;
  const { rows } = await pool.query<Turn>(
    `select r.pc_0067_id as request_id, s.pc_0068_id as signer_id, r.name, r.owner[1] as owner, r.flow_config, r.expires_at,
       date_trunc('milliseconds', case r.status[1]
         when 'awaiting_form' then coalesce(r.sent_at, r.created_at)
         when 'changes_requested' then coalesce(r.changes_requested_at, r.submitted_at, r.sent_at, r.created_at)
         else greatest(coalesce(r.fixed_at, r.sent_at, r.created_at), (select max(o.signed_at) from crm.pc_0068 o
           where o.request_id = r.pc_0067_id and o.record_status = 'active' and coalesce(o.signing_order, 1) < coalesce(s.signing_order, 1))) end) as turn_started_at,
       s.public_key, s.signer_email as email, c.pc_0010_id as contact_id, coalesce(c.sms_opt_in[1] = 'true', false) as agreed, coalesce(c.sms_opt_out[1] = 'true', false) as opted_out
     from crm.pc_0067 r
     join crm.pc_0068 s on s.request_id = r.pc_0067_id and s.record_status = 'active' and s.kind[1] = 'external'
     left join crm.pc_0010 was on was.pc_0010_id = s.contact_id
     left join crm.pc_0010 c on c.pc_0010_id = coalesce(was.merged_into_id, was.pc_0010_id) and c.record_status = 'active'
     where r.record_status = 'active' and (r.expires_at is null or r.expires_at > now())
       and ((r.status[1] = 'awaiting_signatures' and s.status[1] = 'ready') or (r.status[1] in ('awaiting_form', 'changes_requested') and s.fills_form[1] = 'true'))
       and ${one ? 'r.pc_0067_id = $1' : `(r.flow_config::jsonb #>> '{reminders,email}' = 'true' or r.flow_config::jsonb #>> '{reminders,text}' = 'true')`}
     order by r.expires_at, s.pc_0068_id`,
    one ? [only.request] : []
  );
  return rows;
}

const settingsOf = (t: Turn): ReminderSettings => requestConfig(t).reminders;

// ---- sending one ----------------------------------------------------------------------

async function ownMailbox(userId: string | null) {
  if (!userId) return null;
  const { rows } = await pool.query(`select 1 from crm.pc_0000 u where u.pc_0000_id = $1 and ${USER_CAN_SIGN_IN('u')}`, [userId]);
  if (!rows[0]) return null;
  return (await listSenders(userId, false)).find((s) => s.kind === 'own') ?? null;
}

// Hands the email to the mailbox worker, which sends it right away.
async function emailReminder(t: Turn, from: string | null, by: Principal | null): Promise<string> {
  const link = publicLink(t.public_key);
  if (!link || !t.email) throw badRequest('This signer has no link or no email address.');
  const sender = await ownMailbox(from);
  if (!sender) throw badRequest(by ? 'You have no mailbox the CRM can send from (Settings > Mailboxes).' : "The request's owner has no mailbox the CRM can send from (Settings > Mailboxes).");
  const { subject, html } = reminderEmail(settingsOf(t), link, t.name ?? 'the document');
  const emails = await getObject('emails');
  const id = await withTx(by ? { principal: by, source: 'signing' } : { actor: 'system:signing', source: 'signing' }, async (c) => {
    const emailId = await createRecord(c, emails, SYSTEM, {
      name: subject, subject, body: html, direction: 'outbound', status: 'scheduled',
      from_address: sender.display_name ? `${sender.display_name} <${sender.mailbox}>` : sender.mailbox,
      to_addresses: t.email, scheduled_at: new Date().toISOString(), owner: from
    }, t.contact_id ? [{ object: 'contacts', id: t.contact_id }] : []);
    await c.query(`update crm.pc_0031 set stream = '{one_to_one}' where pc_0031_id = $1`, [emailId]);
    await c.query(
      `insert into auth.mailbox_sends (email_id, user_id, provider, mailbox, from_address, from_name, scheduled_at, status, track)
       values ($1, $2, $3, $4, $4, $5, now(), 'scheduled', false)`,
      [emailId, from, sender.provider, sender.mailbox, sender.display_name]
    );
    return emailId;
  });
  wakeMailWorker();
  return id;
}

function textProblem(t: Turn): string | null {
  if (!t.contact_id) return 'The signer has no active contact.';
  if (t.opted_out) return 'The contact opted out of text messages.';
  if (!t.agreed) return 'The contact has not agreed to text messages.';
  return null;
}

async function textReminder(t: Turn, from: string | null, by: Principal | null, send: typeof sendText): Promise<string> {
  const problem = textProblem(t);
  if (problem) throw badRequest(problem);
  const link = publicLink(t.public_key);
  if (!link) throw badRequest('This signer has no link.');
  const { business_name: business } = await loadSmsConsentSettings();
  const m = await send({
    principal: TEXT_PRINCIPAL, contactId: t.contact_id!, body: reminderText(settingsOf(t), link, t.name ?? 'the document', business), ownerId: from, source: 'signing', automatic: !by || !!by.automation
  });
  if (m.status === 'failed') throw new ApiError(502, m.error ?? 'The text could not be sent.', 'sms_failed');
  return m.id;
}

const end = (id: string, status: 'sent' | 'skipped' | 'failed', reason: string | null, messageId: string | null = null) =>
  pool.query('update auth.signing_reminders set status = $2, reason = left($3, 500), message_id = $4, updated_at = now() where id = $1', [id, status, reason, messageId]);

async function deliver(id: string, t: Turn, channel: Channel, from: string | null, by: Principal | null, send: typeof sendText): Promise<string | null> {
  try {
    await end(id, 'sent', null, channel === 'email' ? await emailReminder(t, from, by) : await textReminder(t, from, by, send));
    return null;
  } catch (err) {
    // refused before it went out (no mailbox, no consent), or an error on the way
    const reason = err instanceof ApiError ? err.message : 'Something went wrong while sending it.';
    await end(id, err instanceof ApiError && err.status < 500 ? 'skipped' : 'failed', reason);
    if (!(err instanceof ApiError)) throw err;
    return reason;
  }
}

// ---- automatic ones ---------------------------------------------------------------------

async function recentlyReminded(signerId: string, channel: Channel, within: string, not = '0'): Promise<boolean> {
  const { rows } = await pool.query(
    `select 1 from auth.signing_reminders where signer_id = $1 and channel = $2 and status in ('sending', 'sent') and created_at > now() - $3::interval and id <> $4 limit 1`,
    [signerId, channel, within, not]
  );
  return !!rows[0];
}

type Log = { error: (o: unknown, m: string) => void };

export async function sendDueReminders(log: Log, now = new Date(), send: typeof sendText = sendText): Promise<number> {
  if (SANDBOX_MODE) return 0;
  await pool.query(
    `update auth.signing_reminders set status = 'failed', reason = 'The CRM stopped while sending it, so it may or may not have gone out.', updated_at = now()
     where status = 'sending' and updated_at < now() - interval '10 minutes'`
  );
  const { rows: zone } = await pool.query<{ zone: string }>('select nightly_time_zone as zone from meta.calc_schedule');
  if (!daytime(now, zone[0]?.zone ?? 'America/Toronto')) return 0;
  let sent = 0;
  for (const seen of await turns({ reminding: true })) {
    try {
      if (!seen.expires_at || !dueSlots(settingsOf(seen), seen.turn_started_at, seen.expires_at, now).length) continue;
      // read again: they may have signed while the ones before went out
      const t = (await turns({ request: seen.request_id })).find((x) => x.signer_id === seen.signer_id);
      if (!t?.expires_at) continue;
      const s = settingsOf(t);
      for (const { slot } of dueSlots(s, t.turn_started_at, t.expires_at, now)) {
        for (const channel of CHANNELS.filter((c) => s[c])) {
          const { rows } = await pool.query<{ id: string }>(
            `insert into auth.signing_reminders (request_id, signer_id, turn_started_at, slot, channel) values ($1, $2, $3, $4, $5)
             on conflict do nothing returning id`,
            [t.request_id, t.signer_id, t.turn_started_at, slot, channel]
          );
          if (!rows[0]) continue;
          if (await recentlyReminded(t.signer_id, channel, '20 hours', rows[0].id)) {
            await end(rows[0].id, 'skipped', 'Another reminder went out less than a day before.');
          } else if (!(await deliver(rows[0].id, t, channel, t.owner, null, send))) sent++;
        }
      }
    } catch (err) {
      log.error(err, `signing reminder for request ${seen.request_id} failed`);
    }
  }
  return sent;
}

export function startSigningReminders(log: Log): () => void {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await sendDueReminders(log);
    } catch (err) {
      log.error(err, 'signing reminders failed');
    } finally {
      busy = false;
    }
  };
  const every = setInterval(run, 5 * 60_000);
  return () => clearInterval(every);
}

// ---- by hand, and what was sent ------------------------------------------------------------

export async function remindSigner(p: Principal, requestId: string, signerId: string, input: { email?: unknown; text?: unknown }, send: typeof sendText = sendText) {
  requireNotSandboxAutomation(p, 'automation_emails');
  await editableRequest(p, requestId);
  const channels = CHANNELS.filter((c) => input[c] === true);
  if (!channels.length) throw badRequest('Pick email, text or both.');
  if (channels.includes('email')) requireObjectPermission(p, await getObject('emails'), 'create');
  if (channels.includes('text')) requireObjectPermission(p, await getObject('sms_messages'), 'create');
  const t = (await turns({ request: requestId })).find((x) => x.signer_id === signerId);
  if (!t) throw new ApiError(409, 'This signer has nothing to do right now, so there is nothing to remind them of.', 'conflict');
  const results: { channel: Channel; sent: boolean; error: string | null }[] = [];
  for (const channel of channels) {
    if (await recentlyReminded(signerId, channel, '2 minutes')) {
      results.push({ channel, sent: false, error: 'A reminder just went out. Wait a few minutes before sending another.' });
      continue;
    }
    const { rows } = await pool.query<{ id: string }>(
      `insert into auth.signing_reminders (request_id, signer_id, turn_started_at, slot, channel, sent_by) values ($1, $2, $3, 'manual', $4, $5) returning id`,
      [requestId, signerId, t.turn_started_at, channel, p.userId]
    );
    const error = await deliver(rows[0]!.id, t, channel, p.userId, p, send);
    results.push({ channel, sent: !error, error });
  }
  return { results };
}

// For the request's page: who can be reminded now and how, and what went out.
// What the mailbox or Twilio said later wins over "sent".
export async function remindersOf(p: Principal, requestId: string) {
  await readableRequest(p, requestId);
  const now = await turns({ request: requestId });
  const { rows } = await pool.query(
    `select r.signer_id, r.channel, r.created_at as at, r.slot <> 'manual' as automatic,
       case when r.status = 'sent' and (m.status = 'failed' or t.status[1] = 'failed') then 'failed' else r.status end as status,
       coalesce(r.reason, case when m.status = 'failed' then m.last_error end, t.error) as reason
     from auth.signing_reminders r
     left join auth.mailbox_sends m on r.channel = 'email' and m.email_id = r.message_id
     left join crm.pc_0069 t on r.channel = 'text' and t.pc_0069_id = r.message_id
     where r.request_id = $1 order by r.created_at desc, r.id desc limit 100`,
    [requestId]
  );
  const emailProblem = now.length && !(await ownMailbox(p.userId)) ? 'You have no mailbox the CRM can send from.' : null;
  const textsOff = now.length && !smsReady(await loadSmsSettings()) ? 'Text messages are not set up.' : null;
  return {
    can_remind: now.map((t) => ({ signer_id: t.signer_id, email_problem: emailProblem, text_problem: textsOff ?? textProblem(t) })),
    reminders: rows as { signer_id: string; channel: Channel; at: Date; automatic: boolean; status: string; reason: string | null }[]
  };
}
