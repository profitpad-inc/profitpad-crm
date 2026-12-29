import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';

// A run lists every scope it used, also those for associated records: one left
// out looks unneeded, and removing it breaks the automation. Needs
// PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh).
const skip = process.env.PCRM_TEST_DB !== '1';
const { pool, withTx } = await import('../db.js');
const { enqueueRun, startAutomationWorker, syncTriggers } = await import('./engine.js');
const { setAutomationApp } = await import('./runtime.js');
const { stopSandboxes } = await import('./sandbox.js');
const { recordRoutes } = await import('../routes/records.js');
const { authenticate } = await import('../auth.js');
const app = Fastify();
app.addHook('onRequest', async (req) => { req.principal = await authenticate(req); });
await app.register(recordRoutes);
let stop: (() => Promise<void>) | null = null;
after(async () => {
  await stop?.();
  stopSandboxes();
  await app.close();
  await pool.end();
});

const run = `s${process.pid}${Date.now().toString(36)}`;
const actor = { actor: 'system:test', source: 'test' };
let deal = '';

before(async () => {
  if (skip) return;
  await pool.query('update auth.automation_settings set enabled = true');
  await withTx(actor, async (c) => {
    await c.query(`update crm.pc_0065 set state = '{off}' where state @> '{on}'`);
    deal = (await c.query('insert into crm.pc_0012 (name) values ($1) returning pc_0012_id as id', [run])).rows[0].id;
  });
  await pool.query(`update auth.automation_runs set status = 'canceled' where status in ('queued', 'waiting', 'running')`);
  await syncTriggers();
  setAutomationApp(app);
  stop = startAutomationWorker({ error: () => undefined, warn: () => undefined });
});

async function used(scopes: string[], body: string): Promise<{ status: string; error: string | null; scopes: string[] }> {
  const key = `scopes-${run}-${Math.random().toString(36).slice(2)}`;
  const config = JSON.stringify({ scopes, retries: 0, triggers: [] });
  const id = await withTx(actor, async (c) => {
    const { rows } = await c.query(
      `insert into crm.pc_0065 (name, key, status, state, config, published_at) values ($1, $1, '{published}', '{on}', $2, now()) returning pc_0065_id as id`, [key, config]);
    await c.query(`insert into ui.automation_versions (automation_id, kind, source, queries, config) values ($1, 'published', $2, '{}', $3)`,
      [rows[0].id, `import { api, step } from '@pcrm/automation';\nexport default async function run() { ${body} }`, config]);
    return rows[0].id as string;
  });
  const runId = await enqueueRun({ automationId: id, trigger: 'record', actsAs: 'automation', input: null });
  for (const until = Date.now() + 20_000; ;) {
    const r = (await pool.query('select status, error, scopes_used from auth.automation_runs where id = $1', [runId])).rows[0];
    if (['succeeded', 'failed'].includes(r.status)) return { status: r.status, error: r.error, scopes: [...r.scopes_used].sort() };
    if (Date.now() > until) assert.fail(`still ${r.status}`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

const ALL = ['deals:read', 'companies:read', 'contacts:read', 'tasks:create'];

test('reading a record with its associated records uses their scopes too', { skip }, async () => {
  const get = await used(ALL, `await api.get('/v1/objects/deals/${deal}', { associations: 'companies', association_properties: 'companies:name' });`);
  assert.deepEqual(get, { status: 'succeeded', error: null, scopes: ['companies:read', 'deals:read'] });
  const search = await used(ALL, `await api.post('/v1/objects/deals/search', { limit: 1, associations: [{ object: 'contacts' }] });`);
  assert.deepEqual(search, { status: 'succeeded', error: null, scopes: ['contacts:read', 'deals:read'] });
});

test('a scope that was not needed is not listed, nor one the automation does not have', { skip }, async () => {
  const get = await used(ALL, `await api.get('/v1/objects/deals/${deal}');`);
  assert.deepEqual(get, { status: 'succeeded', error: null, scopes: ['deals:read'] });
  const made = await used(['tasks:create'], `await step('Make it', () => api.post('/v1/objects/tasks', { properties: { name: '${run}' } }));`);
  assert.deepEqual(made, { status: 'succeeded', error: null, scopes: ['tasks:create'] });
});

test('without the scope the read is refused', { skip }, async () => {
  const r = await used(['deals:read'], `await api.get('/v1/objects/deals/${deal}', { associations: 'companies' });`);
  assert.equal(r.status, 'failed');
  assert.match(r.error!, /cannot read companies/);
});
