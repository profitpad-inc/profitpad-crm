import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { ApiError } from './errors.js';
import { oauthRoutes } from './oauth.js';

test('disconnecting an OAuth connection requires scope as well as ownership', async (t) => {
  const owner = '0000000001';
  const key: Principal = {
    keyId: 1, name: 'API key', scopes: new Set(['read']), userId: owner, actor: `user:${owner}`,
    permissions: {
      objects: new Map(), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [],
      granted: new Set(), sharingRules: [], knowledgeAccess: 'read'
    }
  };
  let principal = key;
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from auth.oauth_grants')) return { rows: [{ user_id: owner }] };
    assert.match(sql, /^insert into auth\.security_events/);
    return { rows: [] };
  });
  const txQuery = t.mock.fn(async (sql: string) => ({ rows: [] }));
  const connect = t.mock.method(pool, 'connect', async () => ({ query: txQuery, release() {} }));
  const server = Fastify();
  t.after(() => server.close());
  server.addHook('onRequest', async (req) => { req.principal = principal; });
  server.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code, message: err.message });
    return reply.send(err);
  });
  await server.register(oauthRoutes);
  const disconnect = () => server.inject({ method: 'DELETE', url: '/v1/oauth/connections/1' });

  const readOnly = await disconnect();
  assert.equal(readOnly.statusCode, 403);
  assert.match(readOnly.json().message, /"write" scope/);
  assert.equal(connect.mock.callCount(), 0);

  principal = { ...key, scopes: new Set(['write']), userId: '0000000002' };
  assert.equal((await disconnect()).statusCode, 403);
  assert.equal(connect.mock.callCount(), 0);

  principal = { ...principal, keyId: null, scopes: new Set(['admin']), permissions: null,
    session: { id: '1', signedInAt: new Date(Date.now() - 5 * 60 * 60 * 1000) } };
  const staleAdmin = await disconnect();
  assert.equal(staleAdmin.statusCode, 403);
  assert.equal(staleAdmin.json().error, 'reauth_required');
  assert.equal(connect.mock.callCount(), 0);

  principal = { ...key, scopes: new Set(['write']) };
  assert.equal((await disconnect()).statusCode, 204);
  assert.ok(txQuery.mock.calls.some(({ arguments: [sql] }) => /^update auth\.oauth_grants\b/.test(sql)));
  assert.ok(txQuery.mock.calls.some(({ arguments: [sql] }) => /^update auth\.oauth_tokens\b/.test(sql)));
});
