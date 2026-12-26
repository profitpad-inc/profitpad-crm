import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { Permissions, Principal, RolePermission, Scope } from '../auth.js';
import { pool } from '../db.js';
import { ApiError, fromPg } from '../errors.js';
import { getObject, getProperty } from '../registry.js';
import { adminRoutes } from './admin.js';
import { userRoutes } from './users.js';

const FULL = { read: true, create: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true };
const perms = (over: Partial<Permissions> = {}): Permissions => ({
  objects: new Map(), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'read', ...over
});
const key = (userId: string, scopes: Scope[], permissions: Permissions | null = perms()): Principal =>
  ({ keyId: 1, name: 'test key', userId, actor: `user:${userId}`, scopes: new Set(scopes), permissions });

async function build() {
  const app = Fastify();
  const as: { p: Principal } = { p: key('0000000001', []) };
  app.addHook('onRequest', async (req) => { req.principal = as.p; });
  app.setErrorHandler((err, _req, reply) => {
    const e = err instanceof ApiError ? err : fromPg(err);
    return e ? reply.code(e.status).send({ message: e.message }) : reply.send(err);
  });
  await app.register(userRoutes);
  await app.register(adminRoutes);
  return { app, as };
}

test('a key needs the read scope to see its own user\'s sign-ins, and write to end them', async (t) => {
  const { app, as } = await build();
  t.after(() => app.close());
  const query = t.mock.method(pool, 'query', async () => { throw new Error('unexpected query'); });
  const me = '0000000001';
  as.p = key(me, ['read']);
  for (const req of [
    { method: 'DELETE', url: `/v1/users/${me}/sessions/1` },
    { method: 'POST', url: `/v1/users/${me}/sessions/revoke`, payload: {} }
  ] as const) {
    const res = await app.inject(req);
    assert.equal(res.statusCode, 403, res.body);
    assert.match(res.json().message, /needs the "write" scope/);
  }
  as.p = key(me, ['write']);
  const res = await app.inject(`/v1/users/${me}/sign-ins`);
  assert.equal(res.statusCode, 403, res.body);
  assert.match(res.json().message, /needs the "read" scope/);
  assert.equal(query.mock.callCount(), 0);
});

test('against the database', { skip: process.env.PCRM_TEST_DB !== '1' }, async (t) => {
  const { app, as } = await build();
  t.after(async () => { await app.close(); await pool.end(); });
  const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];
  const user = async (name: string) => (await one('insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id', [name])).id as string;
  const admin = await user('Users test admin');
  const plain = await user('Users test plain');
  const me = await user('Users test operator');
  const adminRole = (await one('select id::text as id from auth.roles where is_admin limit 1')).id;
  const role = (await one("insert into auth.roles (name) values ('Users test role') returning id::text as id")).id;
  const assign = async (r: string, u: string) => (await one('insert into auth.role_assignments (role_id, user_id) values ($1, $2) returning id::text as id', [r, u])).id as string;
  await assign(adminRole, admin);
  const onAdmin = await assign(role, admin);
  const onPlain = await assign(role, plain);
  const operator = (granted: RolePermission[], over: Partial<Permissions> = {}, scopes: Scope[] = ['read', 'write']) =>
    key(me, scopes, perms({ granted: new Set(granted), ...over }));
  const superAdmin = key(admin, ['admin'], null);

  await t.test('a person signed in still ends their own sessions', async () => {
    await pool.query("insert into auth.sessions (user_id, token_hash, expires_at) values ($1, sha256('users-access-test'), now() + interval '1 hour')", [me]);
    as.p = { ...operator([]), keyId: null, session: { id: '0', signedInAt: new Date(0) } };
    const res = await app.inject({ method: 'POST', url: `/v1/users/${me}/sessions/revoke`, payload: {} });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().revoked, 1);
  });

  await t.test('only a Super Admin takes a role from a Super Admin', async () => {
    const drop = (id: string) => app.inject({ method: 'DELETE', url: `/v1/roles/${role}/assignments/${id}` });
    const left = async (id: string) => (await pool.query('select 1 from auth.role_assignments where id = $1', [id])).rows.length;
    as.p = operator(['roles']);
    const refused = await drop(onAdmin);
    assert.equal(refused.statusCode, 403, refused.body);
    assert.equal(await left(onAdmin), 1);
    assert.equal((await drop(onPlain)).statusCode, 204);
    assert.equal(await left(onPlain), 0);
    as.p = superAdmin;
    assert.equal((await drop(onAdmin)).statusCode, 204);
    assert.equal(await left(onAdmin), 0);
  });

  await t.test('imports add choices only where the caller may', async () => {
    await pool.query(`select meta.create_property('contacts', 'users_test_pick', 'Users test pick', 'dropdown', '{"single_value": true, "allow_user_add": true}')`);
    await pool.query(`select meta.create_property('contacts', 'users_test_fixed', 'Users test fixed', 'dropdown', '{"single_value": true}')`);
    const obj = await getObject('contacts');
    const pick = getProperty(obj, 'users_test_pick')!;
    const run = async (p: Principal, name: string, api_value: string) => {
      as.p = p;
      const res = await app.inject({ method: 'POST', url: '/v1/objects/contacts/imports', payload: { format: 'json', data: [{ last_name: 'Import' }], new_options: { [name]: [{ api_value, label: api_value }] } } });
      const added = getProperty(await getObject('contacts'), name)!.dropdown_options.some((o) => o.api_value === api_value);
      return { status: res.statusCode, added, body: res.body };
    };
    const objects = new Map([[obj.object_type_id, FULL]]);
    for (const access of ['read_only', 'hidden'] as const) {
      const r = await run(operator(['import'], { objects, propertyAccess: new Map([[pick.pc_0002_id, access]]) }), 'users_test_pick', `no_${access}`);
      assert.deepEqual([r.status, r.added], [400, false], r.body);
      if (access === 'hidden') assert.doesNotMatch(r.body, /Users test pick/);
    }
    const ok = await run(operator(['import'], { objects }), 'users_test_pick', 'yes');
    assert.deepEqual([ok.status, ok.added], [201, true], ok.body);
    const fixed = await run(operator(['import'], { objects }), 'users_test_fixed', 'no');
    assert.deepEqual([fixed.status, fixed.added], [400, false], fixed.body);
    const manager = await run(operator(['import', 'properties'], { objects }), 'users_test_fixed', 'manager');
    assert.deepEqual([manager.status, manager.added], [201, true], manager.body);
    const writeOnlyAdmin = await run(key(admin, ['read', 'write'], null), 'users_test_fixed', 'no_schema');
    assert.deepEqual([writeOnlyAdmin.status, writeOnlyAdmin.added], [400, false], writeOnlyAdmin.body);
    const full = await run(superAdmin, 'users_test_fixed', 'admin');
    assert.deepEqual([full.status, full.added], [201, true], full.body);
  });
});
