import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pool } from './db.js';
import { hashKey, readCookie, readSessionToken, requireCrmOrigin, SESSION_COOKIE, SESSION_POLICY, sessionCookie, setCookie, USER_CAN_SIGN_IN } from './auth.js';
import { logEvent } from './audit.js';
import { DEVICE_DAYS, noteDevice } from './security-alerts.js';
import { syncAccountPhoto } from './user-photos.js';
import { keepSandboxAdmin, SANDBOX_MODE, sandboxConfig, signUpSandboxUser } from './sandbox-mode.js';

// Google & Microsoft sign-in: OpenID Connect authorization code flow with PKCE.
// The UI sends the browser to /v1/auth/{google|microsoft}/start, the provider
// sends it back to the callback, and the API sets an HttpOnly session cookie
// (auth.sessions) and redirects to the UI. There is no self sign-up: the
// verified email must belong to an active, not deactivated user record, and the
// link is remembered in auth.identities. Sandbox mode (sandbox-mode.ts) is the
// exception: a first sign-in makes the user, an admin.

const clientId = process.env.GOOGLE_CLIENT_ID ?? '';
const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? '';
// optional: only accept Google Workspace accounts from these domains
const allowedDomains = (process.env.GOOGLE_ALLOWED_DOMAINS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

const msClientId = process.env.MICROSOFT_CLIENT_ID ?? '';
const msClientSecret = process.env.MICROSOFT_CLIENT_SECRET ?? '';
const msTenant = process.env.MICROSOFT_TENANT ?? 'common';
const msAllowedDomains = (process.env.MICROSOFT_ALLOWED_DOMAINS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const msAuthUrl = `https://login.microsoftonline.com/${msTenant}/oauth2/v2.0/authorize`;
const msTokenUrl = process.env.MICROSOFT_TOKEN_URL ?? `https://login.microsoftonline.com/${msTenant}/oauth2/v2.0/token`;

// which sign-in buttons to show (the login page, and oauth.ts's sign-in page)
export const signInProviders = {
  google: Boolean(clientId && clientSecret),
  microsoft: Boolean(msClientId && msClientSecret)
};

// The API as the browser reaches it (providers redirect back here) and the UI.
// Both default to the request's own origin, which fits dev behind the Vite proxy.
const publicApiUrl = (process.env.PUBLIC_API_URL ?? '').replace(/\/$/, '');
const uiUrl = (process.env.UI_URL ?? '').replace(/\/$/, '');
const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenUrl = process.env.GOOGLE_TOKEN_URL ?? 'https://oauth2.googleapis.com/token';

// the longest a session can last; admins get less (SESSION_POLICY in auth.ts)
const SESSION_MAX_HOURS = SESSION_POLICY.user.maxHours;
const FLOW_COOKIE = 'pcrm_google';
const CALLBACK_PATH = '/v1/auth/google/callback';

const MS_FLOW_COOKIE = 'pcrm_ms';
const MS_CALLBACK_PATH = '/v1/auth/microsoft/callback';

// Like the session cookie, the flow cookie carries the __Host- prefix over
// https, so a sibling *.profitpad.com site cannot plant its own sign-in here.
// The prefix needs Path=/. Plain http (local dev) cannot use it.
const flowName = (req: FastifyRequest, name: string) => (req.protocol === 'https' ? `__Host-${name}` : name);
const flowCookie = (req: FastifyRequest, name: string, value: string, maxAge: number) => setCookie(req, flowName(req, name), value, '/', maxAge);

// The account this browser last signed in with, so that after a session times
// out the login page can go straight back to it (start?resume=1) instead of
// asking which account. Kept when a session times out, removed by Sign out.
// Strict mode has it too (the user's choice). Not in sandbox mode, where
// signing in makes a public account.
const LAST_ACCOUNT_COOKIE = 'pcrm_last_account';
const LAST_ACCOUNT_SECONDS = 90 * 24 * 3600;
const CAN_RESUME = !SANDBOX_MODE;
type Provider = 'google' | 'microsoft';

function rememberAccount(req: FastifyRequest, provider: Provider, login: string): string[] {
  if (!CAN_RESUME) return [];
  return [flowCookie(req, LAST_ACCOUNT_COOKIE, Buffer.from(JSON.stringify({ provider, login })).toString('base64url'), LAST_ACCOUNT_SECONDS)];
}

function lastAccount(req: FastifyRequest): { provider: Provider; login: string } | null {
  if (!CAN_RESUME) return null;
  try {
    const a = JSON.parse(Buffer.from(readCookie(req, flowName(req, LAST_ACCOUNT_COOKIE)) ?? '', 'base64url').toString('utf8'));
    const known = (a?.provider === 'google' || a?.provider === 'microsoft') && typeof a.login === 'string' && a.login;
    return known && signInProviders[a.provider as Provider] ? { provider: a.provider, login: a.login } : null;
  } catch {
    return null;
  }
}

// Which account the provider should use: the remembered one, without asking
// (it still asks for a password when that account is signed out there), or
// the one the person picks.
function accountParams(req: FastifyRequest, provider: Provider, resume: unknown): Record<string, string> {
  const last = resume === '1' ? lastAccount(req) : null;
  return last?.provider === provider ? { login_hint: last.login } : { prompt: 'select_account' };
}

// Tells this browser from others the user signs in from (security-alerts.ts).
// It opens nothing by itself, and stays when they sign out.
const DEVICE_COOKIE = 'pcrm_device';
async function rememberDevice(req: FastifyRequest, userId: string): Promise<string[]> {
  const token = await noteDevice(userId, readCookie(req, flowName(req, DEVICE_COOKIE)), { ip: req.ip, userAgent: req.headers['user-agent'] });
  return token ? [flowCookie(req, DEVICE_COOKIE, token, DEVICE_DAYS * 24 * 3600)] : [];
}

interface Flow {
  state: string;
  verifier: string;
  nonce: string;
  returnTo: string;
}

const origin = (req: FastifyRequest) => `${req.protocol}://${req.headers.host}`;
const random = () => randomBytes(32).toString('base64url');

// only same-site paths, never "//host" or a full URL
function safeReturnTo(value: unknown): string {
  return typeof value === 'string' && value.length <= 3000 && /^\/(?![/\\])/.test(value) ? value : '/';
}

// Paths under /oauth/ (the consent page, oauth.ts) live on the API, all
// others in the UI.
function toUi(req: FastifyRequest, reply: FastifyReply, path: string, error?: string, errorDetail?: string) {
  const base = path.startsWith('/oauth/') ? publicApiUrl || origin(req) : uiUrl || origin(req);
  const url = new URL(base + path);
  if (error) url.searchParams.set('auth_error', error);
  if (errorDetail) url.searchParams.set('auth_detail', errorDetail.slice(0, 300));
  return reply.redirect(url.toString(), 302);
}

// The ID token comes straight from Google's token endpoint over TLS, so its
// claims are checked but its signature need not be (OpenID Connect Core 3.1.3.7).
function idTokenClaims(idToken: string): Record<string, unknown> {
  const payload = idToken.split('.')[1];
  if (!payload) throw new Error('malformed id_token');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

// The user id, or the auth_error code to show
// linkEmail: the address a first sign-in may be matched on (null: only an
// account linked before can sign in)
// claims: the ID token's, for the names of a user made in sandbox mode
async function findUser(provider: 'google' | 'microsoft', sub: string, linkEmail: string | null, claims: Record<string, unknown> = {}): Promise<{ userId: string } | { error: string }> {
  const found = await matchUser(provider, sub, linkEmail, claims);
  if ('userId' in found) await keepSandboxAdmin(found.userId);
  return found;
}

async function matchUser(provider: 'google' | 'microsoft', sub: string, linkEmail: string | null, claims: Record<string, unknown>): Promise<{ userId: string } | { error: string }> {
  const { rows: linked } = await pool.query(
    `select i.user_id, ${USER_CAN_SIGN_IN('u')} as ok from auth.identities i join crm.pc_0000 u on u.pc_0000_id = i.user_id
     where i.provider = $1 and i.provider_subject = $2`,
    [provider, sub]
  );
  if (linked.length) return linked[0].ok ? { userId: linked[0].user_id } : { error: 'user_deactivated' };
  if (!linkEmail) return { error: 'no_verified_email' };
  const email = linkEmail;
  const { rows: users } = await pool.query(
    `select pc_0000_id as id, ${USER_CAN_SIGN_IN('u')} as ok from crm.pc_0000 u
     where u.email @> jsonb_build_array(jsonb_build_object('value', lower(btrim($1::text)))) and record_status = 'active'`,
    [email]
  );
  if (users.length === 0) {
    const str = (k: string) => (typeof claims[k] === 'string' ? (claims[k] as string) : null);
    const made = await signUpSandboxUser({ email, firstName: str('given_name'), lastName: str('family_name'), name: str('name') });
    if (made) users.push({ id: made, ok: true });
  }
  if (users.length !== 1) return { error: 'no_user' };
  if (!users[0].ok) return { error: 'user_deactivated' };
  await pool.query(
    `insert into auth.identities (user_id, provider, provider_subject, email) values ($1, $2, $3, $4)
     on conflict (provider, provider_subject) do nothing`,
    [users[0].id, provider, sub, email]
  );
  return { userId: users[0].id };
}

// A refused sign-in, logged with the email the provider vouched for (if any)
async function refused(req: FastifyRequest, provider: 'google' | 'microsoft', reason: string, email?: string | null) {
  await logEvent(req, 'sign_in.failed', { actor: 'public', details: { provider, reason, ...(email ? { email } : {}) } });
}

// Starts a session for a signed-in user and returns its cookie. Signing in
// again from the same browser (to confirm an admin change) replaces the old
// session instead of leaving it behind.
async function startSession(req: FastifyRequest, provider: 'google' | 'microsoft', userId: string, sub: string, email: string): Promise<string> {
  const previous = readSessionToken(req);
  if (previous) {
    await pool.query(
      'update auth.sessions set revoked_at = now() where token_hash = $1 and user_id = $2 and revoked_at is null',
      [hashKey(previous), userId]
    );
  }
  const token = random();
  await pool.query(
    `insert into auth.sessions (user_id, token_hash, expires_at, ip, user_agent, last_seen_at)
     values ($1, $2, now() + make_interval(hours => $3), $4, $5, now())`,
    [userId, hashKey(token), SESSION_MAX_HOURS, req.ip, req.headers['user-agent'] ?? null]
  );
  await pool.query(
    `update auth.identities set last_login_at = now(), email = $4 where provider = $1 and provider_subject = $2 and user_id = $3`,
    [provider, sub, userId, email]
  );
  await logEvent(req, 'sign_in', { actor: `user:${userId}`, userId, details: { provider, email } });
  return sessionCookie(req, token, SESSION_MAX_HOURS * 3600);
}

export async function ssoRoutes(app: FastifyInstance) {
  // public: which sign-in buttons the UI shows
  // public: the login page also shows the workspace's logo (Settings > Branding)
  // resume: the provider of the account this browser signed in with last
  app.get('/v1/auth/config', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { rows } = await pool.query("select value->>'image' as image from ui.settings where key = 'logo'");
    return {
      ...signInProviders,
      logo: rows[0]?.image ?? null,
      resume: lastAccount(req)?.provider ?? null,
      ...sandboxConfig()
    };
  });

  app.get<{ Querystring: { return_to?: string; resume?: string } }>('/v1/auth/google/start', async (req, reply) => {
    if (!clientId || !clientSecret) return toUi(req, reply, '/', 'google_not_configured');
    const flow: Flow = { state: random(), verifier: random(), nonce: random(), returnTo: safeReturnTo(req.query.return_to) };
    const url = new URL(authUrl);
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: (publicApiUrl || origin(req)) + CALLBACK_PATH,
      response_type: 'code',
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...accountParams(req, 'google', req.query.resume),
      ...(allowedDomains.length === 1 ? { hd: allowedDomains[0] } : {})
    }).toString();
    reply.header('set-cookie', flowCookie(req, FLOW_COOKIE, Buffer.from(JSON.stringify(flow)).toString('base64url'), 600));
    return reply.redirect(url.toString(), 302);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(CALLBACK_PATH, async (req, reply) => {
    const clearFlow = flowCookie(req, FLOW_COOKIE, '', 0);
    let flow: Flow | null = null;
    try {
      flow = JSON.parse(Buffer.from(readCookie(req, flowName(req, FLOW_COOKIE)) ?? '', 'base64url').toString('utf8'));
    } catch {
      flow = null;
    }
    reply.header('set-cookie', clearFlow);
    if (req.query.error) return toUi(req, reply, flow?.returnTo ?? '/', 'google_cancelled');
    // the state must match the cookie set in this browser (login CSRF)
    if (!flow || !req.query.code || req.query.state !== flow.state) return toUi(req, reply, '/', 'google_failed');

    let claims: Record<string, unknown>;
    try {
      const res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: req.query.code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: (publicApiUrl || origin(req)) + CALLBACK_PATH,
          grant_type: 'authorization_code',
          code_verifier: flow.verifier
        })
      });
      const body = (await res.json()) as { id_token?: string; error?: string };
      if (!res.ok || !body.id_token) throw new Error(`token exchange failed: ${res.status} ${body.error ?? ''}`);
      claims = idTokenClaims(body.id_token);
    } catch (err) {
      req.log.warn({ err }, 'google sign-in failed');
      return toUi(req, reply, '/', 'google_failed');
    }

    const valid =
      (claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com') &&
      claims.aud === clientId &&
      typeof claims.exp === 'number' && claims.exp * 1000 > Date.now() &&
      claims.nonce === flow.nonce &&
      typeof claims.sub === 'string' &&
      typeof claims.email === 'string';
    if (!valid) {
      req.log.warn({ iss: claims.iss, aud: claims.aud }, 'google id_token rejected');
      await refused(req, 'google', 'id_token_invalid');
      return toUi(req, reply, '/', 'google_failed');
    }
    if (claims.email_verified !== true) {
      await refused(req, 'google', 'email_not_verified', claims.email as string);
      return toUi(req, reply, '/', 'email_not_verified');
    }
    if (allowedDomains.length && !allowedDomains.includes(String(claims.hd ?? '').toLowerCase())) {
      await refused(req, 'google', 'domain_not_allowed', claims.email as string);
      return toUi(req, reply, '/', 'domain_not_allowed');
    }

    const email = (claims.email as string).toLowerCase().trim();
    const found = await findUser('google', claims.sub as string, email, claims);
    if ('error' in found) {
      req.log.info({ email, reason: found.error }, 'google sign-in refused');
      await refused(req, 'google', found.error, email);
      return toUi(req, reply, '/', found.error);
    }
    await syncAccountPhoto(req.log, found.userId, 'google', { picture: claims.picture });
    reply.header('set-cookie', [clearFlow, await startSession(req, 'google', found.userId, claims.sub as string, email), ...rememberAccount(req, 'google', email), ...(await rememberDevice(req, found.userId))]);
    return toUi(req, reply, flow.returnTo);
  });

  app.get<{ Querystring: { return_to?: string; resume?: string } }>('/v1/auth/microsoft/start', async (req, reply) => {
    if (!msClientId || !msClientSecret) return toUi(req, reply, '/', 'microsoft_not_configured');
    const flow: Flow = { state: random(), verifier: random(), nonce: random(), returnTo: safeReturnTo(req.query.return_to) };
    const url = new URL(msAuthUrl);
    url.search = new URLSearchParams({
      client_id: msClientId,
      redirect_uri: (publicApiUrl || origin(req)) + MS_CALLBACK_PATH,
      response_type: 'code',
      response_mode: 'query',
      // User.Read: the access token reads the account photo from Graph
      scope: 'openid email profile User.Read',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...accountParams(req, 'microsoft', req.query.resume)
    }).toString();
    reply.header('set-cookie', flowCookie(req, MS_FLOW_COOKIE, Buffer.from(JSON.stringify(flow)).toString('base64url'), 600));
    return reply.redirect(url.toString(), 302);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string; error_description?: string } }>(MS_CALLBACK_PATH, async (req, reply) => {
    const clearFlow = flowCookie(req, MS_FLOW_COOKIE, '', 0);
    let flow: Flow | null = null;
    try {
      flow = JSON.parse(Buffer.from(readCookie(req, flowName(req, MS_FLOW_COOKIE)) ?? '', 'base64url').toString('utf8'));
    } catch {
      flow = null;
    }
    reply.header('set-cookie', clearFlow);
    if (req.query.error) {
      req.log.warn({ error: req.query.error, description: req.query.error_description }, 'microsoft auth callback returned error');
      const code = req.query.error === 'access_denied' ? 'microsoft_cancelled' : 'microsoft_failed';
      return toUi(req, reply, flow?.returnTo ?? '/', code, req.query.error_description ?? req.query.error);
    }
    if (!flow) {
      req.log.warn('microsoft callback missing flow cookie');
      return toUi(req, reply, '/', 'microsoft_failed', 'Missing flow cookie (session expired or cookie blocked)');
    }
    if (!req.query.code) {
      req.log.warn('microsoft callback missing authorization code');
      return toUi(req, reply, '/', 'microsoft_failed', 'Missing authorization code');
    }
    if (req.query.state !== flow.state) {
      req.log.warn({ queryState: req.query.state, flowState: flow.state }, 'microsoft state mismatch');
      return toUi(req, reply, '/', 'microsoft_failed', 'State mismatch (CSRF check failed)');
    }

    let claims: Record<string, unknown>;
    let msAccessToken: string | null = null;
    try {
      const res = await fetch(msTokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: req.query.code,
          client_id: msClientId,
          client_secret: msClientSecret,
          redirect_uri: (publicApiUrl || origin(req)) + MS_CALLBACK_PATH,
          grant_type: 'authorization_code',
          code_verifier: flow.verifier
        })
      });
      const body = (await res.json()) as { id_token?: string; access_token?: string; error?: string; error_description?: string };
      if (!res.ok || !body.id_token) {
        req.log.warn({ status: res.status, error: body.error, description: body.error_description }, 'microsoft token exchange failed');
        return toUi(req, reply, '/', 'microsoft_failed', body.error_description || body.error || `HTTP ${res.status}`);
      }
      claims = idTokenClaims(body.id_token);
      msAccessToken = body.access_token ?? null;
    } catch (err) {
      req.log.warn({ err }, 'microsoft sign-in failed');
      return toUi(req, reply, '/', 'microsoft_failed', (err as Error).message);
    }

    const issValid = typeof claims.iss === 'string' && (
      (claims.iss.startsWith('https://login.microsoftonline.com/') && claims.iss.endsWith('/v2.0')) ||
      claims.iss.startsWith('https://sts.windows.net/')
    );
    const sub = typeof claims.sub === 'string' ? claims.sub : typeof claims.oid === 'string' ? claims.oid : null;
    const claim = (name: string) => (typeof claims[name] === 'string' ? (claims[name] as string).toLowerCase().trim() : '') || null;
    // A first sign-in is matched to a user by an address Microsoft vouches
    // for: the UPN (its domain must be verified in the user's tenant, or be
    // the tenant's .onmicrosoft.com) or the email claim (left out for
    // unverified addresses on app registrations made after June 2023).
    // preferred_username can be changed, so it is never used to link an
    // account (nOAuth); it only names accounts that are already linked.
    const linkEmail = claim('upn') ?? claim('email');
    const email = linkEmail ?? claim('preferred_username');

    const valid =
      issValid &&
      claims.aud === msClientId &&
      typeof claims.exp === 'number' && claims.exp * 1000 > Date.now() &&
      claims.nonce === flow.nonce &&
      Boolean(sub) &&
      Boolean(email);

    if (!valid || !sub || !email) {
      req.log.warn({ iss: claims.iss, aud: claims.aud, sub, email }, 'microsoft id_token rejected');
      await refused(req, 'microsoft', 'id_token_invalid', email);
      return toUi(req, reply, '/', 'microsoft_failed', `id_token invalid (iss=${claims.iss}, aud=${claims.aud}, email=${email})`);
    }

    if (msAllowedDomains.length) {
      const domain = email.split('@')[1] ?? '';
      if (!msAllowedDomains.includes(domain)) {
        await refused(req, 'microsoft', 'domain_not_allowed', email);
        return toUi(req, reply, '/', 'domain_not_allowed');
      }
    }

    const found = await findUser('microsoft', sub, linkEmail, claims);
    if ('error' in found) {
      req.log.info({ email, reason: found.error }, 'microsoft sign-in refused');
      await refused(req, 'microsoft', found.error, email);
      return toUi(req, reply, '/', found.error);
    }
    await syncAccountPhoto(req.log, found.userId, 'microsoft', { accessToken: msAccessToken });
    reply.header('set-cookie', [clearFlow, await startSession(req, 'microsoft', found.userId, sub, email), ...rememberAccount(req, 'microsoft', claim('preferred_username') ?? email), ...(await rememberDevice(req, found.userId))]);
    return toUi(req, reply, flow.returnTo);
  });

  // Checked before anything else: the reply clears the cookie, so without it
  // any website could sign people out. An expired session still signs out.
  // idle=1: signed out by the idle timer, so the account stays remembered.
  app.post<{ Querystring: { idle?: string } }>('/v1/auth/logout', async (req, reply) => {
    requireCrmOrigin(req);
    const token = readSessionToken(req);
    if (token) {
      const { rows } = await pool.query(
        'update auth.sessions set revoked_at = now() where token_hash = $1 and revoked_at is null returning user_id',
        [hashKey(token)]
      );
      if (rows.length) await logEvent(req, 'sign_out', { actor: `user:${rows[0].user_id}`, userId: rows[0].user_id });
    }
    // also clear a cookie from before the __Host- prefix
    const clear = [sessionCookie(req, '', 0)];
    if (readCookie(req, SESSION_COOKIE)) clear.push(setCookie(req, SESSION_COOKIE, '', '/', 0));
    if (req.query.idle !== '1') clear.push(flowCookie(req, LAST_ACCOUNT_COOKIE, '', 0));
    reply.header('set-cookie', clear);
    return reply.code(204).send();
  });
}
