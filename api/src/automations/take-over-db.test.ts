import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// Runs an API process left behind when it stopped are taken up by the next one
// at once, but never those of a process that is still there. Needs
// PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh).
const skip = process.env.PCRM_TEST_DB !== '1';
const { newClient, pool, withTx } = await import('../db.js');
const { claim, enqueueRun, takeOver } = await import('./engine.js');
const { stopSandboxes } = await import('./sandbox.js');
after(async () => {
  stopSandboxes();
  await pool.end();
});

test('runs left by a process that stopped', { skip }, async () => {
  const [other, me] = [newClient(), newClient()];
  await Promise.all([other.connect(), me.connect()]);
  try {
    await pool.query(`update auth.automation_runs set status = 'canceled' where status = 'running'`);
    const id = await withTx({ actor: 'system:test' }, async (c) => {
      const key = `left-${process.pid}-${Date.now()}`;
      const config = '{"scopes":["contacts:read"],"triggers":[]}';
      const { rows } = await c.query(`insert into crm.pc_0065 (name, key, status, state, config, published_at) values ($1, $1, '{published}', '{on}', $2, now()) returning pc_0065_id as id`, [key, config]);
      await c.query(`insert into ui.automation_versions (automation_id, kind, source, queries, config) values ($1, 'published', 'x', '{}', $2)`, [rows[0].id, config]);
      return rows[0].id as string;
    });
    const add = async (minutesLeft: number, attempt = 0) => {
      const run = await enqueueRun({ automationId: id, trigger: 'record', actsAs: 'automation', input: null });
      await pool.query(`update auth.automation_runs set status = 'running', attempt = $3, locked_until = now() + make_interval(secs => $2) where id = $1`, [run, minutesLeft * 60, attempt]);
      return run;
    };
    // leases are 20 minutes; this process started 60 seconds ago
    const left = await add(15);
    const thirdTime = await add(15, 3);
    const mine = await add(19.5);
    const now = async (run: unknown) => (await pool.query('select status, attempt from auth.automation_runs where id = $1', [run])).rows[0];

    await other.query("select pg_advisory_lock_shared(hashtext('automation-api'))");
    await me.query("select pg_advisory_lock_shared(hashtext('automation-api'))");
    assert.equal(await takeOver(me, 60), false);
    assert.deepEqual(await now(left), { status: 'running', attempt: 0 });

    await other.end();
    for (let i = 0; i < 50 && !(await takeOver(me, 60)); i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(await now(left), { status: 'queued', attempt: 1 });
    assert.equal((await now(thirdTime)).status, 'failed');
    assert.deepEqual(await now(mine), { status: 'running', attempt: 0 });
    // it still says that it is there itself
    const { rows } = await pool.query("select count(*)::int as n from pg_locks where locktype = 'advisory' and mode = 'ShareLock' and objid = (hashtext('automation-api')::bigint & 4294967295)::oid");
    assert.equal(rows[0].n, 1);
    await pool.query(`update auth.automation_runs set status = 'canceled' where automation_id = $1`, [id]);
  } finally {
    await Promise.all([me.end(), other.end().catch(() => undefined)]);
  }
});

test('a claim whose answer is lost: the runs are given back by the next one', { skip }, async () => {
  await pool.query(`update auth.automation_runs set status = 'canceled' where status in ('queued', 'waiting', 'running')`);
  const id = await withTx({ actor: 'system:test' }, async (c) => {
    const key = `unsure-${process.pid}-${Date.now()}`;
    const config = '{"scopes":["contacts:read"],"triggers":[]}';
    const { rows } = await c.query(`insert into crm.pc_0065 (name, key, status, state, config, published_at) values ($1, $1, '{published}', '{on}', $2, now()) returning pc_0065_id as id`, [key, config]);
    await c.query(`insert into ui.automation_versions (automation_id, kind, source, queries, config) values ($1, 'published', 'x', '{}', $2)`, [rows[0].id, config]);
    return rows[0].id as string;
  });
  await pool.query('update auth.automation_settings set enabled = true');
  const run = await enqueueRun({ automationId: id, trigger: 'record', actsAs: 'automation', input: null });
  const status = async () => (await pool.query('select status, attempt from auth.automation_runs where id = $1', [run])).rows[0];
  // the claim is saved, then the connection goes: the query after it fails
  const real = pool.query;
  let claimed = false;
  pool.query = (async (...args: unknown[]) => {
    const text = args[0] as string;
    if (claimed || (typeof text === 'string' && /from auth\.automation_runs r?\s*where (r\.)?id = \$1/.test(text))) {
      claimed = true;
      throw new Error('Connection terminated unexpectedly');
    }
    return (real as (...a: unknown[]) => unknown).apply(pool, args);
  }) as typeof pool.query;
  try {
    await assert.rejects(claim(5), /Connection terminated/);
  } finally {
    pool.query = real;
  }
  assert.ok(claimed);
  assert.deepEqual(await status(), { status: 'running', attempt: 0 });
  assert.deepEqual((await claim(5)).map((r) => String(r.id)), [String(run)]);
  await pool.query(`update auth.automation_runs set status = 'canceled' where id = $1`, [run]);
});
