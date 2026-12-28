import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import Fastify from 'fastify';

// Address lookups for territory routing never keep a database connection
// waiting, and give the same routing as asking in the middle did. Needs
// PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh): it
// leaves rows behind. Google is never called: fetch is replaced.
const skip = process.env.PCRM_TEST_DB !== '1';
process.env.PGPOOL_MAX = '4';
process.env.MASTER_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
process.env.CORS_ORIGINS = 'https://crm.example.com';
const { pool, withTx } = await import('./db.js');
const { ApiError } = await import('./errors.js');
const { seal } = await import('./secret-box.js');
const { isLookupNeeded, lookUp, withTxAndLookups } = await import('./lookups.js');
const { createRecord } = await import('./records.js');
const { getObject } = await import('./registry.js');
const { routeRecord } = await import('./territories/service.js');
const { publicRoutes } = await import('./routes/public.js');
const { bookingRoutes } = await import('./routes/booking.js');
const { recordRoutes } = await import('./routes/records.js');
const { adminRoutes } = await import('./routes/admin.js');
const { importRecords } = await import('./records.js');
const { forgetAutoMaps } = await import('./territories/service.js');

const run = `l${process.pid}${Date.now().toString(36)}`;
const app = Fastify({ trustProxy: true });
app.setErrorHandler((err, _req, reply) => (err instanceof ApiError ? reply.code(err.status).send({ message: err.message }) : reply.code(500).send({ message: (err as Error).message })));

const held = () => pool.totalCount - pool.idleCount;
let slow = 0;
let maps: 'answer' | 'nothing' | 'refuse' | 'fail' = 'answer';
let asked: { text: string; held: number }[] = [];
let made: string[] = [];
const realFetch = globalThis.fetch;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let mapId = '';
let form = '';
let host = '';
before(async () => {
  if (skip) return;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.hostname === 'maps.googleapis.com') {
      asked.push({ text: u.searchParams.get('address') ?? u.searchParams.get('components') ?? '', held: held() });
      await sleep(slow);
      if (maps === 'fail') throw new Error('timed out');
      if (maps === 'refuse') return Response.json({ status: 'REQUEST_DENIED' });
      if (maps === 'nothing') return Response.json({ status: 'ZERO_RESULTS', results: [] });
      return Response.json({ status: 'OK', results: [{ geometry: { location: { lat: 30.2, lng: -97.7 }, location_type: 'ROOFTOP' }, address_components: [
        { types: ['administrative_area_level_2'], long_name: 'Travis County', short_name: 'Travis County' }, { types: ['administrative_area_level_1'], long_name: 'Texas', short_name: 'TX' }] }] });
    }
    if (/token/.test(String(url))) return Response.json({ access_token: 'x', expires_in: 3600 });
    if (u.pathname.endsWith('/freeBusy')) return Response.json({ calendars: { primary: { busy: [] } } });
    if (init?.method === 'POST' && u.pathname.includes('/events')) { made.push(String(url)); return Response.json({ id: randomUUID() }); }
    return Response.json({ items: [] });
  }) as typeof fetch;
  app.addHook('onRequest', async (req) => { req.principal = admin; });
  await app.register(recordRoutes);
  await app.register(adminRoutes);
  await app.register(publicRoutes);
  await app.register(bookingRoutes);
  await pool.query("update auth.address_settings set enabled = true, google_key = $1", [seal('key')]);
  const id = async (sql: string, params: unknown[]) => String((await withTx({ actor: 'system:test' }, (c) => c.query(sql, params))).rows[0].id);
  host = await id('insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id', [`Host ${run}`]);
  mapId = await id("insert into auth.territory_maps (name, object_type_id, key_property, reroute, unit) values ($1, 'pc_0010', 'address_postalcode', 'never', 'county') returning id", [run]);
  const q = (property: string) => ({ name: `contact_${property}`, label: property, type: 'text', required: false, property: { object: 'contacts', name: property } });
  form = await id("insert into crm.pc_0052 (name, slug, status, definition) values ($1, $1, '{published}', $2) returning pc_0052_id as id", [run, JSON.stringify({
    fields: [{ ...q('email'), format: 'email', required: true }, q('address_street_1'), q('address_city'), q('address_postalcode')],
    submit_label: 'Send', success_message: 'Thanks', routing: { map_id: mapId, booking: 'never' }
  })]);
  await pool.query(`insert into auth.calendar_connections (user_id, provider, provider_subject, email, refresh_token_enc) values ($1, 'google', $2, $3, $4)`,
    [host, randomUUID(), `${host}@example.com`, seal('refresh')]);
  const day = [['00:00', '23:30']];
  await id(`insert into crm.pc_0054 (name, slug, status, host, duration_minutes, timezone, max_days_ahead, availability, form_after_id)
    values ($1, $1, '{published}', array[$2], 30, 'UTC', 60, $3, $4) returning pc_0054_id as id`,
  [`${run}-page`, host, JSON.stringify({ weekly: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, day])) }), form]);
});
beforeEach(() => { slow = 0; maps = 'answer'; asked = []; made = []; });
after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  await pool.end();
});

const admin = { keyId: null, name: 'Test', scopes: new Set(['read', 'write', 'admin']), userId: null, actor: 'system:test', permissions: null } as never;
let n = 0;
const headers = () => ({ origin: 'https://crm.example.com', 'x-forwarded-for': `10.9.${Math.floor(++n / 250)}.${n % 250}` });
const answers = (street: string) => ({ contact_email: `p${++n}.${run}@example.com`, contact_address_street_1: street, contact_address_city: 'Austin', contact_address_postalcode: '78701' });
const send = (values: object) => app.inject({ method: 'POST', url: `/v1/public/forms/${run}/submissions`, headers: headers(), payload: { values, _elapsed: 9000 } });
const book = (start: Date, street: string) => app.inject({ method: 'POST', url: `/v1/public/booking/${run}-page/book`, headers: headers(), payload: { start: start.toISOString(), after: { values: answers(street) }, _elapsed: 9000 } });
const log = async (since: string) => (await pool.query(
  'select status, reason, matched_by, lat, lng, county, county_state, zip, address from auth.territory_assignments where map_id = $1 and id > $2 order by id', [mapId, since])).rows;
const last = async () => String((await pool.query('select coalesce(max(id), 0) as id from auth.territory_assignments')).rows[0].id);

test('a form with an address: asked once, with no connection held, stored once', { skip }, async () => {
  const from = await last();
  const values = answers(`1 First Street ${run}`);
  const r = await send(values);
  assert.equal(r.statusCode, 201, r.body);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].held, 0);
  const rows = await log(from);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].county, 'Travis County');
  assert.equal((await pool.query('select count(*)::int as n from crm.pc_0010 where to_jsonb(email)::text like $1', [`%${values.contact_email}%`])).rows[0].n, 1);
  assert.equal((await pool.query('select count(*)::int as n from crm.pc_0053 where submission_values::text like $1', [`%${values.contact_email}%`])).rows[0].n, 1);
});

test('routing is what asking in the middle gave, whatever Google answers', { skip }, async () => {
  for (const mode of ['answer', 'nothing', 'refuse', 'fail'] as const) {
    maps = mode;
    const zip = String(10000 + ++n);
    const principal = { keyId: null, name: 'Test', scopes: new Set(['read', 'write']), userId: null, actor: 'system:test', permissions: null } as never;
    const contact = async (tag: string) => withTx({ actor: 'system:test' }, async (c) => createRecord(c, await getObject('contacts'), principal, {
      email: `${tag}.${mode}.${run}@example.com`, address_street_1: `${tag} ${mode} ${run}`, address_city: 'Austin', address_postalcode: tag === 'old' ? zip : String(Number(zip) + 40000)
    }));
    const [a, b] = [await contact('old'), await contact('new')];
    let from = await last();
    await withTx({ actor: 'system:test' }, (c) => routeRecord(c, principal, mapId, a, 'form'));
    const inside = await log(from);
    const before = asked.length;
    from = await last();
    await withTxAndLookups({ actor: 'system:test' }, (c) => routeRecord(c, principal, mapId, b, 'form'));
    const outside = await log(from);
    assert.equal(asked.length - before, before, mode);
    assert.ok(asked.slice(before).every((x) => x.held === 0), mode);
    assert.ok(asked.slice(0, before).every((x) => x.held === 1), mode);
    const same = (rows: Record<string, unknown>[]) => rows.map(({ zip: _z, address: _a, ...r }) => r);
    assert.equal(outside.length, 1);
    assert.deepEqual(same(outside), same(inside), mode);
    asked = [];
  }
});

test('more slow lookups at once than connections: the rest of the CRM goes on', { skip }, async () => {
  slow = 1000;
  const started = Date.now();
  const all = Promise.all(Array.from({ length: 16 }, (_, i) => send(answers(`${i} Slow Street ${run}`))));
  await sleep(500);
  const s = Date.now();
  await pool.query('select 1');
  const wait = Date.now() - s;
  for (const r of await all) assert.equal(r.statusCode, 201, r.body);
  assert.ok(wait < 300, `another request waited ${wait} ms`);
  // four at a time, holding their connection, would take 4 seconds or more
  assert.ok(Date.now() - started < 3500, `${Date.now() - started} ms`);
});

test('a booking with an address: one event, one meeting, and two people cannot take one time', { skip }, async () => {
  const start = new Date(Math.ceil(Date.now() / 86400000) * 86400000 + 2 * 86400000 + 10 * 3600000);
  slow = 200;
  const both = await Promise.all([book(start, `1 Booked ${run}`), book(start, `2 Booked ${run}`)]);
  assert.deepEqual(both.map((r) => r.statusCode).sort(), [201, 409], both.map((r) => r.body).join());
  assert.equal(made.length, 1);
  assert.equal((await pool.query("select count(*)::int as n from crm.pc_0030 where owner = array[$1] and status = '{scheduled}' and started_at = $2", [host, start])).rows[0].n, 1);
  assert.ok(asked.length >= 1);
  maps = 'fail';
  const next = await book(new Date(start.getTime() + 3600000), `3 Booked ${run}`);
  assert.equal(next.statusCode, 201, next.body);
  assert.equal(made.length, 2);
});

test('a lookup swallowed on the way up, one after `settled`, and many of them', { skip }, async () => {
  let asks = 0;
  const ask = async (v: string) => { asks++; assert.equal(held(), 0); return v; };
  // caught by something that does not know it: still not committed without the answer
  await withTxAndLookups({ actor: 'system:test' }, async (c) => {
    const v = await lookUp('a', () => ask('found')).catch(() => 'missed');
    await c.query('insert into crm.pc_0000 (name) values ($1)', [`${v} ${run}`]);
  });
  assert.deepEqual((await pool.query("select name from crm.pc_0000 where name in ('found ' || $1, 'missed ' || $1)", [run])).rows, [{ name: `found ${run}` }]);
  assert.equal(asks, 1);
  // after settled: once, asked in place, never started again
  let runs = 0;
  await withTxAndLookups({ actor: 'system:test' }, async (_c, settled) => {
    runs++;
    settled();
    assert.equal(await lookUp('b', async () => held()), 1);
  });
  assert.equal(runs, 1);
  // no endless starting again
  runs = 0;
  const seen = await withTxAndLookups({ actor: 'system:test' }, async () => {
    runs++;
    const out: string[] = [];
    for (let i = 0; i < 9; i++) out.push(await lookUp(`k${i}`, async () => `v${i}`));
    return out.length;
  });
  assert.deepEqual([seen, runs], [9, 6]);
  // an error of its own is passed on, and is not a lookup
  await assert.rejects(withTxAndLookups({ actor: 'system:test' }, async () => { throw new Error('mine'); }), (e) => !isLookupNeeded(e) && (e as Error).message === 'mine');
});

test('imports, bulk edits and saves with a map that routes by address: no connection held, each address once, same result', { skip }, async () => {
  // some rows share an address, one is refused, one has no address
  const rows = (tag: string) => Array.from({ length: 40 }, (_, i) => ({
    first_name: `R${i}`, last_name: `${tag} ${run}`, address_city: 'Austin',
    ...(i === 7 ? { email: 'not an email' } : {}),
    ...(i === 9 ? {} : { address_street_1: `${i % 12} ${tag} ${run}`, address_postalcode: '78701' })
  }));
  const tidy = (list: Record<string, unknown>[]) => list.map(({ address: _a, ...r }) => r);
  await pool.query("update auth.territory_maps set reroute = 'always' where id = $1", [mapId]);
  forgetAutoMaps();
  try {
    for (const mode of ['answer', 'refuse', 'nothing'] as const) {
      maps = mode;
      asked = [];
      let from = await last();
      const old = await withTx({ principal: admin, source: 'import' }, async (c) => importRecords(c, await getObject('contacts'), admin, rows(`old${mode}`)));
      const oldLog = tidy(await log(from));
      assert.ok(asked.length && asked.every((x) => x.held === 1));
      asked = [];
      from = await last();
      const r = await app.inject({ method: 'POST', url: '/v1/objects/contacts/imports', payload: { format: 'json', data: rows(`new${mode}`), skipped: [{ row: 99, error: 'left out' }] } });
      assert.equal(r.statusCode, 201, r.body);
      const job = r.json();
      assert.deepEqual([job.created_rows, job.updated_rows, job.error_rows], [old.created, old.updated, old.errors.length + 1]);
      assert.deepEqual(job.errors, [{ row: 99, error: 'left out' }, ...old.errors.map((e) => ({ row: e.index + 1, error: e.error }))]);
      assert.deepEqual(tidy(await log(from)), oldLog, mode);
      assert.equal(oldLog.length, 38);
      const streets = asked.map((x) => x.text);
      assert.equal(new Set(streets).size, streets.length, 'each once');
      assert.ok(asked.every((x) => x.held === 0), mode);
    }

    // one save, and one change of many records, with a slow answer
    maps = 'answer';
    slow = 300;
    asked = [];
    const made = await app.inject({ method: 'POST', url: '/v1/objects/contacts', payload: { properties: { first_name: 'One', address_street_1: `1 Single ${run}`, address_postalcode: '78701' } } });
    assert.equal(made.statusCode, 201, made.body);
    const id = made.json().id as string;
    const patched = await app.inject({ method: 'PATCH', url: `/v1/objects/contacts/${id}`, payload: { properties: { address_street_1: `2 Single ${run}` } } });
    assert.equal(patched.statusCode, 200, patched.body);
    const { rows: many } = await pool.query("select pc_0010_id as id from crm.pc_0010 where last_name = $1 order by 1 limit 30", [`newanswer ${run}`]);
    const from = await last();
    const bulk = await app.inject({ method: 'POST', url: '/v1/objects/contacts/bulk/update', payload: { ids: many.map((x) => x.id), properties: { address_street_1: `3 Bulk ${run}` } } });
    assert.equal(bulk.statusCode, 200, bulk.body);
    assert.equal((await log(from)).filter((x) => x.county === 'Travis County').length, 30);
    // one row had no zip: its address line is another one
    assert.ok(asked.length >= 3 && asked.length <= 4, JSON.stringify(asked));
    assert.ok(asked.every((x) => x.held === 0));

    // Google gone: a big import ends, with the rest as not answered
    maps = 'fail';
    slow = 20;
    asked = [];
    const gone = await app.inject({ method: 'POST', url: '/v1/objects/contacts/imports', payload: { format: 'json', data: Array.from({ length: 200 }, (_, i) => ({ first_name: `G${i}`, address_street_1: `${i} Gone ${run}`, address_city: 'Austin' })) } });
    assert.equal(gone.json().created_rows, 200, gone.body);
    assert.ok(asked.length < 40, String(asked.length));
  } finally {
    await pool.query("update auth.territory_maps set reroute = 'never' where id = $1", [mapId]);
    forgetAutoMaps();
  }
});
