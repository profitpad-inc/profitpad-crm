import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// Needs PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh).
const skip = process.env.PCRM_TEST_DB !== '1';
const { pool } = await import('./db.js');
const { LEFT_AFTER_MINUTES, sweepImports } = await import('./import-sweep.js');
const ids: string[] = [];
after(async () => {
  if (ids.length) await pool.query('delete from meta.import_jobs where id = any($1)', [ids]).catch(() => undefined);
  await pool.end();
});

test('an import that was cut off is shown as failed; one that may still be going, or has ended, stays as it is', { skip }, async () => {
  const add = async (status: string, minutes: number) => {
    const { rows } = await pool.query(
      `insert into meta.import_jobs (object_type_id, format, status, created_by, created_at) values ('pc_0010', 'csv', $1, 'system:test', now() - make_interval(mins => $2)) returning id`, [status, minutes]);
    ids.push(rows[0].id);
    return rows[0].id as string;
  };
  const cutOff = await add('running', LEFT_AFTER_MINUTES + 1);
  const going = await add('running', LEFT_AFTER_MINUTES - 5);
  const done = await add('completed', LEFT_AFTER_MINUTES + 500);
  await sweepImports();
  const now = async (id: string) => (await pool.query('select status, errors, finished_at from meta.import_jobs where id = $1', [id])).rows[0];
  const r = await now(cutOff);
  assert.equal(r.status, 'failed');
  assert.match(r.errors[0].error, /none of these rows were saved/);
  assert.ok(r.finished_at);
  assert.equal((await now(going)).status, 'running');
  assert.equal((await now(done)).status, 'completed');
});
