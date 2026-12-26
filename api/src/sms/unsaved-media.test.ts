import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';

// In Strict mode an incoming attachment that is not a CRM file yet follows the
// rule of PHI files. Needs PCRM_TEST_DB=1 and a throwaway migrated database
// (db/test-local.sh): it leaves rows behind. Twilio is never called.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.PCRM_STRICT_MODE = '1';

const { pool, withTx } = await import('../db.js');
const { ApiError } = await import('../errors.js');
const { smsRoutes } = await import('./routes.js');
const { mayOpenUnsaved } = await import('./phi.js');

const ALL = { read: true, create: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true };
const OWN = { ...ALL, readAll: false, editAll: false, deleteAll: false };
const person = (userId: string, contacts: typeof ALL | null = ALL): Principal => ({
  keyId: null, name: 'Someone', scopes: new Set(['read', 'write']), userId, actor: `user:${userId}`,
  permissions: {
    objects: new Map([['pc_0069', ALL], ...(contacts ? [['pc_0010', contacts] as const] : [])]), propertyAccess: new Map(),
    ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
  }
});
const ids = { any: '', contacts: '', none: '', contact: '', text: '', lone: '' };
let caller: Principal;
const app = Fastify();
app.addHook('onRequest', async (req) => { req.principal = caller; });
app.setErrorHandler((err, _req, reply) => reply.code(err instanceof ApiError ? err.status : 500).send({ message: (err as Error).message }));

before(async () => {
  if (skip) return;
  await app.register(smsRoutes);
  await withTx({ actor: 'system:test', source: 'sms' }, async (c) => {
    const one = async (sql: string, args: unknown[] = []) => String((await c.query(sql, args)).rows[0].id);
    for (const level of ['any', 'contacts', 'none'] as const) {
      ids[level] = await one("insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id", [`Unsaved ${level}`]);
      const role = await one("insert into auth.roles (name, is_admin, phi_files) values ($1, $2, $3) returning id", [`Unsaved ${level} ${ids[level]}`, level === 'any', level]);
      await c.query('insert into auth.role_assignments (role_id, user_id) values ($1, $2)', [role, ids[level]]);
    }
    ids.contact = await one("insert into crm.pc_0010 (first_name, owner) values ('Patient', $1) returning pc_0010_id as id", [[ids.any]]);
    const media = JSON.stringify([{ url: 'https://example.test/media', content_type: 'image/jpeg' }]);
    for (const k of ['text', 'lone'] as const) ids[k] = await one("insert into crm.pc_0069 (name, direction, status, media) values ('Picture', '{inbound}', '{received}', $1) returning pc_0069_id as id", [media]);
    await c.query("select meta.associate('pc_0069', $1, 'pc_0010', $2)", [ids.text, ids.contact]);
  });
});
after(async () => {
  await app.close();
  await pool.end();
});

test('an unsaved attachment opens for whoever may open the PHI file it becomes', { skip }, async () => {
  assert.equal(await mayOpenUnsaved(person(ids.any), ids.text, true), true);
  assert.equal(await mayOpenUnsaved(person(ids.contacts), ids.text, true), true);
  assert.equal(await mayOpenUnsaved(person(ids.contacts, OWN), ids.text, true), false, 'not their contact');
  assert.equal(await mayOpenUnsaved(person(ids.contacts, null), ids.text, true), false, 'cannot read contacts');
  assert.equal(await mayOpenUnsaved(person(ids.none), ids.text, true), false);
  assert.equal(await mayOpenUnsaved({ ...person(ids.any), userId: null, permissions: null }, ids.text, true), false, 'a key without a user');
  // on no contact: only a role that opens any PHI file
  assert.equal(await mayOpenUnsaved(person(ids.contacts), ids.lone, true), false);
  assert.equal(await mayOpenUnsaved(person(ids.any), ids.lone, true), true);
  // outside Strict mode it is an ordinary attachment
  assert.equal(await mayOpenUnsaved(person(ids.none), ids.text, false), true);
});

test('the download route checks it before anything is read from Twilio, and logs who opened it', { skip }, async () => {
  const opened = async (user: string) =>
    (await pool.query("select count(*)::int as n from auth.record_access_log where object_type_id = 'pc_0069' and record_id = $1 and user_id = $2", [ids.text, user])).rows[0].n;
  for (const [level, n] of [['none', 0], ['contacts', 1]] as const) {
    caller = person(ids[level]);
    // no Twilio account is set up here, so nothing comes back either way
    assert.equal((await app.inject({ method: 'GET', url: `/v1/sms/messages/${ids.text}/media/0` })).statusCode, 404);
    assert.equal(await opened(ids[level]), n);
  }
});
