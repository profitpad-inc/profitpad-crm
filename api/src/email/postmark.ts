import { ApiError } from '../errors.js';
import { requireVendor } from '../strict-mode.js';
import { sandboxEmailRefusal } from '../sandbox-mode.js';

// A thin client for Postmark's Email API (https://postmarkapp.com/developer).
// Postmark only delivers: what to send, to whom, and what happened is kept in
// the CRM (api/src/email/*). One server token covers every stream; the
// stream is chosen per message (MessageStream).

// POSTMARK_API_URL only for local tests against a stand-in server
const BASE = (process.env.POSTMARK_API_URL || 'https://api.postmarkapp.com').replace(/\/$/, '');
const TIMEOUT_MS = 20_000;
export const BATCH_MAX = 500;

export interface PostmarkMessage {
  From: string;
  To: string;
  Subject: string;
  HtmlBody?: string;
  TextBody?: string;
  ReplyTo?: string;
  Tag?: string;
  Headers?: { Name: string; Value: string }[];
  TrackOpens?: boolean;
  TrackLinks?: 'None' | 'HtmlAndText' | 'HtmlOnly' | 'TextOnly';
  Metadata?: Record<string, string>;
  MessageStream: string;
}

export interface PostmarkResult {
  To?: string;
  SubmittedAt?: string;
  MessageID?: string;
  ErrorCode: number;
  Message: string;
}

// status 0: no answer. maybeSent: it may have arrived all the same (a timeout,
// a connection lost on the way).
export class PostmarkError extends Error {
  constructor(public status: number, public errorCode: number, message: string, public maybeSent = false) {
    super(message);
  }
}

// no connection was made, so nothing arrived
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

async function call<T>(token: string, method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<T> {
  await requireVendor('postmark');
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Postmark-Server-Token': token },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code ?? '';
    throw new PostmarkError(0, -1, `Postmark could not be reached: ${(err as Error).message}`, !NOT_CONNECTED.has(code));
  }
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw new PostmarkError(0, -1, `Postmark's answer was cut off: ${(err as Error).message}`, true);
  }
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // not JSON (a proxy error page)
  }
  if (!res.ok) {
    const j = json as { ErrorCode?: number; Message?: string } | null;
    throw new PostmarkError(res.status, j?.ErrorCode ?? -1, j?.Message ?? `Postmark answered ${res.status}`);
  }
  return json as T;
}

// Postmark's own code for an invalid request, used for an email the sandbox
// refuses to send (sandbox-mode.ts): the callers record it as failed
const SANDBOX_REFUSED = 300;

export async function sendOne(token: string, msg: PostmarkMessage): Promise<PostmarkResult> {
  const refused = await sandboxEmailRefusal(msg.To);
  if (refused) throw new PostmarkError(422, SANDBOX_REFUSED, refused);
  return call<PostmarkResult>(token, 'POST', '/email', msg);
}

// Up to 500 messages. Postmark answers 200 even when single messages fail:
// each result's ErrorCode says, in the order sent. In the sandbox the ones it
// refuses are answered here, in their place, and never reach Postmark.
export async function sendBatch(token: string, msgs: PostmarkMessage[]): Promise<PostmarkResult[]> {
  if (msgs.length > BATCH_MAX) throw new Error(`at most ${BATCH_MAX} messages per batch`);
  const refused: (string | null)[] = [];
  for (const m of msgs) refused.push(await sandboxEmailRefusal(m.To));
  const allowed = msgs.filter((_, i) => !refused[i]);
  const sent = allowed.length ? await call<PostmarkResult[]>(token, 'POST', '/email/batch', allowed) : [];
  let next = 0;
  return msgs.map((m, i) => refused[i] ? { To: m.To, ErrorCode: SANDBOX_REFUSED, Message: refused[i]! } : sent[next++]);
}

// A stream's webhooks (GET /webhooks?MessageStream=): the address each posts
// to and which triggers are on. Short timeout: the settings page waits on it.
export interface PostmarkWebhook { url: string; triggers: string[] }
export async function streamWebhooks(token: string, stream: string): Promise<PostmarkWebhook[]> {
  const r = await call<{ Webhooks?: { Url?: string; Triggers?: Record<string, { Enabled?: boolean }> }[] }>(
    token, 'GET', `/webhooks?MessageStream=${encodeURIComponent(stream)}`, undefined, 5_000);
  return (r?.Webhooks ?? []).map((w) => ({
    url: w.Url ?? '',
    triggers: Object.entries(w.Triggers ?? {}).filter(([, t]) => t?.Enabled).map(([k]) => k)
  }));
}

// The server's inbound webhook address (GET /server, InboundHookUrl), asked fresh.
export async function inboundHookUrl(token: string): Promise<string | null> {
  const s = await call<{ InboundHookUrl?: string }>(token, 'GET', '/server', undefined, 5_000);
  return s?.InboundHookUrl || null;
}

// The server a token belongs to (GET /server): used to check a token before
// it is saved, and for links into Postmark's own settings pages. ServerLink is
// https://account.postmarkapp.com/servers/<ID>/streams.
export interface PostmarkServer { id: number | null; name: string; link: string | null }
export async function serverInfo(token: string): Promise<PostmarkServer> {
  try {
    const s = await call<{ ID?: number; Name?: string; ServerLink?: string }>(token, 'GET', '/server');
    return { id: typeof s?.ID === 'number' ? s.ID : null, name: s?.Name ?? 'Postmark server', link: typeof s?.ServerLink === 'string' ? s.ServerLink : null };
  } catch (err) {
    if (err instanceof PostmarkError) {
      const why = err.status === 401 ? 'Postmark did not accept that server token.' : `Postmark: ${err.message}`;
      throw new ApiError(400, why, 'postmark_token_rejected');
    }
    throw err;
  }
}
