import assert from 'node:assert/strict';
import { after, test, type TestContext } from 'node:test';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { createQueue, QueueTimeout } from './view-queue.js';
import { runQuery, viewQueryLimit } from './views.js';

after(() => pool.end());

// A run that ends when told to, with the order they started in.
function runs() {
  const started: string[] = [];
  const end = new Map<string, (v?: unknown) => void>();
  const run = (id: string) => () => new Promise<unknown>((r) => { started.push(id); end.set(id, (v) => r(v ?? id)); });
  return { started, run, end: async (id: string, v?: unknown) => { end.get(id)!(v); await new Promise(setImmediate); } };
}
const tick = () => new Promise(setImmediate);

test('only so many run at once, and one person with many does not hold up another', async () => {
  const q = createQueue(2);
  const r = runs();
  const all = ['a1', 'a2', 'a3', 'a4', 'b1'].map((id) => q.add({ key: id, who: id[0], waitMs: 1000, run: r.run(id) }));
  await tick();
  assert.deepEqual(r.started, ['a1', 'a2']);
  assert.deepEqual(q.size(), { active: 2, waiting: 3 });
  await r.end('a1');
  assert.deepEqual(r.started, ['a1', 'a2', 'b1'], 'b has none running, so b is next');
  await r.end('a2');
  await r.end('b1');
  assert.deepEqual(r.started.slice(3), ['a3', 'a4']);
  await r.end('a3');
  await r.end('a4');
  assert.deepEqual(await Promise.all(all), ['a1', 'a2', 'a3', 'a4', 'b1']);
  assert.deepEqual(q.size(), { active: 0, waiting: 0 });
});

test('a run that failed gives its place back', async () => {
  const q = createQueue(1);
  const bad = q.add({ key: 'x', who: 'a', waitMs: 1000, run: async () => { throw new Error('no'); } });
  const good = q.add({ key: 'y', who: 'a', waitMs: 1000, run: async () => 1 });
  await assert.rejects(bad, /no/);
  assert.equal(await good, 1);
});

test('the same query is shared while it waits, never once it has started', async () => {
  const q = createQueue(1);
  const r = runs();
  const first = q.add({ key: 'same', who: 'a', waitMs: 1000, run: r.run('first') });
  await tick();
  // the first one runs and may have missed what b just saved: b gets a new run
  const b = q.add({ key: 'same', who: 'b', waitMs: 1000, run: r.run('second') });
  const c = q.add({ key: 'same', who: 'c', waitMs: 1000, run: r.run('third') });
  await r.end('first');
  assert.deepEqual(r.started, ['first', 'second'], 'c shares the one that had not started');
  await r.end('second', { rows: [1] });
  assert.equal(await first, 'first');
  const [rb, rc] = await Promise.all([b, c]) as { rows: number[] }[];
  assert.deepEqual([rb, rc], [{ rows: [1] }, { rows: [1] }]);
  assert.notEqual(rb.rows, rc.rows, 'each has rows of their own');
});

test('waiting has a limit, running has none here, and Infinity waits as long as it takes', async () => {
  const q = createQueue(1);
  const r = runs();
  // starts at once: its 20 ms are for waiting only
  const slow = q.add({ key: 'slow', who: 'a', waitMs: 20, run: r.run('slow') });
  const patient = q.add({ key: 'patient', who: 'c', waitMs: Infinity, run: r.run('patient') });
  await assert.rejects(q.add({ key: 'late', who: 'b', waitMs: 40, run: r.run('late') }), QueueTimeout);
  assert.deepEqual(q.size(), { active: 1, waiting: 1 });
  await r.end('slow');
  assert.equal(await slow, 'slow');
  await r.end('patient');
  assert.equal(await patient, 'patient');
  assert.deepEqual(r.started, ['slow', 'patient']);
});

test('sharing a run never shortens the wait of whoever came later', async () => {
  const q = createQueue(1);
  const r = runs();
  const slow = q.add({ key: 'slow', who: 'a', waitMs: 1000, run: r.run('slow') });
  let given = 0;
  const first = assert.rejects(q.add({ key: 'same', who: 'b', waitMs: 40, run: (deadline) => { given = deadline; return r.run('same')(); } }), QueueTimeout);
  const asked = Date.now();
  const second = q.add({ key: 'same', who: 'c', waitMs: 5000, run: r.run('never') });
  await first;
  assert.deepEqual(q.size(), { active: 1, waiting: 1 }, 'it stays for the second');
  await r.end('slow');
  await r.end('same');
  assert.equal(await second, 'same');
  assert.ok(given >= asked + 5000, 'the run has the time of the one who waits longest');
  await slow;
});

test('leaving never ends a run that has started, nor one that others wait for', async () => {
  const q = createQueue(1);
  const r = runs();
  const left = new AbortController();
  const slow = assert.rejects(q.add({ key: 'slow', who: 'a', waitMs: 1000, signal: left.signal, run: r.run('slow') }), /closed/);
  const mine = assert.rejects(q.add({ key: 'both', who: 'a', waitMs: 1000, signal: left.signal, run: r.run('both') }), /closed/);
  const other = q.add({ key: 'both', who: 'b', waitMs: 1000, run: r.run('never') });
  await tick();
  left.abort(new Error('closed'));
  await Promise.all([slow, mine]);
  assert.deepEqual(q.size(), { active: 1, waiting: 1 }, 'slow still has its place');
  await r.end('slow');
  await r.end('both');
  assert.equal(await other, 'both');
});

test('a caller who is gone leaves the queue; a shared run stays for the others', async () => {
  const q = createQueue(1);
  const r = runs();
  const gone = [new AbortController(), new AbortController()];
  const slow = q.add({ key: 'slow', who: 'a', waitMs: 1000, run: r.run('slow') });
  const alone = assert.rejects(q.add({ key: 'alone', who: 'b', waitMs: 1000, signal: gone[0].signal, run: r.run('alone') }), /closed/);
  const left = assert.rejects(q.add({ key: 'both', who: 'b', waitMs: 1000, signal: gone[1].signal, run: r.run('both') }), /closed/);
  const stays = q.add({ key: 'both', who: 'c', waitMs: 1000, signal: new AbortController().signal, run: r.run('never') });
  for (const g of gone) g.abort(new Error('closed'));
  await Promise.all([alone, left]);
  assert.deepEqual(q.size(), { active: 1, waiting: 1 });
  await r.end('slow');
  await r.end('both');
  assert.equal(await stays, 'both');
  await slow;
  assert.deepEqual(r.started, ['slow', 'both']);
});

test('how many view queries run at once', () => {
  assert.equal(viewQueryLimit(20), 12);
  assert.equal(viewQueryLimit(20, '3'), 3);
  assert.equal(viewQueryLimit(20, '50'), 19, 'one connection is always left');
  for (const bad of ['', '0', '-1', 'x', '2.5']) assert.equal(viewQueryLimit(20, bad), 12, bad);
  assert.equal(viewQueryLimit(1), 1);
});

// Needs a throwaway database (db/test-local.sh) and a login that may become
// pc_api: PCRM_TEST_DB=1 PGPORT=<port> PGUSER=pc_api_login npx tsx --test src/view-queue.test.ts
const skip = process.env.PCRM_TEST_DB ? false : 'set PCRM_TEST_DB=1 and PG* for a throwaway database';
test('a short query gets a connection at once while many reports wait', { skip }, async () => {
  // more reports than the pool has connections (20), each with its own value;
  // the SQL itself is checked once, before
  const report = (i: number) => runQuery(admin, 'r', { sql: 'select count(*) + :i as n from generate_series(1, 400000) g', params: { i: 'number' } }, { i });
  await report(0);
  let done = 0;
  const reports = Array.from({ length: 30 }, (_, i) => report(i).then((r) => { done++; return r.rows[0].n; }));
  await Promise.race(reports);
  // the pool counts one that is being handed over as waiting
  const busy = pool.totalCount - pool.idleCount + pool.waitingCount;
  assert.ok(busy <= 12, `${busy} connections in use`);
  const before = done;
  assert.equal((await pool.query('select 1 as one')).rows[0].one, 1);
  assert.ok(done - before <= 12 && done < 30, 'the short query did not wait for the reports');
  assert.deepEqual(await Promise.all(reports), Array.from({ length: 30 }, (_, i) => 400000 + i));
});

const admin: Principal = { keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: null, actor: 'test', permissions: null };
// Holds back the connections view queries ask for, as if none were free, until
// told otherwise. pool.query (a callback) goes on: checks before the queue use it.
function holdPool(t: TestContext) {
  const connect = pool.connect.bind(pool) as (...a: unknown[]) => unknown;
  let free!: () => void;
  const gate = new Promise<void>((r) => { free = r; });
  t.mock.method(pool, 'connect', (...a: unknown[]) => (a.length ? connect(...a) : gate.then(() => connect())));
  t.after(() => free());
  return free;
}
const plain = { sql: 'select 1 + :i as n', params: { i: 'number' as const } };

test('a query that never got to start says so, and work nobody waits for finishes late', { skip, timeout: 30_000 }, async (t) => {
  await runQuery(admin, 'r', plain, { i: 0 });
  const free = holdPool(t);
  const late = runQuery(admin, 'r', plain, { i: 1 }, 10, undefined, Infinity);
  await assert.rejects(runQuery(admin, 'r', plain, { i: 2 }, 10, undefined, 100), { status: 503, code: 'busy' });
  free();
  assert.equal((await late).rows[0].n, 2);
  // the connection that came too late went back
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(pool.waitingCount, 0);
  assert.equal(pool.idleCount, pool.totalCount);
});

test('waiting costs a query none of its own time, and a slow one says it is slow', { skip, timeout: 30_000 }, async (t) => {
  const slow = { sql: 'select count(*) + :i as n from generate_series(1, 100000) a cross join generate_series(1, 100000) b', params: { i: 'number' as const } };
  const from = Date.now();
  const free = holdPool(t);
  const run = assert.rejects(runQuery(admin, 'r', slow, { i: 1 }), { status: 504, code: 'timeout' });
  await new Promise((r) => setTimeout(r, 2000));
  free();
  await run;
  assert.ok(Date.now() - from >= 11_900, 'its 10 s began after the wait');
});

test('leaving the page ends neither a cached run nor what others get from it', { skip, timeout: 30_000 }, async (t) => {
  const kept = { ...plain, cache_minutes: 5 };
  await runQuery(admin, 'r', plain, { i: 0 });
  const free = holdPool(t);
  const gone = new AbortController();
  const mine = runQuery(admin, 'r', kept, { i: 77 }, 10, gone.signal);
  const other = runQuery(admin, 'r', kept, { i: 77 }, 10);
  await new Promise((r) => setTimeout(r, 50));
  gone.abort(new Error('closed'));
  free();
  assert.equal((await other).rows[0].n, 78);
  assert.equal((await mine).rows[0].n, 78);
});

test('who joins a cached run late still has all of their own wait', { skip, timeout: 30_000 }, async (t) => {
  const kept = { ...plain, cache_minutes: 5 };
  await runQuery(admin, 'r', plain, { i: 0 });
  const free = holdPool(t);
  const first = assert.rejects(runQuery(admin, 'r', kept, { i: 88 }, 10, undefined, 300), { code: 'busy' });
  await new Promise((r) => setTimeout(r, 100));
  const second = runQuery(admin, 'r', kept, { i: 88 }, 10);
  await first;
  free();
  assert.equal((await second).rows[0].n, 89);
});
