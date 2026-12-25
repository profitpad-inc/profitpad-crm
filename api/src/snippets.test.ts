import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { snippetRoutes } from './snippets.js';

test('snippet content and sharing require write scope even for a user with admin permissions', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const query = t.mock.method(pool, 'query', () => { throw new Error('unexpected database query'); });
  const principal: Principal = {
    keyId: 1, name: 'read-only key', userId: 'u1', actor: 'user:u1', scopes: new Set(['read']), permissions: null
  };
  app.addHook('onRequest', async (req) => { req.principal = principal; });
  await app.register(snippetRoutes);

  for (const request of [
    { method: 'POST', url: '/v1/snippets', payload: { shortcut: 'test', name: 'Test', body: 'Example' } },
    { method: 'PATCH', url: '/v1/snippets/1', payload: { body: 'Updated' } },
    { method: 'PATCH', url: '/v1/snippets/1', payload: { shared: false } },
    { method: 'DELETE', url: '/v1/snippets/1' }
  ] as const) {
    const res = await app.inject(request);
    assert.equal(res.statusCode, 403, res.body);
    assert.match(res.json().message, /needs the "write" scope/);
  }
  assert.equal(query.mock.callCount(), 0);
});
