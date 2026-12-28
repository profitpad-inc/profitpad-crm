import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, before, beforeEach, test, type TestContext } from 'node:test';
import type pg from 'pg';

// Record changes into runs, against a real database: every change gives one
// run per trigger it fires, whatever happens to the process on the way. Needs
// PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh): it
// empties the automation queue and leaves rows behind.
// PCRM_TEST_KILLS: how many times the process is killed (default 12).
const skip = process.env.PCRM_TEST_DB !== '1';
const KILLS = Number(process.env.PCRM_TEST_KILLS ?? 12);

const { pool, withTx } = await import('../db.js');
const { claim, countRuns, processOutbox, startAutomationWorker, syncTriggers } = await import('./engine.js');
const { stopSandboxes } = await import('./sandbox.js');
after(async () => {
  stopSandboxes();
  await pool.end();
});

const run = `z${process.pid}${Date.now().toString(36)}`;
const actor = { actor: 'system:test', source: 'test' };
const logs: string[] = [];
const log = { error: (_: unknown, m: string) => void logs.push(m), warn: (_: unknown, m: string) => void logs.push(m) };
const rows = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
const drain = async () => { while ((await processOutbox(log)) > 0); };

const ids: Record<string, string> = {};
let made = 0;
async function automation(key: string, config: Record<string, unknown>, state = 'on'): Promise<string> {
  const text = JSON.stringify({ scopes: ['contacts:read'], ...config });
  return withTx(actor, async (c) => {
    const { rows: a } = await c.query(
      `insert into crm.pc_0065 (name, key, status, state, config, published_at) values ($1, $1, '{published}', array[$2], $3, now()) returning pc_0065_id as id`, [`${key}-${run}-${++made}`, state, text]);
    await c.query(`insert into ui.automation_versions (automation_id, kind, source, queries, config) values ($1, 'published', 'export default async () => 1;', '{}', $2)`, [a[0].id, text]);
    return (ids[key] = a[0].id as string);
  });
}
const off = async () => {
  await withTx(actor, (c) => c.query(`update crm.pc_0065 set state = '{off}' where state @> '{on}'`));
  await pool.query('delete from meta.automation_outbox');
  await pool.query('delete from auth.automation_retries');
  await pool.query(`update auth.automation_runs set status = 'canceled' where status in ('queued', 'waiting', 'running')`);
};
async function contacts(n: number, title = 'Before'): Promise<string[]> {
  const added = await withTx(actor, async (c) => (await c.query(
    `insert into crm.pc_0010 (first_name, last_name, job_title) select 'T' || g, $2, $3 from generate_series(1, $1) g returning pc_0010_id as id`, [n, run, title])).rows);
  return added.map((r) => r.id as string);
}
const change = (list: string[], title: string) => withTx(actor, (c) => c.query('update crm.pc_0010 set job_title = $2 where pc_0010_id = any($1)', [list, title]));
const runsOf = async (key: string, list: string[]) => new Map((await rows(
  'select record_id, count(*)::int as n from auth.automation_runs where automation_id = $1 and record_id = any($2) group by 1', [ids[key], list])).map((r) => [r.record_id as string, r.n as number]));
const updated = { type: 'record', object: 'contacts', events: ['updated'], properties: ['job_title'] };
const vip = [{ filters: [{ property: 'job_title', operator: 'eq', value: 'VIP' }] }];
const ENROLL = { reenroll: 'never', reenroll_properties: [], unenroll_filter_groups: [], unenroll_when_not_matching: true };

before(async () => { if (!skip) await pool.query('update auth.automation_settings set enabled = true'); });
beforeEach(async () => { logs.length = 0; if (!skip) await off(); });

test('each change gives one run per trigger it fires, and none for the others', { skip }, async () => {
  await automation('every', { triggers: [updated] });
  await automation('filtered', { triggers: [{ ...updated, filter_groups: vip }] });
  await automation('criteria', { triggers: [{ type: 'criteria', object: 'contacts', filter_groups: vip, check_every_minutes: 1440 }] });
  await automation('enrolled', { triggers: [{ ...updated, filter_groups: vip }], enrollment: ENROLL });
  await automation('two', { triggers: [updated, { ...updated, filter_groups: vip }] });
  await automation('off', { triggers: [updated] }, 'off');
  const list = await contacts(30);
  await syncTriggers();
  await pool.query('delete from meta.automation_outbox');
  const [vips, others] = [list.slice(0, 10), list.slice(10)];
  await change(vips, 'VIP');
  await change(others, 'Other');
  await change(vips.slice(0, 5), 'VIP');       // no change, no event
  await drain();
  const each = async (key: string, l: string[], n: number) => { const got = await runsOf(key, l); for (const id of l) assert.equal(got.get(id) ?? 0, n, `${key} ${id}`); };
  await each('every', list, 1);
  await each('filtered', vips, 1); await each('filtered', others, 0);
  await each('criteria', vips, 1); await each('criteria', others, 0);
  await each('enrolled', vips, 1); await each('enrolled', others, 0);
  await each('two', vips, 2); await each('two', others, 1);
  await each('off', list, 0);
  // the enrollment knows its run
  const linked = await rows(`select count(*)::int as n from auth.automation_enrollments e join auth.automation_runs r on r.id = e.run_id and r.enrollment_id = e.id and r.record_id = e.record_id where e.automation_id = $1 and e.status = 'active'`, [ids.enrolled]);
  assert.equal(linked[0].n, 10);
  // stops matching: its waiting run is canceled; matches again: criteria runs once more, never-again enrollment does not
  await change(vips, 'Other');
  await drain();
  assert.equal((await rows(`select count(*)::int as n from auth.automation_runs where automation_id = $1 and status = 'canceled'`, [ids.enrolled]))[0].n, 10);
  await change(vips, 'VIP');
  await drain();
  await each('enrolled', vips, 1);
  await each('every', vips, 3);
});

test('at most 10 runs for a record in a minute, chains stop at their depth, own changes do not start a run again', { skip }, async () => {
  await automation('every', { triggers: [updated] });
  await automation('own', { triggers: [{ ...updated, include_own_changes: true }] });
  const [id, chained, tooDeep] = await contacts(3);
  await syncTriggers();
  for (let i = 0; i < 14; i++) await change([id], `t${i}`);
  await drain();
  assert.equal((await runsOf('every', [id])).get(id), 10);
  const parent = async (depth: number) => (await rows(`insert into auth.automation_runs (automation_id, trigger, acts_as, status, chain_depth) values ($1, 'record', 'automation', 'succeeded', $2) returning id::text as id`, [ids.every, depth]))[0].id;
  const byRun = async (record: string, depth: number) => pool.query(
    `insert into meta.automation_outbox (txid, history_id, object_type_id, record_id, property, new_value, changed_at, automation_id, automation_run_id) values ($4, 1, 'pc_0010', $1, 'job_title', '"x"', now(), $2, $3)`,
    [record, ids.every, await parent(depth), 900_000_000 + depth]);
  await byRun(chained, 0);
  await byRun(tooDeep, 5);
  await drain();
  assert.equal((await runsOf('every', [chained])).size, 0);
  assert.equal((await runsOf('own', [chained])).get(chained), 1);
  assert.equal((await rows('select chain_depth as d from auth.automation_runs where automation_id = $1 and record_id = $2', [ids.own, chained]))[0].d, 1);
  assert.equal((await runsOf('own', [tooDeep])).size, 0);
  assert.ok(logs.some((m) => /chain stopped at depth 5/.test(m)));
  assert.equal((await rows('select count(*)::int as n from auth.automation_retries'))[0].n, 0);
});

test('changes made while automations are switched off give no runs, then or later', { skip }, async () => {
  await automation('every', { triggers: [updated] });
  const list = await contacts(3);
  await syncTriggers();
  await pool.query('update auth.automation_settings set enabled = false');
  try {
    await change(list, 'Off');
    await drain();
  } finally {
    await pool.query('update auth.automation_settings set enabled = true');
  }
  await change(list.slice(0, 1), 'On');
  await drain();
  assert.deepEqual([...await runsOf('every', list)], [[list[0], 1]]);
});

// A worker that only turns changes into runs, as a process of its own.
const API = fileURLToPath(new URL('../..', import.meta.url));
const worker = () => spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
  `const { processOutbox } = await import('./src/automations/engine.ts');
   const log = { error: (e, m) => console.error(m, e?.err?.message ?? e?.message), warn: () => undefined };
   console.log('ready');
   for (;;) if (!(await processOutbox(log).catch((e) => (log.error(e, 'failed'), 0)))) await new Promise((r) => setTimeout(r, 5));`],
  { cwd: API, stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
const ready = (p: ChildProcess) => new Promise<void>((done, fail) => {
  p.stdout!.once('data', () => done());
  p.once('exit', (code, signal) => fail(new Error(`a worker stopped by itself (${code ?? signal})`)));
});
const killed = (p: ChildProcess) => new Promise<void>((done, fail) => {
  if (p.exitCode !== null || p.signalCode) return fail(new Error(`a worker stopped by itself (${p.exitCode ?? p.signalCode})`));
  p.once('exit', () => done());
  p.kill('SIGKILL');
});

for (const workers of [1, 2]) {
  test(`killed at any moment, ${workers} worker(s): no change is lost and none counts twice`, { skip }, async (t) => {
    await automation('every', { triggers: [updated] });
    await automation('criteria', { triggers: [{ type: 'criteria', object: 'contacts', filter_groups: vip, check_every_minutes: 1440 }] });
    await automation('enrolled', { triggers: [{ ...updated, filter_groups: vip }], enrollment: ENROLL });
    const list = await contacts(KILLS * 60);
    await syncTriggers();
    let during = 0;
    for (let k = 0; k < KILLS; k++) {
      const some = list.slice(k * 60, (k + 1) * 60);
      const p = Array.from({ length: workers }, worker);
      await Promise.all(p.map(ready));
      // 60 records twice, in many transactions, while the workers are at it
      const changing = (async () => { for (const title of ['One', 'VIP']) for (let i = 0; i < 60; i += 6) await change(some.slice(i, i + 6), title); })();
      await new Promise((r) => setTimeout(r, (k * 37) % 150));
      await Promise.all(p.map(killed));
      const left = (await rows('select count(*)::int as n from meta.automation_outbox'))[0].n;
      if (left) during++;
      await changing;
    }
    // what the killed ones left behind
    for (let i = 0; i < 200 && (await rows('select 1 from meta.automation_outbox limit 1')).length; i++) {
      await drain();
      await new Promise((r) => setTimeout(r, 20));
    }
    const every = await runsOf('every', list), criteria = await runsOf('criteria', list), enrolled = await runsOf('enrolled', list);
    assert.deepEqual(list.filter((id) => every.get(id) !== 2).map((id) => [id, every.get(id)]), []);
    assert.deepEqual(list.filter((id) => criteria.get(id) !== 1).map((id) => [id, criteria.get(id)]), []);
    assert.deepEqual(list.filter((id) => enrolled.get(id) !== 1).map((id) => [id, enrolled.get(id)]), []);
    assert.equal((await rows(`select count(*)::int as n from auth.automation_enrollments where automation_id = $1 and run_id is null`, [ids.enrolled]))[0].n, 0);
    t.diagnostic(`${KILLS * workers} kills, ${during} rounds with changes still waiting, ${list.length * 2} changes`);
  });
}

// Fails chosen statements of the worker's transaction, as the database would.
function failing(t: TestContext, when: (sql: string, params: unknown[]) => boolean) {
  const connect = pool.connect.bind(pool) as (cb?: unknown) => Promise<pg.PoolClient>;
  t.mock.method(pool, 'connect', async (cb?: unknown) => {
    if (cb) return connect(cb); // pool.query itself
    const c = await connect();
    return new Proxy(c, {
      get(target, k) {
        if (k === 'query') return async (sql: string, params: unknown[] = []) => {
          if (typeof sql === 'string' && when(sql, params)) throw Object.assign(new Error('made to fail'), { code: 'XX000' });
          return target.query(sql, params);
        };
        const v = Reflect.get(target, k) as unknown;
        return typeof v === 'function' ? v.bind(target) : v;
      }
    });
  });
}

test('one change that fails is tried again, then set aside, and the others go on', { skip }, async (t) => {
  await automation('every', { triggers: [updated] });
  await automation('other', { triggers: [updated] });
  const list = await contacts(8);
  await syncTriggers();
  const bad = list[3];
  let broken = true;
  failing(t, (sql, p) => broken && sql.includes('insert into auth.automation_runs') && p[0] === ids.every && (p[4] as string[]).includes(bad));
  await change(list, 'New');
  await drain();
  assert.deepEqual((await runsOf('every', list)).size, 7);
  assert.deepEqual((await runsOf('other', list)).size, 8);
  // it passes on a later try: exactly one run
  broken = false;
  await pool.query('update auth.automation_retries set next_at = now()');
  await drain();
  assert.equal((await runsOf('every', list)).get(bad), 1);
  assert.equal((await runsOf('other', list)).get(bad), 1);
  assert.equal((await rows('select 1 from auth.automation_retries')).length, 0);
  // it never passes
  broken = true;
  await change([bad], 'Newer');
  await drain();
  for (let i = 0; i < 6; i++) {
    await pool.query('update auth.automation_retries set next_at = now()');
    await drain();
  }
  const kept = await rows('select attempts, set_aside_at is not null as aside, error, change from auth.automation_retries');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].attempts, 5);
  assert.equal(kept[0].aside, true);
  assert.equal(kept[0].change.id, bad);
  assert.equal(logs.filter((m) => m.includes(`${bad} was set aside after 5 tries`)).length, 1);
  await change(list.slice(0, 2), 'After');
  await drain();
  assert.equal((await runsOf('every', list)).get(list[0]), 2);
});

test('a change that breaks the whole batch ends up alone and is set aside', { skip }, async (t) => {
  await automation('every', { triggers: [updated] });
  const list = await contacts(40);
  await syncTriggers();
  await change(list.slice(0, 20), 'A');
  await pool.query(`insert into meta.automation_outbox (txid, history_id, object_type_id, record_id, property, changed_at, automation_run_id) values (900000099, 1, 'pc_0010', $1, 'job_title', now(), 987654321)`, [list[39]]);
  await change(list.slice(20, 39), 'B');
  failing(t, (sql, p) => sql.includes('chain_depth from auth.automation_runs') && (p[0] as string[]).includes('987654321'));
  for (let i = 0; i < 60 && (await rows('select 1 from meta.automation_outbox limit 1')).length; i++) await processOutbox(log).catch(() => undefined);
  const got = await runsOf('every', list);
  assert.deepEqual(list.slice(0, 39).filter((id) => got.get(id) !== 1), []);
  assert.equal(got.has(list[39]), false);
  assert.equal((await rows('select 1 from auth.automation_retries where set_aside_at is not null and automation_id is null and record_id = $1', [list[39]])).length, 1);
  assert.ok(logs.some((m) => /no automation ran for it/.test(m)));
});

test('a trigger that cannot work sets its changes aside at once; the other automations run', { skip }, async () => {
  await automation('broken', { triggers: [{ ...updated, filter_groups: [{ filters: [{ property: 'gone_property', operator: 'eq', value: 'x' }] }] }] });
  await automation('every', { triggers: [updated] });
  const list = await contacts(5);
  await syncTriggers();
  await change(list, 'New');
  await drain();
  assert.equal((await runsOf('every', list)).size, 5);
  assert.equal((await rows('select 1 from auth.automation_retries where automation_id = $1 and set_aside_at is not null', [ids.broken])).length, 5);
  assert.equal(logs.filter((m) => /5 changes were set aside/.test(m)).length, 1);
});

test('the transaction asks nothing of the pool', { skip }, async (t) => {
  await automation('enrolled', { triggers: [{ ...updated, filter_groups: vip }], enrollment: { ...ENROLL, reenroll: 'property_change', reenroll_properties: ['job_title'] } });
  await automation('criteria', { triggers: [{ type: 'criteria', object: 'contacts', filter_groups: vip, check_every_minutes: 1440 }] });
  const list = await contacts(10);
  await syncTriggers();
  await change(list, 'VIP');
  await change(list.slice(0, 5), 'Other');
  let held = 0;
  const outside: string[] = [];
  const connect = pool.connect.bind(pool) as (cb?: unknown) => Promise<pg.PoolClient>;
  const query = pool.query.bind(pool) as (...a: unknown[]) => unknown;
  t.mock.method(pool, 'connect', async (cb?: unknown) => {
    if (cb) return connect(cb); // pool.query itself, counted below
    if (held) outside.push('connect');
    held++;
    const c = await connect(), release = c.release.bind(c);
    c.release = (e) => { held--; c.release = release; release(e); };
    return c;
  });
  t.mock.method(pool, 'query', (...a: unknown[]) => { if (held) outside.push(String(a[0])); return query(...a); });
  assert.ok((await processOutbox(log)) > 0);
  assert.deepEqual(outside, []);
});

test('an automation at its limit does not hold up the others, and two workers keep to the limit', { skip }, async () => {
  await automation('single', { triggers: [updated], concurrency: 1 });
  await automation('every', { triggers: [updated] });
  await syncTriggers();
  const queue = (key: string, n: number) => pool.query(
    `insert into auth.automation_runs (automation_id, version_id, trigger, acts_as, run_at) select $1, (select max(id) from ui.automation_versions where automation_id = $1), 'record', 'automation', now() - interval '1 hour' from generate_series(1, $2)`, [ids[key], n]);
  await queue('single', 20);
  await queue('every', 1);
  const taken = (await Promise.all([claim(3), claim(3)])).flat();
  assert.deepEqual(taken.map((r) => r.automation_id).sort(), [ids.single, ids.every].sort());
  assert.equal((await claim(3)).length, 0);
  // those left waiting never started
  assert.equal((await rows('select 1 from auth.automation_runs where automation_id = $1 and started_at is not null', [ids.single])).length, 1);
});

test('a stop waits for the batch in progress and saves the run counts', { skip }, async () => {
  await automation('every', { triggers: [updated] });
  const list = await contacts(300);
  await syncTriggers();
  await change(list, 'New');
  const stop = startAutomationWorker(log);
  await new Promise((r) => setTimeout(r, 60));
  await stop();
  const left = new Set((await rows('select distinct record_id as id from meta.automation_outbox')).map((r) => r.id as string));
  const made = await runsOf('every', list);
  assert.deepEqual(list.filter((id) => left.has(id) === made.has(id)), []);
  assert.equal((await rows(`select 1 from pg_stat_activity where usename = current_user and state like 'idle in transaction%'`)).length, 0);
  await countRuns();
  const n = await rows(`select coalesce(a.run_count, 0)::int as counted, (select count(*)::int from auth.automation_runs r where r.automation_id = a.pc_0065_id and r.started_at is not null) as started from crm.pc_0065 a where a.pc_0065_id = $1`, [ids.every]);
  assert.equal(n[0].counted, n[0].started);
});
