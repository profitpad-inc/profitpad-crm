import type { FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { apiBaseUrl, publicApiUrl, type Principal } from '../auth.js';
import { checkPhone } from '../phone.js';
import { requireNotSandbox, SANDBOX_MODE } from '../sandbox-mode.js';
import { open, seal, secretBoxReady } from '../secret-box.js';
import { requireVendor, vendorAllowed } from '../strict-mode.js';
import { checkAccount, inboundSetup, inboundState, setNumberWebhook, usRegistration, type InboundState, type TwilioAccount, type UsRegistration } from './twilio.js';

// Settings > Text messages (migration 0207): the tenant's own Twilio account
// (auth.twilio_account, kept apart so calling can share it later) and the
// number texts go out from (auth.sms_settings). The Auth Token is
// sealed and only its last four characters are ever shown.

export interface SmsSettings {
  enabled: boolean;
  account_sid: string | null;
  token: string | null;
  has_token: boolean;
  token_hint: string | null;
  from_number: string | null;
  messaging_service_sid: string | null;
}

export async function loadSmsSettings(): Promise<SmsSettings> {
  const { rows } = await pool.query('select s.enabled, a.account_sid, a.auth_token, a.token_hint, s.from_number, s.messaging_service_sid from auth.sms_settings s cross join auth.twilio_account a');
  const r = rows[0];
  let token: string | null = null;
  if (r?.auth_token && secretBoxReady()) {
    try {
      token = open(r.auth_token);
    } catch {
      token = null; // sealed with another MASTER_ENCRYPTION_KEY
    }
  }
  return {
    enabled: r?.enabled ?? false, account_sid: r?.account_sid ?? null, token, has_token: !!r?.auth_token, token_hint: r?.token_hint ?? null,
    from_number: r?.from_number ?? null, messaging_service_sid: r?.messaging_service_sid ?? null
  };
}

export function missingSettings(s: SmsSettings): string[] {
  const out: string[] = [];
  if (!s.account_sid) out.push('the Account SID');
  if (!s.token) out.push('the Auth Token');
  if (!s.from_number && !s.messaging_service_sid) out.push('a number to text from');
  if (!s.enabled) out.push('text messages to be turned on');
  return out;
}

export const smsReady = (s: SmsSettings): boolean => missingSettings(s).length === 0;

export const accountOf = (s: SmsSettings): TwilioAccount | null => (s.account_sid && s.token ? { accountSid: s.account_sid, authToken: s.token } : null);

export const INBOUND_PATH = '/v1/twilio/inbound';
export const STATUS_PATH = '/v1/twilio/status';
export const smsBaseUrl = (req?: FastifyRequest): string => publicApiUrl || (req ? apiBaseUrl(req) : '');

// in the sandbox everyone is an admin: whose account it is stays with ProfitPad,
// so its SIDs only show as AC...1234
const sidOut = (sid: string | null) => (SANDBOX_MODE && sid ? `${sid.slice(0, 2)}...${sid.slice(-4)}` : sid);

export function settingsOut(req: FastifyRequest, s: SmsSettings) {
  return {
    enabled: s.enabled, account_sid: sidOut(s.account_sid), has_token: s.has_token, token_hint: SANDBOX_MODE ? null : s.token_hint, token_unreadable: s.has_token && !s.token,
    from_number: s.from_number, messaging_service_sid: sidOut(s.messaging_service_sid), can_store_secrets: secretBoxReady(),
    inbound_url: `${smsBaseUrl(req)}${INBOUND_PATH}`, ready: smsReady(s), missing: missingSettings(s)
  };
}

// What Twilio says about the saved account, asked fresh each time (the admin
// may just have changed it there). Null: not set up yet, or Twilio could not
// be asked. us_registration is null without a Messaging Service to look in.
async function twilioStatus(req: FastifyRequest, s: SmsSettings): Promise<{ inbound: InboundState | null; us_registration: UsRegistration | null }> {
  const account = accountOf(s);
  if (SANDBOX_MODE || !account || !(await vendorAllowed('twilio'))) return { inbound: null, us_registration: null };
  const want = `${smsBaseUrl(req)}${INBOUND_PATH}`;
  const [inbound, us_registration] = await Promise.all([
    s.from_number || s.messaging_service_sid
      ? inboundSetup(account, s.from_number, s.messaging_service_sid).then((x) => inboundState(x, !!s.from_number, want)).catch(() => null) : null,
    s.messaging_service_sid ? usRegistration(account, s.messaging_service_sid).catch(() => null) : null
  ]);
  return { inbound, us_registration };
}

// The last text that arrived and the last one Twilio reported delivered:
// proof that each direction works.
async function lastTexts(): Promise<{ last_received_at: string | null; last_delivered_at: string | null }> {
  const { rows } = await pool.query(
    `select max(sent_at) filter (where direction[1] = 'inbound') as received,
            max(coalesce(delivered_at, sent_at)) filter (where direction[1] = 'outbound' and status[1] = 'delivered') as delivered
     from crm.pc_0069 where coalesce(channel[1], 'sms') = 'sms'`
  );
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return { last_received_at: iso(rows[0]?.received), last_delivered_at: iso(rows[0]?.delivered) };
}

// settingsOut plus what the setup steps on the page check off
export async function settingsOutWithStatus(req: FastifyRequest, s: SmsSettings) {
  const [twilio, last] = await Promise.all([twilioStatus(req, s), lastTexts()]);
  return { ...settingsOut(req, s), ...twilio, ...last };
}

// A number texts may go to or from: US and Canada only.
export function northAmerican(input: string): { ok: true; e164: string } | { ok: false; reason: string } {
  const c = checkPhone(input);
  if (!c.valid || !c.e164) return { ok: false, reason: 'This is not a valid phone number.' };
  if (c.region !== 'US' && c.region !== 'CA') return { ok: false, reason: 'Texts only go to US and Canadian numbers.' };
  return { ok: true, e164: c.e164 };
}

const textOrNull = (v: unknown, name: string): string | null => {
  if (v === null || v === '') return null;
  if (typeof v !== 'string') throw badRequest(`${name} must be text`);
  return v.trim() || null;
};

export async function saveSmsSettings(p: Principal, b: Record<string, unknown>): Promise<SmsSettings> {
  requireNotSandbox('sms');
  const cur = await loadSmsSettings();
  const next = { ...cur };
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') throw badRequest('enabled must be true or false');
    next.enabled = b.enabled;
  }
  if (b.account_sid !== undefined) {
    next.account_sid = textOrNull(b.account_sid, 'account_sid');
    if (next.account_sid && !/^AC[0-9a-f]{32}$/.test(next.account_sid)) throw badRequest('That does not look like a Twilio Account SID (AC and 32 letters and digits).');
  }
  if (b.messaging_service_sid !== undefined) {
    next.messaging_service_sid = textOrNull(b.messaging_service_sid, 'messaging_service_sid');
    if (next.messaging_service_sid && !/^MG[0-9a-f]{32}$/.test(next.messaging_service_sid)) throw badRequest('That does not look like a Messaging Service SID (MG and 32 letters and digits).');
  }
  if (b.from_number !== undefined) {
    const n = textOrNull(b.from_number, 'from_number');
    const checked = n ? northAmerican(n) : null;
    if (checked && !checked.ok) throw badRequest(`The number to text from: ${checked.reason}`);
    next.from_number = checked?.ok ? checked.e164 : null;
  }
  let sealed: Buffer | null | undefined;
  if (b.auth_token !== undefined) {
    next.token = textOrNull(b.auth_token, 'auth_token');
    if (next.token && !/^[0-9a-f]{32}$/i.test(next.token)) throw badRequest('That does not look like a Twilio Auth Token (32 letters and digits).');
    if (next.token && !secretBoxReady()) throw new ApiError(503, 'The server cannot store secrets: MASTER_ENCRYPTION_KEY is not set.', 'not_configured');
    sealed = next.token ? seal(next.token) : null;
    next.has_token = !!next.token;
    next.token_hint = next.token ? next.token.slice(-4) : null;
  }
  // removing something texting needs turns it off
  if (missingSettings({ ...next, enabled: true }).length) {
    if (b.enabled === true) throw badRequest(`Text messages still need ${missingSettings({ ...next, enabled: true }).join(', ')}.`);
    next.enabled = false;
  }
  const account = accountOf(next);
  if (account && (next.account_sid !== cur.account_sid || next.token !== cur.token)) {
    await requireVendor('twilio');
    await checkAccount(account);
  }
  if (next.enabled && !cur.enabled) await requireVendor('twilio');
  await pool.query(
    `with account as (
       update auth.twilio_account set account_sid = $2, auth_token = case when $3 then $4 else auth_token end,
         token_hint = $5, updated_by = $8, updated_at = now() where id
     )
     update auth.sms_settings set enabled = $1, from_number = $6, messaging_service_sid = $7, updated_by = $8, updated_at = now() where id`,
    [next.enabled, next.account_sid, sealed !== undefined, sealed ?? null, next.token_hint, next.from_number, next.messaging_service_sid, p.actor]
  );
  return loadSmsSettings();
}

export async function connectNumber(req: FastifyRequest): Promise<void> {
  requireNotSandbox('sms');
  const s = await loadSmsSettings();
  const account = accountOf(s);
  if (!account || !s.from_number) throw badRequest('Save the Account SID, the Auth Token and the number to text from first.');
  const url = `${smsBaseUrl(req)}${INBOUND_PATH}`;
  if (!url.startsWith('https://')) throw badRequest('Twilio can only reach the CRM at a public https address.');
  await requireVendor('twilio');
  try {
    await setNumberWebhook(account, s.from_number, url);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(502, `Twilio did not take the change: ${(err as Error).message}`, 'twilio_failed');
  }
}
