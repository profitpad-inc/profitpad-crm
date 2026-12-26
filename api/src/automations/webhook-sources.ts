import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { ApiError, badRequest, forbidden, notFound } from '../errors.js';
import { hasPermission, requireRecentSignIn, type Principal } from '../auth.js';
import { open, seal, secretBoxReady } from '../secret-box.js';
import { auditEvent } from './audit.js';
import { enqueueRun } from './engine.js';
import { storedConfig } from './model.js';

// Inbound webhook sources (Settings > Inbound webhooks, migration 0179):
// outside services allowed to start automations, like embed domains. Each
// has its own URL (/v1/hooks/<token>), a check (a secret header, or an HMAC
// signature of the body), an on/off switch and a rate limit. Turning one off
// stops every automation using it. Payloads are untrusted data: they are the
// run's ctx.input, nothing more.

const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;
const MAX_BODY = 1024 * 1024;

const apiBase = () => (process.env.PUBLIC_API_URL ?? '').replace(/\/$/, '');
const uiBase = () => (process.env.UI_URL ?? '').replace(/\/$/, '');
export const sourcesUrl = (key?: string) => `${uiBase()}/settings/inbound-webhooks${key ? `?source=${encodeURIComponent(key)}` : ''}`;

interface SourceRow {
  id: string;
  key: string;
  name: string;
  path_token: string;
  verification: 'header' | 'hmac';
  header_name: string;
  algorithm: 'sha256' | 'sha1';
  signature_prefix: string;
  secret: Buffer | null;
  secret_hint: string | null;
  enabled: boolean;
  rate_per_minute: number;
  last_received_at: Date | null;
  received_count: string;
  rejected_count: string;
  created_by: string | null;
  created_at: Date;
}

function requireAdmin(p: Principal) {
  if (!hasPermission(p, 'integrations')) throw forbidden('inbound webhooks need the Integrations permission');
}

// The end of a secret, only when it is longer than 8 characters: a shorter
// one would be given away. A sealed secret is 28 bytes longer than its text.
const HINT_FROM = 28 + 8;

export function sourceOut(s: SourceRow) {
  return {
    id: s.id, key: s.key, name: s.name, url: `${apiBase()}/v1/hooks/${s.path_token}`,
    verification: s.verification, header_name: s.header_name, algorithm: s.algorithm, signature_prefix: s.signature_prefix,
    ready: !!s.secret, secret_hint: s.secret && s.secret.length <= HINT_FROM ? '…' : s.secret_hint, enabled: s.enabled, rate_per_minute: s.rate_per_minute,
    last_received_at: s.last_received_at, received_count: Number(s.received_count), rejected_count: Number(s.rejected_count),
    created_by: s.created_by, created_at: s.created_at, settings_url: sourcesUrl(s.key)
  };
}

async function load(key: string): Promise<SourceRow> {
  const { rows } = await pool.query('select id::text as id, * from auth.inbound_webhook_sources where key = $1', [key]);
  if (!rows[0]) throw notFound(`no inbound webhook source "${key}"`);
  return rows[0];
}

export async function listSources(p: Principal) {
  if (!hasPermission(p, 'integrations', { write: false })) {
    const { rows } = await pool.query('select key, name, enabled from auth.inbound_webhook_sources order by key');
    return { results: rows };
  }
  const { rows } = await pool.query('select id::text as id, * from auth.inbound_webhook_sources order by key');
  return { results: rows.map(sourceOut) };
}

export interface SourceInput {
  key?: unknown;
  name?: unknown;
  verification?: unknown;
  header_name?: unknown;
  algorithm?: unknown;
  signature_prefix?: unknown;
  rate_per_minute?: unknown;
}

function readInput(i: SourceInput, creating: boolean) {
  const out: Record<string, unknown> = {};
  if (creating || i.key !== undefined) {
    if (typeof i.key !== 'string' || !KEY_RE.test(i.key)) throw badRequest('key: lowercase letters, digits, _ and - (triggers name it: {"type": "webhook", "source": "<key>"})');
    out.key = i.key;
  }
  if (creating || i.name !== undefined) {
    if (typeof i.name !== 'string' || !i.name.trim()) throw badRequest('name is what the source is (Typeform, Stripe, the website)');
    out.name = i.name.trim().slice(0, 120);
  }
  if (i.verification !== undefined) {
    if (i.verification !== 'header' && i.verification !== 'hmac') throw badRequest('verification is header (a secret header) or hmac (a signature of the body)');
    out.verification = i.verification;
  }
  if (i.header_name !== undefined) {
    if (typeof i.header_name !== 'string' || !HEADER_RE.test(i.header_name)) throw badRequest('header_name is a header name such as X-Webhook-Secret or X-Hub-Signature-256');
    out.header_name = i.header_name;
  }
  if (i.algorithm !== undefined) {
    if (i.algorithm !== 'sha256' && i.algorithm !== 'sha1') throw badRequest('algorithm is sha256 or sha1');
    out.algorithm = i.algorithm;
  }
  if (i.signature_prefix !== undefined) {
    if (typeof i.signature_prefix !== 'string' || i.signature_prefix.length > 20) throw badRequest('signature_prefix is text before the signature, such as "sha256="');
    out.signature_prefix = i.signature_prefix;
  }
  if (i.rate_per_minute !== undefined) {
    const n = Number(i.rate_per_minute);
    if (!Number.isInteger(n) || n < 1 || n > 6000) throw badRequest('rate_per_minute is 1 to 6000');
    out.rate_per_minute = n;
  }
  return out;
}

// Made off; a person turns it on in the CRM (like webhooks and embed domains).
export async function createSource(p: Principal, input: SourceInput, req?: FastifyRequest) {
  requireAdmin(p);
  const v = readInput(input, true);
  const cols = Object.keys(v);
  const { rows } = await pool.query(
    `insert into auth.inbound_webhook_sources (${cols.join(', ')}, path_token, created_by, updated_by)
     values (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 2}, $${cols.length + 2})
     on conflict (key) do nothing returning id::text as id, *`,
    [...Object.values(v), randomBytes(24).toString('base64url'), p.actor]
  );
  if (!rows[0]) throw badRequest(`a source with key "${input.key}" already exists`);
  await auditEvent(p, 'webhook_source.created', { type: 'webhook_source', id: rows[0].id }, { key: input.key }, req);
  return { ...sourceOut(rows[0]), next_step: `It starts off and without a secret. A person opens ${sourcesUrl(String(input.key))} to set the secret and turn it on.` };
}

export async function updateSource(p: Principal, key: string, input: SourceInput & { enabled?: unknown }, req?: FastifyRequest) {
  requireAdmin(p);
  const s = await load(key);
  const v = readInput(input, false);
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw badRequest('enabled is true or false');
    // turning on: a person in the CRM, with a secret set
    if (input.enabled && (!p.session || p.oauth)) throw forbidden(`turn inbound webhook sources on in the CRM: ${sourcesUrl(key)}`);
    if (input.enabled && !s.secret) throw badRequest('set its secret first');
    v.enabled = input.enabled;
  }
  // changing how it is checked turns it off again
  if (s.enabled && ['verification', 'header_name', 'algorithm', 'signature_prefix'].some((k) => k in v) && v.enabled !== true) v.enabled = false;
  if (!Object.keys(v).length) throw badRequest('nothing to change');
  const sets = Object.keys(v).map((k, i) => `${k} = $${i + 2}`).join(', ');
  const { rows } = await pool.query(`update auth.inbound_webhook_sources set ${sets}, updated_by = $${Object.keys(v).length + 2}, updated_at = now() where key = $1 returning id::text as id, *`,
    [key, ...Object.values(v), p.actor]);
  await auditEvent(p, 'webhook_source.updated', { type: 'webhook_source', id: s.id }, { key, changed: Object.keys(v) }, req);
  return sourceOut(rows[0]);
}

export async function setSourceSecret(p: Principal, key: string, secret: unknown, generate: boolean, req?: FastifyRequest) {
  requireAdmin(p);
  if (!p.session || p.oauth || p.keyId !== null) throw forbidden(`secrets are set in the CRM only: ${sourcesUrl(key)}`);
  requireRecentSignIn(p);
  if (!secretBoxReady()) throw badRequest('MASTER_ENCRYPTION_KEY is not set on the server, so secrets cannot be stored');
  const s = await load(key);
  const value = generate ? randomBytes(32).toString('base64url') : typeof secret === 'string' ? secret.trim() : '';
  if (!value || value.length > 500) throw badRequest('paste the secret the other service gives you, or generate one');
  await pool.query('update auth.inbound_webhook_sources set secret = $2, secret_hint = $3, updated_by = $4, updated_at = now() where key = $1',
    [key, seal(value), value.length > 8 ? `…${value.slice(-4)}` : '…', p.actor]);
  await auditEvent(p, 'webhook_source.updated', { type: 'webhook_source', id: s.id }, { key, secret_set: true }, req);
  // a generated secret is shown once, to copy into the other service
  return { ...sourceOut(await load(key)), ...(generate ? { secret: value } : {}) };
}

export async function deleteSource(p: Principal, key: string, req?: FastifyRequest) {
  requireAdmin(p);
  const s = await load(key);
  await pool.query('delete from auth.inbound_webhook_sources where key = $1', [key]);
  await auditEvent(p, 'webhook_source.deleted', { type: 'webhook_source', id: s.id }, { key }, req);
}

// ---- receiving ---------------------------------------------------------------------

const windows = new Map<string, { start: number; n: number }>();

function verify(s: SourceRow, secret: string, req: FastifyRequest, raw: Buffer): boolean {
  const got = req.headers[s.header_name.toLowerCase()];
  if (typeof got !== 'string') return false;
  let expected: string;
  let given = got.trim();
  if (s.verification === 'header') expected = secret;
  else {
    expected = createHmac(s.algorithm, secret).update(raw).digest('hex');
    if (s.signature_prefix && given.startsWith(s.signature_prefix)) given = given.slice(s.signature_prefix.length);
  }
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function receive(token: string, req: FastifyRequest, raw: Buffer) {
  const { rows } = await pool.query('select id::text as id, * from auth.inbound_webhook_sources where path_token = $1', [token]);
  const s: SourceRow | undefined = rows[0];
  if (!s || !s.enabled || !s.secret) throw new ApiError(404, 'not found', 'not_found');
  const w = windows.get(s.id);
  const now = Date.now();
  if (!w || now - w.start > 60_000) windows.set(s.id, { start: now, n: 1 });
  else if (++w.n > s.rate_per_minute) throw new ApiError(429, 'too many calls; try again in a minute', 'rate_limited');
  if (!verify(s, open(s.secret), req, raw)) {
    await pool.query('update auth.inbound_webhook_sources set rejected_count = rejected_count + 1 where id = $1', [s.id]);
    throw new ApiError(401, 'the secret or signature did not match', 'unauthorized');
  }
  let body: unknown = raw.toString('utf8');
  const type = String(req.headers['content-type'] ?? '');
  if (/json/i.test(type)) {
    try {
      body = JSON.parse(body as string);
    } catch {
      throw badRequest('the body is not valid JSON');
    }
  } else if (/x-www-form-urlencoded/i.test(type)) body = Object.fromEntries(new URLSearchParams(body as string));
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string' && k !== s.header_name.toLowerCase() && !['authorization', 'cookie'].includes(k)) headers[k] = v.slice(0, 500);
  }
  await pool.query('update auth.inbound_webhook_sources set last_received_at = now(), received_count = received_count + 1 where id = $1', [s.id]);
  const { rows: autos } = await pool.query(
    `select pc_0065_id as id, config from crm.pc_0065 where record_status = 'active' and state @> '{on}' and status @> '{published}' and config is not null`
  );
  const runs: string[] = [];
  for (const a of autos) {
    const cfg = storedConfig(JSON.parse(a.config));
    const index = cfg.triggers.findIndex((t) => t.type === 'webhook' && t.source === s.key);
    if (index < 0 || !cfg.scopes.includes(`webhook_source:${s.key}`)) continue;
    runs.push(await enqueueRun({
      automationId: a.id, trigger: 'webhook', actsAs: 'automation', triggerDetail: { trigger_index: index, source: s.key },
      input: { body, headers, query: req.query ?? {} }
    }));
  }
  return { accepted: true, runs: runs.length };
}

// POST /v1/hooks/<token>: no session or key; the source's own check decides.
export async function inboundHookRoutes(app: FastifyInstance) {
  app.register(async (scoped) => {
    scoped.removeAllContentTypeParsers();
    scoped.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_BODY }, (_req, body, done) => done(null, body));
    scoped.post<{ Params: { token: string } }>('/v1/hooks/:token', async (req, reply) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      reply.code(202);
      return receive(req.params.token, req, raw);
    });
  });
}
