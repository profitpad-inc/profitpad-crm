import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { cappedSql, runQuery } from './views.js';

// Needs a throwaway database (db/test-local.sh) and a login that may become
// pc_api: PCRM_TEST_DB=1 PGPORT=<port> PGUSER=pc_api_login npx tsx --test src/views-result-size.test.ts
const skip = process.env.PCRM_TEST_DB ? false : 'set PCRM_TEST_DB=1 and PG* for a throwaway database';
after(() => pool.end());
const admin: Principal = { keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: null, actor: 'test', permissions: null };

test('a query result has a size cap', { skip }, async () => {
  const run = (sql: string, limit?: number) => runQuery(admin, 'q', { sql, params: {} }, {}, limit);
  const small = await run("select n, 'a' || n as name from generate_series(1, 7) n order by n desc", 5);
  assert.deepEqual(small.rows, [7, 6, 5, 4, 3].map((n) => ({ n, name: `a${n}` })));
  assert.equal(small.truncated, true);
  assert.deepEqual(small.columns.map((c) => c.name), ['n', 'name']);
  // one big value, many middling ones, and a column named like the row
  for (const sql of [
    "select repeat('x', 30000000) as big",
    "select repeat('x', 10000) as big from generate_series(1, 4000) n",
    "select 1 as pcrm_row, repeat('x', 30000000) as big"
  ]) await assert.rejects(run(sql), { status: 413, code: 'too_large' }, sql);
  assert.equal((await run("select repeat('x', 10000) as big from generate_series(1, 1000) n")).rows.length, 1000);
  assert.equal((await run('select 1 as a where false')).rows.length, 0);
  const { rows } = await pool.query(cappedSql("select 'abc' as t", 5, 100));
  assert.equal(rows[0].t, 'abc');
});
