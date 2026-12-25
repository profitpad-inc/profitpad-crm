import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';
import { strictModeRoutes } from './security.js';

test('security writes require admin scope and preserve the OAuth and sign-in checks', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const query = t.mock.method(pool, 'query', () => { throw new Error('unexpected database query'); });
  const adminKey: Principal = {
    keyId: 1, name: 'test key', userId: 'u1', actor: 'user:u1', scopes: new Set(['admin']), permissions: null
  };
  const session = { ...adminKey, keyId: null, name: 'session' };
  const cases: { principal: Principal; status: number; message: RegExp }[] = [
    { principal: { ...adminKey, scopes: new Set(['read']) }, status: 403, message: /needs the "admin" scope/ },
    { principal: { ...session, scopes: new Set(['read', 'write']), oauth: { clientId: 'c', clientName: 'app', grantId: 1, expiresAt: new Date() } }, status: 403, message: /only Super Admins/ },
    { principal: { ...session, session: { id: 's', signedInAt: new Date(0) } }, status: 403, message: /sign in again/ },
    { principal: { ...session, session: { id: 's', signedInAt: new Date() } }, status: 400, message: /nothing to change/ },
    { principal: adminKey, status: 400, message: /nothing to change/ }
  ];

  let principal: Principal;
  app.addHook('onRequest', async (req) => { req.principal = principal; });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ message: err.message });
    return reply.send(err);
  });
  await app.register(strictModeRoutes);

  for (const entry of cases) {
    principal = entry.principal;
    const res = await app.inject({ method: 'PUT', url: '/v1/security/settings', payload: {} });
    assert.equal(res.statusCode, entry.status, res.body);
    assert.match(res.json().message, entry.message);
  }
  assert.equal(query.mock.callCount(), 0);
});
