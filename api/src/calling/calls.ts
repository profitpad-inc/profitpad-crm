import { callName } from '../activity-names.js';
import { publicApiUrl, recordFilter, requireObjectPermission, requireScope, type Principal } from '../auth.js';
import { pool, withTx, type Db } from '../db.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { queueCallNotice } from '../notifications/emails.js';
import { assertAccessible, objectForWrite, visibleProperties } from '../records.js';
import { getObject } from '../registry.js';
import { requireNotSandbox } from '../sandbox-mode.js';
import { contactNumbers } from '../sms/send.js';
import { call as twilio } from '../sms/twilio.js';
import { requireVendor, STRICT_MODE, vendorAllowed } from '../strict-mode.js';
import { queueTranscript } from './transcripts.js';
import { callable, callsReady, loadCallSettings, loadPrefs, missingForCalls, voiceUrl, type CallSettings } from './settings.js';
import {
  el, hangup, isOpen, outcomeOf, recordAttrs, response, ring, ringPlan, say, userOfIdentity, voicemail, wasBridged,
  type CallAction, type RingTarget
} from './twiml.js';

// Phone calls (docs/calling.md). Each is a calls record (pc_0030) from the
// moment it starts, plus a row in auth.call_sessions while it goes on. Twilio
// asks the CRM what to do next at every step; each on... function here answers
// one of those requests with TwiML.

const CALLS = 'pc_0030';
const CONTACTS = 'pc_0010';
export const SYSTEM = { actor: 'system:calling', source: 'calling' };

export interface Session {
  call_id: string; twilio_sid: string | null; direction: 'inbound' | 'outbound'; via: 'browser' | 'phone' | null; user_id: string | null; contact_id: string | null;
  their_number: string | null; our_number: string | null; state: 'starting' | 'ringing' | 'live' | 'ended'; action: CallAction | null; rung: string[];
  recorded: boolean; started_at: Date; answered_at: Date | null; ended_at: Date | null;
}

async function session(callId: string | undefined): Promise<Session> {
  const { rows } = /^[0-9a-f]{10}$/.test(callId ?? '') ? await pool.query('select * from auth.call_sessions where call_id = $1', [callId]) : { rows: [] };
  if (!rows[0]) throw notFound('This call was not found.');
  return rows[0] as Session;
}

// Open pages of the contact read its calls again (live.ts)
export async function notify(c: Db, s: Pick<Session, 'contact_id' | 'call_id'>, actor = SYSTEM.actor): Promise<void> {
  await c.query("select pg_notify('record_changes', $1)", [JSON.stringify({ c: [[CALLS, s.call_id, actor], ...(s.contact_id ? [[CONTACTS, s.contact_id, actor]] : [])] })]);
}

// The contact with this number: the one last on a call with it, else the oldest
async function contactFor(number: string): Promise<{ id: string; name: string | null; owner: string | null } | null> {
  const { rows } = await pool.query(
    `select c.pc_0010_id as id, nullif(btrim(c.name), '') as name, c.owner[1] as owner from crm.pc_0010 c
     where c.record_status = 'active' and c.phone @> jsonb_build_array(jsonb_build_object('value', $1::text))
     order by (select max(t.started_at) from crm.associations_both a join crm.pc_0030 t on t.pc_0030_id = a.other_record_id
         where a.object_type_id = '${CONTACTS}' and a.record_id = c.pc_0010_id and a.other_object_type_id = '${CALLS}'
           and (t.from_number = $1 or t.to_number = $1)) desc nulls last, c.created_at, c.pc_0010_id limit 1`,
    [number]
  );
  return rows[0] ?? null;
}

// The company with this number, when no contact has it
const companyFor = async (number: string): Promise<{ id: string; name: string | null } | null> =>
  (await pool.query(
    `select pc_0011_id as id, nullif(btrim(name), '') as name from crm.pc_0011
     where record_status = 'active' and phone @> jsonb_build_array(jsonb_build_object('value', $1::text)) order by created_at limit 1`, [number])).rows[0] ?? null;

async function insertCall(c: Db, o: { direction: 'inbound' | 'outbound'; from: string; to: string; owner: string | null; name: string; sid: string | null; on: [string, string][] }): Promise<string> {
  const { rows } = await c.query(
    `insert into crm.pc_0030 (name, call_type, direction, call_outcome, started_at, from_number, to_number, owner, twilio_sid, logged_via)
     values ($1, '{call}', $2, '{in_progress}', now(), $3, $4, $5, $6, '{calling}') returning pc_0030_id as id`,
    [o.name, [o.direction], o.from, o.to, o.owner ? [o.owner] : null, o.sid]
  );
  for (const [object, id] of o.on) await c.query('select meta.associate($1, $2, $3, $4)', [CALLS, rows[0].id, object, id]);
  return rows[0].id as string;
}

const nameFor = (who: string | null) => callName({ call_type: 'call' }, new Date(), who?.slice(0, 80) ?? null);

// ---- calling someone --------------------------------------------------------------------

const DIALS_PER_MINUTE = 10;

export async function dial(p: Principal, b: { to?: unknown; contact_id?: unknown; object?: unknown; id?: unknown; via?: unknown }) {
  requireScope(p, 'write');
  requireNotSandbox('calling');
  const user = p.userId;
  // a call needs a person to talk: not a key, a connected app or an automation
  if (!user || !p.session || p.automation) throw new ApiError(403, 'Calls can only be made by someone signed in to the CRM.', 'forbidden');
  requireObjectPermission(p, await getObject('calls'), 'create');
  const s = await loadCallSettings();
  if (!callsReady(s)) throw new ApiError(503, `Calling is not set up yet. It needs ${missingForCalls(s).join(', ')} (Settings > Calling).`, 'calling_not_configured');
  await requireVendor('twilio');
  const to = callable(String(b.to ?? ''));
  if (!to.ok) throw badRequest(to.reason);
  const prefs = await loadPrefs(user);
  const via = b.via === 'phone' || b.via === 'browser' ? b.via : prefs.call_with;
  if (via === 'phone' && !prefs.own_phone) throw badRequest('Add your own phone in Settings > Account first.');
  if (via === 'phone' && prefs.own_phone === to.e164) throw badRequest('That is your own phone.');

  const on = new Map<string, [string, string]>();
  let contact: { id: string; name: string | null } | null = null;
  if (typeof b.contact_id === 'string' && b.contact_id) {
    const contacts = await getObject('contacts');
    requireObjectPermission(p, contacts, 'read');
    await assertAccessible(pool, contacts, p, [b.contact_id]);
    const { rows } = await pool.query('select pc_0010_id as id, nullif(btrim(name), \'\') as name, phone from crm.pc_0010 where pc_0010_id = $1', [b.contact_id]);
    if (!contactNumbers(rows[0]?.phone).some((n) => n.value === to.e164)) throw badRequest('That is not one of this contact\'s phone numbers.');
    contact = rows[0];
  } else {
    // the contact whose page it was called from when it is their number, else
    // the one who has it; only when the caller may see them
    const here = b.object === 'contacts' && typeof b.id === 'string' ? await pool.query(
      `select pc_0010_id as id, nullif(btrim(name), '') as name from crm.pc_0010
       where pc_0010_id = $1 and record_status = 'active' and phone @> jsonb_build_array(jsonb_build_object('value', $2::text))`, [b.id, to.e164]) : null;
    const found = here?.rows[0] ?? await contactFor(to.e164);
    if (found && (await mayRead(p, 'contacts', found.id))) contact = found;
  }
  if (contact) on.set('contact', [CONTACTS, contact.id]);
  if (contact && !(await seesName(p, 'contacts'))) contact = { id: contact.id, name: null };
  let name = contact?.name ?? null;
  if (typeof b.object === 'string' && typeof b.id === 'string') {
    // the record the call was made from
    const obj = await objectForWrite(b.object);
    requireObjectPermission(p, obj, 'read');
    await assertAccessible(pool, obj, p, [b.id]);
    if (obj.object_type_id !== CONTACTS) {
      const { rows } = await pool.query('select meta.association_allowed($1, $2) as ok', [CALLS, obj.object_type_id]);
      if (rows[0]?.ok) on.set('record', [obj.object_type_id, b.id]);
    }
  }
  if (!contact && !on.has('record')) {
    const company = await companyFor(to.e164);
    if (company && (await mayRead(p, 'companies', company.id))) {
      on.set('company', ['pc_0011', company.id]);
      name = (await seesName(p, 'companies')) ? company.name : null;
    }
  }
  const recent = await pool.query("select count(*)::int as n from auth.call_sessions where user_id = $1 and direction = 'outbound' and started_at > now() - interval '1 minute'", [user]);
  if (recent.rows[0].n >= DIALS_PER_MINUTE) throw new ApiError(429, 'Too many calls in a minute. Wait a moment.', 'rate_limited');

  const from = prefs.number ?? s.main_number!;
  const id = await withTx({ principal: p, source: 'calling' }, async (c) => {
    const callId = await insertCall(c, { direction: 'outbound', from, to: to.e164, owner: user, name: nameFor(name ?? to.e164), sid: null, on: [...on.values()] });
    await c.query(
      `insert into auth.call_sessions (call_id, direction, via, user_id, contact_id, their_number, our_number, recorded) values ($1, 'outbound', $2, $3, $4, $5, $6, $7)`,
      [callId, via, user, contact?.id ?? null, to.e164, from, s.recording]
    );
    await notify(c, { call_id: callId, contact_id: contact?.id ?? null }, p.actor);
    return callId;
  });

  if (via === 'phone') {
    try {
      const r = await twilio(s.account!, 'POST', '/Calls.json', {
        To: prefs.own_phone!, From: from, Url: voiceUrl('bridge', { c: id }), Timeout: '25', StatusCallback: voiceUrl('ended'), StatusCallbackEvent: ['completed']
      });
      await saveSid(id, String(r.sid));
    } catch (err) {
      await finish(await session(id), 'failed');
      throw new ApiError(502, `Twilio could not start the call: ${(err as Error).message}`, 'twilio_failed');
    }
  }
  return { call_id: id, via, to: to.e164, from, recorded: s.recording, contact: contact ? { id: contact.id, name: contact.name } : null, name };
}

async function mayRead(p: Principal, object: string, id: string): Promise<boolean> {
  try {
    const obj = await getObject(object);
    requireObjectPermission(p, obj, 'read');
    await assertAccessible(pool, obj, p, [id]);
    return true;
  } catch {
    return false;
  }
}

// a role can hide the name property of records it may read
async function seesName(p: Principal, object: string): Promise<boolean> {
  return visibleProperties(await getObject(object), p).some((x) => x.api_name === 'name');
}

async function saveSid(callId: string, sid: string): Promise<void> {
  await withTx(SYSTEM, async (c) => {
    await c.query('update auth.call_sessions set twilio_sid = $2 where call_id = $1', [callId, sid]);
    await c.query('update crm.pc_0030 set twilio_sid = $2 where pc_0030_id = $1', [callId, sid]);
  });
}

// ---- during a call, for the person on it ---------------------------------------------------

export async function liveCall(p: Principal, callId: string) {
  requireScope(p, 'read');
  const s = await session(callId);
  if (!p.userId || (s.user_id !== p.userId && !s.rung.includes(p.userId))) throw notFound('This call was not found.');
  let contact: { id: string; name: string | null } | null = null;
  if (s.contact_id && (await mayRead(p, 'contacts', s.contact_id))) {
    contact = { id: s.contact_id, name: (await seesName(p, 'contacts')) ? (await pool.query('select name from crm.pc_0010 where pc_0010_id = $1', [s.contact_id])).rows[0]?.name ?? null : null };
  }
  return {
    call_id: s.call_id, direction: s.direction, via: s.via, state: s.state, their_number: s.their_number, recorded: s.recorded, contact,
    mine: s.user_id === p.userId, answered_at: s.answered_at?.toISOString() ?? null, ended_at: s.ended_at?.toISOString() ?? null
  };
}

export async function hangUp(p: Principal, callId: string): Promise<void> {
  requireScope(p, 'write');
  const s = await session(callId);
  if (!p.userId || s.user_id !== p.userId) throw notFound('This call was not found.');
  if (s.state === 'ended') return;
  const account = (await loadCallSettings()).account;
  if (!s.twilio_sid) return finish(s, 'canceled'); // Twilio never heard of it
  if (!account) throw new ApiError(503, 'The Twilio account is not set up.', 'calling_not_configured');
  await twilio(account, 'POST', `/Calls/${encodeURIComponent(s.twilio_sid)}.json`, { Status: 'completed' });
}

// ---- how a call ends -------------------------------------------------------------------------

export async function finish(s: Session, status: string | null): Promise<void> {
  await withTx(SYSTEM, async (c) => {
    const { rows } = await c.query('select * from auth.call_sessions where call_id = $1 for update', [s.call_id]);
    const now = rows[0] as Session | undefined;
    if (!now || now.state === 'ended') return;
    // their own phone never answered, so nobody was called
    const never = now.direction === 'outbound' && now.via === 'phone' && now.state === 'starting';
    const outcome = never ? 'failed' : outcomeOf(now.direction, !!now.answered_at, status);
    await c.query("update auth.call_sessions set state = 'ended', ended_at = now() where call_id = $1", [s.call_id]);
    // a voicemail saved a moment ago stays one
    await c.query(
      `update crm.pc_0030 set call_outcome = case when call_outcome[1] = 'voicemail' then call_outcome else $2::text[] end,
         status = case when $3::timestamptz is not null then '{completed}'::text[] else status end, ended_at = now(),
         duration_seconds = case when $3::timestamptz is not null then greatest(0, round(extract(epoch from now() - $3::timestamptz))) else duration_seconds end
       where pc_0030_id = $1`,
      [s.call_id, [outcome], now.answered_at]
    );
    await notify(c, now);
  });
}

// The first to answer has the call
async function answered(callId: string, userId: string | null, secondsAgo = 0): Promise<void> {
  await withTx(SYSTEM, async (c) => {
    const { rows } = await c.query(
      `update auth.call_sessions set answered_at = now() - make_interval(secs => $3), state = 'live', user_id = coalesce(user_id, $2)
       where call_id = $1 and answered_at is null and state <> 'ended' returning *`,
      [callId, userId, secondsAgo]
    );
    const s = rows[0] as Session | undefined;
    if (!s) return;
    if (s.direction === 'inbound' && userId) await c.query('update crm.pc_0030 set owner = $2 where pc_0030_id = $1', [callId, [userId]]);
    await notify(c, s);
  });
}

// ---- Twilio's requests -------------------------------------------------------------------------

type Params = Record<string, string>;
type Query = Partial<Record<'c' | 'u' | 's' | 't' | 'k' | 'w', string>>;

// Someone calls one of the CRM's numbers
export async function onIncoming(p: Params): Promise<string> {
  const s = await loadCallSettings();
  if (!p.CallSid) throw badRequest('not a Twilio call');
  if (!callsReady(s) || !(await vendorAllowed('twilio'))) return response(el('Reject'));
  const again = await pool.query('select * from auth.call_sessions where twilio_sid = $1', [p.CallSid]);
  let ses = again.rows[0] as Session | undefined;
  if (!ses) {
    const theirs = callable(p.From ?? '');
    const number = theirs.ok ? theirs.e164 : /^\+\d{5,15}$/.test(p.From ?? '') ? p.From! : null; // null: the caller hides it
    const ours = p.To ?? '';
    const contact = number ? await contactFor(number) : null;
    const company = !contact && number ? await companyFor(number) : null;
    const own = await pool.query('select user_id from auth.call_users where number = $1', [ours]);
    const action: CallAction = own.rows[0] ? { type: 'user', user_id: own.rows[0].user_id }
      : isOpen(s.hours, s.time_zone, new Date()) ? s.incoming : s.after_hours;
    ses = await withTx(SYSTEM, async (c) => {
      const callId = await insertCall(c, {
        direction: 'inbound', from: number ?? 'Hidden number', to: ours.slice(0, 40), owner: contact?.owner ?? null, sid: p.CallSid!,
        name: nameFor(contact?.name ?? company?.name ?? number ?? 'a hidden number'), on: contact ? [[CONTACTS, contact.id]] : company ? [['pc_0011', company.id]] : []
      });
      const { rows } = await c.query(
        `insert into auth.call_sessions (call_id, twilio_sid, direction, contact_id, their_number, our_number, state, action, recorded)
         values ($1, $2, 'inbound', $3, $4, $5, 'ringing', $6, $7) returning *`,
        [callId, p.CallSid, contact?.id ?? null, number, ours.slice(0, 40), JSON.stringify(action), s.recording]
      );
      await notify(c, rows[0]);
      return rows[0] as Session;
    });
  }
  const action = ses.action ?? s.incoming;
  const notice = ses.recorded && action.type !== 'voicemail' && action.type !== 'message' ? say(s.recording_notice) : '';
  return response(notice + (await run(s, ses, action, 0)));
}

async function targets(userIds: string[]): Promise<RingTarget[]> {
  const { rows } = await pool.query(
    `select u.pc_0000_id as id, coalesce(c.ring_browser, true) as browser, case when c.ring_phone then c.own_phone end as phone
     from crm.pc_0000 u left join auth.call_users c on c.user_id = u.pc_0000_id
     where u.pc_0000_id = any ($1) and u.record_status = 'active' and not coalesce(u.status, '{}') @> '{deactivated}'`,
    [userIds]
  );
  return userIds.flatMap((id) => rows.filter((r) => r.id === id && (r.browser || r.phone)).map((r) => ({ user_id: id, browser: r.browser, phone: r.phone })));
}

// What the caller hears next. step: which batch of people to ring.
async function run(s: CallSettings, ses: Session, action: CallAction, step: number, tries = 0): Promise<string> {
  const c = ses.call_id;
  const callerId = ses.their_number || ses.our_number || s.main_number!;
  const toVoicemail = () => voicemail(s.voicemail_greeting, voiceUrl('voicemail', { c }), voiceUrl('recording', { c, k: 'voicemail' }));
  if (action.type === 'message') return say(action.text) + hangup();
  if (action.type === 'voicemail') return toVoicemail();
  if (action.type === 'number') {
    if (step > 0) return toVoicemail();
    return el('Dial', { action: voiceUrl('next', { c, s: '1' }), timeout: s.ring_seconds, answerOnBridge: true, callerId, ...recordAttrs(ses.recorded, voiceUrl('recording', { c })) },
      el('Number', ses.recorded ? { url: voiceUrl('notice', { c }) } : {}, action.number));
  }
  if (action.type === 'menu') {
    const menu = s.menus.find((m) => m.id === action.menu_id);
    if (!menu) return toVoicemail();
    return el('Gather', { input: 'dtmf', numDigits: 1, timeout: 6, finishOnKey: '', actionOnEmptyResult: true, action: voiceUrl('menu', { c, t: String(tries) }) }, say(menu.greeting));
  }
  const owner = ses.contact_id ? (await pool.query('select owner[1] as owner from crm.pc_0010 where pc_0010_id = $1', [ses.contact_id])).rows[0]?.owner ?? null : null;
  const plan = ringPlan(action, { owner, mainGroup: s.main_group, groups: s.groups });
  for (let i = step; i < plan.length; i++) {
    const who = await targets(plan[i]!);
    if (!who.length) continue;
    await pool.query('update auth.call_sessions set rung = array(select distinct unnest(rung || $2::text[])) where call_id = $1', [c, who.map((x) => x.user_id)]);
    return ring({ targets: who, callId: c, url: (path, q) => voiceUrl(path, q), next: voiceUrl('next', { c, s: String(i + 1) }), seconds: s.ring_seconds, callerId, record: ses.recorded });
  }
  return toVoicemail();
}

// Ringing ended: someone talked, or on to the next people or voicemail
export async function onNext(q: Query, p: Params): Promise<string> {
  const ses = await session(q.c);
  if (wasBridged(p)) {
    await answered(ses.call_id, null, Number(p.DialCallDuration) || 0);
    await finish(ses, 'completed');
    return response(hangup());
  }
  if (ses.state === 'ended' || p.CallStatus === 'completed') return response(hangup());
  const s = await loadCallSettings();
  return response(await run(s, ses, ses.action ?? s.incoming, Math.max(0, Number(q.s) || 0)));
}

const MENU_TRIES = 3;
export async function onMenu(q: Query, p: Params): Promise<string> {
  const [ses, s] = [await session(q.c), await loadCallSettings()];
  const at = ses.action;
  const menu = at?.type === 'menu' ? s.menus.find((m) => m.id === at.menu_id) : undefined;
  if (!at || !menu) return response(await run(s, ses, { type: 'voicemail' }, 0));
  const picked = menu.options.find((o) => o.digit === p.Digits)?.action;
  const tries = (Number(q.t) || 0) + 1;
  if (!picked && tries < MENU_TRIES) return response((p.Digits ? say('Sorry, that is not one of the choices.') : '') + (await run(s, ses, at, 0, tries)));
  const next = picked ?? menu.fallback;
  // a menu nobody answers, falling back to a menu, would go on for ever
  if (!picked && next.type === 'menu') return response(hangup());
  await pool.query('update auth.call_sessions set action = $2 where call_id = $1', [ses.call_id, JSON.stringify(next)]);
  return response(await run(s, ses, next, 0));
}

// Twilio reports that a leg was answered (in the browser, or by who we called)
export async function onLeg(q: Query, p: Params): Promise<void> {
  if (p.CallStatus !== 'in-progress' && p.CallStatus !== 'answered') return;
  const ses = await session(q.c);
  await answered(ses.call_id, ses.direction === 'inbound' ? q.u ?? null : null);
}

export async function onNotice(q: Query): Promise<string> {
  // w=them: the person called hears the notice an admin wrote
  if (q.w === 'them') return response(say((await loadCallSettings()).recording_notice));
  return response(say('This call is recorded.'));
}

// A user's own phone picked up an incoming call
export async function onScreen(q: Query, p: Params): Promise<string> {
  const ses = await session(q.c);
  if (p.Digits === undefined) {
    return response(el('Gather', { input: 'dtmf', numDigits: 1, timeout: 8, action: voiceUrl('screen', { c: ses.call_id, u: q.u ?? '' }) },
      say(`Business call.${ses.recorded ? ' This call is recorded.' : ''} Press 1 to answer.`)), hangup());
  }
  if (p.Digits !== '1') return response(hangup());
  await answered(ses.call_id, q.u ?? null);
  return response();
}

const dialOut = (ses: Session): string =>
  el('Dial', { action: voiceUrl('done', { c: ses.call_id }), answerOnBridge: true, callerId: ses.our_number, ...recordAttrs(ses.recorded, voiceUrl('recording', { c: ses.call_id })) },
    el('Number', {
      ...(ses.recorded ? { url: voiceUrl('notice', { c: ses.call_id, w: 'them' }) } : {}), statusCallback: voiceUrl('leg', { c: ses.call_id }), statusCallbackEvent: 'answered'
    }, ses.their_number ?? ''));

// A browser starts the call POST /v1/calls/dial prepared, and only that one:
// the number is never taken from the browser here.
export async function onOutgoing(p: Params): Promise<string> {
  const user = userOfIdentity(p.From);
  const { rows } = await pool.query(
    `update auth.call_sessions set state = 'ringing', twilio_sid = $3
     where call_id = $1 and user_id = $2 and direction = 'outbound' and via = 'browser' and state = 'starting' and started_at > now() - interval '2 minutes' returning *`,
    [p.call_id ?? '', user ?? '', p.CallSid ?? null]
  );
  const ses = rows[0] as Session | undefined;
  if (!ses) return response(say('This call could not be started. Please try again.'), hangup());
  await saveSid(ses.call_id, p.CallSid!);
  return response(ses.recorded ? say('This call is recorded.') : '', dialOut(ses));
}

// The user's own phone picked up a call they started from the CRM
export async function onBridge(q: Query, p: Params): Promise<string> {
  const ses = await session(q.c);
  if (ses.direction !== 'outbound' || ses.via !== 'phone' || ses.state !== 'starting') return response(hangup());
  if (p.Digits === undefined) {
    return response(el('Gather', { input: 'dtmf', numDigits: 1, timeout: 8, action: voiceUrl('bridge', { c: ses.call_id }) },
      say(`Your call from the CRM is ready.${ses.recorded ? ' It is recorded.' : ''} Press 1 to connect.`)), hangup());
  }
  if (p.Digits !== '1') return response(hangup());
  await pool.query("update auth.call_sessions set state = 'ringing' where call_id = $1", [ses.call_id]);
  return response(dialOut(ses));
}

// The person called hung up, or never answered
export async function onDone(q: Query, p: Params): Promise<string> {
  await finish(await session(q.c), p.DialCallStatus ?? null);
  return response(hangup());
}

// The whole call is over
export async function onEnded(p: Params): Promise<void> {
  const { rows } = await pool.query('select * from auth.call_sessions where twilio_sid = $1', [p.CallSid ?? '']);
  if (rows[0]) await finish(rows[0] as Session, p.CallStatus ?? null);
}

// Where a call's recording plays from in the CRM (routes.ts, for people who may
// see the call): what its Recording URL links to. Null without a public address.
export const crmRecordingUrl = (callId: string): string | null => (publicApiUrl ? `${publicApiUrl}/v1/calls/${callId}/recording` : null);

// Recordings from before Recording URL was filled in, once at the start
export async function fillRecordingUrls(): Promise<void> {
  if (!publicApiUrl) return;
  await withTx(SYSTEM, (c) => c.query(
    `update crm.pc_0030 set recording_url = $1 || '/v1/calls/' || pc_0030_id || '/recording'
     where recording_sid is not null and recording_url is null and record_status in ('active', 'archived')`, [publicApiUrl]));
}

// A recording is ready at Twilio. By the record, not the session: it can take a while
export async function onRecording(q: Query, p: Params): Promise<void> {
  if (!/^RE[0-9a-f]{32}$/.test(p.RecordingSid ?? '') || p.RecordingStatus !== 'completed' || !/^[0-9a-f]{10}$/.test(q.c ?? '')) return;
  const mail = q.k === 'voicemail';
  let saved = false;
  if (mail && (Number(p.RecordingDuration) || 0) < 2) return; // hung up at the tone
  await withTx(SYSTEM, async (c) => {
    const { rows } = await c.query(
      `update crm.pc_0030 set recording_sid = $2, call_outcome = case when $3 then '{voicemail}'::text[] else call_outcome end,
         duration_seconds = case when $3 then $4 else duration_seconds end, recording_url = coalesce($5, recording_url)
       where pc_0030_id = $1 and record_status in ('active', 'archived') returning pc_0030_id`,
      [q.c, p.RecordingSid, mail, Math.round(Number(p.RecordingDuration) || 0), crmRecordingUrl(q.c!)]
    );
    if (!rows[0]) return;
    saved = true;
    const contact = await c.query('select contact_id from auth.call_sessions where call_id = $1', [q.c]);
    await notify(c, { call_id: q.c!, contact_id: contact.rows[0]?.contact_id ?? null });
  });
  if (saved && (await loadCallSettings()).transcripts) await queueTranscript(q.c!);
}

// ---- recordings -------------------------------------------------------------------------------------

export async function recordingOf(p: Principal, callId: string, mode: 'read' | 'edit' | 'delete'): Promise<string> {
  requireScope(p, mode === 'read' ? 'read' : 'write');
  const calls = await getObject('calls');
  requireObjectPermission(p, calls, mode);
  await assertAccessible(pool, calls, p, [callId], mode);
  const seen = visibleProperties(calls, p).some((x) => x.api_name === 'recording_sid');
  const sid = seen ? (await pool.query('select recording_sid from crm.pc_0030 where pc_0030_id = $1', [callId])).rows[0]?.recording_sid as string | null : null;
  if (!sid) throw notFound('This call has no recording.');
  return sid;
}

export async function deleteRecording(p: Principal, callId: string): Promise<void> {
  const sid = await recordingOf(p, callId, 'delete');
  const account = (await loadCallSettings()).account;
  if (!account) throw new ApiError(503, 'The Twilio account is not set up.', 'calling_not_configured');
  await requireVendor('twilio');
  await twilio(account, 'DELETE', `/Recordings/${encodeURIComponent(sid)}.json`).catch((err: { status?: number }) => {
    if (err.status !== 404) throw new ApiError(502, 'Twilio did not delete the recording. Try again.', 'twilio_failed');
  });
  await withTx({ principal: p, source: 'calling' }, (c) => c.query(
    'update crm.pc_0030 set recording_sid = null, recording_url = nullif(recording_url, $2) where pc_0030_id = $1', [callId, crmRecordingUrl(callId)]));
}

// ---- emails about missed calls and voicemails ----------------------------------------------------------

export async function sendNotices(): Promise<void> {
  // a little after the end, since a voicemail is ready only then
  const { rows } = await pool.query(
    `update auth.call_sessions set noticed = true where direction = 'inbound' and state = 'ended' and not noticed and ended_at < now() - interval '45 seconds' returning *`
  );
  for (const ses of rows as Session[]) {
    const call = (await pool.query(
      "select t.call_outcome[1] as outcome, t.duration_seconds as seconds, t.owner[1] as owner from crm.pc_0030 t where t.pc_0030_id = $1 and t.record_status = 'active'", [ses.call_id])).rows[0];
    if (call?.outcome !== 'missed' && call?.outcome !== 'voicemail') continue;
    if (ses.action?.type === 'message') continue; // it did what it was set up to do
    const s = await loadCallSettings();
    const group = ses.action?.type === 'voicemail' ? ses.action.group_id : undefined;
    const members = (id: string | null | undefined) => s.groups.find((g) => g.id === id)?.user_ids ?? [];
    const to = ses.rung.length ? ses.rung : group ? members(group) : call.owner ? [call.owner as string] : members(s.main_group);
    const contact = ses.contact_id && !STRICT_MODE ? (await pool.query('select nullif(btrim(name), \'\') as name from crm.pc_0010 where pc_0010_id = $1', [ses.contact_id])).rows[0]?.name : null;
    // Strict mode: emails carry no one's name or number
    const who = STRICT_MODE ? 'a caller' : contact ?? ses.their_number ?? 'a hidden number';
    const mail = call.outcome === 'voicemail';
    await queueCallNotice(to, {
      callId: ses.call_id, subject: `${mail ? 'Voicemail' : 'Missed call'} from ${who}`,
      text: mail ? `${who === 'a caller' ? 'A caller' : who} left a voicemail (${call.seconds ?? 0} seconds). Open the call to listen.` : `${who === 'a caller' ? 'A caller' : who} called and nobody answered.`
    });
  }
}
