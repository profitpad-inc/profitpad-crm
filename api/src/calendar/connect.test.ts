import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';

process.env.PCRM_SANDBOX_MODE = '0';
process.env.PCRM_STRICT_MODE = '0';
process.env.MASTER_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.GOOGLE_CLIENT_ID = 'test-client';
process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
process.env.GOOGLE_TOKEN_URL = 'https://provider.example/token';
process.env.CALENDAR_GOOGLE_DOMAINS = '';
process.env.UI_URL = 'https://crm.example';
process.env.PUBLIC_API_URL = 'https://crm.example';

const { calendarRoutes } = await import('./connect.js');
const { REQUIRED_SCOPES } = await import('./providers.js');
const { authenticate, hashKey } = await import('../auth.js');
const { pool } = await import('../db.js');
const { ApiError } = await import('../errors.js');

test('calendar connection requires the initiating write session and consumes the state once', async (t) => {
  const userId = 'aaaaaaaaaa';
  const targetId = 'bbbbbbbbbb';
  const now = new Date();
  const sessions = ['first', 'second'];
  const writes: unknown[][] = [];
  let admin = false;
  let targetActive = true;
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes('from auth.sessions s')) {
      const id = sessions.find((s) => hashKey(s).equals(params[0] as Buffer));
      return { rows: id ? [{ id, user_id: userId, created_at: now, last_seen_at: now, expires_at: new Date(+now + 3600_000) }] : [] };
    }
    if (sql.includes('from auth.oauth_tokens t')) {
      return { rows: [{ user_id: userId, scopes: ['read'], last_used_at: now, expires_at: new Date(+now + 3600_000) }] };
    }
    if (sql.includes('from auth.api_keys k')) return { rows: [{ id: 1, user_id: userId, scopes: ['read'] }] };
    if (sql.includes('from auth.roles r')) return { rows: [admin ? { roles: [{ is_admin: true }], rest: null } : { roles: [], rest: { objects: [], defaults: [], properties: [], team_users: null, rules: [] } }] };
    if (sql.includes('pc_0000_id as id')) return { rows: targetActive ? [{ id: targetId }] : [] };
    if (sql.includes('insert into auth.calendar_connections')) {
      writes.push(params);
      return { rows: [{ id: '1' }] };
    }
    return { rows: [] };
  };
  (pool as unknown as { query: typeof query }).query = query;

  const app = Fastify();
  t.after(() => app.close());
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/v1/calendar/google/callback')) req.principal = await authenticate(req);
  });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send(err.message);
    return reply.send(err);
  });
  await app.register(calendarRoutes);

  let nonce: string | null = null;
  const exchange = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'https://provider.example/token');
    const claims = Buffer.from(JSON.stringify({
      iss: 'https://accounts.google.com', aud: 'test-client', exp: Date.now() / 1000 + 60, nonce, sub: 'provider-user'
    })).toString('base64url');
    return Response.json({ id_token: `mock.${claims}.mock`, refresh_token: 'fixture', scope: REQUIRED_SCOPES.google.join(' ') });
  });
  const first = { cookie: 'pcrm_session=first' };
  const oauth = { authorization: `Bearer pcrm_at_${'a'.repeat(43)}` };
  const key = { authorization: `Bearer pcrm_12345678_${'b'.repeat(43)}` };
  const start = (headers: Record<string, string>, target = '') => app.inject({ url: '/v1/calendar/google/connect' + target, headers });
  const begin = async (target = '') => {
    const res = await start(first, target);
    assert.equal(res.statusCode, 302, res.body);
    const url = new URL(res.headers.location!);
    nonce = url.searchParams.get('nonce');
    const state = url.searchParams.get('state');
    assert.ok(state);
    return '/v1/calendar/google/callback?' + new URLSearchParams({ state, code: 'fixture' });
  };
  const finish = async (url: string, headers: Record<string, string>) => {
    const res = await app.inject({ url, headers });
    assert.equal(res.statusCode, 302, res.body);
    return new URL(res.headers.location!);
  };

  assert.equal((await start(oauth)).statusCode, 400);
  assert.equal((await start(key)).statusCode, 400);
  const callback = await begin();
  const rejected: Record<string, string>[] = [oauth, key, { cookie: 'pcrm_session=second' }, {}];
  for (const headers of rejected) {
    assert.ok((await finish(callback, headers)).searchParams.has('calendar_error'));
  }
  assert.equal(exchange.mock.callCount(), 0);
  const results = await Promise.all([finish(callback, first), finish(callback, first)]);
  assert.equal(results.filter((url) => url.searchParams.get('calendar') === 'connected').length, 1);
  assert.equal(exchange.mock.callCount(), 1);
  assert.deepEqual(writes.map((params) => params[0]), [userId]);

  admin = true;
  const demoted = await begin('?for=' + targetId);
  admin = false;
  assert.equal((await finish(demoted, first)).searchParams.get('calendar_error'), 'failed');
  admin = true;
  const deactivated = await begin('?for=' + targetId);
  targetActive = false;
  assert.equal((await finish(deactivated, first)).searchParams.get('calendar_error'), 'failed');
  assert.equal(exchange.mock.callCount(), 1);
  targetActive = true;
  assert.equal((await finish(await begin('?for=' + targetId), first)).pathname, '/settings/users');
  assert.deepEqual(writes.map((params) => params[0]), [userId, targetId]);
});
