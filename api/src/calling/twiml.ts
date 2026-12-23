import { createHmac, randomBytes } from 'node:crypto';

// What the CRM answers Twilio with (TwiML), the tokens browsers call with, and
// the rules for where a call goes. Nothing here reads the database.

// ---- where an incoming call goes ---------------------------------------------------

export type CallAction =
  | { type: 'owner' } // the contact's owner, then the main group
  | { type: 'user'; user_id: string }
  | { type: 'group'; group_id: string }
  | { type: 'menu'; menu_id: string }
  | { type: 'voicemail'; group_id?: string } // group_id: who hears about it
  | { type: 'number'; number: string } // a phone outside the CRM
  | { type: 'message'; text: string }; // says it and hangs up
export const ACTION_TYPES = ['owner', 'user', 'group', 'menu', 'voicemail', 'number', 'message'] as const;

export interface CallGroup { id: string; name: string; user_ids: string[] }
export interface CallMenu { id: string; name: string; greeting: string; options: { digit: string; action: CallAction }[]; fallback: CallAction }
// weekday (Sunday is 0) to opening and closing time; a day left out is closed
export type Hours = Record<string, [string, string]>;

// Who is rung, one batch after another. Someone already rung is not rung again.
export function ringPlan(action: CallAction, ctx: { owner: string | null; mainGroup: string | null; groups: CallGroup[] }): string[][] {
  const members = (id: string | null | undefined) => ctx.groups.find((g) => g.id === id)?.user_ids ?? [];
  const batches = action.type === 'owner' ? [ctx.owner ? [ctx.owner] : [], members(ctx.mainGroup)]
    : action.type === 'user' ? [[action.user_id]]
    : action.type === 'group' ? [members(action.group_id)] : [];
  const seen = new Set<string>();
  return batches.map((b) => b.filter((u) => !seen.has(u) && !!seen.add(u))).filter((b) => b.length);
}

export function isOpen(hours: Hours | null, timeZone: string, now: Date): boolean {
  if (!hours) return true;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday ?? '');
  const range = hours[String(day)];
  const at = `${parts.hour}:${parts.minute}`;
  return !!range && at >= range[0] && at < range[1];
}

// ---- TwiML ---------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

type Attrs = Record<string, string | number | boolean | null | undefined>;
export function el(name: string, attrs: Attrs = {}, ...children: string[]): string {
  const a = Object.entries(attrs).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => ` ${k}="${esc(String(v))}"`).join('');
  return children.length ? `<${name}${a}>${children.join('')}</${name}>` : `<${name}${a}/>`;
}
export const text = esc;
export const say = (words: string) => el('Say', {}, esc(words));
export const hangup = () => el('Hangup');
export const response = (...verbs: string[]) => `<?xml version="1.0" encoding="UTF-8"?><Response>${verbs.join('')}</Response>`;

export const identityOf = (userId: string) => `u_${userId}`;
export const userOfIdentity = (from: unknown): string | null => /^client:u_([0-9a-f]{10})$/.exec(String(from ?? ''))?.[1] ?? null;

export interface RingTarget { user_id: string; browser: boolean; phone: string | null }
// Twilio rings at most ten at once
export const MAX_RING = 10;

export function ring(o: {
  targets: RingTarget[]; callId: string; url: (path: string, q: Record<string, string>) => string;
  next: string; seconds: number; callerId: string; record: boolean;
}): string {
  const nouns = o.targets.flatMap((t) => [
    ...(t.browser ? [el('Client', {
      ...(o.record ? { url: o.url('notice', { c: o.callId }) } : {}),
      statusCallback: o.url('leg', { c: o.callId, u: t.user_id }), statusCallbackEvent: 'answered'
    }, el('Identity', {}, identityOf(t.user_id)), el('Parameter', { name: 'call_id', value: o.callId }))] : []),
    // answered by a person, not their voicemail: they press 1
    ...(t.phone ? [el('Number', { url: o.url('screen', { c: o.callId, u: t.user_id }) }, t.phone)] : [])
  ]).slice(0, MAX_RING);
  return el('Dial', {
    action: o.next, timeout: o.seconds, answerOnBridge: true, callerId: o.callerId, ...recordAttrs(o.record, o.url('recording', { c: o.callId }))
  }, ...nouns);
}

// Each side on its own track at Twilio, so a transcript could tell who spoke.
// People hear both in both ears: the CRM plays them mixed (recordingUrl)
export const recordAttrs = (on: boolean, callback: string): Attrs =>
  (on ? { record: 'record-from-answer-dual', recordingStatusCallback: callback, recordingStatusCallbackEvent: 'completed' } : {});

export function voicemail(greeting: string, action: string, callback: string): string {
  return say(greeting) + el('Record', {
    maxLength: 180, timeout: 6, finishOnKey: '#', playBeep: true, action, recordingStatusCallback: callback, recordingStatusCallbackEvent: 'completed'
  }) + hangup();
}

export const recordingUrl = (accountSid: string, sid: string) =>
  `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Recordings/${sid}.mp3?RequestedChannels=1`;

// Whether a person was on the other end. DialCallStatus says completed when
// someone picked up but hung up before being connected (did not press 1).
export function wasBridged(p: Record<string, string>): boolean {
  if (p.DialBridged !== undefined) return p.DialBridged === 'true';
  return p.DialCallStatus === 'completed' || p.DialCallStatus === 'answered';
}

export type Outcome = 'answered' | 'missed' | 'voicemail' | 'no_answer' | 'busy' | 'failed';
export function outcomeOf(direction: 'inbound' | 'outbound', answered: boolean, status: string | null | undefined): Outcome {
  if (answered) return 'answered';
  if (direction === 'inbound') return 'missed';
  return status === 'busy' ? 'busy' : status === 'failed' ? 'failed' : 'no_answer';
}

// ---- the token a browser calls with ------------------------------------------------------

export const TOKEN_SECONDS = 3600;
export function voiceToken(o: { accountSid: string; keySid: string; keySecret: string; appSid: string; userId: string; now?: number }): string {
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const body = `${part({ typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' })}.${part({
    jti: `${o.keySid}-${now}-${randomBytes(6).toString('hex')}`, iss: o.keySid, sub: o.accountSid, iat: now, exp: now + TOKEN_SECONDS,
    grants: { identity: identityOf(o.userId), voice: { incoming: { allow: true }, outgoing: { application_sid: o.appSid } } }
  })}`;
  return `${body}.${createHmac('sha256', o.keySecret).update(body).digest('base64url')}`;
}
