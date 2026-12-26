import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';

// The visitor's cancel link, down to the database. Needs PCRM_TEST_DB=1 and a
// throwaway migrated database (db/test-local.sh): it leaves rows behind. Google
// and Zoom are never called: fetch is replaced.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.MASTER_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
process.env.CORS_ORIGINS = 'https://crm.example.com';
const { pool } = await import('../db.js');
const { ApiError } = await import('../errors.js');
const { bookingRoutes } = await import('../routes/booking.js');
const { seal } = await import('../secret-box.js');

const app = Fastify();
app.setErrorHandler((err, _req, reply) => {
  if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code, message: err.message });
  return reply.code(500).send({ message: (err as Error).message });
});
let calls: string[] = [];
// what Google answers about the host's calendar
let busy: { start: string; end: string }[] = [];
let events: Record<string, unknown>[] = [];
const realFetch = globalThis.fetch;
before(async () => {
  if (skip) return;
  await app.register(bookingRoutes);
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (/token/.test(u)) return Response.json({ access_token: 'x', expires_in: 3600 });
    if (u.endsWith('/freeBusy')) return Response.json({ calendars: { primary: { busy } } });
    if ((init?.method ?? 'GET') === 'GET' && u.includes('/events')) {
      if (u.includes('/events?')) return Response.json({ items: events });
      const found = events.find((e) => u.endsWith(`/events/${e.id}`));
      return found ? Response.json(found) : Response.json({ error: { message: 'Not Found' } }, { status: 404 });
    }
    calls.push(`${init?.method ?? 'GET'} ${u}`);
    if (init?.method === 'POST' && u.includes('/events')) return Response.json({ id: 'made-event' });
    if (init?.method === 'POST' && u.endsWith('/meetings')) return Response.json({ id: 12345678901, join_url: 'https://example.zoom.us/j/12345678901' }, { status: 201 });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  await pool.end();
});

const connect = async (user: string, email: string) => (await pool.query(
  `insert into auth.calendar_connections (user_id, provider, provider_subject, email, refresh_token_enc)
   values ($1, 'google', $2, $3, $4) returning id::text as id`, [user, randomUUID(), email, seal('refresh')])).rows[0].id as string;
const zoomAccount = (id: string) => pool.query(
  "update auth.meeting_settings set zoom_enabled = true, zoom_account_id = $1, zoom_client_id = 'c', zoom_client_secret = $2", [id, seal('s')]);

// as an older version made it: only on the call, with no binding
async function booking(o: { zoom?: boolean } = {}) {
  const key = randomBytes(32).toString('base64url');
  const event = randomUUID();
  const zoom = String(Math.floor(Math.random() * 9e10) + 1e10);
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('crm.actor', 'public', true), set_config('crm.source', 'booking_page', true)");
    const user = (await c.query("insert into crm.pc_0000 (name) values ('Host') returning pc_0000_id as id")).rows[0].id as string;
    await c.query('commit');
    const email = `${user}@example.com`;
    const conn = await connect(user, email);
    await c.query('begin');
    await c.query("select set_config('crm.actor', 'public', true), set_config('crm.source', 'booking_page', true)");
    const call = (await c.query(
      `insert into crm.pc_0030 (name, call_type, status, started_at, ended_at, owner, calendar_connection_id, calendar_provider, calendar_event_id, manage_key, meeting_platform, external_meeting_id)
       values ('Booked', '{meeting}', '{scheduled}', now() + interval '2 days', now() + interval '2 days 1 hour', array[$1], $2, 'google', $3, $4, $5, $6) returning pc_0030_id as id`,
      [user, conn, event, key, o.zoom ? ['zoom'] : null, o.zoom ? zoom : null])).rows[0].id as string;
    await c.query('commit');
    return { key, event, zoom, user, email, conn, call };
  } finally {
    c.release();
  }
}
const cancel = (key: string) => app.inject({ method: 'POST', url: `/v1/public/booking/manage/${key}/cancel`, payload: {}, headers: { origin: 'https://crm.example.com' } });
const change = async (call: string, set: string, args: unknown[] = []) => {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('crm.actor', 'user:0000000001', true), set_config('crm.source', 'api', true)");
    await c.query(`update crm.pc_0030 set ${set} where pc_0030_id = $1`, [call, ...args]);
    await c.query('commit');
  } finally {
    c.release();
  }
};

test('an existing Zoom booking link cancels its own event and meeting', { skip }, async () => {
  await zoomAccount('acc1');
  const b = await booking({ zoom: true });
  assert.equal((await app.inject(`/v1/public/booking/manage/${b.key}`)).statusCode, 200);
  calls = [];
  const r = await cancel(b.key);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes(`/events/${b.event}`));
  assert.ok(calls[1].endsWith(`/meetings/${b.zoom}`));
});

test('fields changed on the call do not redirect the link, and a new owner does not break it', { skip }, async () => {
  const [b, other] = [await booking({ zoom: true }), await booking()];
  await change(b.call, 'calendar_event_id = $2, calendar_connection_id = $3, external_meeting_id = $4, owner = array[$5]', [other.event, other.conn, '99999999999', other.user]);
  calls = [];
  const r = await cancel(b.key);
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(calls[0].includes(`/events/${b.event}`));
  assert.ok(calls[1].endsWith(`/meetings/${b.zoom}`));
});

test('a calendar disconnected and connected again still works', { skip }, async () => {
  const b = await booking();
  assert.equal((await app.inject(`/v1/public/booking/manage/${b.key}`)).statusCode, 200);
  await pool.query('delete from auth.calendar_connections where id = $1', [b.conn]);
  assert.equal((await app.inject(`/v1/public/booking/manage/${b.key}`)).statusCode, 200);
  assert.equal((await cancel(b.key)).statusCode, 503);
  await connect(b.user, b.email);
  calls = [];
  const r = await cancel(b.key);
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(calls[0].includes(`/events/${b.event}`));
});

test('another Zoom account connected since is not asked about the meeting', { skip }, async () => {
  await zoomAccount('acc1');
  const b = await booking({ zoom: true });
  assert.equal((await app.inject(`/v1/public/booking/manage/${b.key}`)).statusCode, 200);
  await zoomAccount('acc2');
  calls = [];
  assert.equal((await cancel(b.key)).statusCode, 200);
  assert.equal(calls.length, 1);
});

test('a new Zoom booking can be moved and cancelled with its link', { skip }, async () => {
  const { withTx } = await import('../db.js');
  const { createRecord, updateRecord } = await import('../records.js');
  const { getObject } = await import('../registry.js');
  const admin = { keyId: null, name: 'test', userId: null, actor: 'system:test', scopes: new Set(['admin'] as const), permissions: null };
  const make = async (object: string, props: Record<string, unknown>) => {
    const obj = await getObject(object);
    return withTx({ principal: admin }, (c) => createRecord(c, obj, admin, props));
  };
  await zoomAccount('acc1');
  const user = (await booking()).user;
  const form = await make('forms', {
    name: 'Book', status: 'published',
    definition: JSON.stringify({ fields: [{ name: 'email', label: 'Email', type: 'text', required: true, property: { object: 'contacts', name: 'email' } }] })
  });
  const day = [['00:00', '24:00']];
  const key = `intro-${randomBytes(6).toString('hex')}`;
  const pageId = await make('booking_pages', {
    name: 'Intro', slug: key, host: user, duration_minutes: 30, timezone: 'UTC', location_type: 'zoom', form_after_id: form, min_notice_minutes: 0, max_days_ahead: 30,
    availability: JSON.stringify({ weekly: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }, overrides: [] })
  });
  const pages = await getObject('booking_pages');
  await withTx({ principal: admin }, (c) => updateRecord(c, pages, admin, pageId, { status: 'published' }));
  const open = await app.inject(`/v1/public/booking/${key}/slots`);
  assert.equal(open.statusCode, 200, open.body);
  const { slots } = open.json();
  const headers = { origin: 'https://crm.example.com' };

  calls = [];
  const booked = await app.inject({
    method: 'POST', url: `/v1/public/booking/${key}/book`, headers,
    payload: { start: slots[20], after: { values: { contact_email: `${randomUUID()}@client.example` } }, _elapsed: 60_000 }
  });
  assert.equal(booked.statusCode, 201, booked.body);
  assert.equal(booked.json().meeting_url, 'https://example.zoom.us/j/12345678901');
  const { rows: [call] } = await pool.query(
    `select c.pc_0030_id as id, c.manage_key, c.meeting_platform[1] as platform, c.external_meeting_id as zoom, c.calendar_event_id as event, c.calendar_provider as provider,
       c.logged_via[1] as via, b.zoom_id, b.event_id, b.zoom_account_id
     from crm.pc_0030 c join auth.call_provider_bindings b on b.call_id = c.pc_0030_id where c.owner = array[$1] and c.calendar_event_id = 'made-event'`, [user]);
  const { id, manage_key: link, ...kept } = call;
  assert.deepEqual(kept, {
    platform: 'zoom', zoom: '12345678901', event: 'made-event', provider: 'google', via: 'booking', zoom_id: '12345678901', event_id: 'made-event', zoom_account_id: 'acc1'
  });

  calls = [];
  const moved = await app.inject({ method: 'POST', url: `/v1/public/booking/manage/${link}/reschedule`, headers, payload: { start: slots[60] } });
  assert.equal(moved.statusCode, 200, moved.body);
  assert.ok(calls.some((c) => c.startsWith('PATCH') && c.includes('/events/made-event')));
  assert.ok(calls.some((c) => c.startsWith('PATCH') && c.endsWith('/meetings/12345678901')));
  assert.equal((await pool.query('select started_at from crm.pc_0030 where pc_0030_id = $1', [id])).rows[0].started_at.toISOString(), slots[60]);

  // moving it again: its own time is free, another event at that time is not
  const at = (i: number) => new Date(new Date(slots[60]).getTime() + i * 60_000).toISOString();
  const event = (id: string, from: number, to: number, more = {}) =>
    ({ id, iCalUID: `${id}@google.com`, status: 'confirmed', start: { dateTime: at(from) }, end: { dateTime: at(to) }, ...more });
  const own = event('made-event', 0, 30);
  const open60 = async () => {
    const r = await app.inject(`/v1/public/booking/manage/${link}/slots`);
    assert.equal(r.statusCode, 200, r.body);
    return (r.json().slots as string[]).includes(slots[60]);
  };
  let visitor = 0; // the limit is per address
  const look = async (list: Record<string, unknown>[], range = [0, 30]) => {
    events = list;
    busy = [{ start: at(range[0]), end: at(range[1]) }];
    const r = await app.inject({ method: 'POST', url: `/v1/public/booking/manage/${link}/reschedule`, headers, payload: { start: slots[60] }, remoteAddress: `10.0.0.${++visitor}` });
    return r.statusCode;
  };
  assert.equal(await look([own]), 200);
  assert.equal(await open60(), true);
  assert.equal(await look([own, event('declined', 0, 30, { attendees: [{ email: 'h@example.com', self: true, responseStatus: 'declined' }] })]), 200);
  assert.equal(await look([own, event('free', 0, 30, { transparency: 'transparent' })]), 200);
  assert.equal(await look([own, event('dentist', 0, 30)]), 409);
  assert.equal(await look([own, { id: 'away', start: { date: at(0).slice(0, 10) }, end: { date: at(1440).slice(0, 10) } }]), 409);
  // the host moved the event in the calendar: the old time is taken by something else
  assert.equal(await look([event('made-event', 300, 330), event('dentist', 0, 30)]), 409);
  // the event is gone from the calendar: nothing is left out
  assert.equal(await look([]), 409);
  [events, busy] = [[], []];

  calls = [];
  const cancelled = await cancel(link);
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.equal(calls.length, 2);
});
