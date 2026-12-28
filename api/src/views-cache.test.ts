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
  assert.equal((await reuseResult('k2', 5, run, 300_000)).rows[0].n, 2);
});

test('a result whose time is up is given while one run replaces it, up to twice its age', async () => {
  let runs = 0;
  let finish!: () => void;
  const run = async () => {
    const n = ++runs;
    if (n === 2) await new Promise<void>((r) => { finish = r; });
    return result(n);
  };
  const at = async (now: number) => (await reuseResult('stale', 5, run, now)).rows[0].n;
  assert.equal(await at(0), 1);
  // time is up: everyone gets the old one at once, and one run starts
  assert.deepEqual(await Promise.all([at(300_000), at(300_000), at(310_000)]), [1, 1, 1]);
  assert.equal(runs, 2);
  finish();
  await new Promise(setImmediate);
  assert.equal(await at(310_001), 2);
  assert.equal(await at(599_999), 2, 'its time counts from when the new run started');
  assert.equal(runs, 2);
  // nobody asked for a long time: too old to give, so this one waits
  assert.equal(await at(5_000_000), 3);
  // the background run fails: the old one stays until it is too old, then the error shows
  const fail = async () => { runs++; throw new Error('timeout'); };
  assert.equal((await reuseResult('stale', 5, fail, 5_300_000)).rows[0].n, 3);
  await new Promise(setImmediate);
  assert.equal((await reuseResult('stale', 5, fail, 5_300_001)).rows[0].n, 3);
  assert.equal(runs, 5, 'tried again');
  await assert.rejects(reuseResult('stale', 5, fail, 5_600_000), /timeout/);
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
