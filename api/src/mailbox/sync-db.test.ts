import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';

// Reading mailboxes with a provider that fails, limits and expires, against a
// real database and a stand-in on this machine: every email is logged once,
// and a read goes on where the last one stopped. Needs PCRM_TEST_DB=1 and a
// throwaway migrated database (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');

const run = `z${process.pid}${Date.now().toString(36)}`;
const domain = `${run}.example.org`;
interface Answer { status?: number; json?: unknown; headers?: Record<string, string> }
let answer: (path: string, n: number) => Answer = () => ({ status: 500 });
const calls: string[] = [];
let inFlight = 0;
let most = 0;
const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url ?? '');
  const token = /token/.test(path);
  if (!token) calls.push(path);
  most = Math.max(most, ++inFlight);
  const a: Answer = token ? { json: { access_token: 't', expires_in: 3600 } } : answer(path, calls.length);
  setTimeout(() => {
    inFlight--;
    res.writeHead(a.status ?? 200, { 'content-type': 'application/json', ...a.headers });
    res.end(JSON.stringify(a.json ?? { error: { message: 'made to fail' } }));
  }, 2);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
Object.assign(process.env, { GOOGLE_TOKEN_URL: `${base}/token`, GMAIL_API_URL: base, MICROSOFT_LOGIN_URL: base, MICROSOFT_GRAPH_URL: `${base}/graph` });

const { pool, withTx } = await import('../db.js');
const { seal } = await import('../secret-box.js');
const { syncMailbox } = await import('./sync.js');
type State = Parameters<typeof syncMailbox>[0];
after(async () => {
  server.close();
  await pool.end();
});

const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
let user = '';
before(async () => {
  if (skip) return;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  await pool.query(`insert into auth.mailbox_providers (provider, enabled, domains, google_key, google_client_id, google_client_email) values ('google', true, array[$1], $2, '1', 'svc@example.org')
    on conflict (provider) do update set enabled = true, domains = excluded.domains, google_key = excluded.google_key`,
    [domain, seal(JSON.stringify({ type: 'service_account', client_email: 'svc@example.org', private_key: privateKey, client_id: '1' }))]);
  await pool.query(`insert into auth.mailbox_providers (provider, enabled, domains, ms_tenant_id, ms_client_id, ms_client_secret) values ('microsoft', true, array[$1], '11111111-2222-3333-4444-555555555555', 'aaaaaaaa-2222-3333-4444-555555555555', $2)
    on conflict (provider) do update set enabled = true, domains = excluded.domains, ms_client_secret = excluded.ms_client_secret`,
    [`ms.${domain}`, seal('secret-value-123')]);
  user = (await withTx({ actor: 'system:test' }, (c) => c.query(`insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id`, [`User ${run}`]))).rows[0].id;
  await withTx({ actor: 'system:test' }, (c) => c.query(`insert into crm.pc_0010 (first_name, last_name, email) values ('Ana', $1, $2)`, [run, JSON.stringify([{ value: `ana@client-${run}.example` }])]));
});
let n = 0;
let box = '';
const start = async (provider: 'google' | 'microsoft', set: Record<string, string>) => {
  box = `sam${++n}@${provider === 'google' ? domain : `ms.${domain}`}`;
  await pool.query('insert into auth.mailbox_sync (provider, mailbox, user_id, gmail_history_id, ms_inbox_delta, ms_sent_delta) values ($1, $2, $3, $4, $5, $6)',
    [provider, box, user, set.gmail ?? null, set.inbox ?? null, set.sent ?? null]);
};
const state = () => one('select * from auth.mailbox_sync where mailbox = $1', [box]) as Promise<State & { last_error: string | null; wait: number; next_read_at: Date | null; logged_count: number }>;
const poll = async () => syncMailbox(await state(), 'all');
const logged = async (tag: string) => (await pool.query(`select subject, count(*)::int as n from crm.pc_0031 where subject like $1 group by 1`, [`${run} ${tag} %`])).rows as { subject: string; n: number }[];
const everyOnce = async (tag: string, count: number) => {
  const got = await logged(tag);
  assert.deepEqual(got.filter((r) => r.n !== 1), []);
  assert.equal(got.length, count);
};
beforeEach(() => { calls.length = 0; most = 0; });

// A Gmail mailbox with count new messages, one per history record (ids 101...).
const gmail = (tag: string, count: number, extra: (path: string, n: number) => Answer | null = () => null) => (path: string, k: number): Answer => {
  const special = extra(path, k);
  if (special) return special;
  const url = new URL(path, base);
  if (path.includes('/history')) {
    const from = Number(url.searchParams.get('startHistoryId')), page = Number(url.searchParams.get('pageToken') ?? 0);
    const ids = Array.from({ length: count }, (_, i) => 101 + i).filter((id) => id > from).slice(page * 100);
    return { json: { historyId: String(100 + count), history: ids.slice(0, 100).map((id) => ({ id: String(id), messagesAdded: [{ message: { id: `${tag}${id}`, labelIds: ['INBOX'] } }] })), ...(ids.length > 100 ? { nextPageToken: String(page + 1) } : {}) } };
  }
  const id = /\/messages\/([^?]+)/.exec(path)![1];
  const headers = Object.entries({ From: `Ana <ana@client-${run}.example>`, To: box, Subject: `${run} ${tag} ${id}`, 'Message-ID': `<${run}-${id}@client.example>` }).map(([name, value]) => ({ name, value }));
  return { json: { id, labelIds: ['INBOX'], internalDate: String(Date.now()), payload: { headers, mimeType: 'text/plain', body: { data: Buffer.from('hello').toString('base64url') } } } };
};
const fetched = () => calls.filter((c) => c.includes('/messages/')).length;

test('Gmail: a read that is cut off again and again goes on where it stopped', { skip }, async () => {
  await start('google', { gmail: '100' });
  answer = gmail('cut', 60, (path, k) => (path.includes('/messages/') && k % 17 === 0 ? { status: 503 } : null));
  let polls = 0;
  while ((await poll()).error && ++polls < 30);
  await everyOnce('cut', 60);
  assert.equal((await state()).gmail_history_id, '160');
  assert.equal((await state()).gmail_place, null);
  // a few on their way are fetched again, never the whole read
  assert.ok(polls > 1 && fetched() < 60 + (polls + 1) * 6, `${fetched()} fetched in ${polls} polls`);
  assert.ok(most <= 5, `${most} at once`);
});

test('Gmail: after 429, or 403 for its limits, it waits as long as asked and fetches fewer at once', { skip }, async () => {
  const wait = async () => Number((await one('select extract(epoch from next_read_at - now()) as s from auth.mailbox_sync where mailbox = $1', [box])).s);
  await start('google', { gmail: '100' });
  answer = gmail('limit', 30, (path) => (path.includes('limit120?') ? { status: 429, headers: { 'retry-after': '120' } } : null));
  assert.ok((await poll()).error);
  assert.equal((await logged('limit')).length, 19);
  assert.equal((await state()).gmail_place, '119');
  assert.ok(await wait() > 110 && await wait() <= 120);
  answer = gmail('limit', 30, (path) => (path.includes('limit125?') ? { status: 403, json: { error: { message: 'slow down', errors: [{ reason: 'userRateLimitExceeded' }] } } } : null));
  most = 0;
  assert.ok((await poll()).error);
  assert.ok(most <= 2, `${most} at once`);
  assert.ok(await wait() > 280 && await wait() <= 300);
  assert.equal((await one('select needs_reconsent as r from auth.mailbox_sync where mailbox = $1', [box])).r, false);
  answer = gmail('limit', 30);
  assert.equal((await poll()).error, null);
  assert.equal((await state()).next_read_at, null);
  await everyOnce('limit', 30);
});

test('Gmail: more than 500 new emails are read in the next reads, none left out', { skip }, async () => {
  await start('google', { gmail: '100' });
  answer = gmail('many', 1130);
  for (const [want, more] of [[500, true], [1000, true], [1130, false]] as const) {
    assert.equal((await poll()).error, null);
    assert.equal((await logged('many')).length, want);
    assert.equal((await state()).next_read_at !== null, more);
  }
  await everyOnce('many', 1130);
  assert.equal(fetched(), 1130);
  assert.equal((await state()).last_error, null);
});

test('Gmail: a place it no longer takes falls back to where the read began', { skip }, async () => {
  await start('google', { gmail: '100' });
  await pool.query(`update auth.mailbox_sync set gmail_place = '110' where mailbox = $1`, [box]);
  answer = gmail('back', 20, (path) => (path.includes('startHistoryId=110') ? { status: 404 } : null));
  assert.equal((await poll()).error, null);
  await everyOnce('back', 20);
  assert.equal((await state()).last_error, null);
});

test('a message the database refuses is left out after 5 tries, and the mail after it is logged', { skip }, async (t) => {
  t.mock.method(console, 'error', () => undefined);
  await start('google', { gmail: '100' });
  // a zero character cannot be stored
  answer = gmail('refused', 6, (path) => {
    if (!path.includes('/messages/refused103')) return null;
    const a = gmail('refused', 6)(path, 0) as { json: { payload: { headers: { name: string; value: string }[] } } };
    a.json.payload.headers.find((h) => h.name === 'Subject')!.value += '\u0000';
    return a;
  });
  for (let i = 0; i < 4; i++) assert.ok((await poll()).error);
  assert.equal((await logged('refused')).length, 2);
  assert.equal((await poll()).error, null);
  assert.match((await state()).last_error!, /1 email could not be logged and was left out/);
  await everyOnce('refused', 5);
});

// Microsoft: pages of 50 per folder, behind opaque links.
const graph = (tag: string, counts: Record<string, number>, extra: (path: string, n: number) => Answer | null = () => null) => (path: string, k: number): Answer => {
  const special = extra(path, k);
  if (special) return special;
  if (path.includes('internetMessageHeaders')) return { json: { internetMessageHeaders: [] } };
  const m = /\/delta-(inbox|sentitems)\/(\d+)/.exec(path);
  if (!m) return { status: 500 };
  const [folder, page] = [m[1], Number(m[2])];
  const value = Array.from({ length: counts[folder] }, (_, i) => `${folder}${i}`).slice(page * 50, page * 50 + 50).map((id) => ({
    id, internetMessageId: `<${run}-${tag}-${id}@x.example>`, subject: `${run} ${tag} ${id}`, receivedDateTime: new Date().toISOString(), sentDateTime: new Date().toISOString(), body: { contentType: 'text', content: 'x' },
    from: { emailAddress: { address: folder === 'inbox' ? `ana@client-${run}.example` : box } }, toRecipients: [{ emailAddress: { address: folder === 'inbox' ? box : `ana@client-${run}.example` } }]
  }));
  const last = (page + 1) * 50 >= counts[folder];
  return { json: { value, [last ? '@odata.deltaLink' : '@odata.nextLink']: `${base}/graph/delta-${folder}/${last ? 999 : page + 1}` } };
};
const links = { inbox: `${base}/graph/delta-inbox/0`, sent: `${base}/graph/delta-sentitems/0` };
const pages = (folder: string, page: number) => calls.filter((c) => c.endsWith(`/delta-${folder}/${page}`)).length;

test('Microsoft: a read goes on at the page it stopped in, and a finished folder is not read again', { skip }, async () => {
  await start('microsoft', links);
  let broken = true;
  answer = graph('page', { inbox: 120, sentitems: 60 }, (path) => (broken && path.endsWith('/delta-inbox/2') ? { status: 429, headers: { 'retry-after': '30' } } : null));
  assert.ok((await poll()).error);
  assert.match((await state()).ms_inbox_place!, /delta-inbox\/2$/);
  assert.ok((await state()).next_read_at);
  broken = false;
  answer = graph('page', { inbox: 120, sentitems: 60 }, (path) => (!broken && path.endsWith('/delta-sentitems/1') ? { status: 503 } : null));
  assert.ok((await poll()).error);
  assert.match((await state()).ms_inbox_delta!, /delta-inbox\/999$/);
  answer = graph('page', { inbox: 120, sentitems: 60 });
  calls.length = 0;
  assert.equal((await poll()).error, null);
  assert.equal(pages('inbox', 0) + pages('inbox', 1) + pages('inbox', 2) + pages('sentitems', 0), 0);
  await everyOnce('page', 180);
  assert.equal((await state()).ms_sent_place, null);
});

test('Microsoft: more than 500 in a folder go on in the next read; an expired page link falls back to the delta link', { skip }, async () => {
  await start('microsoft', links);
  answer = graph('lots', { inbox: 730, sentitems: 10 });
  assert.equal((await poll()).error, null);
  assert.equal((await logged('lots')).length, 510);
  assert.ok((await state()).next_read_at);
  for (const status of [400, 410]) {
    answer = graph('lots', { inbox: 730, sentitems: 10 }, (path) => (path.endsWith('/delta-inbox/10') && pages('inbox', 0) < 2 ? { status, json: { error: { message: 'syncStateNotFound' } } } : null));
    await pool.query('update auth.mailbox_sync set ms_inbox_place = $2 where mailbox = $1', [box, `${base}/graph/delta-inbox/10`]);
    calls.length = 0;
    await poll();
  }
  for (let i = 0; i < 4 && (await state()).next_read_at; i++) await poll();
  await everyOnce('lots', 740);
  assert.equal((await state()).last_error, null);
});
