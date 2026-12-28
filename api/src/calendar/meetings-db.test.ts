import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { CalendarEvent } from './providers.js';

// Which events of a calendar are worth marking, against a real database:
// never one markEvent would have done something with left out. Needs
// PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh): it
// leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
const run = `z${process.pid}${Date.now().toString(36)}`;
const HOUR = 3600_000;

interface Item { id: string; who: string; at?: number; updated?: number; status?: string; declined?: boolean; day?: boolean }
let items: Item[] = [];
const iso = (ms: number) => new Date(ms).toISOString();
const google = (e: Item) => ({
  id: `${e.id}-${run}`, iCalUID: `${e.id}@${run}`, status: e.status ?? 'confirmed', summary: `Meeting ${e.id}`, updated: iso(e.updated ?? Date.now() - 6 * HOUR),
  start: e.day ? { date: iso(Date.now()).slice(0, 10) } : { dateTime: iso(e.at ?? Date.now() + HOUR) }, end: e.day ? { date: iso(Date.now() + 24 * HOUR).slice(0, 10) } : { dateTime: iso((e.at ?? Date.now() + HOUR) + HOUR / 2) },
  organizer: { email: `sam@${run}.example.org` }, attendees: [{ email: e.who }, { email: `sam@${run}.example.org`, self: true, responseStatus: e.declined ? 'declined' : 'accepted' }]
});
const server = createServer((req, res) => {
  const url = new URL(req.url!, 'http://x');
  const since = Date.parse(url.searchParams.get('updatedMin') ?? '') || 0;
  const list = items.map(google).filter((e) => Date.parse(e.updated) >= since && Date.parse(e.start.dateTime ?? iso(Date.now())) < Date.parse(url.searchParams.get('timeMax') ?? ''));
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url!.includes('token') ? { access_token: 't', expires_in: 3600 } : { items: list }));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
Object.assign(process.env, { GOOGLE_TOKEN_URL: `${base}/token`, GOOGLE_CALENDAR_API_URL: base });

const { pool, withTx } = await import('../db.js');
const { seal } = await import('../secret-box.js');
const { markEvent, syncCalendar, worthMarking } = await import('./meetings.js');
type Row = Parameters<typeof syncCalendar>[0];
after(async () => {
  server.close();
  await pool.end();
});

let id = '';
const conn = async () => (await pool.query('select *, id::text as id from auth.calendar_connections where id = $1', [id])).rows[0] as Row;
const contact = (email: string) => withTx({ actor: 'system:test' }, (c) => c.query(`insert into crm.pc_0010 (first_name, last_name, email) values ('C', $1, $2) returning pc_0010_id as id`, [run, JSON.stringify([{ value: email }])]));
const marked = async () => (await pool.query(`select calendar_event_id as id from crm.pc_0030 where calendar_event_key like $1 order by 1`, [`%${run}%`])).rows.map((r) => (r.id as string).split('-')[0]);
const who = (n: string) => `${n}-${run}@client.example`;

before(async () => {
  if (skip) return;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  await pool.query(`insert into auth.mailbox_providers (provider, enabled, domains, calendar_enabled, google_key, google_client_id, google_client_email) values ('google', true, array[$1], true, $2, '1', 'svc@example.org')
    on conflict (provider) do update set enabled = true, calendar_enabled = true, domains = excluded.domains, google_key = excluded.google_key`,
    [`${run}.example.org`, seal(JSON.stringify({ type: 'service_account', client_email: 'svc@example.org', private_key: privateKey, client_id: '1' }))]);
  const user = (await withTx({ actor: 'system:test' }, (c) => c.query(`insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id`, [`User ${run}`]))).rows[0].id;
  id = (await pool.query(`insert into auth.calendar_connections (user_id, provider, provider_subject, email, via_service, status) values ($1, 'google', $2, $3, true, 'active') returning id::text as id`,
    [user, `service:sam@${run}.example.org`, `sam@${run}.example.org`])).rows[0].id;
});

test('new contacts: their meetings are marked, unchanged ones are left alone, and nothing new is missed', { skip }, async (t) => {
  await contact(who('ana'));
  await pool.query('delete from auth.calendar_lookback');
  const far = Date.now() + 60 * 24 * HOUR + 10_000;
  items = [{ id: 'a1', who: who('ana') }, { id: 'a2', who: who('ana') }, { id: 'b1', who: who('ben') }, { id: 'x1', who: who('nobody') }, { id: 'late', who: who('ana'), at: far }];
  assert.deepEqual(await syncCalendar(await conn(), true, true), { logged: 2, error: null });
  assert.ok((await conn()).every_event_at);

  // someone changed a marked meeting's name here; Ben becomes a contact
  await withTx({ actor: 'system:test' }, (c) => c.query(`update crm.pc_0030 set name = 'Mine' where calendar_event_key = $1`, [`a1@${run}`]));
  await contact(who('ben'));
  const connect = pool.connect.bind(pool) as (cb?: unknown) => Promise<unknown>;
  let transactions = 0;
  const m = t.mock.method(pool, 'connect', (cb?: unknown) => { if (!cb) transactions++; return connect(cb); });
  assert.deepEqual(await syncCalendar(await conn(), true, false), { logged: 1, error: null });
  m.mock.restore();
  assert.equal(transactions, 1);
  assert.deepEqual(await marked(), ['a1', 'a2', 'b1']);
  assert.equal((await pool.query(`select name from crm.pc_0030 where calendar_event_key = $1`, [`a1@${run}`])).rows[0].name, 'Mine');

  // an old event that only now came into the 60 days is marked by the same kind of read
  items[4].at = Date.now() + 60 * 24 * HOUR - 60_000;
  await pool.query(`update auth.calendar_connections set synced_until = now() - interval '1 hour' where id = $1`, [id]);
  assert.deepEqual(await syncCalendar(await conn(), true, false), { logged: 1, error: null });
  assert.deepEqual(await marked(), ['a1', 'a2', 'b1', 'late']);

  // a change since the last read is taken
  items[1] = { ...items[1], status: 'cancelled', updated: Date.now() };
  await syncCalendar(await conn(), false);
  assert.equal((await pool.query(`select status[1] as s from crm.pc_0030 where calendar_event_key = $1`, [`a2@${run}`])).rows[0].s, 'cancelled');
});

test('every event left out is one marking would have skipped', { skip }, async () => {
  await contact(who('eve'));
  const people = [who('ana'), who('eve'), who('nobody'), `colleague@${run}.example.org`, `  ${who('eve').toUpperCase()} `, 'not an address'];
  const pick = <T>(l: T[]) => l[Math.floor(Math.random() * l.length)];
  const events: CalendarEvent[] = Array.from({ length: 300 }, (_, i) => ({
    id: pick([`r${i}-${run}`, `a1-${run}`, `b1-${run}`]), key: pick([`r${i}@${run}`, `r${i}@${run}`, `a1@${run}`]), cancelled: Math.random() < 0.2, title: `R${i}`, description: '', location: null,
    start: Math.random() < 0.1 ? null : new Date(Date.now() + HOUR), end: Math.random() < 0.1 ? null : new Date(Date.now() + 2 * HOUR), organizer: pick([null, ...people]),
    attendees: Array.from({ length: Math.floor(Math.random() * 3) }, () => ({ email: pick(people) })) as CalendarEvent['attendees'], selfDeclined: Math.random() < 0.2, joinUrl: null, updated: new Date()
  }));
  const ctx = { conn: await conn(), internal: [`${run}.example.org`], now: new Date() };
  const keep = new Set(await worthMarking(ctx, events));
  assert.ok(keep.size > 20 && keep.size < 290);
  for (const ev of events.filter((e) => !keep.has(e))) assert.equal(await markEvent(ctx, ev), 'skipped');
});
