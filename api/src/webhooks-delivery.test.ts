import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { after, test } from 'node:test';
import type { Principal } from './auth.js';

// The database tests need PCRM_TEST_DB=1 and a throwaway migrated database
// (db/test-local.sh): they leave rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');

// Nothing leaves this machine: every name looks up as a public address, and
// the connection itself goes to the local server below.
type Sent = { host: string; headers: http.IncomingHttpHeaders };
const sent: Sent[] = [];
let answer: (res: http.ServerResponse) => void = (res) => res.end('ok');
const server = http.createServer((req, res) => {
  sent.push({ host: String(req.headers.host), headers: req.headers });
  req.resume();
  answer(res);
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const port = (server.address() as AddressInfo).port;
const https = (await import('node:https')).default;
https.request = ((url: URL, options: http.RequestOptions, cb: (res: http.IncomingMessage) => void) =>
  http.request({ host: '127.0.0.1', port, path: url.pathname, method: options.method, timeout: options.timeout, headers: { ...options.headers, host: url.host } }, cb)) as never;
syncBuiltinESMExports();

const { pool } = await import('./db.js');
const { seal } = await import('./secret-box.js');
const { createEndpoint, getEndpoint, post, sendDue, testEndpoint, updateEndpoint } = await import('./webhooks.js');
after(async () => {
  server.closeAllConnections();
  server.close();
  await pool.end();
});

const browser: Principal = {
  keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: '0000000001', actor: 'user:0000000001', permissions: null,
  session: { id: '1', signedInAt: new Date() } as Principal['session']
};
const key: Principal = { ...browser, keyId: 1, session: undefined, actor: 'api:test' };
const log = { error: (o: unknown) => assert.fail(String(o)) };

const queue = async (endpoint: number, batches: number) => {
  for (let i = 0; i < batches; i++) {
    await pool.query(
      `insert into auth.webhook_deliveries (event_id, endpoint_id, event, object_type_id, record_id, payload, batch_id, next_attempt_at)
       values ($1, $2, 'created', 'pc_0010', '0000000001', '{}', $3, now())`, [randomUUID(), endpoint, randomUUID()]);
  }
};
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail('it did not happen in time');
};

test('a send ends at its limit while bytes still arrive', async () => {
  let trickle: NodeJS.Timeout | undefined;
  answer = (res) => {
    res.writeHead(200);
    trickle = setInterval(() => res.write('.'), 20);
  };
  try {
    const endpoint = { url: 'https://slow.example.com/', signing_secret: seal('s'), secret_header: null, secret_value: null };
    await assert.rejects(post(endpoint as never, '{}', randomUUID(), 1, 1, 200), /no complete answer within 0.2 seconds/);
  } finally {
    clearInterval(trickle);
    answer = (res) => res.end('ok');
  }
});

test('a test of an endpoint waiting for approval leaves out the saved header value', { skip }, async () => {
  const made = await createEndpoint(browser, { name: 'Hook', url: 'https://one.example.com/', secret_header: 'X-Secret', secret_value: 'kept' });
  sent.splice(0);
  await testEndpoint(key, made.id);
  assert.equal(sent[0].headers['x-secret'], 'kept');
  await updateEndpoint(key, made.id, { url: 'https://two.example.com/' });
  const out = await testEndpoint(key, made.id);
  assert.equal(sent[1].host, 'two.example.com');
  assert.equal(sent[1].headers['x-secret'], undefined);
  assert.match(String(out.notice), /X-Secret/);
  await testEndpoint(browser, made.id);
  assert.equal(sent[2].headers['x-secret'], 'kept');
});

test('an address changed after the claim gets nothing until it is approved', { skip }, async (t) => {
  const made = await createEndpoint(browser, { name: 'Hook', url: 'https://approved.example.com/' });
  await queue(made.id, 1);
  sent.splice(0);
  const real = pool.query.bind(pool) as (...args: any[]) => Promise<any>;
  // the change lands between the claim and the read of the address
  let changed = false;
  const mock = t.mock.method(pool, 'query', async (...args: any[]) => {
    if (!changed && String(args[0]).startsWith('select * from auth.webhook_endpoints where id = any')) {
      changed = true;
      await updateEndpoint(key, made.id, { url: 'https://other.example.com/' });
    }
    return real(...args);
  });
  await sendDue(log);
  mock.mock.restore();
  assert.equal(changed, true);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(sent.length, 0);
  const { rows } = await pool.query('select status, attempts from auth.webhook_deliveries where endpoint_id = $1', [made.id]);
  assert.deepEqual(rows, [{ status: 'pending', attempts: 0 }]);

  // approved, it goes out
  const now = await getEndpoint(browser, made.id);
  await updateEndpoint(browser, made.id, { enabled: true, approval_revision: now.approval_revision });
  await pool.query('update auth.webhook_deliveries set next_attempt_at = now() where endpoint_id = $1', [made.id]);
  await sendDue(log);
  await until(() => sent.length === 1);
  assert.equal(sent[0].host, 'other.example.com');
});

test('one slow endpoint leaves room for the others', { skip }, async () => {
  const slow = await createEndpoint(browser, { name: 'Slow', url: 'https://slow.example.com/' });
  const quick = await createEndpoint(browser, { name: 'Quick', url: 'https://quick.example.com/' });
  const held: http.ServerResponse[] = [];
  sent.splice(0);
  answer = (res) => {
    if (sent.at(-1)?.host === 'slow.example.com') held.push(res);
    else res.end('ok');
  };
  await queue(slow.id, 40);
  await queue(quick.id, 1);
  await sendDue(log);
  await until(() => held.length === 8 && sent.some((s) => s.host === 'quick.example.com'));
  // the ones still going count at the next claim too
  await sendDue(log);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(held.length, 8);
  answer = (res) => res.end('ok');
  for (const res of held) res.end('ok');
  await until(async () => (await pool.query("select count(*)::int as n from auth.webhook_deliveries where endpoint_id = $1 and status = 'succeeded'", [slow.id])).rows[0].n === 8);
});
