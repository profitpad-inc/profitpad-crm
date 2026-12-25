import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';
import { uiRoutes } from './ui.js';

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
  for (const key of ['theme', 'forms', 'tracking', 'sms_consent']) {
    const res = await put(key, {});
    assert.equal(res.statusCode, 403, `${key}: ${res.body}`);
    assert.match(res.json().message, /needs the "write" scope/);
  }
  const writableOAuth: Principal = { ...oauth, scopes: new Set(['read', 'write']) };
  principal = {
    keyId: 1, name: 'test key', scopes: new Set(['write']), userId: null, actor: 'api:test', permissions: null
  };
  const denied = await put('theme', {});
  assert.equal(denied.statusCode, 403, denied.body);
  assert.match(denied.json().message, /only admins/);
  assert.equal(query.mock.callCount(), 0);

  const theme = { primary: '#1a2b3c' };
  for (const allowed of [admin, writableOAuth]) {
    principal = allowed;
    const res = await put('theme', theme);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), theme);
  }
  const writes = query.mock.calls.filter(({ arguments: [sql] }) => sql.includes('insert into ui.settings'));
  assert.equal(writes.length, 2);
  for (const { arguments: [, params] } of writes) assert.deepEqual(params, ['theme', JSON.stringify(theme), admin.actor]);
});
