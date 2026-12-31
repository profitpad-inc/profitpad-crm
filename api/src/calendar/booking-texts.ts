// Text reminders to the visitor of a booked meeting (migration 0213). Queued
// in the booking's own transaction as auth.booking_texts rows and sent when
// due by the worker here, through the same sendText as the Texts tab, so each
// one is a text message on the contact and an opt-out is respected. Only a
// visitor who agreed to texts while booking gets them, at the number they gave.
// Settings and text: booking-email-text.ts.

import type pg from 'pg';
import type { Principal } from '../auth.js';
import { pool, type Db } from '../db.js';
import type { FormDefinition } from '../forms.js';
import { SANDBOX_MODE } from '../sandbox-mode.js';
import { agreedToTexts, loadSmsConsentSettings } from '../sms/consent.js';
import { sendText } from '../sms/send.js';
import { loadSmsSettings, northAmerican, smsReady } from '../sms/settings.js';
import { vendorAllowed } from '../strict-mode.js';
import { buildReminderText, type EmailSettings, type MeetingInfo } from './booking-email-text.js';

const TEXT_PRINCIPAL: Principal = {
  keyId: null,
  name: 'Booking reminders',
  scopes: new Set(['write']),
  userId: null,
  actor: 'system:booking',
  permissions: {
    objects: new Map([
      ['pc_0010', { read: true, create: false, edit: false, delete: false, readAll: true, editAll: false, deleteAll: false }],
      ['pc_0069', { read: true, create: true, edit: false, delete: false, readAll: true, editAll: false, deleteAll: false }]
    ]),
    propertyAccess: new Map(),
    ownScope: 'own',
    granted: new Set(),
    teamUserIds: [],
    sharingRules: [],
    knowledgeAccess: 'none'
  }
};

// The contact's phone question on a form, as visitors see it.
const contactPhones = (def: FormDefinition) =>
  def.fields.filter((f) => f.format === 'phone' && f.property?.object === 'contacts' && f.property.name === 'phone' && !f.hidden && !f.from_url);

export interface NamedForm { name: string | null; definition: FormDefinition }

// What the page's forms lack for text reminders (null: nothing). One form has
// to require both the number and agreeing to texts.
export function textReminderProblem(forms: NamedForm[]): string | null {
  const asking = forms.filter((f) => contactPhones(f.definition).length);
  if (!asking.length) return 'Text reminders need one of the forms to ask for the contact\'s phone number.';
  const requiring = asking.filter((f) => contactPhones(f.definition).some((x) => x.required && !x.conditions?.length));
  const called = (f: NamedForm) => `the form "${f.name ?? 'Untitled'}"`;
  if (!requiring.length) return `Text reminders need the phone number to be required, and always shown, on ${called(asking[0])}.`;
  if (!requiring.some((f) => f.definition.fields.some((x) => x.consent === 'sms' && x.required && !x.conditions?.length))) {
    return `Text reminders need "Require agreeing to texts" turned on, on ${called(requiring[0])}.`;
  }
  return null;
}

// The number the visitor gave on a form where they agreed to texts.
export function numberToText(answers: { form: NamedForm; values: Record<string, unknown> }[]): string | null {
  for (const a of answers) {
    if (!agreedToTexts(a.form.definition.fields, a.values)) continue;
    for (const f of contactPhones(a.form.definition)) {
      const v = a.values[f.name];
      if (typeof v === 'string' && v) return v;
    }
  }
  return null;
}

// Why no text reminders go out from this CRM (null: they do).
export async function textSetupProblem(): Promise<string | null> {
  if (SANDBOX_MODE) return 'The sandbox does not send text reminders.';
  if (!smsReady(await loadSmsSettings())) return 'Text messages are not set up (Settings > Text messages), so no text reminders go out.';
  if (!(await vendorAllowed('twilio'))) return 'Strict mode is on and there is no confirmed agreement with Twilio (Settings > Security), so no text reminders go out.';
  return null;
}

// One row per reminder. number: undefined when the meeting moved, for the one
// given when it was booked.
export async function queueBookingTexts(
  client: pg.PoolClient, t: { callId: string; contactId: string | null; host: string; number?: string | null }, info: MeetingInfo, settings: EmailSettings
): Promise<void> {
  if (!settings.text_reminders.length) return;
  let number = t.number ?? null;
  if (t.number === undefined) {
    const { rows } = await client.query('select to_number from auth.booking_texts where call_id = $1 and to_number is not null order by id desc limit 1', [t.callId]);
    number = (rows[0]?.to_number as string | undefined) ?? null;
  }
  const checked = number ? northAmerican(number) : null;
  const problem = !t.contactId || !number ? 'The visitor gave no phone number, or did not agree to texts.' : checked && !checked.ok ? checked.reason : null;
  const { business_name: business } = await loadSmsConsentSettings();
  const body = buildReminderText(info, business);
  for (const m of settings.text_reminders) {
    const at = new Date(info.start.getTime() - m * 60_000);
    // kept even when it is too late to send: a moved meeting reads the number from it
    const reason = problem ?? (at.getTime() <= Date.now() + 60_000 ? 'Booked too late for this reminder.' : null);
    await client.query(
      `insert into auth.booking_texts (call_id, contact_id, minutes_before, meeting_start, send_at, to_number, body, owner_id, status, reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, left($10, 500))`,
      [t.callId, t.contactId, m, info.start, at, checked?.ok ? checked.e164 : number, body, t.host, reason ? 'skipped' : 'queued', reason]
    );
  }
}

// The meeting moved or was cancelled.
export async function cancelBookingTexts(db: Db, callIds: string[]): Promise<void> {
  await db.query(
    `update auth.booking_texts set status = 'cancelled', reason = 'the meeting moved or was cancelled', updated_at = now()
     where call_id = any ($1) and status = 'queued'`, [callIds]);
}

const AT_ONCE = 20;

// Sends what is due. A row is marked before Twilio is called and never picked
// up again, so a crash or a second API process cannot text someone twice.
export async function sendDueBookingTexts(send: typeof sendText = sendText): Promise<number> {
  // the API stopped while sending
  await pool.query(
    `update auth.booking_texts set status = 'failed', reason = 'The CRM stopped while sending it, so it may or may not have gone out.', updated_at = now()
     where status = 'sending' and updated_at < now() - interval '10 minutes'`
  );
  // also changed outside the booking page (in the CRM or on the calendar), or the API was down until the meeting started
  await pool.query(
    `update auth.booking_texts b set status = 'cancelled', updated_at = now(),
       reason = case when b.meeting_start <= now() then 'the meeting had already started' else 'the meeting moved or was cancelled' end
     from crm.pc_0030 c
     where c.pc_0030_id = b.call_id and b.status = 'queued' and b.send_at <= now()
       and (b.meeting_start <= now() or c.record_status <> 'active' or not coalesce(c.status @> '{scheduled}', false) or c.started_at is distinct from b.meeting_start)`
  );
  const { rows } = await pool.query<{ id: string; body: string; to_number: string; owner_id: string | null; contact_id: string | null; agreed: boolean }>(
    `with due as (
       select id from auth.booking_texts where status = 'queued' and send_at <= now() order by send_at limit ${AT_ONCE} for update skip locked
     ), taken as (
       update auth.booking_texts b set status = 'sending', updated_at = now() from due where b.id = due.id returning b.*
     )
     select taken.id, taken.body, taken.to_number, taken.owner_id, who.id as contact_id, coalesce(who.agreed, false) as agreed
     from taken left join lateral (
       -- the meeting's contact now: the one booked with may have been merged into another
       select c.pc_0010_id as id, c.sms_opt_in[1] = 'true' as agreed
       from crm.associations_both a join crm.pc_0010 c on c.pc_0010_id = a.other_record_id and c.record_status = 'active'
       where a.object_type_id = 'pc_0030' and a.record_id = taken.call_id and a.other_object_type_id = 'pc_0010'
       order by c.pc_0010_id = taken.contact_id desc limit 1) who on true`
  );
  const end = (id: string, status: 'sent' | 'skipped' | 'failed', reason: string | null, messageId: string | null = null) =>
    pool.query('update auth.booking_texts set status = $2, reason = left($3, 500), message_id = $4, updated_at = now() where id = $1', [id, status, reason, messageId]);
  let sent = 0;
  for (const r of rows) {
    if (!r.contact_id) { await end(r.id, 'skipped', 'The meeting has no active contact.'); continue; }
    if (!r.agreed) { await end(r.id, 'skipped', 'The contact has not agreed to text messages.'); continue; }
    try {
      const m = await send({ principal: TEXT_PRINCIPAL, contactId: r.contact_id, body: r.body, to: r.to_number, ownerId: r.owner_id, source: 'booking_page', automatic: true });
      if (m.status === 'failed') await end(r.id, 'failed', m.error, m.id);
      else { await end(r.id, 'sent', null, m.id); sent++; }
    } catch (err) {
      await end(r.id, 'failed', (err as Error).message);
    }
  }
  return sent;
}

export function startBookingTextWorker(log: { error: (o: unknown, m: string) => void }): () => void {
  let busy = false;
  const every = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await sendDueBookingTexts();
    } catch (err) {
      log.error(err, 'booking texts: sending reminders failed');
    } finally {
      busy = false;
    }
  }, 30_000);
  return () => clearInterval(every);
}
