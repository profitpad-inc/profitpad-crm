import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseQueries, reuseResult, type QueryResult } from './views.js';

const result = (n: number, rows = 1): QueryResult => ({ columns: [{ name: 'n', type: 'number' }], rows: Array.from({ length: rows }, () => ({ n })), truncated: false });

test('a result is reused until its time is up, one run for everyone waiting', async () => {
  let runs = 0;
  const run = async () => result(++runs);
  const [a, b] = await Promise.all([reuseResult('k1', 5, run, 0), reuseResult('k1', 5, run, 0)]);
  assert.equal(runs, 1);
  a.rows[0].n = 99; // what one caller does to its rows stays with it
  assert.equal(b.rows[0].n, 1);
  assert.equal((await reuseResult('k1', 5, run, 299_999)).rows[0].n, 1);
  assert.equal((await reuseResult('k1', 5, run, 300_000)).rows[0].n, 2);
  assert.equal((await reuseResult('k2', 5, run, 300_000)).rows[0].n, 3);
});

test('errors and long results are not kept', async () => {
  await assert.rejects(reuseResult('bad', 5, async () => { throw new Error('timeout'); }, 0), /timeout/);
  assert.equal((await reuseResult('bad', 5, async () => result(1), 1)).rows[0].n, 1);
  let runs = 0;
  const long = async () => result(++runs, 201);
  await reuseResult('long', 5, long, 0);
  await reuseResult('long', 5, long, 1);
  assert.equal(runs, 2);
});

test('cache_minutes is a whole number from 1 to 60', () => {
  assert.equal(parseQueries({ q: { sql: 'select 1', cache_minutes: 5 } }).q.cache_minutes, 5);
  assert.ok(!('cache_minutes' in parseQueries({ q: 'select 1' }).q));
  for (const bad of [0, 61, 1.5, '5', null]) assert.throws(() => parseQueries({ q: { sql: 'select 1', cache_minutes: bad } }), /cache_minutes/);
});

test('Claude can set cache_minutes: the connector passes it on', async () => {
  const { queriesArg } = await import('./mcp.js');
  const q = { totals: { sql: 'select 1', params: {}, cache_minutes: 5 } };
  assert.deepEqual(parseQueries(queriesArg.parse(q)), q);
});
