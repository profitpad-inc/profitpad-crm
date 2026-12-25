import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { requireNotSandbox } from '../sandbox-mode.js';
import { authenticate, requireScope, type Principal } from '../auth.js';
import { logEvent } from '../audit.js';
import { connectTarget } from '../routes/user-connections.js';
import { secretBoxReady, seal } from '../secret-box.js';
import {
  CalendarAuthError, CalendarPermissionError, CONNECTION_COLUMNS, forgetAccessToken, listCalendars, PROVIDERS, providerConfigured, REQUIRED_SCOPES, revoke,
  type CalendarInfo, type CalendarProvider, type Connection
} from './providers.js';
import { loadProviders, providerReady } from '../mailbox/providers.js';

// Calendar connections for the meeting booker (Settings -> Calendars). Separate
// from sign-in: its own consent with offline access, so the API can check
// free/busy and add events while the user is away. The browser goes to
// /v1/calendar/{provider}/connect (signed in), the provider sends it back to
// the callback, which must find the same session and acting user.
//
// Google accounts can be limited to CALENDAR_GOOGLE_DOMAINS (comma-separated,
// unset means any): with an Internal OAuth consent screen, Google's app
// verification for calendar scopes is not needed. MICROSOFT_ALLOWED_DOMAINS
// applies to Microsoft connections as it does to sign-in.

const publicApiUrl = (process.env.PUBLIC_API_URL ?? '').replace(/\/$/, '');
const uiUrl = (process.env.UI_URL ?? '').replace(/\/$/, '');
const domains = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const googleDomains = domains(process.env.CALENDAR_GOOGLE_DOMAINS);
const msDomains = domains(process.env.MICROSOFT_ALLOWED_DOMAINS);

const FLOW_TTL_MS = 10 * 60_000;
const SETTINGS_PATH = '/settings/calendars';
const USERS_PATH = '/settings/users';
const callbackPath = (p: CalendarProvider) => `/v1/calendar/${p}/callback`;

interface Flow {
  state: string;
  verifier: string;
  nonce: string;
  expiresAt: number;
  // who the calendar is for
  userId: string;
  // a Super Admin connecting it for someone else (Settings → Users), else absent
  by?: string;
}

const origin = (req: FastifyRequest) => `${req.protocol}://${req.headers.host}`;
const random = () => randomBytes(32).toString('base64url');
const redirectUri = (req: FastifyRequest, p: CalendarProvider) => (publicApiUrl || origin(req)) + callbackPath(p);

function provider(value: string): CalendarProvider {
  if (value !== 'google' && value !== 'microsoft') throw notFound('unknown calendar provider');
  return value;
}

function toSettings(req: FastifyRequest, reply: FastifyReply, error?: string, detail?: string, path = SETTINGS_PATH) {
  const url = new URL((uiUrl || origin(req)) + path);
  if (error) url.searchParams.set('calendar_error', error);
  else url.searchParams.set('calendar', 'connected');
  if (detail) url.searchParams.set('calendar_detail', detail.slice(0, 300));
  return reply.redirect(url.toString(), 302);
}

function idTokenClaims(idToken: string): Record<string, unknown> {
  const payload = idToken.split('.')[1];
  if (!payload) throw new Error('malformed id_token');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

function signedInUser(p: Principal | undefined): string {
  if (!p?.userId || p.keyId !== null) throw badRequest('connect a calendar from the CRM while signed in');
  return p.userId;
}

function connectionSession(p: Principal | undefined) {
  if (!p?.session || !p.userId) throw badRequest('connect a calendar from the CRM while signed in');
  requireScope(p, 'write');
  return { userId: p.userId, sessionId: p.session.id };
}

async function connectionOf(userId: string, id: string): Promise<Connection> {
  if (!/^\d{1,18}$/.test(id)) throw notFound('calendar connection not found');
  const { rows } = await pool.query(`select ${CONNECTION_COLUMNS} from auth.calendar_connections where id = $1 and user_id = $2`, [id, userId]);
  if (!rows[0]) throw notFound('calendar connection not found');
  return rows[0];
}

// When a user's connection for new events goes away, the newest other active one takes over.
async function ensureWriter(userId: string): Promise<void> {
  await pool.query(
    `update auth.calendar_connections set use_for_new_events = true, updated_at = now()
     where id = (select id from auth.calendar_connections where user_id = $1 and status = 'active' order by created_at desc limit 1)
       and not exists (select 1 from auth.calendar_connections where user_id = $1 and use_for_new_events and status <> 'disconnected')`,
    [userId]
  );
}

export async function calendarRoutes(app: FastifyInstance) {
  // The API serves both legs of the redirect. Keep the verifier and target
  // server-side, with one pending attempt per session and provider.
  const pending = new Map<string, Flow>();
  const flowKey = (sessionId: string, p: CalendarProvider) => `${p}:${sessionId}`;

  // organization: calendars for everyone (Settings > Meetings) is on. own_works:
  // someone has connected their own calendar here, so the sign-in app has the
  // calendar scopes; the CRM has no other way to know that it does.
  // organization_ready: Google or Microsoft is set up in Settings > Mailboxes, so
  // calendars for everyone can be turned on. setup: what the sign-in app needs
  // before people can connect their own (none of it is secret).
  app.get('/v1/calendar/config', async (req) => {
    const mail = [...(await loadProviders()).values()].filter((r) => providerReady(r));
    const { rows } = await pool.query<{ own_works: boolean }>('select exists (select 1 from auth.calendar_connections where not via_service) as own_works');
    return {
      google: providerConfigured('google') && secretBoxReady(),
      microsoft: providerConfigured('microsoft') && secretBoxReady(),
      google_domains: googleDomains,
      organization: mail.some((r) => r.calendar_enabled),
      organization_ready: mail.length > 0,
      own_works: rows[0].own_works,
      setup: {
        google: { redirect_uri: redirectUri(req, 'google'), scopes: PROVIDERS.google.scopes.filter((s) => s.includes('/calendar')) },
        microsoft: { redirect_uri: redirectUri(req, 'microsoft'), scopes: ['Calendars.ReadWrite', 'offline_access'] }
      }
    };
  });

  // ?for=<user id>: a Super Admin connecting a calendar for someone else, who
  // signs in on the provider's page with that person's account; back to Settings → Users
  app.get<{ Params: { provider: string }; Querystring: { for?: string } }>('/v1/calendar/:provider/connect', async (req, reply) => {
    const p = provider(req.params.provider);
    const { userId: self, sessionId } = connectionSession(req.principal);
    const target = await connectTarget(req.principal!, req.query.for);
    const back = target ? USERS_PATH : SETTINGS_PATH;
    try {
      requireNotSandbox('calendar');
    } catch (err) {
      return toSettings(req, reply, 'sandbox_locked', (err as ApiError).message, back);
    }
    if (!providerConfigured(p) || !secretBoxReady()) return toSettings(req, reply, 'not_configured', undefined, back);
    const cfg = PROVIDERS[p];
    const now = Date.now();
    for (const [key, flow] of pending) if (flow.expiresAt <= now) pending.delete(key);
    const flow: Flow = {
      state: random(), verifier: random(), nonce: random(), expiresAt: now + FLOW_TTL_MS,
      userId: target ?? self, ...(target ? { by: self } : {})
    };
    const url = new URL(cfg.authUrl);
    url.search = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: redirectUri(req, p),
      response_type: 'code',
      scope: cfg.scopes.join(' '),
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...(p === 'google'
        ? { access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true', ...(googleDomains.length === 1 ? { hd: googleDomains[0] } : {}) }
        : { response_mode: 'query', prompt: 'select_account' })
    }).toString();
    pending.set(flowKey(sessionId, p), flow);
    return reply.redirect(url.toString(), 302);
  });

  // Skipped by the auth hook (server.ts) so a lost session ends on the
  // settings page with a message, not a JSON error.
  app.get<{ Params: { provider: string }; Querystring: { code?: string; state?: string; error?: string; error_description?: string } }>(
    '/v1/calendar/:provider/callback',
    async (req, reply) => {
      const p = provider(req.params.provider);
      const cfg = PROVIDERS[p];
      let principal: Principal;
      let session: ReturnType<typeof connectionSession>;
      try {
        principal = await authenticate(req);
        session = connectionSession(principal);
      } catch {
        return toSettings(req, reply, 'signed_out');
      }
      const key = flowKey(session.sessionId, p);
      const flow = pending.get(key);
      const back = flow?.by ? USERS_PATH : SETTINGS_PATH;
      if (!flow || flow.expiresAt <= Date.now() || req.query.state !== flow.state || session.userId !== (flow.by ?? flow.userId)) {
        return toSettings(req, reply, 'failed', 'The sign-in took too long or was started in another session. Try again.', back);
      }
      // Consume synchronously, before making any calls that could let another
      // callback use the same transaction.
      pending.delete(key);
      if (req.query.error) return toSettings(req, reply, req.query.error === 'access_denied' ? 'cancelled' : 'failed', req.query.error_description ?? req.query.error, back);
      if (!req.query.code) return toSettings(req, reply, 'failed', undefined, back);
      try {
        requireNotSandbox('calendar');
      } catch (err) {
        return toSettings(req, reply, 'sandbox_locked', (err as ApiError).message, back);
      }
      req.principal = principal;
      const userId = flow.userId;
      // still a Super Admin, and the person is still an active user
      if (flow.by) {
        try {
          await connectTarget(principal, flow.userId);
        } catch (err) {
          return toSettings(req, reply, 'failed', (err as Error).message, back);
        }
      }

      let body: { id_token?: string; refresh_token?: string; scope?: string; error?: string; error_description?: string };
      try {
        const res = await fetch(cfg.tokenUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code: req.query.code,
            client_id: cfg.clientId,
            client_secret: cfg.clientSecret,
            redirect_uri: redirectUri(req, p),
            grant_type: 'authorization_code',
            code_verifier: flow.verifier
          })
        });
        body = (await res.json()) as typeof body;
        if (!res.ok || !body.id_token) throw new Error(body.error_description || body.error || `HTTP ${res.status}`);
      } catch (err) {
        req.log.warn({ err }, `${p} calendar token exchange failed`);
        return toSettings(req, reply, 'failed', (err as Error).message, back);
      }

      const claims = idTokenClaims(body.id_token);
      const iss = String(claims.iss ?? '');
      const issOk = p === 'google'
        ? iss === 'https://accounts.google.com' || iss === 'accounts.google.com'
        : (iss.startsWith('https://login.microsoftonline.com/') && iss.endsWith('/v2.0')) || iss.startsWith('https://sts.windows.net/');
      const sub = typeof claims.sub === 'string' ? claims.sub : typeof claims.oid === 'string' ? claims.oid : null;
      const claim = (name: string) => (typeof claims[name] === 'string' ? (claims[name] as string).toLowerCase().trim() : '') || null;
      const email = p === 'google' ? claim('email') : claim('upn') ?? claim('email') ?? claim('preferred_username');
      const valid = issOk && claims.aud === cfg.clientId && typeof claims.exp === 'number' && claims.exp * 1000 > Date.now()
        && claims.nonce === flow.nonce && Boolean(sub);
      const refuse = async (reason: string, detail?: string) => {
        await logEvent(req, 'calendar.connect_failed', { userId, details: { provider: p, reason, ...(email ? { email } : {}), ...(flow.by ? { by: flow.by } : {}) } });
        return toSettings(req, reply, reason, detail, back);
      };
      if (!valid || !sub) return refuse('failed', 'The provider sent an ID token that did not check out.');

      if (p === 'google' && googleDomains.length && !googleDomains.includes(String(claims.hd ?? '').toLowerCase())) {
        return refuse('domain_not_allowed', `Only ${googleDomains.join(', ')} Google accounts can be connected.`);
      }
      if (p === 'microsoft' && msDomains.length && !msDomains.includes((email ?? '').split('@')[1] ?? '')) {
        return refuse('domain_not_allowed', `Only ${msDomains.join(', ')} Microsoft accounts can be connected.`);
      }
      const granted = (body.scope ?? '').toLowerCase().split(/\s+/).map((s) => s.replace(/^https:\/\/graph\.microsoft\.com\//, ''));
      const missing = REQUIRED_SCOPES[p].filter((s) => !granted.includes(s.toLowerCase()));
      if (missing.length) return refuse('missing_permission', 'Allow access to your calendar on the consent screen, then try again.');
      if (!body.refresh_token) return refuse('failed', 'The provider did not grant offline access.');

      const { rows } = await pool.query(
        `insert into auth.calendar_connections (user_id, provider, provider_subject, email, refresh_token_enc, scopes, status)
         values ($1, $2, $3, $4, $5, $6, 'active')
         on conflict (user_id, provider, provider_subject) do update set
           email = excluded.email, refresh_token_enc = excluded.refresh_token_enc, scopes = excluded.scopes,
           status = 'active', last_error = null, updated_at = now()
         returning id::text as id`,
        [userId, p, sub, email, seal(body.refresh_token), granted.filter(Boolean)]
      );
      forgetAccessToken(rows[0].id);
      await ensureWriter(userId);
      await logEvent(req, 'calendar.connected', { userId, target: { type: 'calendar_connection', id: rows[0].id }, details: { provider: p, email, ...(flow.by ? { by: flow.by } : {}) } });
      return toSettings(req, reply, undefined, undefined, back);
    }
  );

  // The signed-in user's connections, with their calendars (fetched live).
  app.get('/v1/calendar/connections', async (req) => {
    const userId = signedInUser(req.principal);
    const { rows } = await pool.query(
      `select ${CONNECTION_COLUMNS}, last_error, created_at, last_used_at, sync_ok_at, sync_error, meetings_logged from auth.calendar_connections
       where user_id = $1 and status <> 'disconnected' order by created_at`,
      [userId]
    );
    const results = [];
    for (const r of rows) {
      let calendars: CalendarInfo[] | null = null;
      let error: string | null = r.last_error;
      if (r.status === 'active') {
        try {
          calendars = await listCalendars(r);
        } catch (err) {
          error = err instanceof CalendarAuthError ? 'Connect this calendar again.'
            : err instanceof CalendarPermissionError ? 'Your organization connected this calendar, but the provider is refusing access. Ask an admin to check Settings > Meetings.'
            : (err as Error).message;
          if (err instanceof CalendarAuthError) r.status = 'needs_reconnect';
        }
      }
      const { refresh_token_enc: _t, ...shown } = r;
      results.push({ ...shown, error, calendars });
    }
    return { results };
  });

  app.patch<{ Params: { id: string }; Body: { busy_calendar_ids?: unknown; write_calendar_id?: unknown; use_for_new_events?: unknown } }>(
    '/v1/calendar/connections/:id',
    async (req) => {
      const userId = signedInUser(req.principal);
      requireScope(req.principal!, 'write');
      const conn = await connectionOf(userId, req.params.id);
      const b = req.body ?? {};
      const ids = (v: unknown, field: string): string[] => {
        if (!Array.isArray(v) || v.length > 50 || !v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 1024)) {
          throw badRequest(`${field} must be a list of calendar ids`);
        }
        return [...new Set(v as string[])];
      };
      if (b.busy_calendar_ids !== undefined) {
        await pool.query('update auth.calendar_connections set busy_calendar_ids = $2, updated_at = now() where id = $1', [conn.id, ids(b.busy_calendar_ids, 'busy_calendar_ids')]);
      }
      if (b.write_calendar_id !== undefined) {
        const v = b.write_calendar_id === null || b.write_calendar_id === '' ? null : ids([b.write_calendar_id], 'write_calendar_id')[0];
        await pool.query('update auth.calendar_connections set write_calendar_id = $2, updated_at = now() where id = $1', [conn.id, v]);
      }
      if (b.use_for_new_events === true) {
        if (conn.status !== 'active') throw badRequest('connect this calendar again first');
        // two steps: the one-per-user index is checked row by row
        await pool.query('update auth.calendar_connections set use_for_new_events = false, updated_at = now() where user_id = $1 and use_for_new_events', [userId]);
        await pool.query('update auth.calendar_connections set use_for_new_events = true, updated_at = now() where id = $1', [conn.id]);
      }
      return { ok: true };
    }
  );

  app.delete<{ Params: { id: string } }>('/v1/calendar/connections/:id', async (req, reply) => {
    const userId = signedInUser(req.principal);
    requireScope(req.principal!, 'write');
    const conn = await connectionOf(userId, req.params.id);
    if (conn.via_service) throw badRequest('this calendar was connected by your organization; an admin can turn that off in Settings > Meetings');
    await revoke(conn);
    forgetAccessToken(conn.id);
    await pool.query('delete from auth.calendar_connections where id = $1', [conn.id]);
    await ensureWriter(userId);
    await logEvent(req, 'calendar.disconnected', { userId, target: { type: 'calendar_connection', id: conn.id }, details: { provider: conn.provider, email: conn.email } });
    return reply.code(204).send();
  });
}
