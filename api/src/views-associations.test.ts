import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type pg from 'pg';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { readsAssociations, runQuery } from './views.js';

// The last test needs a throwaway database (db/test-local.sh) and a login that
// may become pc_api: PCRM_TEST_DB=1 PGPORT=<port> PGUSER=pc_api_login npx tsx --test src/views-associations.test.ts
const skip = process.env.PCRM_TEST_DB ? false : 'set PCRM_TEST_DB=1 and PG* for a throwaway database';
after(() => pool.end());

const OBJECTS = ['pc_0010', 'pc_0011'];
const viewer = (readAll: boolean): Principal => ({
  keyId: null, name: 'Viewer', scopes: new Set(['read']), userId: '00000000aa', actor: 'user:00000000aa',
  permissions: {
    objects: new Map(OBJECTS.map((o) => [o, { read: true, create: false, edit: false, delete: false, readAll, editAll: false, deleteAll: false }])),
    propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
  }
});
const admin: Principal = { keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: null, actor: 'test', permissions: null };

test('a query that reads associations is recognized', () => {
  for (const sql of ['select 1 from associations a', 'select 1 from view_data.Associations', 'select 1 from "associations"']) assert.ok(readsAssociations(sql), sql);
  for (const sql of ['select 1 from contacts', 'select 1 from association_labels']) assert.ok(!readsAssociations(sql), sql);
});

// Runs a query with the connection's statements noted, and the plan's cost set.
async function statements(t: import('node:test').TestContext, p: Principal, sql: string, cost: number): Promise<string[]> {
  const sent: string[] = [];
  t.mock.method(pool, 'query', async (q: string) => {
    if (q.includes('meta.schema_changes')) return { rows: [{ v: 'views-associations-test' }] };
    if (q.includes('meta.analyze_view_query')) return { rows: [{ info: { objects: [], columns: [], output: [] } }] };
    return { rows: [] };
  });
  t.mock.method(pool, 'connect', async () => ({
    query: async (q: string | { text: string }) => {
      const text = typeof q === 'string' ? q : q.text;
      sent.push(text);
      return { rows: text.startsWith('explain') ? [{ 'QUERY PLAN': [{ Plan: { 'Total Cost': cost } }] }] : [], fields: [] };
    },
    release: () => undefined
  }) as unknown as pg.PoolClient);
  await runQuery(p, 'q', { sql, params: {} });
  t.mock.restoreAll();
  return sent;
}

test('view_own is only for viewers with some records, over many associations', async (t) => {
  const sql = 'select count(*) as n from associations';
  const own = (sent: string[]) => sent.some((s) => s.includes('view_own'));
  assert.ok(own(await statements(t, viewer(false), sql, 50_000)));
  assert.ok(!own(await statements(t, viewer(false), sql, 50)), 'a small lookup');
  const shared = viewer(false);
  shared.permissions!.sharingRules = [{ id: 7 }] as NonNullable<Principal['permissions']>['sharingRules'];
  const noParallel = (sent: string[]) => sent.some((s) => s.includes("set_config('max_parallel_workers_per_gather', '0', true)"));
  const sharedSent = await statements(t, shared, sql, 50);
  assert.ok(own(sharedSent), 'a small lookup with sharing rules');
  assert.ok(noParallel(sharedSent), 'sharing rules cannot be worked out in a parallel worker');
  assert.ok(!noParallel(await statements(t, viewer(false), sql, 50_000)), 'the others keep parallel work');
  assert.ok(!own(await statements(t, admin, sql, 50_000)), 'an admin');
  const plain = await statements(t, viewer(false), 'select 1 as n', 50_000);
  assert.ok(!plain.some((s) => s.startsWith('explain')), 'no associations: no extra question to the database');
  assert.ok(plain.some((s) => s.includes("set_config('jit', 'off', true)") && s.includes("set_config('enable_mergejoin', 'off', true)") && s.includes("set_config('join_collapse_limit', '20', true)")));
});

test('both views run in the database for a viewer with some records', { skip }, async (t) => {
  const sent: string[] = [];
  const connect = pool.connect.bind(pool);
  // pool.query connects too, with a callback: those pass through
  t.mock.method(pool, 'connect', async (done?: Parameters<typeof connect>[0]) => {
    if (done) return connect(done);
    const client = await connect();
    return {
      query: (q: string | { text: string }, values?: unknown[]) => {
        sent.push(typeof q === 'string' ? q : q.text);
        return client.query(q as string, values);
      },
      release: () => client.release()
    } as unknown as pg.PoolClient;
  });
  const lookup = "select other_record_id from associations where object = 'contacts' and other_object = 'companies' and record_id = '00000000ff'";
  assert.deepEqual((await runQuery(viewer(false), 'q', { sql: lookup, params: {} })).rows, []);
  assert.ok(sent.some((s) => s.startsWith('explain')) && !sent.some((s) => s.includes('view_own')), 'a small lookup stays in view_data');
  // many rows by Postgres' estimate, whatever the tables hold
  const many = 'select count(a.other_record_id) as n from generate_series(1, 1000) g cross join generate_series(1, 1000) h left join associations a on a.record_id = g::text';
  assert.equal((await runQuery(viewer(false), 'q', { sql: many, params: {} })).rows[0].n, 0);
  assert.ok(sent.some((s) => s.includes('view_own')), 'a large one goes to view_own');
});
