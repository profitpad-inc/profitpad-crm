import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';

process.env.GOOGLE_CLIENT_ID = 'test-google';
process.env.GOOGLE_CLIENT_SECRET = 'test';
process.env.MICROSOFT_CLIENT_ID = 'test-microsoft';
process.env.MICROSOFT_CLIENT_SECRET = 'test';
process.env.CORS_ORIGINS = 'https://crm.example.com';
process.env.PUBLIC_API_URL = 'https://crm.example.com';
const { pool } = await import('./db.js');
const { ApiError } = await import('./errors.js');
const { ssoRoutes } = await import('./sso.js');

async function build() {
  const app = Fastify({ trustProxy: true });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ message: err.message });
    return reply.send(err);
  });
  await app.register(ssoRoutes);
  return app;
}
const https = { host: 'crm.example.com', 'x-forwarded-proto': 'https' };
const setCookies = (v: string | string[] | undefined) => ([] as string[]).concat(v ?? []);

for (const [provider, name] of [['google', 'pcrm_google'], ['microsoft', 'pcrm_ms']] as const) {
  test(`${provider}: only the host's own flow cookie counts over https`, async (t) => {
    const app = await build();
    t.after(() => app.close());
    const exchange = t.mock.method(globalThis, 'fetch', async () => new Response('{"error":"invalid_grant"}', { status: 400 }));

    const start = await app.inject({ url: `/v1/auth/${provider}/start`, headers: https });
    const cookie = setCookies(start.headers['set-cookie'])[0];
    assert.match(cookie, new RegExp(`^__Host-${name}=[^;]+; Path=/; .*Secure$`));
    assert.doesNotMatch(cookie, /Domain/i);
    const value = cookie.split(';')[0].split('=')[1];
    const state = new URL(String(start.headers.location)).searchParams.get('state');
    const back = (cookieName: string) => app.inject({ url: `/v1/auth/${provider}/callback?code=x&state=${state}`, headers: { ...https, cookie: `${cookieName}=${value}` } });

    await back(name);
    assert.equal(exchange.mock.callCount(), 0, 'a cookie a sibling site could set is ignored');
    const ok = await back(`__Host-${name}`);
    assert.equal(exchange.mock.callCount(), 1);
    assert.match(setCookies(ok.headers['set-cookie'])[0], new RegExp(`^__Host-${name}=; Path=/; Max-Age=0; .*Secure$`));

    // local development over plain http
    const dev = await app.inject({ url: `/v1/auth/${provider}/start`, headers: { host: 'localhost:3000' } });
    assert.match(setCookies(dev.headers['set-cookie'])[0], new RegExp(`^${name}=`));
  });
}

for (const provider of ['google', 'microsoft'] as const) {
  test(`${provider}: signs in again with the remembered account only when asked to`, async (t) => {
    const app = await build();
    t.after(() => app.close());
    t.mock.method(pool, 'query', async () => ({ rows: [] }));
    const other = provider === 'google' ? 'microsoft' : 'google';
    const remembered = (p: string) => `__Host-pcrm_last_account=${Buffer.from(JSON.stringify({ provider: p, login: 'ana@example.com' })).toString('base64url')}`;
    const start = async (query: string, cookie?: string) => {
      const res = await app.inject({ url: `/v1/auth/${provider}/start${query}`, headers: { ...https, ...(cookie ? { cookie } : {}) } });
      const q = new URL(String(res.headers.location)).searchParams;
      return [q.get('login_hint'), q.get('prompt')];
    };
    assert.deepEqual(await start('?resume=1', remembered(provider)), ['ana@example.com', null]);
    const pick = [null, 'select_account'];
    assert.deepEqual(await start('', remembered(provider)), pick);
    assert.deepEqual(await start('?resume=1'), pick);
    assert.deepEqual(await start('?resume=1', remembered(other)), pick);
    assert.deepEqual(await start('?resume=1', '__Host-pcrm_last_account=junk'), pick);

    const config = async (cookie?: string) => (await app.inject({ url: '/v1/auth/config', headers: { ...https, ...(cookie ? { cookie } : {}) } })).json().resume;
    assert.equal(await config(remembered(provider)), provider);
    assert.equal(await config(), null);
  });
}

test('the idle sign-out keeps the remembered account, Sign out forgets it', async (t) => {
  const app = await build();
  t.after(() => app.close());
  t.mock.method(pool, 'query', async () => ({ rows: [] }));
  const forgets = async (url: string) => {
    const res = await app.inject({ method: 'POST', url, headers: { ...https, origin: 'https://crm.example.com' } });
    assert.equal(res.statusCode, 204);
    return setCookies(res.headers['set-cookie']).some((c) => c.startsWith('__Host-pcrm_last_account=; Path=/; Max-Age=0'));
  };
  assert.equal(await forgets('/v1/auth/logout'), true);
  assert.equal(await forgets('/v1/auth/logout?idle=1'), false);
});

test('sign out only from the CRM itself, even with an expired session', async (t) => {
  const app = await build();
  t.after(() => app.close());
  const query = t.mock.method(pool, 'query', async () => ({ rows: [] }));
  const out = (origin?: string) => app.inject({
    method: 'POST', url: '/v1/auth/logout', headers: { ...https, cookie: '__Host-pcrm_session=abc', ...(origin ? { origin } : {}) }
  });
  for (const origin of [undefined, 'null', 'https://other.example.com']) {
    const res = await out(origin);
    assert.equal(res.statusCode, 403);
    assert.equal(res.headers['set-cookie'], undefined);
  }
  assert.equal(query.mock.callCount(), 0);
  const res = await out('https://crm.example.com');
  assert.equal(res.statusCode, 204);
  assert.equal(query.mock.callCount(), 1);
  assert.match(setCookies(res.headers['set-cookie'])[0], /^__Host-pcrm_session=; Path=\/; Max-Age=0/);
});
