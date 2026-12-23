import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { requireNotSandbox } from '../sandbox-mode.js';
import { apiBaseUrl, publicApiUrl, type Principal } from '../auth.js';
import { open, seal, secretBoxReady } from '../secret-box.js';
import { logEvent } from '../audit.js';
import { inboundHookUrl, serverInfo, streamWebhooks, type PostmarkServer } from './postmark.js';
import { isGmailTypo } from '../email-typo.js';
import { checkFooter, DEFAULT_MARKETING_FOOTER, DEFAULT_TRANSACTIONAL_FOOTER } from './render.js';

// Settings → Email (auth.email_settings, migrations 0094 and 0149): the
// Postmark server token, the default senders (one for one-to-one email, one
// for marketing, which falls back to the first), the reply domain, the
// mailing address that goes in every marketing email's footer, and the two
// footers themselves (0164, null for the built-in ones). The token and the webhook password
// are sealed (secret-box.ts) and only admins see this.

export interface EmailSettings {
  enabled: boolean;
  token: string | null;
  token_hint: string | null;
  from_name: string | null;
  from_address: string | null;
  marketing_from_name: string | null;
  marketing_from_address: string | null;
  reply_domain: string | null;
  // replies come back through Postmark's inbound stream (migration 0152, off by default)
  replies_enabled: boolean;
  // Reply-To while replies are off (empty: replies go to the From address)
  default_reply_to: string | null;
  fallback_address: string | null;
  mailing_address: string | null;
  marketing_footer: string | null;
  transactional_footer: string | null;
  broadcast_stream: string;
  transactional_stream: string;
  webhook_secret: string | null;
}

const EMPTY: EmailSettings = {
  enabled: false, token: null, token_hint: null, from_name: null, from_address: null, marketing_from_name: null, marketing_from_address: null, reply_domain: null, replies_enabled: false, default_reply_to: null,
  fallback_address: null, mailing_address: null, marketing_footer: null, transactional_footer: null, broadcast_stream: 'broadcast', transactional_stream: 'outbound', webhook_secret: null
};

let cached: { at: number; value: EmailSettings } | null = null;

function unseal(b: Buffer | null): string | null {
  if (!b || !secretBoxReady()) return null;
  try {
    return open(b);
  } catch {
    return null; // sealed with another MASTER_ENCRYPTION_KEY
  }
}

export async function loadEmailSettings(): Promise<EmailSettings> {
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  const { rows } = await pool.query('select * from auth.email_settings');
  const r = rows[0];
  const value: EmailSettings = r
    ? {
        enabled: r.enabled, token: unseal(r.server_token), token_hint: r.token_hint, from_name: r.from_name,
        from_address: r.from_address, marketing_from_name: r.marketing_from_name, marketing_from_address: r.marketing_from_address,
        reply_domain: r.reply_domain, replies_enabled: r.replies_enabled ?? false, default_reply_to: r.default_reply_to ?? null, fallback_address: r.fallback_address,
        mailing_address: r.mailing_address, marketing_footer: r.marketing_footer ?? null, transactional_footer: r.transactional_footer ?? null, broadcast_stream: r.broadcast_stream, transactional_stream: r.transactional_stream,
        webhook_secret: unseal(r.webhook_secret)
      }
    : EMPTY;
  cached = { at: Date.now(), value };
  return value;
}

export const clearEmailSettingsCache = () => { cached = null; };

// What is still needed before email can go out.
export function missing(s: EmailSettings): string[] {
  const out: string[] = [];
  if (!s.token) out.push('a Postmark server token');
  if (!s.from_address) out.push('a from address');
  if (!s.enabled) out.push('email to be turned on');
  return out;
}

// Ready to send, or a 503 saying what is missing.
export async function readySettings(): Promise<EmailSettings & { token: string; from_address: string }> {
  const s = await loadEmailSettings();
  const m = missing(s);
  if (m.length) throw new ApiError(503, `Email is not set up yet: it needs ${m.join(', ')} (Settings > Email).`, 'email_not_configured');
  return s as EmailSettings & { token: string; from_address: string };
}

// The domain replies come back to (reply+<token>@ it), or null while replies
// are off or no reply domain is set.
export const replyDomain = (s: EmailSettings): string | null => (s.replies_enabled && s.reply_domain ? s.reply_domain : null);

// Reply-To for an email: the tracked reply address when replies are on, else
// the default reply-to (null: replies go to the From address).
export function replyToFor(s: EmailSettings, token: string | null): string | null {
  const domain = replyDomain(s);
  if (domain && token) return `reply+${token}@${domain}`;
  return s.default_reply_to;
}

// Who marketing email comes from: the campaign's own sender, else the
// marketing default, else the one-to-one sender.
export function marketingSender(s: EmailSettings, campaign?: { from_name: string | null; from_address: string | null }): { name: string | null; address: string } {
  return {
    name: campaign?.from_name || s.marketing_from_name || s.from_name,
    address: campaign?.from_address || s.marketing_from_address || s.from_address!
  };
}

// "Name <address>", quoting the name when it has characters that need it.
export function fromHeader(name: string | null, address: string): string {
  if (!name) return address;
  const safe = /^[A-Za-z0-9 .'-]+$/.test(name) ? name : `"${name.replace(/["\\]/g, '')}"`;
  return `${safe} <${address}>`;
}

// Postmark calls the webhook with basic auth: postmark:<secret>.
export function webhookAuthOk(req: FastifyRequest, secret: string | null): boolean {
  if (!secret) return false;
  const h = req.headers.authorization;
  if (typeof h !== 'string' || !h.startsWith('Basic ')) return false;
  const got = Buffer.from(h.slice(6), 'base64');
  const want = Buffer.from(`postmark:${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

const EMAIL_RE = /^(?!.*\.\.)[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
export const isEmail = (v: string) => v.length <= 254 && EMAIL_RE.test(v);

function hookUrl(req: FastifyRequest | null, path: string, secret: string | null): string | null {
  const base = publicApiUrl || (req ? apiBaseUrl(req) : '');
  if (!base || !secret) return null;
  const u = new URL(base + path);
  u.username = 'postmark';
  u.password = secret;
  return u.toString();
}

// The Postmark server of the saved token, asked once per token and kept for
// an hour; null without a token or when Postmark can't be asked.
let serverCache: { token: string; at: number; value: PostmarkServer | null } | null = null;
async function savedServer(token: string | null): Promise<PostmarkServer | null> {
  if (!token) return null;
  if (serverCache && serverCache.token === token && Date.now() - serverCache.at < 3_600_000) return serverCache.value;
  let value: PostmarkServer | null = null;
  try {
    value = await serverInfo(token);
  } catch {
    // Postmark down, strict mode, a revoked token: the page just has no links
  }
  serverCache = { token, at: Date.now(), value };
  return value;
}

// Links into Postmark's own settings for this server: the server's streams,
// and the Webhooks tab of each stream the CRM sends on.
async function postmarkLinks(s: EmailSettings) {
  const server = await savedServer(s.token);
  if (!server?.id) return null;
  const base = `https://account.postmarkapp.com/servers/${server.id}`;
  return {
    server_id: server.id,
    server_name: server.name,
    streams: server.link ?? `${base}/streams`,
    broadcast_webhooks: `${base}/streams/${encodeURIComponent(s.broadcast_stream)}/webhooks`,
    transactional_webhooks: `${base}/streams/${encodeURIComponent(s.transactional_stream)}/webhooks`
  };
}

// The triggers the CRM handles, which both streams' webhook should send
export const WEBHOOK_TRIGGERS = ['Delivery', 'Bounce', 'SpamComplaint', 'Open', 'Click', 'SubscriptionChange'] as const;

// Whether Postmark posts to the CRM, asked fresh each time (the admin may just
// have set it up in Postmark): per stream, 'ok' (the CRM's address, with
// today's password), 'old_password' (the CRM's address with another
// password), or 'missing', plus the triggers still off. The inbound webhook
// only while replies are on. Null without a token, a webhook password, or
// when Postmark can't be asked.
type HookState = 'ok' | 'old_password' | 'missing';
async function webhookStatus(s: EmailSettings, req: FastifyRequest) {
  const want = hookUrl(req, '/v1/postmark/webhook', s.webhook_secret);
  if (!s.token || !want) return null;
  const token = s.token;
  const plain = (u: string) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return u; } };
  const one = async (stream: string) => {
    const hooks = await streamWebhooks(token, stream);
    const exact = hooks.find((h) => h.url === want);
    const same = exact ?? hooks.find((h) => plain(h.url) === plain(want));
    const state: HookState = exact ? 'ok' : same ? 'old_password' : 'missing';
    return { state, missing_triggers: same ? WEBHOOK_TRIGGERS.filter((t) => !same.triggers.includes(t)) : [] };
  };
  try {
    const wantInbound = s.replies_enabled ? hookUrl(req, '/v1/postmark/inbound', s.webhook_secret) : null;
    const [broadcast, transactional, inbound] = await Promise.all([
      one(s.broadcast_stream),
      one(s.transactional_stream),
      wantInbound ? inboundHookUrl(token) : Promise.resolve(null)
    ]);
    const inboundState: HookState | null = !wantInbound ? null
      : inbound === wantInbound ? 'ok' : inbound && plain(inbound) === plain(wantInbound) ? 'old_password' : 'missing';
    const done = broadcast.state === 'ok' && !broadcast.missing_triggers.length && transactional.state === 'ok' && !transactional.missing_triggers.length
      && (inboundState === null || inboundState === 'ok');
    return { done, broadcast, transactional, inbound: inboundState };
  } catch {
    return null;
  }
}

// When Postmark last reached the events webhook: calls with a wrong password
// are refused before they are stored, so any row means the webhook works.
async function lastWebhookAt(): Promise<string | null> {
  const { rows } = await pool.query('select max(received_at) as at from auth.email_events');
  return rows[0]?.at ? new Date(rows[0].at).toISOString() : null;
}

// settingsOut plus the Postmark links (one call to Postmark per token per
// hour), whether its webhooks reach the CRM (asked every time) and when one
// last did
export async function settingsOutWithLinks(s: EmailSettings, req: FastifyRequest) {
  const [postmark, webhooks, last_webhook_at] = await Promise.all([postmarkLinks(s), webhookStatus(s, req), lastWebhookAt()]);
  return { ...settingsOut(s, req), postmark, webhooks, last_webhook_at };
}

export function settingsOut(s: EmailSettings, req: FastifyRequest) {
  return {
    enabled: s.enabled,
    token_hint: s.token_hint,
    has_token: !!s.token,
    from_name: s.from_name,
    from_address: s.from_address,
    marketing_from_name: s.marketing_from_name,
    marketing_from_address: s.marketing_from_address,
    reply_domain: s.reply_domain,
    replies_enabled: s.replies_enabled,
    default_reply_to: s.default_reply_to,
    fallback_address: s.fallback_address,
    mailing_address: s.mailing_address,
    marketing_footer: s.marketing_footer,
    transactional_footer: s.transactional_footer,
    // what an empty footer means, to start editing from
    default_marketing_footer: DEFAULT_MARKETING_FOOTER,
    default_transactional_footer: DEFAULT_TRANSACTIONAL_FOOTER,
    broadcast_stream: s.broadcast_stream,
    transactional_stream: s.transactional_stream,
    // the addresses to paste into Postmark (they carry the webhook password)
    webhook_url: hookUrl(req, '/v1/postmark/webhook', s.webhook_secret),
    inbound_url: hookUrl(req, '/v1/postmark/inbound', s.webhook_secret),
    missing: missing(s),
    secrets_ready: secretBoxReady()
  };
}

type Body = Partial<Record<'enabled' | 'server_token' | 'from_name' | 'from_address' | 'marketing_from_name' | 'marketing_from_address' | 'reply_domain' | 'replies_enabled' | 'default_reply_to' | 'fallback_address'
  | 'mailing_address' | 'marketing_footer' | 'transactional_footer' | 'broadcast_stream' | 'transactional_stream' | 'new_webhook_secret', unknown>>;

const text = (v: unknown, name: string, max: number): string | null => {
  if (v === null || v === '') return null;
  if (typeof v !== 'string') throw badRequest(`${name} must be text`);
  const t = v.trim();
  if (t.length > max) throw badRequest(`${name} is too long (at most ${max} characters)`);
  return t || null;
};

export async function saveEmailSettings(req: FastifyRequest, p: Principal, b: Body): Promise<EmailSettings> {
  const cur = await loadEmailSettings();
  const next = { ...cur };
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') throw badRequest('enabled must be true or false');
    next.enabled = b.enabled;
  }
  if (b.from_name !== undefined) next.from_name = text(b.from_name, 'The from name', 100);
  if (b.marketing_from_name !== undefined) next.marketing_from_name = text(b.marketing_from_name, 'The marketing from name', 100);
  if (b.replies_enabled !== undefined) {
    if (typeof b.replies_enabled !== 'boolean') throw badRequest('replies_enabled must be true or false', { property: 'replies_enabled' });
    next.replies_enabled = b.replies_enabled;
  }
  const LABELS = { from_address: 'The from address', marketing_from_address: 'The marketing from address', fallback_address: 'The fallback address', default_reply_to: 'The default reply-to' };
  for (const k of ['from_address', 'marketing_from_address', 'fallback_address', 'default_reply_to'] as const) {
    if (b[k] === undefined) continue;
    const v = text(b[k], LABELS[k], 254);
    if (v && !isEmail(v)) throw badRequest(`"${v}" is not an email address`, { property: k });
    if (v && isGmailTypo(v)) throw badRequest(`"${v}" looks like a typo, did you mean @gmail.com?`, { property: k });
    next[k] = v ? v.toLowerCase() : null;
  }
  if (b.reply_domain !== undefined) {
    const v = text(b.reply_domain, 'The reply domain', 253)?.toLowerCase() ?? null;
    if (v && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(v)) throw badRequest(`"${v}" is not a domain name`, { property: 'reply_domain' });
    next.reply_domain = v;
  }
  if (next.replies_enabled && !next.reply_domain) throw badRequest('Add the reply domain before turning replies on.', { property: 'reply_domain' });
  if (b.mailing_address !== undefined) next.mailing_address = text(b.mailing_address, 'The mailing address', 500);
  for (const k of ['marketing_footer', 'transactional_footer'] as const) {
    if (b[k] === undefined) continue;
    const v = text(b[k], k === 'marketing_footer' ? 'The marketing footer' : 'The transactional footer', 20000);
    if (v) checkFooter(k === 'marketing_footer' ? 'marketing' : 'transactional', v);
    next[k] = v;
  }
  for (const k of ['broadcast_stream', 'transactional_stream'] as const) {
    if (b[k] === undefined) continue;
    const v = text(b[k], 'A stream ID', 100);
    if (!v || !/^[a-z0-9-]{1,100}$/.test(v)) throw badRequest('Stream IDs are lowercase letters, digits and dashes, as Postmark shows them.', { property: k });
    next[k] = v;
  }

  let tokenChange: { sealed: Buffer | null; hint: string | null } | undefined;
  let server: string | undefined;
  if (b.server_token !== undefined) requireNotSandbox('postmark_token');
  if (next.enabled !== cur.enabled) requireNotSandbox('email_sending');
  if (next.broadcast_stream !== cur.broadcast_stream || next.transactional_stream !== cur.transactional_stream) requireNotSandbox('postmark_streams');
  if (b.server_token === null || b.server_token === '') {
    tokenChange = { sealed: null, hint: null };
  } else if (b.server_token !== undefined) {
    const token = typeof b.server_token === 'string' ? b.server_token.trim() : '';
    if (!/^[A-Za-z0-9-]{20,80}$/.test(token)) throw badRequest('That does not look like a Postmark server token.', { property: 'server_token' });
    if (!secretBoxReady()) throw new ApiError(503, 'The server cannot store secrets: MASTER_ENCRYPTION_KEY is not set.', 'not_configured');
    const info = await serverInfo(token);
    server = info.name;
    serverCache = { token, at: Date.now(), value: info };
    tokenChange = { sealed: seal(token), hint: token.slice(-4) };
  }
  // a webhook password is made with the first token, and on request
  let secretChange: Buffer | undefined;
  if (b.new_webhook_secret === true || (!cur.webhook_secret && tokenChange?.sealed)) {
    if (!secretBoxReady()) throw new ApiError(503, 'The server cannot store secrets: MASTER_ENCRYPTION_KEY is not set.', 'not_configured');
    secretChange = seal(randomBytes(24).toString('base64url'));
  }
  if (next.enabled && !(tokenChange ? tokenChange.sealed : cur.token)) throw badRequest('Add a Postmark server token before turning email on.');
  if (next.enabled && !next.from_address) throw badRequest('Add a from address before turning email on.');

  await pool.query(
    `update auth.email_settings set enabled = $1, from_name = $2, from_address = $3, reply_domain = $4, fallback_address = $5,
       mailing_address = $6, broadcast_stream = $7, transactional_stream = $8,
       marketing_from_name = $14, marketing_from_address = $15, replies_enabled = $16, default_reply_to = $17,
       marketing_footer = $18, transactional_footer = $19,
       server_token = case when $9 then $10 else server_token end,
       token_hint = case when $9 then $11 else token_hint end,
       webhook_secret = coalesce($12, webhook_secret),
       updated_by = $13, updated_at = now()
     where id`,
    [next.enabled, next.from_name, next.from_address, next.reply_domain, next.fallback_address, next.mailing_address,
      next.broadcast_stream, next.transactional_stream, tokenChange !== undefined, tokenChange?.sealed ?? null,
      tokenChange?.hint ?? null, secretChange ?? null, p.actor, next.marketing_from_name, next.marketing_from_address, next.replies_enabled, next.default_reply_to, next.marketing_footer, next.transactional_footer]
  );
  clearEmailSettingsCache();
  await logEvent(req, 'settings.updated', {
    target: { type: 'setting', id: 'email' },
    details: {
      enabled: next.enabled, from_address: next.from_address, marketing_from_address: next.marketing_from_address, reply_domain: next.reply_domain, replies_enabled: next.replies_enabled, default_reply_to: next.default_reply_to,
      ...(b.marketing_footer !== undefined && next.marketing_footer !== cur.marketing_footer ? { marketing_footer: 'changed' } : {}),
      ...(b.transactional_footer !== undefined && next.transactional_footer !== cur.transactional_footer ? { transactional_footer: 'changed' } : {}),
      ...(tokenChange ? { server_token: tokenChange.sealed ? `replaced (${server})` : 'removed' } : {}),
      ...(secretChange ? { webhook_secret: 'replaced' } : {})
    }
  });
  return loadEmailSettings();
}
