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
