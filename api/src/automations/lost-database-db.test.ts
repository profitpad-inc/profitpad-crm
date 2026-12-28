import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, beforeEach, test } from 'node:test';
import pg from 'pg';

// The database goes away in the middle of runs (a restart, an update): a run
// goes on from its last finished step without using up an attempt, and what
// it sent is not sent again. Needs PCRM_TEST_DB=1 and a throwaway migrated
// database (db/test-local.sh): it empties the automation queue and leaves rows
// behind. PCRM_TEST_DB_RESTART: a command that restarts that database, for
// the last test (without it the connections are only ended).
const skip = process.env.PCRM_TEST_DB !== '1';
const RESTART = process.env.PCRM_TEST_DB_RESTART;

const { pool, withTx } = await import('../db.js');
const { enqueueRun, runNow, startAutomationWorker, syncTriggers } = await import('./engine.js');
const { setAutomationApp } = await import('./runtime.js');
const { outbound } = await import('./send-once.js');
const { stopSandboxes } = await import('./sandbox.js');
let stop: (() => Promise<void>) | null = null;
after(async () => {
  await stop?.();
  stopSandboxes();
  await pool.end();
});

const run = `z${process.pid}${Date.now().toString(36)}`;
const actor = { actor: 'system:test', source: 'test' };
const log = { error: () => undefined, warn: () => undefined };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ends every other connection to this database
async function endAll(): Promise<void> {
  const c = new pg.Client({ host: process.env.PGHOST ?? 'localhost', port: Number(process.env.PGPORT ?? 5432), user: process.env.PGUSER ?? 'pc_api_login', database: process.env.PGDATABASE ?? 'profitpad_crm_db' });
  await c.connect();
  try {
    await c.query('select pg_terminate_backend(pid) from pg_stat_activity where usename = session_user and pid <> pg_backend_pid() and datname = current_database()');
  } finally {
    await c.end();
  }
}

const sent: string[] = [];
let onSend: () => Promise<void> = async () => undefined;
let onGet: (path: string) => Promise<{ statusCode: number; body: string }> = async () => ({ statusCode: 200, body: '{}' });
const GONE = { statusCode: 503, body: JSON.stringify({ error: 'database_unavailable', message: 'The CRM lost its connection to the database for a moment.' }) };

const automation = (code: string) => withTx(actor, async (c) => {
  const config = JSON.stringify({ scopes: ['contacts:read', 'notify_users'], retries: 3, triggers: [] });
  const key = `lost-${run}-${Math.random().toString(36).slice(2)}`;
  const { rows } = await c.query(
    `insert into crm.pc_0065 (name, key, status, state, config, published_at) values ($1, $1, '{published}', '{on}', $2, now()) returning pc_0065_id as id`, [key, config]);
  await c.query(`insert into ui.automation_versions (automation_id, kind, source, queries, config) values ($1, 'published', $2, '{}', $3)`, [rows[0].id, code, config]);
  return rows[0].id as string;
});
const start = (automationId: string, input: unknown = null) => enqueueRun({ automationId, trigger: 'record', actsAs: 'automation', input });
interface Ended { status: string; attempt: number; database_lost: number; error: string | null }
async function ended(id: string, ms = 20_000): Promise<Ended> {
  for (const until = Date.now() + ms; ;) {
    const r = (await pool.query('select status, attempt, database_lost, error from auth.automation_runs where id = $1', [id]).catch(() => null))?.rows[0] as Ended | undefined;
    if (r && ['succeeded', 'failed', 'canceled'].includes(r.status)) return r;
    if (Date.now() > until) assert.fail(`still ${r?.status}: ${r?.error}`);
    await sleep(25);
  }
}

before(async () => {
  if (skip) return;
  await pool.query('update auth.automation_settings set enabled = true');
  await withTx(actor, (c) => c.query(`update crm.pc_0065 set state = '{off}' where state @> '{on}'`));
  await pool.query('delete from meta.automation_outbox');
  await pool.query(`update auth.automation_runs set status = 'canceled' where status in ('queued', 'waiting', 'running')`);
  await syncTriggers();
  outbound.queueApiEmail = (async (_p: unknown, m: { subject: string }, opts?: { handingOver?: () => void }) => {
    opts?.handingOver?.();
    sent.push(m.subject);
    await onSend();
    return { ids: ['1'], status: 'queued' };
  }) as unknown as typeof outbound.queueApiEmail;
  setAutomationApp({ inject: (o: { url: string }) => onGet(o.url) } as never);
  stop = startAutomationWorker(log);
});
beforeEach(() => {
  sent.length = 0;
  onSend = async () => undefined;
  onGet = async () => ({ statusCode: 200, body: '{}' });
});
const SEND = `await step('Send', async () => { await notify({ to: ['0000000002'], subject: 'S', text: 't' }); });`;
const KIT = `import { api, notify, scheduleRun, step } from '@pcrm/automation';\n`;
const code = (body: string) => `${KIT}export default async function run(ctx) { ${body} return 1; }`;

test('connections that end while a step is sending: the step and the run are saved all the same', { skip }, async () => {
  onSend = endAll;
  const r = await ended(await start(await automation(code(`${SEND} await step('Two', async () => 2);`))));
  assert.deepEqual(r, { status: 'succeeded', attempt: 0, database_lost: 0, error: null });
  assert.equal(sent.length, 1);
});

test('a read that fails: back in the queue without using up an attempt, on from the last finished step', { skip }, async () => {
  let asked = 0;
  onGet = async () => (++asked <= 2 ? GONE : { statusCode: 200, body: '{}' });
  const r = await ended(await start(await automation(code(`${SEND} await step('Read', async () => { await api.get('/v1/objects/contacts'); });`))));
  assert.deepEqual(r, { status: 'succeeded', attempt: 0, database_lost: 2, error: null });
  assert.equal(sent.length, 1);
});

test('a send in the step that did not finish: the step is done again, the send is not', { skip }, async () => {
  let asked = 0;
  onGet = async () => (++asked === 1 ? GONE : { statusCode: 200, body: '{}' });
  const r = await ended(await start(await automation(code(`await step('Both', async () => { await notify({ to: ['0000000002'], subject: 'S', text: 't' }); await api.get('/v1/objects/contacts'); });`))));
  assert.deepEqual([r.status, r.attempt, r.database_lost], ['succeeded', 0, 1]);
  assert.equal(sent.length, 1);
});

test('something without a retry id in the step that did not finish: not repeated, and the run says so', { skip }, async () => {
  onGet = async () => GONE;
  const id = await start(await automation(code(`await step('Both', async () => { await scheduleRun('30 days'); await api.get('/v1/objects/contacts'); });`)));
  const r = await ended(id);
  assert.deepEqual([r.status, r.attempt, r.database_lost], ['failed', 0, 0]);
  assert.match(r.error!, /already called scheduleRun\(\)\. That may have been done/);
  assert.equal((await pool.query('select 1 from auth.automation_runs where parent_run_id = $1', [id])).rowCount, 1);
});

test('the same in a step that is finished does not stop the run from going on', { skip }, async () => {
  let asked = 0;
  onGet = async () => (++asked === 1 ? GONE : { statusCode: 200, body: '{}' });
  const id = await start(await automation(code(`await step('Later', async () => { await scheduleRun('30 days'); }); await step('Read', async () => { await api.get('/v1/objects/contacts'); });`)));
  const r = await ended(id);
  assert.deepEqual([r.status, r.database_lost], ['succeeded', 1]);
  assert.equal((await pool.query('select 1 from auth.automation_runs where parent_run_id = $1', [id])).rowCount, 1);
});

test('a save that may have gone through is not made again', { skip }, async () => {
  let saves = 0;
  onGet = async () => { saves++; return GONE; };
  const a = await automation(code(`await step('Save', async () => { await api.post('/v1/objects/contacts', { first_name: 'A' }); });`));
  await pool.query(`update ui.automation_versions set config = jsonb_set(config::jsonb, '{scopes}', '["contacts:create"]') where automation_id = $1`, [a]);
  const r = await ended(await start(a));
  assert.equal(r.status, 'failed');
  assert.match(r.error!, /already called POST \/v1\/objects\/contacts/);
  assert.equal(saves, 1);
});

test('a run that loses the database every time does not go on for ever', { skip }, async () => {
  onGet = async () => GONE;
  const id = await start(await automation(code(`await api.get('/v1/objects/contacts');`)));
  const hurry = setInterval(() => void pool.query(`update auth.automation_runs set run_at = now() where id = $1 and status = 'queued'`, [id]).catch(() => undefined), 50);
  for (let i = 0; i < 400; i++) {
    const r = (await pool.query('select database_lost, attempt from auth.automation_runs where id = $1', [id])).rows[0];
    if (r.attempt > 0) break;
    await sleep(25);
  }
  clearInterval(hurry);
  const r = (await pool.query('select database_lost, attempt from auth.automation_runs where id = $1', [id])).rows[0];
  // from then on it uses up its attempts
  assert.equal(r.database_lost, 5);
  assert.ok(r.attempt >= 1);
  await pool.query(`update auth.automation_runs set status = 'canceled' where id = $1`, [id]);
});

test('a run somebody waits for gets its answer, and is not put back in the queue', { skip }, async () => {
  onSend = endAll;
  const a = await automation(code(SEND));
  assert.equal((await runNow({ automationId: a, trigger: 'manual', actsAs: 'automation' })).status, 'succeeded');
  onGet = async () => GONE;
  const r = await runNow({ automationId: await automation(code(`await api.get('/v1/objects/contacts');`)), trigger: 'manual', actsAs: 'automation' });
  assert.equal(r.status, 'failed');
  assert.equal((await ended(r.run_id)).database_lost, 0);
});

test('restarts while many runs are going: each ends, sends once and is done once', { skip, timeout: 170_000 }, async (t) => {
  const a = await automation(`${KIT}export default async function run(ctx) {
    await step('Send', async () => { await notify({ to: ['0000000002'], subject: 'A' + ctx.input, text: 't' }); });
    await step('Read', async () => { await api.get('/v1/objects/contacts'); });
    await step('Send again', async () => { await notify({ to: ['0000000002'], subject: 'B' + ctx.input, text: 't' }); });
    return ctx.input;
  }`);
  // reads and sends ask the real database, so they fail when it is away
  onGet = async () => pool.query('select pg_sleep(0.02)').then(() => ({ statusCode: 200, body: '{}' }), () => GONE);
  const ids: string[] = [];
  for (let i = 0; i < 300; i++) ids.push(await start(a, i));
  let over = false;
  let restarts = 0;
  const trouble = (async () => {
    while (!over) {
      await sleep(400 + Math.random() * 1200);
      if (over) break;
      if (RESTART) await new Promise((r) => spawn('/bin/sh', ['-c', RESTART], { stdio: 'ignore' }).once('exit', r));
      else await endAll().catch(() => undefined);
      restarts++;
    }
  })();
  const results: Ended[] = [];
  try {
    for (const id of ids) results.push(await ended(id, 150_000));
  } finally {
    over = true;
    await trouble;
  }
  const by = (s: string) => results.filter((r) => r.status === s);
  t.diagnostic(`${restarts} ${RESTART ? 'restarts' : 'times all connections ended'}, ${by('succeeded').length} succeeded, ${by('failed').length} failed, ${results.filter((r) => r.database_lost).length} went back in the queue, ${sent.length} sent`);
  for (const e of new Set(by('failed').map((r) => r.error))) t.diagnostic(`failed: ${e}`);
  assert.equal(new Set(sent).size, sent.length, 'sent twice');
  // a crash (pg_ctl -m immediate) too, which cuts connections without a word
  assert.deepEqual(results.filter((r) => r.attempt !== 0), []);
  // a send cut off before its answer was saved stays unclear, and says so
  for (const r of by('failed')) assert.match(r.error!, /may or may not have been sent/);
  assert.ok(restarts > 2 && by('succeeded').length > 270);
});
