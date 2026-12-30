import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { ApiError } from './errors.js';
import { addRun, isSpeedNote, noteRun, opensAfter, queryAnswer, ranQueries, speedNotes, withSpeedAdvice, type RanQuery } from './view-speed.js';
import { reuseResult, tryQuery, type QueryResult } from './views.js';

after(() => pool.end());
const result = (ms: number, rows = 1): QueryResult => ({ columns: [{ name: 'n', type: 'number' }], rows: Array.from({ length: rows }, (_, n) => ({ n })), truncated: false, ms });

test('a query tool answers with the time first, and warns only when it is slow', () => {
  const fast = queryAnswer(result(120));
  assert.deepEqual(Object.keys(fast), ['ms', 'rows', 'truncated']);
  // no rows to name the columns: they are listed
  assert.deepEqual(Object.keys(queryAnswer(result(120, 0))), ['ms', 'columns', 'rows', 'truncated']);
  const slow = queryAnswer(result(3120, 80));
  assert.deepEqual(Object.keys(slow).slice(0, 2), ['ms', 'warning']);
  assert.match(slow.warning!, /^Slow: 3\.1 s.*Fast queries/);
  assert.equal(slow.rows.length, 10);
  assert.equal(queryAnswer(result(20, 80), '', 50).rows.length, 50);
  assert.equal(slow.row_count, 80);
  assert.equal(slow.truncated, true);
});

test('a slow query is told what in it takes long', () => {
  const sql = "select a.id, (array_agg(concat_ws('|', h.how, coalesce(h.what, '')) order by h.at desc))[1] as how from a join h on h.id = a.id group by 1 order by 1";
  assert.match(queryAnswer(result(2000), sql).warning!, /Likely cause here: An order by inside an aggregate.*max\(date\)/);
  assert.equal(queryAnswer(result(20), sql).warning, undefined);
  assert.match((withSpeedAdvice(new ApiError(504, 'late', 'timeout'), 'select count(*) over () from deals') as ApiError).message, /Likely cause here: count/);
  noteRun(sql, 2000);
  assert.match(speedNotes({ a: { sql, params: {} } })[0], /Likely cause here/);
  assert.match(queryAnswer(result(900), 'select id, row_number() over (order by at desc) as pos from m order by pos limit 100').warning!, /Likely cause here: row_number/);
  assert.doesNotMatch(queryAnswer(result(900), 'select id, row_number() over (partition by deal_id order by at desc) as rn from m').warning!, /Likely cause/);
  assert.match(queryAnswer(result(900), "select count(*) from calls where coalesce(status, 'completed') = 'completed'").warning!, /Likely cause here: A filter with coalesce/);
  assert.doesNotMatch(queryAnswer(result(900), "select coalesce(owner, 'none') as owner, count(*) from calls where (status is null or status = 'completed') group by 1").warning!, /Likely cause/);
  // an order by that is not inside the aggregate is fine
  assert.doesNotMatch(queryAnswer(result(2000), 'select owner, array_agg(id) as ids from deals group by owner order by owner').warning!, /Likely cause/);
});

test('a result given again says so, with the time of the run it came from', async () => {
  const run = async () => result(900);
  assert.equal((await reuseResult('speed', 5, run, 0)).from_cache, undefined);
  const again = queryAnswer(await reuseResult('speed', 5, run, 1000));
  assert.equal(again.ms, 900);
  assert.equal(again.warning, undefined);
  assert.match(again.from_cache!, /cache_minutes/);
});

test('a query that ran out of time comes with advice, other errors stay as they are', () => {
  const late = withSpeedAdvice(new ApiError(504, 'query "a" took longer than 10s', 'timeout', { query: 'a' })) as ApiError;
  assert.match(late.message, /longer than 10s\. .*Fast queries/);
  assert.deepEqual([late.status, late.code, late.details], [504, 'timeout', { query: 'a' }]);
  const other = new Error('x');
  assert.equal(withSpeedAdvice(other), other);
});

test('saving names the slow queries and the ones that never ran', () => {
  noteRun('select 1 as speed_a', 4000);
  noteRun('select 1 as speed_b', 30);
  noteRun('select 1 as speed_d', 800);
  const q = (sql: string) => ({ sql, params: {} });
  const notes = speedNotes({ a: q('select 1 as speed_a'), b: q('select 1 as speed_b'), c: q('select 1 as speed_c'), d: q('select 1 as speed_d') });
  assert.equal(notes.length, 2);
  assert.match(notes[0], /a \(4\.0 s\), d \(0\.8 s\)/);
  assert.match(notes[1], /they are: c\./);
  noteRun('select 1 as speed_a', 20); // made faster
  assert.deepEqual(speedNotes({ a: q('select 1 as speed_a') }), []);
});

test('render_view lists what the page ran, slowest first', () => {
  const list: RanQuery[] = [];
  addRun(list, 'rows', result(40, 3));
  addRun(list, 'totals', result(1500));
  addRun(list, 'rows', result(60, 5));
  const r = ranQueries(list);
  assert.deepEqual(r.queries, [{ query: 'totals', ms: 1500, rows: 1, runs: 1 }, { query: 'rows', ms: 60, rows: 5, runs: 2 }]);
  assert.match(r.slow_queries!, /^totals took 1\.5 s\./);
  assert.equal(ranQueries([]).slow_queries, undefined);
  const kept: RanQuery[] = [];
  addRun(kept, 'totals', { ...result(1500), from_cache: true });
  assert.equal(ranQueries(kept).slow_queries, undefined, 'a result given again is no news');
});

// Needs a throwaway database (db/test-local.sh): PCRM_TEST_DB=1 PGPORT=<port> PGUSER=pc_api_login npx tsx --test src/view-speed.test.ts
const skip = process.env.PCRM_TEST_DB ? false : 'set PCRM_TEST_DB=1 and PG* for a throwaway database';
test('trying a query times it, and counts for the saved one', { skip }, async () => {
  const admin: Principal = { keyId: null, name: 'Admin', scopes: new Set(['admin', 'schema']), userId: null, actor: 'test', permissions: null };
  const sql = 'select count(*) as n from generate_series(1, 3000000) g';
  assert.match(speedNotes({ a: { sql, params: {} } })[0], /Not run/);
  const r = await tryQuery(admin, { sql });
  assert.ok(r.ms! > 20, `${r.ms} ms`);
  assert.ok(!speedNotes({ a: { sql, params: {} } }).some((n) => n.startsWith('Not run')));
  assert.equal(queryAnswer(await tryQuery(admin, { sql: 'select g as n from generate_series(1, 60) g' })).row_count, 60, 'the page\'s row cap, not 50');
});

test('a page opens when the slowest query it waits for has answered', () => {
  const list: RanQuery[] = [];
  assert.equal(opensAfter(list), null);
  addRun(list, 'rows', result(90), true);
  addRun(list, 'total', result(900));
  assert.deepEqual(opensAfter(list), { ms: 90, query: 'rows' });
  addRun(list, 'chart', result(350), true);
  assert.match(opensAfter(list)!.advice!, /blank until "chart"/);
});

test('notes about speed are told from other warnings', () => {
  const sql = 'select 1 as isspeednote';
  const notes = speedNotes({ a: { sql, params: {} } });
  noteRun(sql, 3000);
  for (const note of [...notes, ...speedNotes({ a: { sql, params: {} } })]) assert.ok(isSpeedNote(note), note);
  assert.ok(!isSpeedNote('There is no icon "x"'));
});
