import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { checkPhone } from '../phone.js';
import { requireNotSandbox } from '../sandbox-mode.js';
import { STRICT_MODE } from '../strict-mode.js';
import { loadChannel } from './channels.js';
import { loadSmsSettings, smsReady } from './settings.js';
import { forgetLink, restartSignal, rpc, SignalError } from './signal.js';

// Registering a number on Signal from the CRM, without a phone (docs/sms.md,
// "Signal"). signal-cli is then the number's main device and holds the only
// copy of the account:
//   1. register: Signal texts or calls the number with a code. It may ask for
//      a captcha first, which a person solves on Signal's own page.
//   2. verify: the code, a PIN when the number had one, and the name contacts see.

// asked_at: when the code was asked for, to find the text with it (codeFor)
export type RegisterStep = { step: 'captcha' | 'code' | 'pin'; message: string | null; asked_at?: string } | { step: 'done'; message: string | null };

const TIMEOUT_MS = 60_000;

async function mayRegister(raw: unknown): Promise<string> {
  requireNotSandbox('sms');
  if (STRICT_MODE) throw new ApiError(409, 'Signal is off in Strict mode.', 'strict_mode');
  const c = checkPhone(typeof raw === 'string' ? raw : '');
  if (!c.valid || !c.e164) throw badRequest('This is not a valid phone number.');
  const s = await loadChannel('signal');
  if (s.number || s.account_id) throw new ApiError(409, 'A Signal account is connected already. Disconnect it first.', 'conflict');
  return c.e164;
}

const failed = (err: unknown): ApiError => new ApiError(502, (err as Error).message, 'signal_failed');

// The account signal-cli has for a number, once it is registered
async function accountOn(number: string): Promise<{ aci: string | null } | null> {
  const list = await rpc('listAccounts', {});
  const found = (Array.isArray(list) ? list as { number?: string | null; aci?: string | null }[] : []).find((a) => a.number === number);
  return found ? { aci: found.aci ?? null } : null;
}

async function save(p: Principal, number: string, aci: string | null): Promise<void> {
  forgetLink();
  const { rowCount } = await pool.query(
    `update auth.message_channels set number = $1, account_id = $2, registered_here = true, last_event_id = null, updated_by = $3, updated_at = now()
     where channel = 'signal' and number is null and account_id is null`, [number, aci, p.actor]);
  if (!rowCount) throw new ApiError(409, 'A Signal account was connected meanwhile.', 'conflict');
  restartSignal();
}

export async function registerSignal(p: Principal, b: { number?: unknown; voice?: unknown; captcha?: unknown }): Promise<RegisterStep> {
  const number = await mayRegister(b.number);
  const captcha = typeof b.captcha === 'string' ? b.captcha.trim() : '';
  if (captcha && (captcha.length > 10_000 || /\s/.test(captcha))) throw badRequest('That is not the link from Signal\'s page. Copy the link of "Open Signal" there.');
  const askedAt = new Date().toISOString();
  try {
    // left from an earlier connection: its keys may no longer work
    if (await accountOn(number)) await rpc('deleteLocalAccountData', { account: number, ignoreRegistered: true });
    await rpc('register', { account: number, voice: b.voice === true, ...(captcha ? { captcha } : {}) }, TIMEOUT_MS);
    // signal-cli can bring an account of its own back without a code
    const ready = await accountOn(number);
    if (!ready) return { step: 'code', message: null, asked_at: askedAt };
    await save(p, number, ready.aci);
    return { step: 'done', message: null };
  } catch (err) {
    if (!(err instanceof SignalError)) throw err;
    const said = err.said ?? '';
    if (/captcha/i.test(said)) return { step: 'captcha', message: captcha ? 'Signal did not accept that one. They work once and only for a short time: solve a new one.' : null };
    if (/rate limit/i.test(said)) throw new ApiError(429, `Signal wants you to wait before asking for another code. ${/Next attempt[^\n]*/.exec(said)?.[0] ?? ''}`.trim(), 'signal_wait');
    if (/before requesting voice/i.test(said)) throw badRequest('Signal only calls after it tried a text. Ask for the text, wait a minute, then ask for the call.');
    throw said ? new ApiError(502, `Signal did not take this number: ${said.slice(0, 300)}`, 'signal_failed') : failed(err);
  }
}

// "SIGNAL code: 123456. Do not share this code", once "123-456"
export const codeIn = (body: string): string | null => {
  const m = /\bsignal\b[^\d]{0,60}(\d{3})[- ]?(\d{3})\b/i.exec(body);
  return m ? m[1]! + m[2]! : null;
};

// The code Signal texted, when the number's texts come to this CRM, so nobody
// has to copy it. Only for a number being registered, and only a text that
// came after the code was asked for.
const LOOK_BACK_MS = 30 * 60_000;
export async function codeFor(q: { number?: unknown; since?: unknown }): Promise<{ comes_here: boolean; code: string | null }> {
  const number = await mayRegister(q.number);
  const since = new Date(typeof q.since === 'string' ? q.since : '');
  if (Number.isNaN(since.getTime())) throw badRequest('since must be a date and time');
  const from = new Date(Math.max(since.getTime(), Date.now() - LOOK_BACK_MS));
  const sms = await loadSmsSettings();
  const { rows } = await pool.query<{ body: string | null; recent: boolean }>(
    `select body, created_at >= $2 as recent from crm.pc_0069
     where to_number = $1 and direction[1] = 'inbound' and coalesce(channel[1], 'sms') = 'sms' and created_at > now() - interval '30 days'
     order by created_at desc limit 20`, [number, from]);
  const code = rows.filter((r) => r.recent).map((r) => codeIn(r.body ?? '')).find((x) => !!x) ?? null;
  return { comes_here: rows.length > 0 || (smsReady(sms) && sms.from_number === number), code };
}

export async function verifySignal(p: Principal, b: { number?: unknown; code?: unknown; pin?: unknown; name?: unknown }): Promise<RegisterStep> {
  const number = await mayRegister(b.number);
  const code = String(b.code ?? '').replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(code)) throw badRequest('The code has six digits.');
  const pin = typeof b.pin === 'string' ? b.pin.trim() : '';
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
  if (!name) throw badRequest('Enter the name contacts see on Signal.');
  try {
    await rpc('verify', { account: number, verificationCode: code, ...(pin ? { pin } : {}) }, TIMEOUT_MS);
  } catch (err) {
    if (!(err instanceof SignalError)) throw err;
    const said = err.said ?? '';
    // no answer in time: it may have gone through
    if (!(err.unsure && (await accountOn(number).catch(() => null)))) {
      if (/locked with a pin/i.test(said)) return { step: 'pin', message: 'This number was on Signal before, with a PIN. Enter that PIN.' };
      if (/invalid pin/i.test(said)) return { step: 'pin', message: `That PIN is wrong. ${/tries remaining: \d+/.exec(said)?.[0].replace(/^t/, 'T') ?? ''}`.trim() };
      if (/expired|no registration verification session/i.test(said)) throw badRequest('This code no longer works. Ask for a new one.');
      throw said ? new ApiError(400, `Signal did not take the code: ${said.slice(0, 300)}`, 'signal_failed') : failed(err);
    }
  }
  const account = await accountOn(number).catch((err: unknown) => { throw failed(err); });
  if (!account) throw new ApiError(502, 'Signal took the code, but the account did not start. Ask for a new code and try again.', 'signal_failed');
  await save(p, number, account.aci);
  // people see it when the CRM writes to them first. The account works without
  return rpc('updateProfile', { account: number, givenName: name }, TIMEOUT_MS).then(
    () => ({ step: 'done' as const, message: null }),
    () => ({ step: 'done' as const, message: 'The number is on Signal, but the name could not be set. Contacts see only the number.' }));
}
