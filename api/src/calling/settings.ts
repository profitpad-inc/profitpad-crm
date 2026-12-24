import type { FastifyRequest } from 'fastify';
import { pool, withTx } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import type { Principal } from '../auth.js';
import { checkPhone } from '../phone.js';
import { requireAiAllowed } from '../automations/ai.js';
import { requireNotSandbox, SANDBOX_MODE } from '../sandbox-mode.js';
import { open, seal, secretBoxReady } from '../secret-box.js';
import { requireVendor, vendorAllowed } from '../strict-mode.js';
import { accountOf, loadSmsSettings, smsBaseUrl } from '../sms/settings.js';
import { call, findNumber, setNumberVoice, type TwilioAccount } from '../sms/twilio.js';
import { ensureModel } from './speech.js';
import { summaryKey } from './summary-key.js';
import { checkCanTranscribe, transcriptsOut } from './transcripts.js';
import { ACTION_TYPES, type CallAction, type CallGroup, type CallMenu, type Hours } from './twiml.js';

// Settings > Calling (migration 0214): the main number, ring groups, phone
// menus, business hours, voicemail and recording (auth.call_settings), and how
// each user takes calls (auth.call_users). The Twilio account is the one texts
// use (Settings > Text messages).

export interface CallSettings {
  enabled: boolean;
  main_number: string | null;
  ring_seconds: number;
  recording: boolean;
  // of recorded calls and voicemails (transcripts.ts)
  transcripts: boolean;
  // by AI, from the transcripts (summaries.ts)
  summaries: boolean;
  recording_notice: string;
  voicemail_greeting: string;
  groups: CallGroup[];
  menus: CallMenu[];
  main_group: string | null;
  incoming: CallAction;
  hours: Hours | null;
  time_zone: string;
  after_hours: CallAction;
  account: TwilioAccount | null;
  // what browsers sign in to Twilio with; null until Set up on Twilio
  key: { sid: string; secret: string; app: string } | null;
}

export async function loadCallSettings(): Promise<CallSettings> {
  const [{ rows }, sms] = await Promise.all([pool.query('select * from auth.call_settings'), loadSmsSettings()]);
  const r = rows[0] ?? {};
  const account = accountOf(sms);
  let secret: string | null = null;
  if (r.api_key_secret && secretBoxReady()) {
    try {
      secret = open(r.api_key_secret);
    } catch {
      secret = null; // sealed with another MASTER_ENCRYPTION_KEY
    }
  }
  return {
    enabled: r.enabled === true, main_number: r.main_number ?? null, ring_seconds: r.ring_seconds ?? 20, recording: r.recording === true,
    transcripts: r.transcripts === true, summaries: r.summaries === true,
    recording_notice: r.recording_notice ?? '', voicemail_greeting: r.voicemail_greeting ?? '', groups: r.groups ?? [], menus: r.menus ?? [],
    main_group: r.main_group ?? null, incoming: r.incoming ?? { type: 'owner' }, hours: r.hours ?? null, time_zone: r.time_zone ?? 'America/Toronto',
    after_hours: r.after_hours ?? { type: 'voicemail' }, account,
    // a key made on another account does not work on this one
    key: account && r.account_sid === account.accountSid && r.api_key_sid && secret && r.app_sid ? { sid: r.api_key_sid, secret, app: r.app_sid } : null
  };
}

export function missingForCalls(s: CallSettings): string[] {
  const out: string[] = [];
  if (!s.account) out.push('the Twilio account (Settings > Text messages)');
  if (!s.main_number) out.push('a main number');
  if (!s.key) out.push('Set up on Twilio');
  if (!s.enabled) out.push('calling to be turned on');
  return out;
}
export const callsReady = (s: CallSettings): boolean => !SANDBOX_MODE && missingForCalls(s).length === 0;

export const VOICE_PATH = '/v1/twilio/voice';
export const voiceUrl = (path: string, q: Record<string, string> = {}, req?: FastifyRequest): string => {
  const qs = new URLSearchParams(q).toString();
  return `${smsBaseUrl(req)}${VOICE_PATH}/${path}${qs ? `?${qs}` : ''}`;
};

// A number calls may go to or come from: US and Canada, and nothing that
// charges the caller extra.
export function callable(input: string): { ok: true; e164: string } | { ok: false; reason: string } {
  if (/^\s*(911|112|988)\s*$/.test(input)) return { ok: false, reason: 'The CRM cannot call emergency or crisis lines. Use a phone.' };
  const c = checkPhone(input);
  if (!c.valid || !c.e164) return { ok: false, reason: 'This is not a valid phone number.' };
  if (c.region !== 'US' && c.region !== 'CA') return { ok: false, reason: 'Calls only go to US and Canadian numbers.' };
  if (c.type === 'premium_rate') return { ok: false, reason: 'Calls do not go to premium-rate numbers.' };
  return { ok: true, e164: c.e164 };
}

// ---- checking what an admin saves ------------------------------------------------------

const ID = /^[a-z0-9]{1,20}$/;
const USER = /^[0-9a-f]{10}$/;
const obj = (v: unknown, name: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest(`${name} is not valid`);
  return v as Record<string, unknown>;
};
const words = (v: unknown, name: string, max: number): string => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t) throw badRequest(`${name} is required`);
  if (t.length > max) throw badRequest(`${name} can have at most ${max} characters`);
  return t;
};
const list = (v: unknown, name: string, max: number): unknown[] => {
  if (!Array.isArray(v)) throw badRequest(`${name} must be a list`);
  if (v.length > max) throw badRequest(`${name}: at most ${max}`);
  return v;
};

export function checkGroups(v: unknown): CallGroup[] {
  const seen = new Set<string>();
  return list(v, 'groups', 50).map((raw) => {
    const g = obj(raw, 'a group');
    if (typeof g.id !== 'string' || !ID.test(g.id) || seen.has(g.id)) throw badRequest('every group needs its own id');
    seen.add(g.id);
    const name = words(g.name, 'A group name', 60);
    const users = [...new Set(list(g.user_ids, `People in ${name}`, 10))];
    if (users.some((u) => typeof u !== 'string' || !USER.test(u))) throw badRequest(`${name} has someone who is not a user`);
    return { id: g.id, name, user_ids: users as string[] };
  });
}

type Known = { groups: Set<string>; menus: Set<string> };
export function checkAction(v: unknown, known: Known, name: string): CallAction {
  const a = obj(v, name);
  const type = a.type as CallAction['type'];
  if (!ACTION_TYPES.includes(type)) throw badRequest(`${name}: choose what happens`);
  const group = (id: unknown) => {
    if (typeof id !== 'string' || !known.groups.has(id)) throw badRequest(`${name}: choose a group`);
    return id;
  };
  switch (type) {
    case 'owner': return { type };
    case 'user':
      if (typeof a.user_id !== 'string' || !USER.test(a.user_id)) throw badRequest(`${name}: choose a person`);
      return { type, user_id: a.user_id };
    case 'group': return { type, group_id: group(a.group_id) };
    case 'menu':
      if (typeof a.menu_id !== 'string' || !known.menus.has(a.menu_id)) throw badRequest(`${name}: choose a menu`);
      return { type, menu_id: a.menu_id };
    case 'voicemail': return a.group_id ? { type, group_id: group(a.group_id) } : { type };
    case 'number': {
      const n = callable(String(a.number ?? ''));
      if (!n.ok) throw badRequest(`${name}: ${n.reason}`);
      return { type, number: n.e164 };
    }
    case 'message': return { type, text: words(a.text, `${name}: the message`, 600) };
  }
}

export function checkMenus(v: unknown, groups: Set<string>): CallMenu[] {
  const raw = list(v, 'menus', 30).map((m) => obj(m, 'a menu'));
  const ids = raw.map((m) => m.id);
  if (ids.some((id) => typeof id !== 'string' || !ID.test(id)) || new Set(ids).size !== ids.length) throw badRequest('every menu needs its own id');
  const known: Known = { groups, menus: new Set(ids as string[]) };
  return raw.map((m) => {
    const name = words(m.name, 'A menu name', 60);
    const digits = new Set<string>();
    const options = list(m.options, `Keys in ${name}`, 12).map((o) => {
      const x = obj(o, `A key in ${name}`);
      if (typeof x.digit !== 'string' || !/^[0-9*#]$/.test(x.digit)) throw badRequest(`${name}: a key must be 0 to 9, * or #`);
      if (digits.has(x.digit)) throw badRequest(`${name}: key ${x.digit} is used twice`);
      digits.add(x.digit);
      return { digit: x.digit, action: checkAction(x.action, known, `${name}, key ${x.digit}`) };
    });
    if (!options.length) throw badRequest(`${name} needs at least one key`);
    return { id: m.id as string, name, greeting: words(m.greeting, `${name}: what callers hear`, 1000), options, fallback: checkAction(m.fallback, known, `${name}, no key pressed`) };
  });
}

export function checkHours(v: unknown): Hours | null {
  if (v === null) return null;
  const out: Hours = {};
  for (const [day, range] of Object.entries(obj(v, 'hours'))) {
    const ok = /^[0-6]$/.test(day) && Array.isArray(range) && range.length === 2 && range.every((t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
    if (!ok) throw badRequest('hours are not valid');
    const [from, to] = range as [string, string];
    if (from >= to) throw badRequest('Closing time must be after opening time.');
    out[day] = [from, to];
  }
  return out;
}

function checkZone(v: unknown): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: String(v) }).resolvedOptions().timeZone;
  } catch {
    throw badRequest('That is not a time zone.');
  }
}

export async function saveCallSettings(p: Principal, b: Record<string, unknown>): Promise<CallSettings> {
  requireNotSandbox('calling');
  const cur = await loadCallSettings();
  const next = { ...cur };
  const flag = (k: 'enabled' | 'recording' | 'transcripts' | 'summaries') => {
    if (b[k] === undefined) return;
    if (typeof b[k] !== 'boolean') throw badRequest(`${k} must be true or false`);
    next[k] = b[k];
  };
  flag('enabled');
  flag('recording');
  flag('transcripts');
  if (next.transcripts && !cur.transcripts) await checkCanTranscribe();
  flag('summaries');
  if (next.summaries && !cur.summaries) {
    const ai = await summaryKey();
    if (!ai) throw badRequest('Call summaries need an Anthropic or Gemini key. Add one in Settings > Card scanner or Settings > Connections first.');
    await requireAiAllowed(ai.type);
  }
  if (b.main_number !== undefined) {
    const n = b.main_number ? callable(String(b.main_number)) : null;
    if (n && !n.ok) throw badRequest(`The main number: ${n.reason}`);
    next.main_number = n?.ok ? n.e164 : null;
  }
  if (b.ring_seconds !== undefined) {
    if (!Number.isInteger(b.ring_seconds) || (b.ring_seconds as number) < 5 || (b.ring_seconds as number) > 60) throw badRequest('Ring for 5 to 60 seconds.');
    next.ring_seconds = b.ring_seconds as number;
  }
  if (b.recording_notice !== undefined) next.recording_notice = words(b.recording_notice, 'The recording notice', 300);
  if (b.voicemail_greeting !== undefined) next.voicemail_greeting = words(b.voicemail_greeting, 'The voicemail greeting', 600);
  if (b.time_zone !== undefined) next.time_zone = checkZone(b.time_zone);
  if (b.hours !== undefined) next.hours = checkHours(b.hours);
  if (b.groups !== undefined) next.groups = checkGroups(b.groups);
  // checked again even when only the groups changed: one still in use may be gone
  const groups = new Set(next.groups.map((g) => g.id));
  next.menus = checkMenus(b.menus ?? next.menus, groups);
  const known: Known = { groups, menus: new Set(next.menus.map((m) => m.id)) };
  next.incoming = checkAction(b.incoming ?? next.incoming, known, 'Incoming calls');
  next.after_hours = checkAction(b.after_hours ?? next.after_hours, known, 'After hours');
  if (b.main_group !== undefined) next.main_group = typeof b.main_group === 'string' && b.main_group ? b.main_group : null;
  if (next.main_group && !groups.has(next.main_group)) throw badRequest('The main group is gone. Choose another.');

  let numbers: { user_id: string; number: string }[] | null = null;
  if (b.numbers !== undefined) {
    numbers = Object.entries(obj(b.numbers, 'numbers')).filter(([, v]) => v).map(([user_id, v]) => {
      const n = callable(String(v));
      if (!USER.test(user_id)) throw badRequest('numbers must be listed by user id');
      if (!n.ok) throw badRequest(`${String(v)}: ${n.reason}`);
      return { user_id, number: n.e164 };
    });
    if (new Set(numbers.map((x) => x.number)).size !== numbers.length) throw badRequest('Two people cannot have the same number.');
  } else numbers = (await pool.query('select user_id, number from auth.call_users where number is not null')).rows;
  if (numbers!.some((x) => x.number === next.main_number)) throw badRequest('The main number cannot also be someone\'s own number.');

  const needs = missingForCalls({ ...next, enabled: true });
  if (needs.length) {
    if (b.enabled === true) throw badRequest(`Calling still needs ${needs.join(', ')}.`);
    next.enabled = false;
  }
  if (next.enabled && !cur.enabled) await requireVendor('twilio');
  await withTx({ principal: p, source: 'settings' }, async (c) => {
    await c.query(
      `update auth.call_settings set enabled = $1, main_number = $2, ring_seconds = $3, recording = $4, recording_notice = $5, voicemail_greeting = $6,
         groups = $7, menus = $8, main_group = $9, incoming = $10, hours = $11, time_zone = $12, after_hours = $13, updated_by = $14, transcripts = $15, summaries = $16, updated_at = now() where id`,
      [next.enabled, next.main_number, next.ring_seconds, next.recording, next.recording_notice, next.voicemail_greeting, JSON.stringify(next.groups),
        JSON.stringify(next.menus), next.main_group, JSON.stringify(next.incoming), next.hours ? JSON.stringify(next.hours) : null, next.time_zone,
        JSON.stringify(next.after_hours), p.actor, next.transcripts, next.summaries]
    );
    if (b.numbers === undefined) return;
    // cleared first, so two people can swap numbers
    await c.query('update auth.call_users set number = null, updated_at = now() where number is not null');
    for (const x of numbers!) {
      await c.query('insert into auth.call_users (user_id, number) values ($1, $2) on conflict (user_id) do update set number = excluded.number, updated_at = now()', [x.user_id, x.number]);
    }
  });
  if (next.transcripts && !cur.transcripts) void ensureModel().catch(() => undefined); // its state is shown in Settings
  return loadCallSettings();
}

// ---- Twilio's side -------------------------------------------------------------------------

// ok: calls come to the CRM. missing: they go elsewhere. not_found: not on
// this account. no_voice: the number cannot take calls.
export type NumberState = 'ok' | 'missing' | 'not_found' | 'no_voice';

async function allNumbers(s: CallSettings): Promise<string[]> {
  const { rows } = await pool.query('select number from auth.call_users where number is not null order by number');
  return [...(s.main_number ? [s.main_number] : []), ...rows.map((r) => r.number as string)];
}

export async function callSettingsOut(req: FastifyRequest, s: CallSettings) {
  const { rows } = await pool.query('select user_id, number from auth.call_users where number is not null');
  const states: Record<string, NumberState> = {};
  if (!SANDBOX_MODE && s.account && (await vendorAllowed('twilio'))) {
    const want = voiceUrl('incoming', {}, req);
    await Promise.all((await allNumbers(s)).map(async (n) => {
      const x = await findNumber(s.account!, n).catch(() => undefined); // undefined: Twilio could not be asked
      if (x !== undefined) states[n] = !x ? 'not_found' : !x.voice ? 'no_voice' : x.voice_url === want && !x.app && !x.trunk ? 'ok' : 'missing';
    }));
  }
  const { account, key, ...rest } = s;
  const ai = await summaryKey();
  return {
    ...rest, transcription: await transcriptsOut(), summary_ai: ai?.type ?? null, summary_ai_from: ai?.from ?? null, has_account: !!account, set_up: !!key, ready: callsReady(s), missing: missingForCalls(s),
    text_number: (await loadSmsSettings()).from_number, incoming_url: voiceUrl('incoming', {}, req),
    numbers: Object.fromEntries(rows.map((r) => [r.user_id as string, r.number as string])), number_states: states
  };
}

// Makes the API key and TwiML app browsers call through (once), and points
// every number's incoming calls at the CRM.
export async function connectCalling(req: FastifyRequest, p: Principal): Promise<void> {
  requireNotSandbox('calling');
  const s = await loadCallSettings();
  const account = s.account;
  if (!account) throw badRequest('Save the Twilio account in Settings > Text messages first.');
  if (!s.main_number) throw badRequest('Save the main number first.');
  if (!voiceUrl('incoming', {}, req).startsWith('https://')) throw badRequest('Twilio can only reach the CRM at a public https address.');
  if (!secretBoxReady()) throw new ApiError(503, 'The server cannot store secrets: MASTER_ENCRYPTION_KEY is not set.', 'not_configured');
  await requireVendor('twilio');
  try {
    // every number is checked before anything is changed
    const found = [];
    for (const n of await allNumbers(s)) {
      const x = await findNumber(account, n);
      if (!x) throw new ApiError(400, `${n} is not a number on this Twilio account.`, 'twilio_number_missing');
      if (!x.voice) throw new ApiError(400, `${n} cannot take calls. Choose a number with Voice in Twilio.`, 'twilio_number_missing');
      found.push(x);
    }
    const app = { VoiceUrl: voiceUrl('outgoing', {}, req), VoiceMethod: 'POST', StatusCallback: voiceUrl('ended', {}, req), StatusCallbackMethod: 'POST' };
    if (s.key) await call(account, 'POST', `/Applications/${s.key.app}.json`, app);
    else {
      const made = await call(account, 'POST', '/Applications.json', { FriendlyName: 'CRM calling', ...app });
      const key = await call(account, 'POST', '/Keys.json', { FriendlyName: 'CRM calling' });
      await pool.query(
        'update auth.call_settings set api_key_sid = $1, api_key_secret = $2, app_sid = $3, account_sid = $4, updated_by = $5, updated_at = now() where id',
        [String(key.sid), seal(String(key.secret)), String(made.sid), account.accountSid, p.actor]
      );
    }
    for (const x of found) await setNumberVoice(account, x.sid, voiceUrl('incoming', {}, req), voiceUrl('ended', {}, req));
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(502, `Twilio did not take the change: ${(err as Error).message}`, 'twilio_failed');
  }
}

// ---- how one user takes calls -----------------------------------------------------------------

export interface CallPrefs { ring_browser: boolean; ring_phone: boolean; own_phone: string | null; call_with: 'browser' | 'phone'; number: string | null }
const DEFAULTS: CallPrefs = { ring_browser: true, ring_phone: false, own_phone: null, call_with: 'browser', number: null };

export async function loadPrefs(userId: string): Promise<CallPrefs> {
  const { rows } = await pool.query('select ring_browser, ring_phone, own_phone, call_with, number from auth.call_users where user_id = $1', [userId]);
  return (rows[0] as CallPrefs | undefined) ?? DEFAULTS;
}

export async function savePrefs(userId: string, b: Record<string, unknown>): Promise<CallPrefs> {
  requireNotSandbox('calling');
  const next = { ...(await loadPrefs(userId)) };
  for (const k of ['ring_browser', 'ring_phone'] as const) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== 'boolean') throw badRequest(`${k} must be true or false`);
    next[k] = b[k];
  }
  if (b.own_phone !== undefined) {
    const n = b.own_phone ? callable(String(b.own_phone)) : null;
    if (n && !n.ok) throw badRequest(n.reason);
    next.own_phone = n?.ok ? n.e164 : null;
    // ringing a CRM number would send the call round in circles
    if (next.own_phone && (await pool.query('select 1 from auth.call_settings where main_number = $1 union all select 1 from auth.call_users where number = $1', [next.own_phone])).rows[0]) {
      throw badRequest('That is one of the CRM\'s own numbers. Enter your own phone.');
    }
  }
  if (b.call_with !== undefined) {
    if (b.call_with !== 'browser' && b.call_with !== 'phone') throw badRequest('call_with must be browser or phone');
    next.call_with = b.call_with;
  }
  if (!next.own_phone && (next.ring_phone || next.call_with === 'phone')) throw badRequest('Add your phone number first.');
  await pool.query(
    `insert into auth.call_users (user_id, ring_browser, ring_phone, own_phone, call_with) values ($1, $2, $3, $4, $5)
     on conflict (user_id) do update set ring_browser = excluded.ring_browser, ring_phone = excluded.ring_phone, own_phone = excluded.own_phone,
       call_with = excluded.call_with, updated_at = now()`,
    [userId, next.ring_browser, next.ring_phone, next.own_phone, next.call_with]
  );
  return loadPrefs(userId);
}
