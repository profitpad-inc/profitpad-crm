import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { after, before, beforeEach, test } from 'node:test';
import type { Principal } from '../auth.js';

// Campaigns when Postmark fails in every way, against a real database and a
// stand-in on this machine: nobody gets an email twice, and a campaign goes
// on by itself. Needs PCRM_TEST_DB=1 and a throwaway migrated database
// (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');

type Mode = 'ok' | 'hang up' | 'cut off' | 'limit' | 'down' | 'kill';
let mode: Mode = 'ok';
let child: ChildProcess | null = null;
let asked = 0;
const accepted: string[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    asked++;
    const status = mode === 'limit' ? 429 : mode === 'down' ? 503 : 200;
    if (status !== 200) return void res.writeHead(status).end(JSON.stringify({ ErrorCode: 100, Message: mode }));
    const list = JSON.parse(body) as { To: string }[];
    accepted.push(...list.map((m) => m.To));
    if (mode === 'kill') child!.kill('SIGKILL');
    if (mode === 'hang up' || mode === 'kill') return void req.socket.destroy();
    const text = JSON.stringify(list.map((m) => ({ To: m.To, ErrorCode: 0, Message: 'OK', MessageID: `m-${m.To}`, SubmittedAt: new Date().toISOString() })));
    if (mode === 'cut off') {
      res.writeHead(200, { 'content-length': text.length });
      res.write(text.slice(0, 20));
      return void setTimeout(() => req.socket.destroy(), 20);
    }
    res.writeHead(200).end(text);
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as AddressInfo).port;
process.env.POSTMARK_API_URL = `http://127.0.0.1:${port}`;

const { pool, withTx } = await import('../db.js');
const { seal } = await import('../secret-box.js');
const { startCampaign, tick } = await import('./campaigns.js');
const { handleEvent } = await import('./events.js');
after(async () => {
  server.close();
  server.closeAllConnections();
  await pool.end();
});

const run = `z${process.pid}${Date.now().toString(36)}`;
const SYS: Principal = { keyId: null, name: 'test', scopes: new Set(['read', 'write', 'schema', 'admin']), userId: null, actor: 'system:test', permissions: null };
const logs: string[] = [];
const log = { error: (o: unknown, m: string) => void logs.push(`${m} ${JSON.stringify(o)}`), info: () => undefined };
const status = async (id: string) => Object.fromEntries((await pool.query('select status, count(*)::int as n from auth.email_outbox where campaign_id = $1 group by 1', [id])).rows.map((r) => [r.status, r.n]));
const leasesEnd = (id: string) => pool.query(`update auth.email_outbox set lease_until = now() - interval '1 second' where campaign_id = $1 and lease_until is not null`, [id]);
let made = 0;
async function campaign(people: number): Promise<string> {
  const k = ++made;
  const id = await withTx({ actor: 'system:test' }, async (c) => {
    const one = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows[0].id as string;
    const t = await one(`insert into crm.pc_0051 (name, subject, body) values ('T', 'Hi', '<p>Hi {{ contact.first_name }}</p>') returning pc_0051_id as id`);
    const l = await one(`insert into crm.pc_0064 (name, list_object, list_type, refresh_schedule) values ($1, 'contacts', '{static}', '{manual}') returning pc_0064_id as id`, [`${run} ${k}`]);
    await c.query(`with p as (insert into crm.pc_0010 (first_name, last_name, email) select 'P' || g, $2, jsonb_build_array(jsonb_build_object('value', 'p' || g || '-' || $3 || '@client-' || $2 || '.org')) from generate_series(1, $4) g returning pc_0010_id as id)
      insert into meta.list_members (list_id, record_id) select $1, id from p`, [l, run, String(k), people]);
    const topic = await one(`select o.api_value as id from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id where p.object_type_id = 'pc_0058' and p.api_name = 'subscription_type' limit 1`);
    const s = await one(`insert into crm.pc_0058 (name, subject, subscription_type) values ($1, 'Hello', array[$2]) returning pc_0058_id as id`, [`${run} ${k}`, topic]);
    await c.query(`select meta.associate('pc_0058', $1, 'pc_0051', $2), meta.associate('pc_0058', $1, 'pc_0064', $3)`, [s, t, l]);
    return s;
  });
  await startCampaign(id, SYS, null);
  return id;
}
// a tick after any pause is over
let clock = 0;
const later = async (t: { mock: { method: typeof import('node:test').mock.method } }) => {
  clock += 10 * 60_000;
  const now = Date.now.bind(Date);
  const m = t.mock.method(Date, 'now', () => now() + clock);
  try { await tick(log); } finally { m.mock.restore(); }
};

before(async () => {
  if (skip) return;
  await pool.query(`update auth.email_settings set enabled = true, server_token = $1, from_name = 'Test', from_address = 'news@example.org', mailing_address = '1 Test St', webhook_secret = $2`, [seal('t'), seal('w')]);
});
beforeEach(async () => {
  mode = 'ok'; asked = 0; accepted.length = 0; logs.length = 0;
  if (!skip) await withTx({ actor: 'system:test' }, (c) => c.query(`update crm.pc_0058 set status = '{canceled}' where status && '{sending,scheduled}'`));
});

test('everyone gets it once when all goes well', { skip }, async (t) => {
  const id = await campaign(620);
  await later(t);
  assert.deepEqual(await status(id), { sent: 620 });
  assert.equal(new Set(accepted).size, 620);
  assert.equal(accepted.length, 620);
  assert.equal((await pool.query('select status[1] as s from crm.pc_0058 where pc_0058_id = $1', [id])).rows[0].s, 'sent');
  assert.equal((await pool.query('select 1 from auth.email_outbox where campaign_id = $1 and handed_at is not null', [id])).rowCount, 0);
});

test('Postmark never reached: one try for all campaigns, no attempt used, and it goes on later by itself', { skip }, async (t) => {
  const a = await campaign(1100), b = await campaign(5);
  await new Promise((r) => server.close(r).closeAllConnections());
  try {
    for (let i = 0; i < 7; i++) await later(t);
  } finally {
    await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  }
  assert.equal(logs.filter((l) => l.startsWith('email campaign batch failed')).length, 7);
  assert.deepEqual((await pool.query('select distinct attempts, handed_at from auth.email_outbox where campaign_id = any($1)', [[a, b]])).rows, [{ attempts: 0, handed_at: null }]);
  // only the first batch was drawn
  assert.equal((await pool.query('select 1 from auth.email_outbox where campaign_id = any($1) and email_id is not null', [[a, b]])).rowCount, 500);
  // and right after a failure it waits
  await tick(log);
  assert.equal(asked, 0);
  await later(t);
  await later(t);
  assert.deepEqual([await status(a), await status(b)], [{ sent: 1100 }, { sent: 5 }]);
  assert.equal(accepted.length, 1105);
  assert.equal(new Set(accepted).size, 1105);
});

test('told to slow down: no attempt used, tried again after a pause', { skip }, async (t) => {
  const id = await campaign(20);
  mode = 'limit';
  for (let i = 0; i < 6; i++) await later(t);
  assert.equal(asked, 6);
  mode = 'ok';
  await later(t);
  assert.deepEqual(await status(id), { sent: 20 });
  assert.equal(accepted.length, 20);
});

test('Postmark down: tried again when the lease ends, five times at most', { skip }, async (t) => {
  const id = await campaign(3);
  mode = 'down';
  for (let i = 0; i < 7; i++) { await later(t); await leasesEnd(id); }
  assert.equal(asked, 5);
  assert.deepEqual(await status(id), { failed: 3 });
});

for (const how of ['hang up', 'cut off'] as const) {
  test(`no clear answer (${how}): not sent again, and a delivery puts it right`, { skip }, async (t) => {
    const id = await campaign(4);
    mode = how;
    await later(t);
    mode = 'ok';
    for (let i = 0; i < 3; i++) { await leasesEnd(id); await later(t); }
    assert.equal(accepted.length, 4);
    assert.deepEqual(await status(id), { failed: 4 });
    const email = (await pool.query(`select o.email_id as id, o.email, o.error, e.status[1] as status from auth.email_outbox o join crm.pc_0031 e on e.pc_0031_id = o.email_id where o.campaign_id = $1 order by o.id limit 1`, [id])).rows[0];
    assert.equal(email.status, 'failed');
    assert.match(email.error, /may have been sent/);
    await handleEvent({ RecordType: 'Delivery', MessageID: `m-${email.email}`, Recipient: email.email, DeliveredAt: new Date().toISOString(), Metadata: { email_id: email.id } } as never, `${run}${how}`);
    assert.deepEqual(await status(id), { failed: 3, sent: 1 });
    const now = (await pool.query('select status[1] as status, error, provider_message_id as mid from crm.pc_0031 where pc_0031_id = $1', [email.id])).rows[0];
    assert.deepEqual(now, { status: 'delivered', error: null, mid: `m-${email.email}` });
  });
}

test('the server stops after Postmark took the batch: not sent again', { skip }, async (t) => {
  const id = await campaign(6);
  mode = 'kill';
  child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `const { tick } = await import('./src/email/campaigns.ts'); await tick({ error: console.error, info() {} });`],
    { cwd: fileURLToPath(new URL('../..', import.meta.url)), stdio: 'inherit', env: process.env });
  await new Promise((r) => child!.once('exit', r));
  assert.equal(accepted.length, 6);
  assert.deepEqual(await status(id), { queued: 6 });
  mode = 'ok';
  await later(t);                 // its lease still runs
  assert.deepEqual(await status(id), { queued: 6 });
  await leasesEnd(id);
  await later(t);
  assert.equal(accepted.length, 6);
  assert.deepEqual(await status(id), { failed: 6 });
  assert.ok(logs.some((l) => /were not sent again/.test(l)));
});
