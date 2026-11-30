import type { FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { hasPermission, requireRecentSignIn, type Principal } from '../auth.js';
import { open, seal, secretBoxReady } from '../secret-box.js';
import { auditEvent } from './audit.js';
import { PASTE_WARNING } from './compile.js';

// Connections (migration 0179, auth.automation_connections): credentials
// automations use for outside APIs, named so code says connection('stripe')
// and never holds the key. The secret is sealed with the secret box and set
// only by a person in the CRM (Settings > Connections, a recent sign-in):
// never through the MCP or an API key, so nobody pastes keys into a chat.
// Each connection lists the hosts its credentials may be sent to.

export const CONNECTION_TYPES = {
  header: 'A secret header (settings.header_name, e.g. X-API-Key)',
  bearer: 'Authorization: Bearer <secret>',
  basic: 'HTTP basic auth (settings.username; the secret is the password)',
  query: 'A secret query parameter (settings.param_name, e.g. api_key)',
  anthropic: 'An Anthropic API key, for the ai() action with Claude (api.anthropic.com)',
  openai: 'An OpenAI API key, for the ai() action with GPT models (api.openai.com)',
  gemini: 'A Google Gemini API key, for the ai() action with Gemini models (generativelanguage.googleapis.com)',
  s3: 'S3-compatible storage for exporting execution history (settings.bucket, settings.region, settings.endpoint, settings.access_key_id; the secret is the secret access key)'
} as const;
export type ConnectionType = keyof typeof CONNECTION_TYPES;

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HOST_RE = /^(\*\.)?(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

interface ConnectionRow {
  id: string;
  name: string;
  type: ConnectionType;
  description: string | null;
  settings: Record<string, string>;
  allowed_hosts: string[];
  secret: Buffer | null;
  secret_hint: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  last_used_at: Date | null;
}

const uiBase = () => (process.env.UI_URL ?? '').replace(/\/$/, '');
export const connectionUrl = (name: string) => `${uiBase()}/settings/connections?connection=${encodeURIComponent(name)}`;

function requireAdmin(p: Principal) {
  if (!hasPermission(p, 'integrations')) throw forbidden('connections need the Integrations permission');
}

export function connectionOut(c: ConnectionRow) {
  return {
    id: c.id,
    name: c.name,
    type: c.type,
    description: c.description,
    settings: c.settings,
    allowed_hosts: c.allowed_hosts,
    ready: !!c.secret,
    secret_hint: c.secret_hint,
    created_by: c.created_by,
    created_at: c.created_at,
    updated_at: c.updated_at,
    last_used_at: c.last_used_at,
    set_secret_url: connectionUrl(c.name)
  };
}

async function load(name: string): Promise<ConnectionRow> {
  const { rows } = await pool.query('select id::text as id, * from auth.automation_connections where name = $1', [name]);
  if (!rows[0]) throw notFound(`no connection "${name}" (Settings > Connections)`);
  return rows[0];
}

export async function listConnections(p: Principal) {
  if (!hasPermission(p, 'integrations', { write: false })) {
    // anyone who may write automations sees the names, never the settings
    const { rows } = await pool.query('select name, type, description, secret is not null as ready from auth.automation_connections order by name');
    return { results: rows };
  }
  const { rows } = await pool.query('select id::text as id, * from auth.automation_connections order by name');
  return { results: rows.map(connectionOut) };
}

function readSettings(type: ConnectionType, raw: unknown): Record<string, string> {
  const s = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  const str = (k: string, re: RegExp, msg: string, required = true) => {
    const v = s[k];
    if (v === undefined || v === null || v === '') {
      if (required) throw badRequest(`settings.${k} is required for a ${type} connection: ${msg}`);
      return;
    }
    if (typeof v !== 'string' || !re.test(v)) throw badRequest(`settings.${k}: ${msg}`);
    out[k] = v;
  };
  if (type === 'header') str('header_name', /^[A-Za-z0-9-]{1,64}$/, 'a header name such as X-API-Key');
  if (type === 'basic') str('username', /^[^\r\n:]{1,200}$/, 'the user name');
  if (type === 'query') str('param_name', /^[A-Za-z0-9_.-]{1,64}$/, 'a query parameter name such as api_key');
  if (type === 's3') {
    str('bucket', /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'the bucket name');
    str('region', /^[a-z0-9-]{2,40}$/, 'the region, such as us-east-1');
    str('access_key_id', /^[A-Za-z0-9]{8,128}$/, 'the access key id');
    str('endpoint', /^https:\/\/[a-z0-9.-]+(:\d+)?$/, 'https address of an S3-compatible service (blank for AWS)', false);
  }
  return out;
}

function readHosts(type: ConnectionType, raw: unknown, settings: Record<string, string>): string[] {
  if (type === 'anthropic') return ['api.anthropic.com'];
  if (type === 'openai') return ['api.openai.com'];
  if (type === 'gemini') return ['generativelanguage.googleapis.com'];
  if (type === 's3') return [settings.endpoint ? new URL(settings.endpoint).hostname : `${settings.bucket}.s3.${settings.region}.amazonaws.com`];
  if (!Array.isArray(raw) || !raw.length) throw badRequest('allowed_hosts lists the hosts this connection\'s credentials may be sent to, e.g. ["api.stripe.com"] (*.example.com for subdomains)');
  const hosts = raw.map((h) => (typeof h === 'string' ? h.trim().toLowerCase() : ''));
  for (const h of hosts) if (!HOST_RE.test(h)) throw badRequest(`"${h}" is not a host name (no scheme or path)`);
  if (hosts.length > 20) throw badRequest('at most 20 allowed hosts');
  return [...new Set(hosts)];
}

export interface ConnectionInput {
  name?: unknown;
  type?: unknown;
  description?: unknown;
  settings?: unknown;
  allowed_hosts?: unknown;
}

// Creates a connection without its secret (anyone with Integrations, also
// through the MCP); the answer carries the link where a person pastes it.
export async function createConnection(p: Principal, input: ConnectionInput, req?: FastifyRequest) {
  requireAdmin(p);
  if (typeof input.name === 'string') input.name = input.name.trim().toLowerCase().replace(/\s+/g, '-');
  if (typeof input.name !== 'string' || !NAME_RE.test(input.name)) throw badRequest('name: lowercase letters, digits, _ and - (the code uses connection(\'<name>\'))');
  if (typeof input.type !== 'string' || !(input.type in CONNECTION_TYPES)) throw badRequest(`type is one of ${Object.keys(CONNECTION_TYPES).join(', ')}`);
  const type = input.type as ConnectionType;
  const settings = readSettings(type, input.settings);
  const hosts = readHosts(type, input.allowed_hosts, settings);
  const description = typeof input.description === 'string' ? input.description.slice(0, 500) : null;
  const { rows } = await pool.query(
    `insert into auth.automation_connections (name, type, description, settings, allowed_hosts, created_by, updated_by)
     values ($1, $2, $3, $4, $5, $6, $6) on conflict (name) do nothing returning id::text as id, *`,
    [input.name, type, description, JSON.stringify(settings), hosts, p.actor]
  );
  if (!rows[0]) throw badRequest(`a connection named "${input.name}" already exists`);
  await auditEvent(p, 'connection.created', { type: 'connection', id: rows[0].id }, { name: input.name, type, allowed_hosts: hosts }, req);
  return { ...connectionOut(rows[0]), next_step: `${PASTE_WARNING} The key goes here: ${connectionUrl(input.name)}` };
}

export async function updateConnection(p: Principal, name: string, input: ConnectionInput, req?: FastifyRequest) {
  requireAdmin(p);
  const c = await load(name);
  const settings = input.settings !== undefined ? readSettings(c.type, input.settings) : c.settings;
  const hosts = input.allowed_hosts !== undefined || input.settings !== undefined ? readHosts(c.type, input.allowed_hosts ?? c.allowed_hosts, settings) : c.allowed_hosts;
  const description = input.description !== undefined ? (typeof input.description === 'string' ? input.description.slice(0, 500) : null) : c.description;
  // where the credentials may go changed: the secret must be entered again
  const widened = hosts.some((h) => !c.allowed_hosts.includes(h));
  const { rows } = await pool.query(
    `update auth.automation_connections set settings = $2, allowed_hosts = $3, description = $4, updated_by = $5, updated_at = now(),
       secret = case when $6 then null else secret end, secret_hint = case when $6 then null else secret_hint end
     where name = $1 returning id::text as id, *`,
    [name, JSON.stringify(settings), hosts, description, p.actor, widened]
  );
  await auditEvent(p, 'connection.updated', { type: 'connection', id: c.id }, { name, allowed_hosts: hosts, secret_cleared: widened }, req);
  return { ...connectionOut(rows[0]), ...(widened ? { next_step: `The allowed hosts grew, so the key was cleared. Enter it again: ${connectionUrl(name)}` } : {}) };
}

// The secret: only from the CRM itself (a browser session with a recent
// sign-in), never an API key or connected app.
export async function setConnectionSecret(p: Principal, name: string, secret: unknown, req?: FastifyRequest) {
  requireAdmin(p);
  if (!p.session || p.oauth || p.keyId !== null) throw forbidden(`connection secrets are entered in the CRM only: ${connectionUrl(name)}`);
  requireRecentSignIn(p);
  if (!secretBoxReady()) throw badRequest('MASTER_ENCRYPTION_KEY is not set on the server, so secrets cannot be stored');
  if (typeof secret !== 'string' || !secret.trim() || secret.length > 8000) throw badRequest('paste the key or password (up to 8000 characters)');
  const c = await load(name);
  const value = secret.trim();
  await pool.query('update auth.automation_connections set secret = $2, secret_hint = $3, updated_by = $4, updated_at = now() where name = $1',
    [name, seal(value), value.length > 8 ? `…${value.slice(-4)}` : '…', p.actor]);
  await auditEvent(p, 'connection.secret_set', { type: 'connection', id: c.id }, { name }, req);
  return connectionOut(await load(name));
}

export async function deleteConnection(p: Principal, name: string, req?: FastifyRequest) {
  requireAdmin(p);
  const c = await load(name);
  await pool.query('delete from auth.automation_connections where name = $1', [name]);
  await auditEvent(p, 'connection.deleted', { type: 'connection', id: c.id }, { name }, req);
}

// For the runtime: the connection with its secret opened.
export async function useConnection(name: string): Promise<{ name: string; type: ConnectionType; settings: Record<string, string>; allowed_hosts: string[]; secret: string }> {
  const c = await load(name);
  if (!c.secret) throw badRequest(`connection "${name}" has no key yet. ${PASTE_WARNING} ${connectionUrl(name)}`);
  let secret: string;
  try {
    secret = open(c.secret);
  } catch {
    throw badRequest(`connection "${name}" was sealed with another MASTER_ENCRYPTION_KEY; enter the key again at ${connectionUrl(name)}`);
  }
  void pool.query('update auth.automation_connections set last_used_at = now() where name = $1', [name]).catch(() => undefined);
  return { name: c.name, type: c.type, settings: c.settings, allowed_hosts: c.allowed_hosts, secret };
}

export const hostAllowed = (host: string, allowed: string[]) =>
  allowed.some((a) => (a.startsWith('*.') ? host.endsWith(a.slice(1)) && host.length > a.length - 1 : host === a));

// The request with the credentials added: header, query or basic auth.
export function withCredentials(c: { type: ConnectionType; settings: Record<string, string>; secret: string }, url: URL, headers: Record<string, string>) {
  switch (c.type) {
    case 'header':
      headers[c.settings.header_name] = c.secret;
      break;
    case 'bearer':
      headers.authorization = `Bearer ${c.secret}`;
      break;
    case 'basic':
      headers.authorization = `Basic ${Buffer.from(`${c.settings.username}:${c.secret}`).toString('base64')}`;
      break;
    case 'query':
      url.searchParams.set(c.settings.param_name, c.secret);
      break;
    case 'anthropic':
      headers['x-api-key'] = c.secret;
      break;
    case 'openai':
      headers.authorization = `Bearer ${c.secret}`;
      break;
    case 'gemini':
      headers['x-goog-api-key'] = c.secret;
      break;
    case 's3':
      throw badRequest('s3 connections are only for exporting execution history');
  }
}
