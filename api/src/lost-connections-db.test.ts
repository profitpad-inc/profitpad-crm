import assert from 'node:assert/strict';
import { connect, createServer, type Socket } from 'node:net';
import { after, test } from 'node:test';
import pg from 'pg';

// Postgres ends connections while they are in use, as when it restarts.
// Needs PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh).
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.PGPOOL_MAX = '4';

const { calmLog, databaseLost, newClient, pool, withTx } = await import('./db.js');
const { fromPg } = await import('./errors.js');
after(() => pool.end());

const lines: string[] = [];
const log = calmLog({ error: (o: unknown, m: string) => { lines.push(`${m} ${(o as { err?: string }).err}`); } });

// ends every other connection of this login
async function endAll(): Promise<number> {
  const c = new pg.Client({ host: process.env.PGHOST ?? 'localhost', port: Number(process.env.PGPORT ?? 5432), user: process.env.PGUSER ?? 'pc_api_login', database: process.env.PGDATABASE ?? 'profitpad_crm_db' });
  await c.connect();
  try {
    return (await c.query('select pg_terminate_backend(pid) from pg_stat_activity where usename = session_user and pid <> pg_backend_pid() and datname = current_database()')).rowCount ?? 0;
  } finally {
    await c.end();
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lostError = (err: unknown) => {
  assert.ok(databaseLost(err), String(err));
  const e = fromPg(err);
  assert.equal(e?.status, 503);
  assert.equal(e?.code, 'database_unavailable');
  assert.ok(!/57P01|terminat|ECONN/.test(e!.message));
  return true;
};

test('idle connections that end are replaced, and the process goes on', { skip }, async () => {
  await Promise.all([1, 2, 3, 4].map(() => pool.query('select pg_sleep(0.05)')));
  assert.equal(await endAll(), 4);
  await sleep(100);
  assert.equal(pool.totalCount, 0);
  assert.equal((await pool.query('select 1 as one')).rows[0].one, 1);
});

test('a connection held without a query running', { skip }, async () => {
  const c = await pool.connect();
  await endAll();
  await sleep(100);
  await assert.rejects(c.query('select 1'), lostError);
  c.release();
  assert.equal(pool.totalCount, 0);
});

test('reads and saves in progress fail alone, leave nothing half done, and their connections are gone', { skip }, async () => {
  const name = `z-lost-${process.pid}-${Date.now()}`;
  const work = [
    pool.query('select pg_sleep(5)'),
    withTx({ actor: 'system:test' }, async (c) => {
      await c.query('insert into crm.pc_0010 (first_name) values ($1)', [name]);
      await c.query('select pg_sleep(5)');
    }),
    withTx({ actor: 'system:test' }, async (c) => {
      await c.query('insert into crm.pc_0010 (first_name) values ($1)', [name]);
      // on the side pool
      await pool.query('select pg_sleep(5)');
    })
  ].map((w) => assert.rejects(w as Promise<unknown>, lostError));
  await sleep(300);
  await endAll();
  await Promise.all(work);
  // at once: none of the ended ones may be handed out again
  const pids = await Promise.all(Array.from({ length: 12 }, () => pool.query('select pg_backend_pid() as pid')));
  assert.equal(pids.length, 12);
  assert.equal((await pool.query('select count(*)::int as n from crm.pc_0010 where first_name = $1', [name])).rows[0].n, 0);
});

test('released right after the goodbye, a connection is not given to the next request', { skip }, async () => {
  for (let i = 0; i < 10; i++) {
    // no other idle ones, which might not have heard yet that they ended too
    await endAll();
    await sleep(30);
    const c = await pool.connect();
    const failed = c.query('select pg_sleep(5)').catch((e) => { c.release(); return e; });
    const next = failed.then(() => pool.query('select 1 as one'));
    await sleep(30);
    await endAll();
    assert.ok(databaseLost(await failed));
    assert.equal((await next).rows[0].one, 1);
  }
});

test('a listener that loses its connection before anyone listens for errors', { skip }, async () => {
  const c = newClient();
  await c.connect();
  await endAll();
  await sleep(100);
  await assert.rejects(c.query('select 1'), databaseLost);
});

// A crash: no goodbye, only a reset. Through a proxy, whose sockets it can reset.
test('a connection that is reset counts as lost, the same reset from another server does not', { skip }, async () => {
  const open: Socket[] = [];
  const proxy = createServer((near) => {
    const far = connect(Number(process.env.PGPORT ?? 5432), process.env.PGHOST ?? 'localhost');
    near.pipe(far).pipe(near);
    for (const s of [near, far]) s.on('error', () => undefined);
    open.push(near, far);
  });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  const c = newClient();
  Object.assign(c, { port: (proxy.address() as { port: number }).port, host: '127.0.0.1' });
  await c.connect();
  const failed = c.query('select pg_sleep(5)').then(() => null, (e: Error & { code?: string }) => e);
  await sleep(100);
  open[0]!.resetAndDestroy();
  const err = await failed;
  assert.equal(err?.code, 'ECONNRESET');
  lostError(err);
  proxy.close();
  for (const s of open) s.destroy();
  assert.ok(!databaseLost(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -54, syscall: 'read' })));
});

test('one line for a burst, not one for each', { skip }, () => {
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /lost the connection to the database/);
  log.error(Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }), 'a worker failed');
  assert.equal(lines.length, 1);
  log.error(new Error('something else'), 'a worker failed');
  assert.equal(lines.length, 2);
});

test('only database connections count as lost', () => {
  const at = (o: object) => Object.assign(new Error('x'), o);
  const port = Number(process.env.PGPORT ?? 5432);
  assert.ok(databaseLost(at({ code: 'ECONNREFUSED', port })));
  assert.ok(databaseLost(Object.assign(new AggregateError([at({ code: 'ECONNREFUSED', port }), at({ code: 'ECONNREFUSED', port })]), { code: 'ECONNREFUSED' })));
  assert.ok(databaseLost(at({ code: 'EAI_AGAIN', hostname: process.env.PGHOST ?? 'localhost' })));
  assert.ok(databaseLost(new Error('Connection terminated unexpectedly')));
  // a mail server that refuses, a slow query, a rule
  assert.ok(!databaseLost(at({ code: 'ECONNREFUSED', port: 587 })));
  assert.ok(!databaseLost(at({ code: 'ENOTFOUND', hostname: 'smtp.example.com' })));
  for (const code of ['57014', '23505', '40P01', '55P03']) assert.ok(!databaseLost(at({ code })));
  assert.ok(!databaseLost(null) && !databaseLost('x') && !databaseLost(undefined));
});
