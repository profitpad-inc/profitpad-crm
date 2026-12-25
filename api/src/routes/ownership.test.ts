import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';
import { rotationRoutes } from '../rotations/routes.js';
import { territoryRoutes } from '../territories/routes.js';

test('REST assignment and routing check write scope before starting a transaction', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const connect = t.mock.method(pool, 'connect', () => { throw new Error('unexpected transaction'); });
  const key: Principal = {
    keyId: 1, name: 'test key', actor: 'api:test', userId: null, permissions: null, scopes: new Set(['read'])
  };
  const oauth: Principal = {
    ...key, keyId: null, userId: '0000000001', actor: 'user:0000000001',
    oauth: { clientId: 'c', clientName: 'app', grantId: 1, expiresAt: new Date() }
  };
  let principal: Principal;
  app.addHook('onRequest', async (req) => { req.principal = principal; });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ message: err.message });
    return reply.send(err);
  });
  await app.register(rotationRoutes);
  await app.register(territoryRoutes);

  for (const url of ['/v1/owner-rotations/1/assign', '/v1/territory-maps/1/route']) {
    for (const readOnly of [key, oauth]) {
      principal = readOnly;
      const res = await app.inject({ method: 'POST', url, payload: { record_id: '0000000001' } });
      assert.equal(res.statusCode, 403, res.body);
      assert.match(res.json().message, /needs the "write" scope/);
    }
    for (const authorized of [
      { ...oauth, scopes: new Set(['read', 'write'] as const) },
      { ...key, scopes: new Set(['admin'] as const) }
    ]) {
      principal = authorized;
      const res = await app.inject({ method: 'POST', url, payload: {} });
      assert.equal(res.statusCode, 400, res.body);
      assert.match(res.json().message, /record_id must be a record id/);
    }
  }
  assert.equal(connect.mock.callCount(), 0);
});
