import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { FULL_OBJECT_ACCESS, type Principal } from './auth.js';
import { bulkJobRoutes } from './bulk-jobs.js';
import { pool } from './db.js';
import { ApiError } from './errors.js';
import { recordRoutes } from './routes/records.js';

function editor(managesUsers = false): Principal {
  return {
    keyId: null, name: 'session', actor: 'user:editor', userId: 'editor', scopes: new Set(['write']),
    session: { id: '1', signedInAt: new Date() },
    permissions: {
      objects: new Map([['pc_0000', FULL_OBJECT_ACCESS]]), propertyAccess: new Map(),
      granted: new Set(managesUsers ? ['users', 'import'] : ['import']), ownScope: 'own', teamUserIds: [],
      sharingRules: [], knowledgeAccess: 'none'
    }
  };
}

test('archiving, restoring and merging users, and taking people out of teams, are account changes', async (t) => {
  const adminTeam = '00000000b1';
  const team = '00000000b2';
  const admin = '00000000c1';
  const user = '00000000c2';
  const writes: string[] = [];
  const answer = (sql: string, params: unknown[] = []) => {
    if (sql.includes('meta.schema_changes')) return { rows: [{ v: 'user-access-test' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [['pc_0000', 'users'], ['pc_0006', 'teams']].map(([object_type_id, api_name]) => ({
      object_type_id, api_name, label_singular: api_name, label_plural: api_name, kind: 'native', record_status: 'active',
      associates_with: [], system_associations: [], activity_types: [], search_properties: []
    })) };
    if (sql.includes('from meta.pc_0002')) return { rows: ['status', 'position'].map((api_name) => ({
      pc_0002_id: api_name, object_type_id: 'pc_0000', api_name, label: api_name, type: 'text', record_status: 'active', options: {}
    })) };
    if (sql.includes('count(*)')) return { rows: [{ n: new Set(params[0] as string[]).size }] };
    if (sql.includes('a.team_id = any ($1) and r.is_admin')) return { rows: (params[0] as string[]).includes(adminTeam) ? [{}] : [] };
    if (sql.includes('from auth.roles r')) return { rows: [params[0] === admin ? { roles: [{ id: 1, is_admin: true }], rest: null } : { roles: [], rest: { objects: [], defaults: [], properties: [], team_users: null, rules: [] } }] };
    if (sql.includes('meta.process_saved_calcs')) return { rows: [{ done: 0, waiting: 0 }] };
    if (/^select meta\.(set_record_status|merge_records|dissociate)/.test(sql)) { writes.push(sql); return { rows: [{ n: 1 }] }; }
    if (sql.startsWith('select t.')) return { rows: [{ pc_0000_id: user, pc_0006_id: team, record_status: 'active' }] };
    return { rows: [] };
  };
  t.mock.method(pool, 'query', async (sql: string, params?: unknown[]) => answer(sql, params));
  t.mock.method(pool, 'connect', async () => ({ query: async (sql: string, params?: unknown[]) => answer(sql, params), release() {} }));
  const app = Fastify();
  t.after(() => app.close());
  let p: Principal;
  app.addHook('onRequest', async (req) => { req.principal = p; });
  app.setErrorHandler((err, _req, reply) => reply.code(err instanceof ApiError ? err.status : 500).send({ message: (err as Error).message, error: (err as ApiError).code }));
  await app.register(recordRoutes);
  await app.register(bulkJobRoutes);
  const as = (managesUsers: boolean): Principal => {
    const q = editor(managesUsers);
    q.scopes = new Set(['read', 'write']);
    q.permissions!.objects.set('pc_0006', FULL_OBJECT_ACCESS);
    return q;
  };
  const superAdmin: Principal = { ...as(false), permissions: null, scopes: new Set(['admin']) };
  const calls = (u: string, tm: string) => [
    ['DELETE', `/v1/objects/users/${u}`], ['POST', `/v1/objects/users/${u}/restore`],
    ['POST', '/v1/objects/users/bulk/archive', { ids: [u] }], ['POST', '/v1/objects/users/bulk/restore', { ids: [u] }],
    ['POST', '/v1/objects/users/merge', { winner_id: '00000000c3', loser_id: u }],
    ['DELETE', `/v1/objects/users/${u}/associations/teams/${tm}`], ['DELETE', `/v1/objects/teams/${tm}/associations/users/${u}`],
    ['POST', '/v1/objects/teams/merge', { winner_id: '00000000b3', loser_id: tm }]
  ] as const;
  const run = async (list: ReturnType<typeof calls>, allowed: boolean, message?: RegExp) => {
    for (const [method, url, payload] of list) {
      writes.length = 0;
      const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      assert.equal(res.statusCode < 300, allowed, `${method} ${url}: ${res.statusCode} ${res.body}`);
      assert.equal(writes.length, allowed ? 1 : 0, `${method} ${url}`);
      if (message) assert.match(res.body, message, `${method} ${url}`);
    }
  };
  p = as(false);
  await run(calls(user, team), false, /Users permission/);
  p = as(true);
  await run(calls(user, team), true);
  await run(calls(admin, adminTeam), false, /only Super Admins/);
  p.session!.signedInAt = new Date(0);
  await run(calls(user, team), false, /reauth_required/);
  p = superAdmin;
  await run(calls(admin, adminTeam), true);
  // a background job has no session to check, whoever starts it
  for (const payload of [{ action: 'archive', ids: [user] }, { action: 'restore', ids: [user] }, { action: 'update', ids: [user], properties: { Status: 'deactivated' } }]) {
    const res = await app.inject({ method: 'POST', url: '/v1/objects/users/bulk-jobs', payload });
    assert.equal(res.statusCode, 400, res.body);
    assert.match(res.body, /at most 500 users/);
  }
});
