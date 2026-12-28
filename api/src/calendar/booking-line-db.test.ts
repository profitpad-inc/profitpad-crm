import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';

// Bookings wait in line for the calendar, not the rest of the CRM. The parts
// with a database need PCRM_TEST_DB=1 and a throwaway migrated one
// (db/test-local.sh): they leave rows behind. Google is never called: fetch is replaced.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.PGPOOL_MAX = '8';
process.env.MASTER_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
process.env.CORS_ORIGINS = 'https://crm.example.com';
const { pool, withTx } = await import('../db.js');
const { ApiError } = await import('../errors.js');
const { seal } = await import('../secret-box.js');
const { bookingLine, bookingPlaces } = await import('./booking-line.js');
const { bookingRoutes } = await import('../routes/booking.js');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const run = `b${process.pid}${Date.now().toString(36)}`;
const realFetch = globalThis.fetch;
const app = Fastify({ trustProxy: true, forceCloseConnections: true });
app.setErrorHandler((err, _req, reply) => (err instanceof ApiError ? reply.code(err.status).send({ message: err.message }) : reply.code(500).send({ message: (err as Error).message })));
let slow = 0;
let inside = 0;
let most = 0;
let events = 0;
let base = '';
const HOSTS = 24;
before(async () => {
  if (skip) return;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (/token/.test(String(url))) return Response.json({ access_token: 'x', expires_in: 3600 });
    most = Math.max(most, ++inside);
    await sleep(slow);
    inside--;
    if (String(url).endsWith('/freeBusy')) return Response.json({ calendars: { primary: { busy: [] } } });
    if (init?.method === 'POST') { events++; return Response.json({ id: randomUUID() }); }
    return init?.method ? new Response(null, { status: 204 }) : Response.json({ items: [] });
  }) as typeof fetch;
  await app.register(bookingRoutes);
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const id = async (sql: string, params: unknown[]) => String((await withTx({ actor: 'system:test' }, (c) => c.query(sql, params))).rows[0].id);
  const form = await id("insert into crm.pc_0052 (name, slug, status, definition) values ($1, $1, '{published}', $2) returning pc_0052_id as id", [run, JSON.stringify({
    fields: [{ name: 'contact_email', label: 'Email', type: 'text', format: 'email', required: true, property: { object: 'contacts', name: 'email' } }], submit_label: 'Send', success_message: 'Thanks'
  })]);
  const weekly = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['00:00', '23:30']]]));
  for (let i = 0; i < HOSTS; i++) {
    const host = await id('insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id', [`Host ${i} ${run}`]);
    await pool.query("insert into auth.calendar_connections (user_id, provider, provider_subject, email, refresh_token_enc) values ($1, 'google', $2, $3, $4)", [host, randomUUID(), `${host}@example.com`, seal('refresh')]);
    await id("insert into crm.pc_0054 (name, slug, status, host, duration_minutes, timezone, max_days_ahead, availability, form_after_id) values ($1, $1, '{published}', array[$2], 30, 'UTC', 60, $3, $4) returning pc_0054_id as id",
      [`${run}-${i}`, host, JSON.stringify({ weekly }), form]);
  }
});
after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  await pool.end();
});

let n = 0;
const at = (days: number) => new Date(Math.ceil(Date.now() / 86400000) * 86400000 + days * 86400000 + 36000000).toISOString();
const post = async (path: string, body: object, signal?: AbortSignal) => {
  n++;
  const res = await realFetch(`${base}/v1/public/booking/${path}`, {
    method: 'POST', signal, body: JSON.stringify(body), headers: { origin: 'https://crm.example.com', 'content-type': 'application/json', 'x-forwarded-for': `10.7.0.${n % 250}` }
  });
  return { status: res.status, body: await res.json() as { manage_url: string; message: string } };
};
const book = (host: number, start: string, signal?: AbortSignal) =>
  post(`${run}-${host}/book`, { start, after: { values: { contact_email: `v${n}.${run}@example.com` } }, _elapsed: 9000 }, signal);
const stored = async (start: string) => Number((await pool.query(
  "select count(*) from crm.pc_0030 where started_at = $1 and status = '{scheduled}' and name like $2", [start, `${run}-%`])).rows[0].count);

test('places: eight, and never more than half of the pool', () => {
  assert.deepEqual([200, 20, 16, 10, 5, 2, 1].map(bookingPlaces), [8, 8, 8, 5, 2, 1, 1]);
});

test('the line: in order, a clear answer after waiting too long, and leaving it', async () => {
  const line = bookingLine(1, 60);
  const browser = () => Object.assign(new EventEmitter(), { destroyed: false }) as never;
  const done: string[] = [];
  let finish = () => undefined as void;
  const first = line(browser(), '', () => new Promise<void>((r) => { finish = r; }));
  const left = browser() as unknown as EventEmitter;
  const leaving = line(left as never, '', async () => { done.push('left'); });
  const late = line(browser(), 'nothing was booked', async () => { done.push('late'); });
  left.emit('close');
  await assert.rejects(leaving, { status: 503 });
  await assert.rejects(late, (e: Error & { status: number }) => e.status === 503 && /nothing was booked/.test(e.message) && /try again/.test(e.message));
  const next = ['a', 'b', 'c'].map((x) => line(browser(), '', async () => { done.push(x); if (x === 'b') throw new Error('b failed'); }));
  const all = Promise.allSettled(next);
  finish();
  await first;
  assert.deepEqual((await all).map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.deepEqual(done, ['a', 'b', 'c']);
  // one that is gone before it starts, and the place is still there
  await assert.rejects(line(Object.assign(new EventEmitter(), { destroyed: true }) as never, '', async () => undefined));
  assert.equal(await line(browser(), '', async () => 'ok'), 'ok');
  assert.equal(left.listenerCount('close'), 0);
});

test('24 bookings at once with a slow calendar on a small pool: half of it stays free', { skip }, async () => {
  slow = 200;
  most = 0;
  const start = at(2);
  let worst = 0;
  let on = true;
  const others = (async () => {
    while (on) {
      const s = Date.now();
      await pool.query('select 1');
      worst = Math.max(worst, Date.now() - s);
      await sleep(10);
    }
  })();
  const all = await Promise.all(Array.from({ length: HOSTS }, (_, i) => book(i, start)));
  on = false;
  await others;
  assert.deepEqual(all.map((r) => r.status), Array(HOSTS).fill(201));
  assert.equal(await stored(start), HOSTS);
  assert.ok(most <= 4, `${most} at once`);
  assert.ok(worst < 150, `another request waited ${worst} ms`);
});

test('ten people for one time: one gets it, moves and cancels in the same line', { skip }, async () => {
  slow = 20;
  events = 0;
  const start = at(3);
  const all = await Promise.all(Array.from({ length: 10 }, () => book(0, start)));
  assert.deepEqual(all.map((r) => r.status).sort(), [201, ...Array(9).fill(409)]);
  assert.deepEqual([await stored(start), events], [1, 1]);
  const key = all.find((r) => r.status === 201)!.body.manage_url.split('#manage/')[1];
  // a move to a time someone else books at that moment
  const to = at(4);
  const [moved, booked] = await Promise.all([post(`manage/${key}/reschedule`, { start: to }), book(0, to)]);
  assert.deepEqual([moved.status, booked.status].sort().join(), moved.status === 200 ? '200,409' : '201,409');
  assert.equal(await stored(to), 1);
  assert.equal((await post(`manage/${key}/cancel`, {})).status, 200);
  assert.equal(await stored(start), 0);
});

test('someone who leaves the line is not booked, and the next ones are', { skip }, async () => {
  slow = 300;
  const start = at(5);
  const four = [1, 2, 3, 4].map((h) => book(h, start));
  await sleep(100);
  const gone = new AbortController();
  const leaving = book(5, start, gone.signal);
  await sleep(50);
  const next = book(6, start);
  await sleep(50);
  gone.abort();
  await assert.rejects(leaving);
  assert.deepEqual((await Promise.all([...four, next])).map((r) => r.status), Array(5).fill(201));
  assert.equal(await stored(start), 5);
  // no connection kept by anyone
  assert.equal(pool.totalCount - pool.idleCount, 0);
});
