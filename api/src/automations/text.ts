import { createHash } from 'node:crypto';
import type { Principal } from '../auth.js';
import { ApiError, badRequest } from '../errors.js';
import { once } from '../request-ids.js';
import { MAX_BODY, type SmsMessage, type sendText } from '../sms/send.js';
import type { Scope } from './model.js';

// sendText() in an automation (docs/automations.md): one transactional text to
// one contact, through the same sendText as the contact page, which checks
// access, opt-out, the number and the Twilio settings.

// What a run needs in its settings. Sending is creating a text message, so
// there is no separate scope: coverage, read_only and the limits of a person's
// own role apply to these as to any object scope.
export const TEXT_SCOPES: Scope[] = [
  { kind: 'object', object: 'contacts', action: 'read' },
  { kind: 'object', object: 'sms_messages', action: 'create' }
];

export interface TextRequest {
  contactId: string;
  body: string;
  to?: string;
  channel?: 'whatsapp';
  template?: { sid: string; variables?: Record<string, unknown> };
}

// what the code gets back
export type TextResult = Pick<SmsMessage, 'id' | 'status' | 'from_number' | 'to_number' | 'sent_at'>;
// what is kept for the retry id
type Kept = TextResult | { failed: string; message_id: string } | { unconfirmed: string };

const KEYS = ['contact', 'body', 'to', 'channel', 'template'];

export function readText(a: Record<string, unknown>): TextRequest {
  const extra = Object.keys(a).filter((k) => !KEYS.includes(k));
  if (extra.length) throw badRequest(`sendText has unknown keys: ${extra.join(', ')} (known: ${KEYS.join(', ')})`);
  if (Array.isArray(a.contact)) throw badRequest('sendText texts one contact: contact is one contact id, not a list');
  if (typeof a.contact !== 'string' || !/^[0-9a-f]{10}$/.test(a.contact)) throw badRequest('sendText needs contact: the id of the contact to text');
  if (a.channel === 'signal') throw badRequest('sendText cannot send on Signal: Signal does not allow automatic messages');
  if (a.channel !== undefined && a.channel !== null && a.channel !== 'sms' && a.channel !== 'whatsapp') throw badRequest('sendText: channel is sms or whatsapp');
  const whatsapp = a.channel === 'whatsapp';
  const template = a.template as { sid?: unknown; variables?: unknown } | null | undefined;
  if (template !== undefined && template !== null) {
    if (!whatsapp) throw badRequest("sendText: template goes with channel: 'whatsapp'");
    if (typeof template !== 'object' || typeof template.sid !== 'string') throw badRequest('sendText: template is {sid, variables}');
    if (a.body) throw badRequest('sendText: a template has its own words, so leave body out');
    if (a.to !== undefined && a.to !== null && typeof a.to !== 'string') throw badRequest("sendText: to is one of the contact's phone numbers");
    return { contactId: a.contact, body: '', ...(a.to ? { to: a.to as string } : {}), channel: 'whatsapp', template: { sid: template.sid, variables: (template.variables ?? {}) as Record<string, unknown> } };
  }
  if (typeof a.body !== 'string' || !a.body.trim()) throw badRequest('sendText needs body: the text to send');
  if (a.body.length > MAX_BODY) throw badRequest(`sendText: body is ${a.body.length} characters; a text can have at most ${MAX_BODY}`);
  if (a.to !== undefined && a.to !== null && typeof a.to !== 'string') throw badRequest("sendText: to is one of the contact's phone numbers, or left out for the first one that can get texts");
  return { contactId: a.contact, body: a.body, ...(a.to ? { to: a.to as string } : {}), ...(whatsapp ? { channel: 'whatsapp' as const } : {}) };
}

// The same for the same text to the same contact in one run, whichever step or
// attempt sends it, so it needs no count of earlier calls (finished steps are
// skipped on a retry, which would shift a count).
export const textRequestId = (runId: string, t: TextRequest) =>
  `run:${runId}:${createHash('sha256').update(JSON.stringify([t.contactId, t.to ?? null, t.body, ...(t.channel ? [t.channel, t.template ?? null] : [])])).digest('hex').slice(0, 40)}`;

// Hands a text to Twilio at most once per run. An error thrown before that (an
// opt-out, no number, not set up) sent nothing, so the run may try again. Once
// it was handed over the outcome is remembered, failures included: Twilio may
// not have answered in time, and the text may still have gone out. A later
// attempt gets the same answer or error, not a second text.
export async function textOnce(run: { id: string; principal: Principal; ownerId: string | null; source: string }, t: TextRequest, send: typeof sendText): Promise<TextResult> {
  const r = await (once(run.principal, 'automation_text', textRequestId(run.id, t), async (): Promise<Kept> => {
    let m: SmsMessage;
    try {
      m = await send({ principal: run.principal, contactId: t.contactId, body: t.body, ...(t.to ? { to: t.to } : {}), ...(t.channel ? { channel: t.channel, template: t.template } : {}), ownerId: run.ownerId, source: run.source });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      return { unconfirmed: (err as Error).message };
    }
    if (m.status === 'failed') return { failed: m.error ?? 'Twilio refused it', message_id: m.id };
    return { id: m.id, status: m.status, from_number: m.from_number, to_number: m.to_number, sent_at: m.sent_at };
  }) as Promise<Kept>).catch((err: unknown): Kept => {
    // an earlier attempt of this run stopped (a crash) while it was sending
    if (err instanceof ApiError && ['request_in_progress', 'outcome_unknown'].includes(err.code)) return { unconfirmed: 'an earlier attempt stopped while sending it' };
    throw err;
  });
  // 4xx, so the run is not tried again by itself
  if ('failed' in r) throw new ApiError(422, `the text failed: ${r.failed}`, 'sms_failed', { message_id: r.message_id });
  if ('unconfirmed' in r) {
    throw new ApiError(409, `the text may or may not have been sent (${r.unconfirmed}), so it is not tried again. Check the contact's text messages before sending it another way.`, 'sms_unconfirmed');
  }
  return { id: r.id, status: r.status, from_number: r.from_number, to_number: r.to_number, sent_at: r.sent_at };
}
