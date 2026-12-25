import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';
import { uiRoutes } from './ui.js';

test('changing the default menu requires both admin access and schema authority', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const query = t.mock.method(pool, 'query', async (sql: string) => {
    assert.match(sql, /update ui\.nav_menus[\s\S]+where scope = 'default'/);
    return { rows: [{ bottom_items: [{ type: 'menu' }], more_hidden: [], landing: { type: 'home' } }] };
  });

  const adminKey: Principal = {
    keyId: 1, name: 'test key', userId: 'u1', actor: 'user:u1', scopes: new Set(['admin']), permissions: null
  };
  const oauth: Principal = {
    ...adminKey, keyId: null, name: 'test app', scopes: new Set(['read']),
    oauth: { clientId: 'app', clientName: 'test app', grantId: 1, expiresAt: new Date() }
  };
  const cases: { name: string; principal: Principal; status: number }[] = [
    { name: 'read-only admin key', principal: { ...adminKey, scopes: new Set(['read']) }, status: 403 },
    { name: 'read-only admin OAuth token', principal: oauth, status: 403 },
    { name: 'admin OAuth token with record write access', principal: { ...oauth, scopes: new Set(['read', 'write']) }, status: 403 },
    {
      name: 'non-admin key with schema scope',
      principal: {
        ...adminKey, scopes: new Set(['read', 'schema']),
        permissions: {
          objects: new Map(), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [],
          granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
        }
      },
      status: 403
    },
    { name: 'admin key', principal: adminKey, status: 200 },
    {
      name: 'admin session',
      principal: { ...adminKey, keyId: null, name: 'session', session: { id: 's', signedInAt: new Date() } },
      status: 200
    },
    { name: 'admin OAuth token with schema scope', principal: { ...oauth, scopes: new Set(['read', 'schema']) }, status: 200 }
  ];

  let principal: Principal;
  app.addHook('onRequest', async (req) => { req.principal = principal; });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ message: err.message });
    return reply.send(err);
  });
  await app.register(uiRoutes);

  for (const entry of cases) {
    principal = entry.principal;
    query.mock.resetCalls();
    const items = [{ type: 'home' }];
    const response = await app.inject({ method: 'PUT', url: '/v1/ui/nav/default', payload: { items } });
    assert.equal(response.statusCode, entry.status, `${entry.name}: ${response.body}`);
    assert.equal(query.mock.callCount(), entry.status === 200 ? 1 : 0, entry.name);
    if (entry.status === 200) assert.deepEqual(response.json().items, items, entry.name);
  }
});

test('workspace settings writes require both credential scope and role permission', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const query = t.mock.method(pool, 'query', async (_sql: string, _params: unknown[]) => ({ rows: [] }));
  const admin: Principal = {
    keyId: null, name: 'session', scopes: new Set(['admin']), userId: 'u1',
    actor: 'user:u1', permissions: null, session: { id: 's1', signedInAt: new Date() }
  };
  const oauth: Principal = {
    ...admin, name: 'oauth:test', session: undefined, scopes: new Set(['read']),
    oauth: { clientId: 'test', clientName: 'test', grantId: 1, expiresAt: new Date() }
  };
  let principal = oauth;
  app.addHook('onRequest', async (req) => { req.principal = principal; });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ message: err.message });
    return reply.send(err);
  });
  await app.register(uiRoutes);

  const put = (key: string, payload: object) => app.inject({ method: 'PUT', url: `/v1/ui/settings/${key}`, payload });
  for (const key of ['theme', 'theme_dark', 'dropdown_colors', 'logo', 'forms', 'tracking', 'sms_consent']) {
    const res = await put(key, {});
    assert.equal(res.statusCode, 403, `${key}: ${res.body}`);
  }
  // record write access is not enough for the look of the CRM, as in the MCP
  principal = { ...oauth, scopes: new Set(['read', 'write']) };
  assert.match((await put('theme', {})).json().message, /needs the "schema" scope/);
  const schemaOAuth: Principal = { ...oauth, scopes: new Set(['read', 'schema']) };
  principal = {
    keyId: 1, name: 'test key', scopes: new Set(['schema']), userId: null, actor: 'api:test', permissions: null
  };
  const denied = await put('theme', {});
  assert.equal(denied.statusCode, 403, denied.body);
  assert.match(denied.json().message, /only admins/);
  assert.equal(query.mock.callCount(), 0);

  const theme = { primary: '#1a2b3c' };
  for (const allowed of [admin, schemaOAuth]) {
    principal = allowed;
    const res = await put('theme', theme);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), theme);
  }
  const writes = query.mock.calls.filter(({ arguments: [sql] }) => sql.includes('insert into ui.settings'));
  assert.equal(writes.length, 2);
  for (const { arguments: [, params] } of writes) assert.deepEqual(params, ['theme', JSON.stringify(theme), admin.actor]);
});

test('read-only credentials of a Super Admin change no menu, menu group or saved view', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  t.mock.method(pool, 'query', async (sql: string) => { assert.fail(`unexpected query: ${sql}`); });
  t.mock.method(pool, 'connect', async () => { assert.fail('unexpected transaction'); });
  let scopes: Principal['scopes'] = new Set(['read']);
  app.addHook('onRequest', async (req) => {
    req.principal = { keyId: 1, name: 'test key', userId: 'u1', actor: 'user:u1', scopes, permissions: null };
  });
  app.setErrorHandler((err, _req, reply) => reply.code(err instanceof ApiError ? err.status : 500).send({ message: (err as Error).message }));
  await app.register(uiRoutes);
  const shared = [
    ['PUT', '/v1/ui/nav/access'], ['PUT', '/v1/ui/nav/default'], ['PUT', '/v1/ui/nav/users/0000000001'], ['DELETE', '/v1/ui/nav/users/0000000001'],
    ['POST', '/v1/ui/nav/groups'], ['PATCH', '/v1/ui/nav/groups/1'], ['DELETE', '/v1/ui/nav/groups/1'],
    ['PUT', '/v1/ui/nav/groups/1/members'], ['PUT', '/v1/ui/nav/groups/1/menu']
  ] as const;
  const own = [
    ['PUT', '/v1/ui/nav/me'], ['DELETE', '/v1/ui/nav/me'], ['POST', '/v1/ui/views'], ['PATCH', '/v1/ui/views/1'], ['DELETE', '/v1/ui/views/1']
  ] as const;
  const refused = async (list: readonly (readonly [string, string])[], scope: string) => {
    for (const [method, url] of list) {
      const res = await app.inject({ method: method as 'PUT', url, ...(method === 'DELETE' ? {} : { payload: {} }) });
      assert.equal(res.statusCode, 403, `${method} ${url}: ${res.body}`);
      assert.match(res.json().message, new RegExp(`needs the "${scope}" scope`), `${method} ${url}`);
    }
  };
  await refused(shared, 'schema');
  await refused(own, 'write');
  scopes = new Set(['read', 'write']);
  await refused(shared, 'schema');
});
