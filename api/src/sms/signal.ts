import { randomUUID } from 'node:crypto';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';
import type { Principal } from '../auth.js';
import { barcodeDataUrl } from '../templates.js';
import { requireNotSandbox, SANDBOX_MODE } from '../sandbox-mode.js';
import { STRICT_MODE } from '../strict-mode.js';
import { channelReady, isSignalId, loadChannel, loadChannels, signalUrl } from './channels.js';
import { MediaError } from './twilio.js';

// Signal through signal-cli (docs/sms.md, "Signal"), an unofficial client that
// runs beside the API as a device linked to a phone with Signal on it. Signal
// has no API for businesses and forbids automatic and bulk messages, so only a
// person sends here (send.ts, checkText).
//
//   send, getAttachment, startLink, finishLink   JSON-RPC, POST /api/v1/rpc
//   what comes in                                server-sent events, GET /api/v1/events

const TIMEOUT_MS = 30_000;
// how long a phone has to scan the code
const LINK_TIMEOUT_MS = 3 * 60_000;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

// unsure: signal-cli did not answer, so the message may have gone
export class SignalError extends Error {
  // said: signal-cli's own words, when it answered with an error
  constructor(message: string, readonly unsure = false, readonly said: string | null = null) {
    super(message);
  }
}

export async function rpc(method: string, params: Record<string, unknown>, timeout = TIMEOUT_MS): Promise<unknown> {
  const base = signalUrl();
  if (!base) throw new SignalError('signal-cli is not set up on this server (PCRM_SIGNAL_URL).');
  let data: { result?: unknown; error?: { message?: unknown; data?: unknown } } | null;
  try {
    const res = await fetch(`${base}/api/v1/rpc`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: AbortSignal.timeout(timeout)
    });
    data = await res.json() as typeof data;
  } catch (err) {
    // refused: nothing listens there, so nothing went out
    const refused = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(String(((err as Error).cause as { code?: unknown } | undefined)?.code));
    throw new SignalError(refused ? 'signal-cli is not running on this server.' : 'signal-cli did not answer in time.', !refused);
  }
  if (data?.error) {
    if (tooOld(data.error.message) || tooOld(data.error.data)) {
      refused();
      throw new SignalError(TOO_OLD, false, typeof data.error.message === 'string' ? data.error.message : null);
    }
    throw new SignalError(reasonFor(data.error), false, typeof data.error.message === 'string' ? data.error.message : null);
  }
  if (!data || !('result' in data)) throw new SignalError('signal-cli gave an answer the CRM does not understand.', true);
  return data.result;
}

// Signal's servers answer 499 to a signal-cli they no longer take
// (DeprecatedVersionException). signal-version.ts tells the Super Admins.
const TOO_OLD = 'Signal no longer takes messages from this version of signal-cli. The CRM looks for a newer one now: try again in a few minutes.';
export const tooOld = (said: unknown): boolean => /DeprecatedVersion|status ?code:? ?499\b/i.test(typeof said === 'string' ? said : JSON.stringify(said ?? ''));
let refused: () => void = () => undefined;
export const onSignalTooOld = (fn: () => void) => { refused = fn; };

const REASONS: Record<string, string> = {
  UNREGISTERED_FAILURE: 'This person is not on Signal, or cannot be found by their phone number.',
  IDENTITY_FAILURE: 'Their Signal safety number changed. Check on the phone that it is really them, then send again.',
  RATE_LIMIT_FAILURE: 'Signal is limiting how much this number sends. Try again later.',
  NETWORK_FAILURE: 'Signal could not be reached.'
};
const resultTypes = (v: unknown): string[] => {
  const results = (v as { results?: unknown } | null)?.results;
  return Array.isArray(results) ? results.map((r) => String((r as { type?: unknown } | null)?.type ?? '')) : [];
};
export function reasonFor(error: { message?: unknown; data?: unknown }): string {
  const data = error.data as { response?: unknown } | null | undefined;
  const known = [...resultTypes(data), ...resultTypes(data?.response)].map((t) => REASONS[t]).find(Boolean);
  return known ?? (typeof error.message === 'string' && error.message ? `Signal did not take this message: ${error.message.slice(0, 300)}` : 'Signal did not take this message.');
}

const accountParam = async (): Promise<string> => {
  const s = await loadChannel('signal');
  const account = s.number ?? s.account_id;
  if (!account) throw new SignalError('No Signal account is linked.');
  return account;
};

export interface SignalFile { content_type: string; name: string; bytes: Buffer }

// messageId: what the receipts for it name (receiptIds). Null when Signal did
// not say whose account it went to.
export async function sendSignal(m: { to: string; body: string; files: SignalFile[] }): Promise<{ messageId: string | null }> {
  const account = await accountParam();
  const r = await rpc('send', {
    account, recipient: [m.to], ...(m.body ? { message: m.body } : {}),
    ...(m.files.length ? { attachments: m.files.map((f) => `data:${f.content_type};filename=${f.name.replace(/[^A-Za-z0-9._-]+/g, '-')};base64,${f.bytes.toString('base64')}`) } : {})
  }, 60_000) as { timestamp?: unknown; results?: { type?: string; recipientAddress?: { uuid?: string | null } | null }[] } | null;
  const failed = resultTypes(r).find((t) => t && t !== 'SUCCESS');
  if (failed) throw new SignalError(REASONS[failed] ?? 'Signal did not take this message.');
  const uuid = r?.results?.[0]?.recipientAddress?.uuid ?? (isSignalId(m.to) ? m.to : null);
  return { messageId: uuid && Number(r?.timestamp) ? signalKey(uuid, Number(r!.timestamp)) : null };
}

// ---- attachments ------------------------------------------------------------------------------

// Kept as "signal:<sender>/<attachment id>" until it is saved as a file (save-media.ts)
const MEDIA = /^signal:([^/]+)\/(.+)$/;
export const signalMediaUrl = (from: string, id: string) => `signal:${from}/${id}`;
export const isSignalMedia = (url: string) => MEDIA.test(url);
export async function fetchSignalMedia(url: string): Promise<Buffer> {
  const [, recipient, id] = MEDIA.exec(url) ?? [];
  if (!recipient || !id) throw new MediaError('gone');
  let r: { data?: unknown } | null;
  try {
    r = await rpc('getAttachment', { account: await accountParam(), id, recipient }) as { data?: unknown } | null;
  } catch (err) {
    throw new MediaError(/could not find attachment/i.test((err as Error).message) ? 'gone' : null);
  }
  if (typeof r?.data !== 'string') throw new MediaError(null);
  const bytes = Buffer.from(r.data, 'base64');
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new MediaError('too_big');
  return bytes;
}

// ---- what comes in ------------------------------------------------------------------------------

export const signalKey = (account: string, timestamp: number) => `${account}:${timestamp}`;

export interface SignalMessage {
  kind: 'message';
  // outbound: sent from the phone the CRM is linked to
  direction: 'inbound' | 'outbound';
  // theirs: a phone number, else their Signal ID
  address: string;
  // every way they are named, to find the contact
  number: string | null; uuid: string | null;
  key: string;
  at: Date;
  body: string;
  media: { url: string; content_type: string }[];
}
export interface SignalReceipt { kind: 'receipt'; keys: string[]; read: boolean; at: Date }

interface Data {
  timestamp?: number; message?: string | null; viewOnce?: boolean; expiresInSeconds?: number | null; isExpirationUpdate?: boolean; groupInfo?: unknown; storyContext?: unknown;
  attachments?: { id?: string | null; contentType?: string | null; size?: number | null }[] | null; sticker?: unknown; contacts?: unknown[] | null;
  reaction?: unknown; remoteDelete?: unknown;
}

// What the CRM keeps of one event, or null: groups, stories, calls, typing,
// reactions, edits and deletions are not kept.
export function readEvent(raw: unknown, now = new Date()): SignalMessage | SignalReceipt | null {
  const o = (raw ?? {}) as { envelope?: unknown; result?: { envelope?: unknown }; params?: { envelope?: unknown; result?: { envelope?: unknown } } };
  const e = (o.envelope ?? o.result?.envelope ?? o.params?.envelope ?? o.params?.result?.envelope) as Record<string, unknown> | undefined;
  if (!e) return null;
  const number = typeof e.sourceNumber === 'string' && e.sourceNumber ? e.sourceNumber : null;
  const uuid = isSignalId(e.sourceUuid) ? e.sourceUuid : null;
  const time = (ms: unknown) => new Date(Math.min(Number(ms) || now.getTime(), now.getTime()));

  const receipt = e.receiptMessage as { when?: number; isDelivery?: boolean; isRead?: boolean; isViewed?: boolean; timestamps?: number[] } | undefined;
  if (receipt) {
    if (!uuid || !Array.isArray(receipt.timestamps)) return null;
    return { kind: 'receipt', keys: receipt.timestamps.map((t) => signalKey(uuid, t)), read: !!(receipt.isRead || receipt.isViewed), at: time(receipt.when) };
  }

  const sent = (e.syncMessage as { sentMessage?: Data & { destinationNumber?: string | null; destinationUuid?: string | null } } | undefined)?.sentMessage;
  const d = sent ?? e.dataMessage as Data | undefined;
  if (!d || d.groupInfo || d.storyContext || d.isExpirationUpdate || d.reaction || d.remoteDelete) return null;
  const theirNumber = sent ? sent.destinationNumber || null : number;
  const theirUuid = sent ? (isSignalId(sent.destinationUuid) ? sent.destinationUuid : null) : uuid;
  const address = theirNumber ?? theirUuid;
  if (!address || !d.timestamp) return null;
  const files = (d.attachments ?? []).filter((a) => a.id);
  let body = d.message ?? '';
  let media = files.map((a) => ({ url: signalMediaUrl(sent ? number ?? uuid ?? address : address, a.id!), content_type: (a.contentType ?? 'application/octet-stream').slice(0, 100) }));
  // They chose that it does not stay: the CRM says that it came, not what it said
  if (d.viewOnce || Number(d.expiresInSeconds) > 0) {
    if (!body && !media.length) return null;
    body = d.viewOnce ? 'View-once message. Its content is not kept in the CRM.' : 'Disappearing message. Its content is not kept in the CRM: read it in Signal on the phone.';
    media = [];
  } else if (!body && !media.length) {
    if (!d.sticker && !d.contacts?.length) return null;
    body = d.sticker ? '[Sticker]' : '[Contact card]';
  }
  return {
    kind: 'message', direction: sent ? 'outbound' : 'inbound', address, number: theirNumber, uuid: theirUuid,
    // both ways the other person's account and the time, so a receipt finds it
    key: signalKey(theirUuid ?? address, d.timestamp), at: time(d.timestamp), body: body.slice(0, 4000), media: media.slice(0, 32)
  };
}

// Server-sent events out of the pieces a stream arrives in
export function eventReader(): (chunk: string) => { id: string | null; data: string }[] {
  let rest = '';
  return (chunk) => {
    rest = (rest + chunk).replace(/\r\n/g, '\n');
    const parts = rest.split('\n\n');
    rest = parts.pop() ?? '';
    return parts.flatMap((part) => {
      let id: string | null = null;
      const data: string[] = [];
      for (const line of part.split('\n')) {
        if (line.startsWith('id:')) id = line.slice(3).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      return data.length ? [{ id, data: data.join('\n') }] : [];
    });
  };
}

type Log = { error: (o: unknown, m: string) => void; info: (m: string) => void };
const AGAIN_MS = 15_000;
// signal-cli says something every 15 seconds; quiet for longer means the line is dead
const QUIET_MS = 60_000;
let connected = false;
export const signalConnected = () => connected;
let restart: () => void = () => undefined;
// the settings or the account changed
export const restartSignal = () => restart();

// Reads what signal-cli receives for as long as Signal is on. After a break it
// goes on from the last event that was saved. handle: handleSignal in channel-routes.ts
export function startSignal(log: Log, handle: (e: SignalMessage | SignalReceipt) => Promise<void>): () => void {
  if (!signalUrl() || STRICT_MODE || SANDBOX_MODE) return () => undefined;
  let stopped = false;
  let abort = new AbortController();
  let wake: () => void = () => undefined;
  let complained = false;
  // the event that failed last, and how often: after five times it is left out, so the ones after it still come
  let stuck = { id: '', times: 0 };

  const listen = async () => {
    const s = await loadChannels();
    if (!channelReady('signal', s)) return;
    const account = s.signal.number ?? s.signal.account_id!;
    abort = new AbortController();
    let quiet = setTimeout(() => abort.abort(), QUIET_MS);
    try {
      const res = await fetch(`${signalUrl()}/api/v1/events?account=${encodeURIComponent(account)}`, {
        headers: { accept: 'text/event-stream', 'last-event-id': s.signal.last_event_id ?? '0' }, redirect: 'error', signal: abort.signal
      });
      if (!res.ok || !res.body) throw new Error(`signal-cli answered ${res.status}`);
      connected = true;
      complained = false;
      const read = eventReader();
      const text = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(quiet);
        for (const event of read(text.decode(chunk, { stream: true }))) {
          let e: SignalMessage | SignalReceipt | null = null;
          try {
            e = readEvent(JSON.parse(event.data));
          } catch {
            log.error({}, 'an event from signal-cli could not be read');
          }
          try {
            if (e) await handle(e);
          } catch (err) {
            // this ends the connection, and the event is read again
            stuck = { id: event.id ?? '', times: stuck.id === event.id ? stuck.times + 1 : 1 };
            if (stuck.times < 5) throw err;
            log.error(err, 'a Signal message could not be saved after five tries and was left out');
          }
          if (event.id) await pool.query("update auth.message_channels set last_event_id = left($1, 100) where channel = 'signal' and coalesce(number, account_id) = $2", [event.id, account]);
        }
        quiet = setTimeout(() => abort.abort(), QUIET_MS);
      }
    } finally {
      clearTimeout(quiet);
      connected = false;
      abort.abort();
    }
  };
  const run = async () => {
    while (!stopped) {
      try {
        await listen();
      } catch (err) {
        if (!stopped && !complained) log.error(err, 'the connection to signal-cli broke, trying again every 15 seconds');
        complained = true;
      }
      if (!stopped) await new Promise<void>((done) => { const t = setTimeout(done, AGAIN_MS); wake = () => { clearTimeout(t); done(); }; });
    }
  };
  restart = () => { abort.abort(); wake(); };
  void run();
  return () => { stopped = true; restart(); restart = () => undefined; };
}

// ---- linking an account ----------------------------------------------------------------------------

export interface LinkState { state: 'none' | 'waiting' | 'failed'; error: string | null }
let link: LinkState & { id: number } = { state: 'none', error: null, id: 0 };
// a code still on screen somewhere no longer counts
export const forgetLink = () => { link = { state: 'none', error: null, id: link.id + 1 }; };
export const linkState = (): LinkState => ({ state: link.state, error: link.error });

// A QR code to scan in Signal on the phone (Settings > Linked devices). The
// account is saved when the phone confirms; the page asks how it is going.
export async function linkSignal(p: Principal): Promise<{ qr: string }> {
  requireNotSandbox('sms');
  if (STRICT_MODE) throw new ApiError(409, 'Signal is off in Strict mode.', 'strict_mode');
  let uri: unknown;
  try {
    uri = (await rpc('startLink', {}) as { deviceLinkUri?: unknown } | null)?.deviceLinkUri;
  } catch (err) {
    throw new ApiError(502, (err as Error).message, 'signal_failed');
  }
  if (typeof uri !== 'string') throw new ApiError(502, 'signal-cli gave no code to scan.', 'signal_failed');
  const id = link.id + 1;
  link = { state: 'waiting', error: null, id };
  void rpc('finishLink', { deviceLinkUri: uri, deviceName: 'ProfitPad CRM' }, LINK_TIMEOUT_MS).then(async (r) => {
    const { number, aci } = (r ?? {}) as { number?: string | null; aci?: string | null };
    if (!number && !aci) throw new SignalError('signal-cli did not say which account was linked.');
    if (link.id !== id) return; // a newer code was asked for
    await pool.query("update auth.message_channels set number = $1, account_id = $2, registered_here = false, last_event_id = null, updated_by = $3, updated_at = now() where channel = 'signal'", [number || null, aci || null, p.actor]);
    link = { state: 'none', error: null, id };
    restartSignal();
  }).catch((err: unknown) => {
    if (link.id === id) link = { state: 'failed', error: err instanceof SignalError && err.unsure ? 'The code was not scanned in time.' : (err as Error).message, id };
  });
  return { qr: barcodeDataUrl('qrcode', uri) };
}

// The CRM forgets the account, and signal-cli deletes its keys and what it
// stored. A phone still lists the device until it is removed there; a number
// registered here needs a new code to come back. False: signal-cli did not
// delete it (it may not be running).
export async function unlinkSignal(p: Principal): Promise<boolean> {
  requireNotSandbox('sms');
  forgetLink();
  const was = await loadChannel('signal');
  await pool.query("update auth.message_channels set enabled = false, registered_here = false, number = null, account_id = null, last_event_id = null, updated_by = $1, updated_at = now() where channel = 'signal'", [p.actor]);
  restartSignal();
  const account = was.number ?? was.account_id;
  return !account || rpc('deleteLocalAccountData', { account, ignoreRegistered: true }).then(() => true, () => false);
}
