import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { pool, withTx } from './db.js';
import { ApiError } from './errors.js';
import { secretBoxReady, seal } from './secret-box.js';

// Sandbox mode: a public demo install that anyone may sign in to and play
// with (sandbox.profitpad.com, wiped every week by deploy/sandbox/reset.sh).
// It is PCRM_SANDBOX_MODE in the install's .env, read once at startup, so no
// one signed in can turn it off. Every other install leaves it unset and
// nothing here changes how it works. While it is on:
//   - anyone with a Google or Microsoft account can sign in; a first sign-in
//     makes them a user with the admin role (signUpSandboxUser), and every
//     sign-in gives the admin role back if someone took it away
//   - a few things stay locked, refused by the API whoever asks
//     (requireNotSandbox): turning on Strict mode, changing the Google Maps or
//     Anthropic keys (or turning address suggestions off), the Postmark
//     token and stream IDs, turning Send email on or off, setting up text messages (Twilio), calling, connecting payments, connecting mailboxes and calendars, and
//     adding connections (Settings > Connections, Meetings > Zoom), and "Sign
//     in as" (editing other users stays allowed)
//   - email only goes to people who signed in (sandboxEmailRefusal), texts say
//     what they are and are few (sandboxText), and Claude and Google Maps have
//     daily limits (sandboxUse)
//   - automations send no texts, and email only CRM users, with notify()
//     (automations/demo-rules.ts, requireNotSandboxAutomation)
//   - every response asks search engines not to index it (server.ts)
//   - the keys and settings in PCRM_SANDBOX_* are written to the database
//     every time the API starts (applySandboxSettings), so a fresh database
//     after a reset is set up again by itself
//   - the UI shows a banner on every page (/v1/auth/config says it is the sandbox)

export const SANDBOX_MODE = /^(1|true|yes|on)$/i.test((process.env.PCRM_SANDBOX_MODE ?? '').trim());

export type SandboxLock =
  | 'strict_mode' | 'google_maps_key' | 'address_suggestions' | 'anthropic_key' | 'postmark_token' | 'email_sending' | 'postmark_streams'
  | 'payments' | 'mailbox' | 'calendar' | 'connections' | 'zoom' | 'sms' | 'calling' | 'sign_in_as'
  | 'automation_texts' | 'automation_emails' | 'update';

const LOCK_MESSAGES: Record<SandboxLock, string> = {
  strict_mode: 'Strict mode cannot be turned on in the sandbox.',
  google_maps_key: 'The Google Maps keys are set by ProfitPad in the sandbox and cannot be changed.',
  address_suggestions: 'Suggest addresses stays on in the sandbox.',
  anthropic_key: 'The Anthropic API key is set by ProfitPad in the sandbox and cannot be changed.',
  postmark_token: 'The Postmark server token is set by ProfitPad in the sandbox and cannot be changed.',
  email_sending: 'Send email is set by ProfitPad in the sandbox and cannot be turned on or off.',
  postmark_streams: 'The Postmark stream IDs are set by ProfitPad in the sandbox and cannot be changed.',
  payments: 'Payments cannot be connected in the sandbox.',
  mailbox: 'Mailboxes cannot be connected in the sandbox.',
  calendar: 'Calendars cannot be connected in the sandbox.',
  connections: 'New connections cannot be added in the sandbox.',
  zoom: 'Zoom cannot be connected in the sandbox.',
  sms: 'Text messages cannot be set up in the sandbox.',
  calling: 'Calling is off in the sandbox.',
  sign_in_as: '"Sign in as" is off in the sandbox: everyone here is someone else signed in from the internet.',
  update: 'ProfitPad updates the sandbox.',
  automation_texts: 'Automations cannot send text messages in the sandbox. Texts can only be sent by hand from the Texts tab.',
  automation_emails: 'In the sandbox, automations can only email CRM users: use notify(), not sendEmail() or signature requests.'
};

// Throws a 403 (code sandbox_locked) in sandbox mode; does nothing elsewhere.
export function requireNotSandbox(lock: SandboxLock): void {
  if (SANDBOX_MODE) throw new ApiError(403, LOCK_MESSAGES[lock], 'sandbox_locked', { lock });
}

// The same, only when an automation is doing it: in the few functions that text
// or email people outside the CRM, however the automation's code gets there.
export function requireNotSandboxAutomation(p: { automation?: unknown }, lock: 'automation_texts' | 'automation_emails'): void {
  if (p.automation) requireNotSandbox(lock);
}

// ---- outbound email -------------------------------------------------------------

// The sandbox sends through ProfitPad's own Postmark server, so it only ever
// emails people who signed in to it, never an address someone typed in:
//   - during a signed-in request (a one-off email, a test send): only to an
//     address the signed-in person signed in with
//   - from background work (campaigns, notifications, automations, form
//     replies): only to an address someone signed in to the sandbox with
//   - at most EMAILS_PER_ADDRESS_DAY a day to any one address
// Checked in email/postmark.ts, the only way email leaves the API.
const senderStore = new AsyncLocalStorage<string>();
const EMAILS_PER_ADDRESS_DAY = 25;
let emailDay = '';
const emailsTo = new Map<string, number>();

// The signed-in person behind each request, for sandboxEmailRefusal
export function trackSandboxSender(app: FastifyInstance): void {
  if (!SANDBOX_MODE) return;
  app.addHook('preHandler', (req, _reply, done) => {
    const id = req.principal?.userId;
    if (id) senderStore.run(id, done);
    else done();
  });
}

// Runs fn as if the user were signed in (tests, and work done for a person)
export const asSandboxSender = <T>(userId: string, fn: () => T): T => senderStore.run(userId, fn);

export const emailAddressOf = (to: string): string => {
  const m = /<([^<>]+)>\s*$/.exec(to);
  return (m ? m[1] : to).trim().toLowerCase();
};

// Why this email may not go out, or null when it may (always null outside
// sandbox mode)
export async function sandboxEmailRefusal(to: string): Promise<string | null> {
  if (!SANDBOX_MODE) return null;
  if (/[,;]/.test(to.replace(/"[^"]*"/g, ''))) return 'The sandbox sends each email to one address only.';
  const address = emailAddressOf(to);
  const me = senderStore.getStore();
  const { rows } = await pool.query<{ user_id: string }>('select user_id::text as user_id from auth.identities where lower(email) = $1', [address]);
  if (me ? !rows.some((r) => r.user_id === me) : rows.length === 0) {
    return me
      ? 'The sandbox only sends email to the address you signed in with.'
      : 'The sandbox only sends email to addresses people signed in to it with.';
  }
  const today = new Date().toISOString().slice(0, 10);
  if (today !== emailDay) { emailDay = today; emailsTo.clear(); }
  const n = emailsTo.get(address) ?? 0;
  if (n >= EMAILS_PER_ADDRESS_DAY) return `The sandbox sends at most ${EMAILS_PER_ADDRESS_DAY} emails a day to one address.`;
  emailsTo.set(address, n + 1);
  return null;
}

// ---- daily limits on paid services ----------------------------------------------

// The sandbox uses ProfitPad's own Anthropic and Google Maps keys, so each
// person, and everyone together, gets a daily allowance (UTC days, counted in
// this API process; a restart starts the day's count again). Change them with
// PCRM_SANDBOX_<KIND>_PER_USER_DAY and PCRM_SANDBOX_<KIND>_PER_DAY in .env.
export type SandboxUsage = 'claude' | 'maps' | 'sms';
const LIMIT_DEFAULTS: Record<SandboxUsage, { perUser: number; total: number; what: string }> = {
  claude: { perUser: 20, total: 200, what: 'Business card scans with Claude' },
  maps: { perUser: 300, total: 3000, what: 'Google Maps lookups (address suggestions, territory maps)' },
  sms: { perUser: 5, total: 50, what: 'Text messages' }
};
const limitOf = (kind: SandboxUsage, which: 'PER_USER_DAY' | 'PER_DAY', fallback: number) => {
  const n = Number(process.env[`PCRM_SANDBOX_${kind.toUpperCase()}_${which}`]);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
};
let usageDay = '';
const usage = new Map<string, number>();
const warned = new Set<SandboxUsage>();

// Counts one use and throws a 429 (code sandbox_limit) once the allowance is
// used up. Two calls per use, so nothing is counted twice:
//   - who null, right before the paid call itself (address.ts, card-scan.ts):
//     everyone's total for the day, also background work
//   - who set, in the route a person calls (a user id, or "ip:<address>" on
//     public pages): that person's own count (and a refusal as soon as the
//     total is used up)
// Does nothing outside sandbox mode.
export function sandboxUse(kind: SandboxUsage, who: string | null = null, log?: { error: (m: string) => void }): void {
  if (!SANDBOX_MODE) return;
  const today = new Date().toISOString().slice(0, 10);
  if (today !== usageDay) { usageDay = today; usage.clear(); warned.clear(); }
  const d = LIMIT_DEFAULTS[kind];
  const total = usage.get(kind) ?? 0;
  if (total >= limitOf(kind, 'PER_DAY', d.total)) {
    if (!warned.has(kind)) {
      warned.add(kind);
      (log ?? console).error(`sandbox: the daily limit for ${kind} (${limitOf(kind, 'PER_DAY', d.total)}) is used up`);
    }
    throw new ApiError(429, `${d.what} are used up in the sandbox for today. They start again at midnight UTC.`, 'sandbox_limit', { kind, scope: 'everyone' });
  }
  if (!who) {
    usage.set(kind, total + 1);
    return;
  }
  const key = `${kind}:${who}`;
  const mine = usage.get(key) ?? 0;
  if (mine >= limitOf(kind, 'PER_USER_DAY', d.perUser)) {
    throw new ApiError(429, `You have used today's ${d.what.toLowerCase()} in the sandbox. They start again at midnight UTC.`, 'sandbox_limit', { kind, scope: 'you' });
  }
  usage.set(key, mine + 1);
}

// The person behind a request, for sandboxUse
export const usageKey = (req: { principal?: { userId: string | null; keyId: number | null } | undefined; ip: string }): string =>
  req.principal?.userId ?? (req.principal?.keyId != null ? `key:${req.principal.keyId}` : `ip:${req.ip}`);

// ---- text messages ----------------------------------------------------------------

// Texts go out from ProfitPad's own number to any US or Canada number a
// visitor types in, so they cannot be used to pester or fool anyone:
//   - each one starts by saying what it is
//   - no links, pictures or voice notes, and short
//   - only a person sends them, one by one: no automations, no keys of their own
//   - TEXTS_PER_NUMBER_DAY a day to any one number, and the daily allowances
//     of sandboxUse('sms')
// Called in sms/send.ts right before a text is saved and sent. Returns the
// words to send. Replies go wherever the number's webhook points (the live
// CRM), never to the sandbox.
export const SANDBOX_TEXT_INTRO = 'From someone trying the ProfitPad CRM demo:\n';
const TEXTS_PER_NUMBER_DAY = 3;
const SANDBOX_TEXT_MAX = 300;
const LINK = /https?:|www\.|[a-z0-9-]\.[a-z]{2,}(?![a-z])/i;
let textDay = '';
const textsTo = new Map<string, number>();

// What such a text may not be, whenever it goes out (also asked when one is scheduled)
export function sandboxTextRules(t: { userId: string | null; source: string; body: string; files: number }): void {
  if (!SANDBOX_MODE) return;
  const no = (message: string) => new ApiError(403, message, 'sandbox_locked', { lock: 'sms' });
  if (!t.userId || t.source !== 'sms') throw no('In the sandbox, texts can only be sent by hand from the Texts tab.');
  if (t.files) throw no('Pictures and voice notes cannot be texted from the sandbox.');
  if (LINK.test(t.body)) throw no('Links cannot be texted from the sandbox.');
  if (t.body.length > SANDBOX_TEXT_MAX) throw no(`A text from the sandbox can have at most ${SANDBOX_TEXT_MAX} characters.`);
}

export function sandboxText(t: { userId: string | null; source: string; to: string; body: string; files: number }): string {
  if (!SANDBOX_MODE) return t.body;
  sandboxTextRules(t);
  const today = new Date().toISOString().slice(0, 10);
  if (today !== textDay) { textDay = today; textsTo.clear(); }
  const n = textsTo.get(t.to) ?? 0;
  if (n >= TEXTS_PER_NUMBER_DAY) throw new ApiError(429, `The sandbox sends at most ${TEXTS_PER_NUMBER_DAY} texts a day to one number.`, 'sandbox_limit', { kind: 'sms', scope: 'number' });
  sandboxUse('sms', t.userId);
  sandboxUse('sms');
  textsTo.set(t.to, n + 1);
  return SANDBOX_TEXT_INTRO + t.body;
}

// ---- the weekly wipe ----------------------------------------------------------

// Sunday 00:00 UTC, as the reset timer runs it (deploy/sandbox/)
export function nextWipeAt(now = new Date()): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7 || 7));
  return d;
}

// For /v1/auth/config (public: the sign-in page shows the banner too)
export const sandboxConfig = () => (SANDBOX_MODE ? { sandbox: { next_wipe_at: nextWipeAt().toISOString() } } : {});

// ---- sign-in -------------------------------------------------------------------

export interface SandboxProfile {
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
}

function names(p: SandboxProfile): { first: string; last: string | null; full: string } {
  const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  let first = clean(p.firstName);
  let last = clean(p.lastName);
  const full = clean(p.name);
  if (!first && full) [first, last] = [full.split(' ')[0], full.split(' ').slice(1).join(' ')];
  if (!first) first = p.email.split('@')[0].slice(0, 100);
  return { first, last: last || null, full: [first, last].filter(Boolean).join(' ') };
}

// The admin role (a fresh install has one, "Super Admin"), given to the user
// in place of the default role, as db/entrypoint.sh add-admin does.
const GRANT_ADMIN_SQL = `
  with admin as (select id from auth.roles where is_admin order by id limit 1),
  added as (
    insert into auth.role_assignments (role_id, user_id)
    select admin.id, $1 from admin
    where not exists (select 1 from auth.role_assignments a where a.role_id = admin.id and a.user_id = $1 and a.team_id is null)
    returning role_id
  ),
  logged as (
    insert into auth.security_events (event, actor, user_id, target_type, target_id, details)
    select 'role.assigned', 'system:sandbox', $1, 'role', role_id::text, '{}' from added
  ),
  gone as (
    delete from auth.role_assignments a using auth.roles d
    where a.role_id = d.id and d.is_default and not d.is_admin and a.team_id is null and a.user_id = $1
      and exists (select 1 from admin)
    returning a.role_id
  )
  insert into auth.security_events (event, actor, user_id, target_type, target_id, details)
  select 'role.unassigned', 'system:sandbox', $1, 'role', role_id::text, '{}' from gone`;

// A first sign-in with no user for the address: makes the user, an admin.
// Returns null outside sandbox mode (sign-in then refuses as usual).
export async function signUpSandboxUser(profile: SandboxProfile): Promise<string | null> {
  if (!SANDBOX_MODE) return null;
  const email = profile.email.toLowerCase().trim();
  const n = names(profile);
  return withTx({ actor: 'system:sandbox', source: 'sandbox' }, async (c) => {
    // two tabs signing in at once make one user
    await c.query("select pg_advisory_xact_lock(hashtext('pcrm.sandbox_signup'), hashtext($1))", [email]);
    const found = await c.query<{ id: string }>(
      `select pc_0000_id as id from crm.pc_0000
       where email @> jsonb_build_array(jsonb_build_object('value', $1::text)) and record_status = 'active'`,
      [email]
    );
    const id = found.rows[0]?.id ?? (await c.query<{ id: string }>(
      `insert into crm.pc_0000 (name, first_name, last_name, email)
       values ($1, $2, $3, jsonb_build_array(jsonb_build_object('value', $4::text))) returning pc_0000_id as id`,
      [n.full, n.first, n.last, email]
    )).rows[0].id;
    await c.query(GRANT_ADMIN_SQL, [id]);
    return id;
  });
}

// Every sign-in: the admin role back if someone took it away.
export async function keepSandboxAdmin(userId: string): Promise<void> {
  if (!SANDBOX_MODE) return;
  await withTx({ actor: 'system:sandbox', source: 'sandbox' }, (c) => c.query(GRANT_ADMIN_SQL, [userId]));
}

// ---- settings written at startup ------------------------------------------------

const env = (name: string) => (process.env[name] ?? '').trim() || null;

// PCRM_SANDBOX_ANTHROPIC_KEY        card scanner reads cards with Claude Haiku
// PCRM_SANDBOX_GOOGLE_MAPS_KEY      address suggestions (server key), always on
// PCRM_SANDBOX_MAPS_BROWSER_KEY     territory maps (browser key)
// PCRM_SANDBOX_MAPS_MAP_ID          territory maps (Map ID)
// PCRM_SANDBOX_POSTMARK_TOKEN       Postmark server token
// PCRM_SANDBOX_EMAIL_FROM           from address; email is turned on only when
// PCRM_SANDBOX_EMAIL_FROM_NAME      PCRM_SANDBOX_EMAIL_ENABLED is 1 as well
// PCRM_SANDBOX_EMAIL_ENABLED
// PCRM_SANDBOX_EMAIL_MARKETING_FROM       campaigns' from address and name
// PCRM_SANDBOX_EMAIL_MARKETING_FROM_NAME
// PCRM_SANDBOX_EMAIL_MAILING_ADDRESS_B64  postal address, base64 (it has lines)
// PCRM_SANDBOX_EMAIL_BROADCAST_STREAM     the Postmark server's stream IDs
// PCRM_SANDBOX_EMAIL_TRANSACTIONAL_STREAM
// PCRM_SANDBOX_TWILIO_SID           text messages: Account SID, Auth Token and
// PCRM_SANDBOX_TWILIO_TOKEN         the number they go out from, on when all
// PCRM_SANDBOX_TWILIO_FROM          three are given. The number is the sandbox's own
// PCRM_SANDBOX_TWILIO_SERVICE       Messaging Service SID of that number, optional
// A key left out keeps whatever the database has.
export async function applySandboxSettings(log: FastifyBaseLogger): Promise<void> {
  if (!SANDBOX_MODE) return;
  if (!secretBoxReady()) {
    log.error('sandbox: MASTER_ENCRYPTION_KEY is not set, so the sandbox keys cannot be stored');
    return;
  }
  const anthropic = env('PCRM_SANDBOX_ANTHROPIC_KEY');
  const maps = env('PCRM_SANDBOX_GOOGLE_MAPS_KEY');
  const browserKey = env('PCRM_SANDBOX_MAPS_BROWSER_KEY');
  const mapId = env('PCRM_SANDBOX_MAPS_MAP_ID');
  const postmark = env('PCRM_SANDBOX_POSTMARK_TOKEN');
  const from = env('PCRM_SANDBOX_EMAIL_FROM');
  const fromName = env('PCRM_SANDBOX_EMAIL_FROM_NAME');
  const mailingAddress = Buffer.from(env('PCRM_SANDBOX_EMAIL_MAILING_ADDRESS_B64') ?? '', 'base64').toString('utf8').trim() || null;
  const emailOn = /^(1|true|yes|on)$/i.test(env('PCRM_SANDBOX_EMAIL_ENABLED') ?? '');
  const twilio = { sid: env('PCRM_SANDBOX_TWILIO_SID'), token: env('PCRM_SANDBOX_TWILIO_TOKEN'), from: env('PCRM_SANDBOX_TWILIO_FROM'), service: env('PCRM_SANDBOX_TWILIO_SERVICE') };
  const done: string[] = [];

  if (anthropic) {
    // Claude Haiku reads the cards (the rows come from migrations; the
    // insert is for a database made some other way)
    await pool.query(
      `insert into auth.card_scan_settings (id, reader, claude_model, anthropic_key, key_hint, updated_by)
       values (true, 'claude', 'claude-haiku-5-5', $1, $2, 'system:sandbox')
       on conflict (id) do update set reader = 'claude', claude_model = 'claude-haiku-5-5',
         anthropic_key = excluded.anthropic_key, key_hint = excluded.key_hint, updated_by = 'system:sandbox', updated_at = now()`,
      [seal(anthropic), anthropic.slice(-4)]
    );
    done.push('card scanner (Claude Haiku)');
  }
  if (maps || browserKey || mapId) {
    await pool.query(
      `insert into auth.address_settings (id, enabled, updated_by) values (true, true, 'system:sandbox')
       on conflict (id) do update set enabled = true`
    );
    if (maps) {
      await pool.query(
        "update auth.address_settings set google_key = $1, key_hint = $2, updated_by = 'system:sandbox', updated_at = now() where id",
        [seal(maps), maps.slice(-4)]
      );
    }
    if (browserKey) await pool.query('update auth.address_settings set maps_browser_key = $1 where id', [browserKey]);
    if (mapId) await pool.query('update auth.address_settings set maps_map_id = $1 where id', [mapId]);
    done.push('Google Maps');
  }
  if (postmark) {
    await pool.query(
      `insert into auth.email_settings (id, updated_by) values (true, 'system:sandbox') on conflict (id) do nothing`
    );
    await pool.query(
      `update auth.email_settings set server_token = $1, token_hint = $2,
         from_address = coalesce($3, from_address), from_name = coalesce($4, from_name),
         enabled = $5 and coalesce($3, from_address) is not null,
         marketing_from_address = coalesce($6, marketing_from_address), marketing_from_name = coalesce($7, marketing_from_name),
         mailing_address = coalesce($8, mailing_address),
         broadcast_stream = coalesce($9, broadcast_stream), transactional_stream = coalesce($10, transactional_stream),
         updated_by = 'system:sandbox', updated_at = now()
       where id`,
      [seal(postmark), postmark.slice(-4), from?.toLowerCase() ?? null, fromName, emailOn,
        env('PCRM_SANDBOX_EMAIL_MARKETING_FROM')?.toLowerCase() ?? null, env('PCRM_SANDBOX_EMAIL_MARKETING_FROM_NAME'),
        mailingAddress, env('PCRM_SANDBOX_EMAIL_BROADCAST_STREAM'), env('PCRM_SANDBOX_EMAIL_TRANSACTIONAL_STREAM')]
    );
    done.push(`Postmark (email ${emailOn && from ? 'on' : 'off'})`);
  }
  // who the consent box on forms says will text (sms/consent.ts): the public
  // forms here are the ones the sandbox number's registration points at
  await pool.query(
    `insert into ui.settings (key, value, updated_by) values ('sms_consent', $1, 'system:sandbox')
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [JSON.stringify({ business_name: 'ProfitPad', terms_url: 'https://www.profitpad.com/terms', privacy_url: 'https://www.profitpad.com/privacy' })]
  );
  if (twilio.sid && twilio.token && twilio.from) {
    await pool.query(
      `with account as (
         update auth.twilio_account set account_sid = $1, auth_token = $2, token_hint = $3, updated_by = 'system:sandbox', updated_at = now() where id
       )
       update auth.sms_settings set enabled = true, from_number = $4, messaging_service_sid = $5, updated_by = 'system:sandbox', updated_at = now() where id`,
      [twilio.sid, seal(twilio.token), twilio.token.slice(-4), twilio.from, twilio.service]
    );
    done.push('text messages');
  }
  log.info(`sandbox mode: ${done.length ? `set up ${done.join(', ')}` : 'no PCRM_SANDBOX_* keys given'}`);
}
