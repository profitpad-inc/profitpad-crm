import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';

// Needs PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh).
const skip = process.env.PCRM_TEST_DB !== '1';
const { pool, withTx } = await import('../db.js');
const { ApiError } = await import('../errors.js');
const { getObject } = await import('../registry.js');
const { paymentRoutes } = await import('../routes/payments.js');

let who: Principal;
const app = Fastify();
app.addHook('onRequest', async (req) => { req.principal = who; });
app.setErrorHandler((err, _req, reply) => {
  if (err instanceof ApiError) return reply.code(err.status).send({ message: err.message });
  return reply.code(500).send({ message: (err as Error).message });
});
before(async () => { if (!skip) await app.register(paymentRoutes); });
after(async () => {
  await app.close();
  await pool.end();
});

test('confirm and reject say nothing about payments the caller cannot edit', { skip }, async () => {
  const payments = await getObject('payments');
  const admin: Principal = { keyId: null, name: 'test', userId: null, actor: 'system:test', scopes: new Set(['admin'] as const), permissions: null };
  const card = await withTx({ principal: admin }, async (c) => (await c.query(
    "insert into crm.pc_0024 (name, method, status) values ('Card payment', '{card}', '{succeeded}') returning pc_0024_id as id")).rows[0].id as string);
  const role = (edit: boolean): Principal => ({
    ...admin, actor: 'user:0000000001', userId: '0000000001', scopes: new Set(['write'] as const),
    permissions: {
      objects: new Map([[payments.object_type_id, { read: true, create: false, edit, delete: false, readAll: false, editAll: false, deleteAll: false }]]),
      propertyAccess: new Map(), ownScope: 'own', granted: new Set(), teamUserIds: [], sharingRules: [], knowledgeAccess: 'none'
    }
  });
  const ask = async (id: string, action: string) => {
    const r = await app.inject({ method: 'POST', url: `/v1/objects/payments/${id}/${action}` });
    return [r.statusCode, r.json().message];
  };
  for (const action of ['confirm', 'reject']) {
    for (const edit of [false, true]) {
      who = role(edit);
      const [there, missing] = [await ask(card, action), await ask('ffffffffff', action)];
      assert.deepEqual(there, missing);
      assert.equal(there[0], edit ? 404 : 403);
    }
    who = admin;
    assert.equal((await ask(card, action))[0], 409);
  }
});
