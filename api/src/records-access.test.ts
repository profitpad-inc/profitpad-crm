import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import type { ObjectPermission, Principal } from './auth.js';

// What a role with limits can reach through the record routes, down to the
// database. Needs PCRM_TEST_DB=1 and a throwaway migrated database
// (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';

const { pool, withTx } = await import('./db.js');
const { ApiError } = await import('./errors.js');
const { getRegistry, getObject } = await import('./registry.js');
const { recordRoutes } = await import('./routes/records.js');
const { cardScanRoutes } = await import('./card-scan.js');
const { filterAssociationContext, getRecord, searchRecords } = await import('./records.js');
const { listActivities } = await import('./activities.js');
const { addMembers, previewDefinition } = await import('./lists/members.js');
const { exportContact } = await import('./personal-data.js');
await import('./lists/worker.js');

const ALL: ObjectPermission = { read: true, create: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true };
const OWN: ObjectPermission = { ...ALL, readAll: false, editAll: false, deleteAll: false };
const NONE: ObjectPermission = { read: false, create: false, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false };

let me = '';
let other = '';
const admin = (): Principal => ({ keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: other, actor: `user:${other}`, permissions: null });

// a role: everything open except what is given; hide / lock are "object.property"
async function rep(o: { objects?: Record<string, ObjectPermission>; hide?: string[]; lock?: string[]; granted?: string[] } = {}): Promise<Principal> {
  const reg = await getRegistry();
  const prop = (s: string) => {
    const [object, name] = s.split('.') as [string, string];
    const found = reg.byKey.get(object)!.byName.get(name);
    assert.ok(found, s);
    return found.pc_0002_id;
  };
  return {
    keyId: null, name: 'Rep', scopes: new Set(['read', 'write']), userId: me, actor: `user:${me}`,
    session: { id: '1', signedInAt: new Date() },
    permissions: {
      objects: new Map(reg.objects.map((x) => [x.object_type_id, o.objects?.[x.api_name] ?? ALL])),
      propertyAccess: new Map([...(o.hide ?? []).map((s) => [prop(s), 'hidden'] as const), ...(o.lock ?? []).map((s) => [prop(s), 'read_only'] as const)]),
      ownScope: 'own', teamUserIds: [], granted: new Set(o.granted ?? []) as never, sharingRules: [], knowledgeAccess: 'none'
    }
  };
}

let caller: Principal;
const app = Fastify();
app.addHook('onRequest', async (req) => { req.principal = caller; });
app.setErrorHandler((err, _req, reply) => {
  const e = err as InstanceType<typeof ApiError> & { code?: string };
  return reply.code(err instanceof ApiError ? e.status : e.code === '42501' ? 403 : 500).send({ error: e.code, message: (err as Error).message, details: (e as { details?: unknown }).details });
});
const call = async (p: Principal, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => {
  caller = p;
  const r = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};

// a row made by the other user, straight in the table
const add = (code: string, cols: Record<string, unknown> = {}, by = other): Promise<string> => withTx({ actor: `user:${by}` }, async (c) => {
  const names = Object.keys(cols);
  const { rows } = await c.query(
    `insert into crm.${code} ${names.length ? `(${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})` : 'default values'} returning ${code}_id as id`, Object.values(cols));
  return rows[0].id as string;
});
const join = (a: string, aId: string, b: string, bId: string) => withTx({ principal: admin() }, (c) => c.query('select meta.associate($1, $2, $3, $4)', [a, aId, b, bId]));
const email = (v: string) => JSON.stringify([{ value: v }]);
let n = 0;
const word = () => `zq${process.pid}x${Date.now().toString(36)}${++n}`;

before(async () => {
  if (skip) return;
  await app.register(recordRoutes);
  await app.register(cardScanRoutes);
  const user = async (name: string) => (await pool.query('insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id', [name])).rows[0].id as string;
  other = await user('Other');
  me = await user('Me');
});
after(async () => {
  await app.close();
  await pool.end();
});

test('a list the person cannot read is refused in filters, whatever the operator', { skip }, async () => {
  const contacts = await getObject('contacts');
  const list = await add('pc_0064', { name: 'Private', list_object: 'contacts', list_type: ['static'] });
  const p = await rep({ objects: { lists: OWN } });
  const groups = (operator: string, association?: { object: string }) => [{ filters: [{ property: '__list', operator, values: [list], association }] }];
  for (const op of ['in', 'not_in']) {
    await assert.rejects(searchRecords(contacts, p, { filter_groups: groups(op) }), /list in these filters was not found/);
    await assert.rejects(filterAssociationContext(await getObject('companies'), groups(op, { object: 'contacts' }), p), /was not found/);
    await assert.rejects(searchRecords(contacts, await rep({ objects: { lists: NONE } }), { filter_groups: groups(op) }), /cannot read lists/);
    await searchRecords(contacts, await rep(), { filter_groups: groups(op) });
    await searchRecords(contacts, admin(), { filter_groups: groups(op) });
    assert.equal(await filterAssociationContext(contacts, groups(op), null), undefined);
  }
  const def = { match: 'all', groups: [{ conditions: [{ property: '__list', operator: 'in', values: [list] }] }] };
  await assert.rejects(previewDefinition(p, 'contacts', def), /was not found/);
  assert.equal((await previewDefinition(await rep(), 'contacts', def)).count, 0);
});

test('adding ids to a list needs read on what it lists', { skip }, async () => {
  const list = await add('pc_0064', { name: 'Static', list_object: 'contacts', list_type: ['static'] });
  const id = await add('pc_0010', { first_name: 'A' });
  await assert.rejects(addMembers(await rep({ objects: { contacts: { ...NONE, readAll: true } } }), list, { ids: [id] }), /cannot read contacts/);
  assert.equal((await addMembers(await rep(), list, { ids: [id] })).added, 1);
});

test('copying lines leaves out the ones the person cannot read', { skip }, async () => {
  const [deal, quote] = [await add('pc_0012', { name: 'D' }), await add('pc_0022', { name: 'Q' })];
  const [mine, hidden] = [await add('pc_0020', { name: 'mine' }, me), await add('pc_0020', { name: 'hidden' })];
  for (const l of [mine, hidden]) await join('deals', deal, 'lines', l);
  const url = `/v1/objects/quotes/${quote}/lines/copy`;
  const r = await call(await rep({ objects: { lines: OWN } }), 'POST', url, { from_object: 'deals', from_id: deal });
  assert.equal(r.body.copied, 1, JSON.stringify(r.body));
  assert.equal((await pool.query('select name from crm.pc_0020 where pc_0020_id = $1', [r.body.ids[0]])).rows[0].name, 'mine');
  assert.equal((await call(await rep(), 'POST', url, { from_object: 'deals', from_id: deal })).body.copied, 2);
});

test('a merge is refused only when it would change a property the role cannot edit', { skip }, async () => {
  const p = await rep({ lock: ['contacts.job_title', 'contacts.email'] });
  const merge = (who: Principal, winner_id: string, loser_id: string) => call(who, 'POST', '/v1/objects/contacts/merge', { winner_id, loser_id });
  const a = await add('pc_0010', { first_name: 'A' });
  const titled = await add('pc_0010', { job_title: 'CEO' });
  const mailed = await add('pc_0010', { email: email(`${word()}@example.com`) });
  const no = await merge(p, a, titled);
  assert.equal(no.status, 403);
  assert.match(no.body.message, /would change Job title/i);
  assert.equal((await merge(p, a, mailed)).status, 403);
  const hidden = await merge(await rep({ hide: ['contacts.job_title'] }), a, titled);
  assert.equal(hidden.status, 403);
  assert.doesNotMatch(hidden.body.message, /job title/i);
  // the other way round nothing protected changes
  assert.equal((await merge(p, titled, a)).status, 200);
  const [b, c] = [await add('pc_0010', { first_name: 'B' }), await add('pc_0010', { job_title: 'CFO', sms_opt_out_at: new Date() })];
  assert.equal((await merge(await rep(), b, c)).status, 200);
  const { rows } = await pool.query('select job_title, sms_opt_out_at from crm.pc_0010 where pc_0010_id = $1', [b]);
  assert.equal(rows[0].job_title, 'CFO');
  assert.ok(rows[0].sms_opt_out_at, 'the opt out carries over');
});

test('completed signing requests and signers who signed are merged away only by a Super Admin', { skip }, async () => {
  for (const [object, code, done, open] of [['signing_requests', 'pc_0067', 'completed', 'awaiting_form'], ['signing_recipients', 'pc_0068', 'signed', 'waiting']] as const) {
    const make = (status: string) => add(code, { name: 'S', status: [status] });
    const [winner, finished] = [await make(open), await make(done)];
    const body = { winner_id: winner, loser_id: finished };
    const no = await call(await rep(), 'POST', `/v1/objects/${object}/merge`, body);
    assert.equal(no.status, 403, JSON.stringify(no.body));
    assert.match(no.body.message, /only a Super Admin can merge/);
    assert.equal((await call(await rep(), 'POST', `/v1/objects/${object}/merge`, { winner_id: winner, loser_id: await make(open) })).status, 200);
    assert.equal((await call(admin(), 'POST', `/v1/objects/${object}/merge`, body)).status, 200);
  }
});

test('an activity\'s hidden date is not its time in the stream', { skip }, async () => {
  const contact = await add('pc_0010', { first_name: 'A' });
  const id = await add('pc_0030', { name: 'Call', started_at: '2001-02-03T04:05:06Z' });
  await join('calls', id, 'contacts', contact);
  const contacts = await getObject('contacts');
  assert.match((await listActivities(contacts, contact, await rep(), {})).results[0]!.at, /^2001-02-03/);
  const p = await rep({ hide: ['calls.started_at'] });
  assert.doesNotMatch((await listActivities(contacts, contact, p, {})).results[0]!.at, /^2001/);
  assert.equal((await listActivities(contacts, contact, p, { since: '2020-01-01' })).results.length, 1);
});

test('card matches follow hidden properties and the companies the person can read', { skip }, async () => {
  const w = word();
  const contact = await add('pc_0010', { first_name: w, last_name: 'Card', job_title: 'CEO', email: email(`${w}@example.com`) });
  const company = await add('pc_0011', { name: `${w} Inc`, domain: `${w}.com` });
  await join('contacts', contact, 'companies', company);
  const match = async (p: Principal, body: object) => (await call(p, 'POST', '/v1/card-scans/match', body)).body.matches;
  const byName = { first_name: w, last_name: 'Card', company: `${w} Inc`, website: `${w}.com` };
  const full = await match(await rep(), byName);
  assert.equal(full.contacts[0].job_title, 'CEO');
  assert.equal(full.contacts[0].company, `${w} Inc`);
  assert.equal(full.companies[0].domain, `${w}.com`);
  const less = await match(await rep({ hide: ['contacts.job_title', 'contacts.email', 'companies.domain'], objects: { companies: ALL } }), byName);
  assert.deepEqual([less.contacts[0].job_title, less.contacts[0].email, less.companies[0].domain], [null, null, null]);
  assert.equal((await match(await rep({ hide: ['contacts.email'] }), { email: `${w}@example.com` })).contacts.length, 0);
  assert.equal((await match(await rep({ hide: ['contacts.last_name'] }), byName)).contacts.length, 0);
  for (const companies of [OWN, NONE]) assert.equal((await match(await rep({ objects: { companies } }), byName)).contacts[0].company, null);
});

test('saving a card never names or uses a record the person cannot read', { skip }, async () => {
  const w = word();
  const contact = await add('pc_0010', { email: email(`${w}@example.com`) });
  const company = await add('pc_0011', { name: 'Theirs', domain: `${w}.com` });
  const p = await rep({ objects: { contacts: OWN, companies: OWN } });
  const save = (who: Principal, body: object) => call(who, 'POST', '/v1/card-scans/save', body);
  const dup = await save(p, { contact: { email: `${w}@example.com` } });
  assert.equal(dup.status, 409);
  assert.ok(!JSON.stringify(dup.body).includes(contact));
  assert.equal((await save(await rep(), { contact: { email: `${w}@example.com` } })).body.details.contact_id, contact);
  const taken = await save(p, { contact: { first_name: 'New' }, company: { name: 'X', domain: `${w}.com` } });
  assert.equal(taken.status, 409);
  assert.ok(!JSON.stringify(taken.body).includes(company));
  const ok = await save(await rep(), { contact: { first_name: 'New' }, company: { name: 'X', domain: `${w}.com` } });
  assert.equal(ok.body.company_id, company, JSON.stringify(ok.body));
});

test('a mention opens the note it is in, not the one that was merged into', { skip }, async () => {
  const notes = await getObject('notes');
  const [winner, loser] = [await add('pc_0032', { body: 'secret' }), await add('pc_0032', { body: 'hi' })];
  await pool.query('insert into ui.mentions (note_id, user_id) values ($1, $2)', [loser, me]).catch(() =>
    pool.query('insert into ui.mentions (note_id, user_id, mentioned_by) values ($1, $2, $3)', [loser, me, `user:${other}`]));
  for (const perm of [OWN, NONE]) {
    assert.equal((await getRecord(pool, notes, await rep({ objects: { notes: perm } }), loser)).via_mention, true);
  }
  await withTx({ principal: admin() }, (c) => c.query('select meta.merge_records($1, $2, $3)', ['notes', winner, loser]));
  for (const perm of [OWN, NONE]) await assert.rejects(getRecord(pool, notes, await rep({ objects: { notes: perm } }), loser), /not found/);
  assert.equal((await getRecord(pool, notes, await rep(), loser)).id, winner);
});

test('comments are read only with the record they are on', { skip }, async () => {
  const comments = await getObject('comments');
  const w = word();
  const comment = (note: string) => withTx({ actor: `user:${other}` }, async (c) => {
    const { rows } = await c.query('insert into crm.pc_0034 (body) values ($1) returning pc_0034_id as id', [w]);
    await c.query("select meta.associate('comments', $1, 'notes', $2)", [rows[0].id, note]);
    return rows[0].id as string;
  });
  const [onMine, onTheirs] = [await comment(await add('pc_0032', { body: 'a', owner: [me] })), await comment(await add('pc_0032', { body: 'b' }))];
  const seen = async (p: Principal) => (await searchRecords(comments, p, { filter_groups: [{ filters: [{ property: 'body', operator: 'eq', value: w }] }] })).results.map((r) => r.id).sort();
  assert.deepEqual(await seen(await rep()), [onMine, onTheirs].sort());
  assert.deepEqual(await seen(admin()), [onMine, onTheirs].sort());
  const p = await rep({ objects: { notes: OWN } });
  assert.deepEqual(await seen(p), [onMine]);
  await assert.rejects(getRecord(pool, comments, p, onTheirs), /not found/);
  assert.equal((await call(p, 'GET', `/v1/objects/comments/${onTheirs}/history`)).status, 404);
  assert.deepEqual(await seen(await rep({ objects: { notes: NONE } })), []);
});

test('an upsert cannot match on a hidden property', { skip }, async () => {
  const w = word();
  await add('pc_0011', { name: 'C', domain: `${w}.com` });
  const p = await rep({ hide: ['companies.domain'], objects: { companies: OWN } });
  const upsert = (domain: string) => call(p, 'POST', '/v1/objects/companies/batch', { mode: 'upsert', id_property: 'domain', inputs: [{ properties: { domain } }] });
  const [there, not] = [await upsert(`${w}.com`), await upsert(`${word()}.com`)];
  assert.equal(there.status, 400);
  assert.deepEqual(there.body, not.body);
});

test('associations and history name only records the person can read', { skip }, async () => {
  const contact = await add('pc_0010', { first_name: 'A' });
  const [mine, theirs] = [await add('pc_0012', { name: 'mine', owner: [me] }), await add('pc_0012', { name: 'theirs' })];
  const company = await add('pc_0011', { name: 'C' });
  for (const [o, id] of [['deals', mine], ['deals', theirs], ['companies', company]] as const) await join('contacts', contact, o, id);
  const read = async (p: Principal) => {
    const a = await call(p, 'GET', `/v1/objects/contacts/${contact}/associations`);
    const h = await call(p, 'GET', `/v1/objects/contacts/${contact}/history?property=association`);
    assert.deepEqual([a.status, h.status], [200, 200], JSON.stringify([a.body, h.body]));
    return [a.body.results.map((r: { record_id: string }) => r.record_id).sort(), h.body.results.map((r: { new_value: { record_id: string } }) => r.new_value.record_id).sort()];
  };
  const everything = [mine, theirs, company].sort();
  assert.deepEqual(await read(admin()), [everything, everything]);
  assert.deepEqual(await read(await rep()), [everything, everything]);
  assert.deepEqual(await read(await rep({ objects: { deals: OWN, companies: NONE } })), [[mine], [mine]]);
});

test('taking the last Super Admin out of their team is refused', { skip }, async () => {
  const saved = (await pool.query('select * from auth.role_assignments')).rows;
  const [team, plain] = [await add('pc_0006', { name: 'Admins' }), await add('pc_0006', { name: 'Plain' })];
  for (const t of [team, plain]) await join('users', me, 'teams', t);
  await pool.query('insert into auth.role_assignments (role_id, team_id) select id, $1 from auth.roles where is_admin limit 1', [team]);
  await pool.query('delete from auth.role_assignments where team_id is distinct from $1', [team]);
  try {
    for (const url of [`/v1/objects/users/${me}/associations/teams/${team}`, `/v1/objects/teams/${team}/associations/users/${me}`]) {
      assert.equal((await call(await rep(), 'DELETE', url)).status, 403);
      const last = await call(admin(), 'DELETE', url);
      // refused by the database (migration 0238)
      assert.match(last.body.message, /last active user with an admin role/);
    }
    assert.equal((await pool.query('select meta.has_active_admin() as ok')).rows[0].ok, true);
    assert.equal((await call(admin(), 'DELETE', `/v1/objects/users/${me}/associations/teams/${plain}`)).body.removed, 1);
    await join('users', other, 'teams', team);
    assert.equal((await call(admin(), 'DELETE', `/v1/objects/users/${me}/associations/teams/${team}`)).body.removed, 1);
  } finally {
    for (const r of saved) await pool.query('insert into auth.role_assignments (role_id, user_id, team_id) values ($1, $2, $3)', [r.role_id, r.user_id, r.team_id]);
    await pool.query('delete from auth.role_assignments where team_id = $1', [team]);
  }
});

test('a personal data archive leaves out PHI files the person may not open', { skip }, async () => {
  const contact = await add('pc_0010', { first_name: 'A' });
  const secret = word();
  const phi = await add('pc_0050', { name: secret, status: ['ready'], contains_phi: ['true'] }, me);
  const open = await add('pc_0050', { name: 'plain.txt', status: ['ready'], contains_phi: ['false'] });
  for (const f of [phi, open]) await join('files', f, 'contacts', contact);
  const { bytes } = await exportContact(admin(), contact);
  const text = await unzipped(bytes);
  assert.ok(!text.includes(secret) && text.includes('plain.txt'));
  assert.match(text, /"files_left_out": 1/);
});

// data.json out of the archive, whether stored or deflated
async function unzipped(zip: Buffer): Promise<string> {
  const { inflateRawSync } = await import('node:zlib');
  const at = zip.indexOf('data.json');
  const head = at - 30;
  const size = zip.readUInt32LE(head + 18);
  const from = at + 'data.json'.length + zip.readUInt16LE(head + 28);
  const data = zip.subarray(from, from + size);
  return (zip.readUInt16LE(head + 8) === 8 ? inflateRawSync(data) : data).toString('utf8');
}
