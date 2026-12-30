import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import type { Principal } from './auth.js';

// The MCP server over HTTP, as AI apps call it. Needs PCRM_TEST_DB=1 and a
// throwaway migrated database (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';
const BASE = 'http://mcp.test';
process.env.PUBLIC_API_URL = BASE;

const { pool, withTx } = await import('./db.js');
const { mcpRoutes } = await import('./mcp.js');
const { getRegistry } = await import('./registry.js');
const { chooseTools } = await import('./mcp-schemas.js');
const { recordForAi, recordsForAi, refuseShortened } = await import('./mcp-answers.js');
const app = Fastify();
await app.register(mcpRoutes);
after(async () => { await app.close(); await pool.end(); });

const run = `m${process.pid}${Date.now().toString(36)}`;
const system: Principal = { keyId: null, name: 'Test', scopes: new Set(['admin']), userId: null, actor: 'system:test', permissions: null };
const sys = async (sql: string, params: unknown[] = []) => withTx({ principal: system }, async (c) => (await c.query(sql, params)).rows);

type Answer = Record<string, any>;
interface Caller { token: string; userId: string }
async function rpc(who: Caller, method: string, params: unknown): Promise<Answer> {
  const res = await app.inject({
    method: 'POST', url: '/mcp', payload: { jsonrpc: '2.0', id: 1, method, params },
    headers: { authorization: `Bearer ${who.token}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }
  });
  assert.equal(res.statusCode, 200, res.body);
  return JSON.parse(res.body.startsWith('{') ? res.body : res.body.split('\n').find((l) => l.startsWith('data:'))!.slice(5));
}
async function call(who: Caller, name: string, args: unknown = {}): Promise<Answer> {
  const { result, error } = await rpc(who, 'tools/call', { name, arguments: args });
  if (error) return { error: error.message };
  const text = result.content[0].text as string;
  return text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : { text };
}

// a signed-in AI app of a new user with one role
async function caller(name: string, scopes: string[], role: { admin?: boolean; reads?: string[]; permissions?: string[]; knowledge?: string; hides?: string[] }): Promise<Caller> {
  const [user] = await sys("insert into crm.pc_0000 (name, first_name, last_name, email, notify_mentions, notify_tasks, email_autolog) values ($1, $1, 'Test', $2::jsonb, '{off}', '{off}', '{off}') returning pc_0000_id as id",
    [`${name} ${run}`, JSON.stringify([{ value: `${name.replace(/\W/g, '')}.${run}@example.com` }])]);
  const roleId = role.admin
    ? (await sys('select id from auth.roles where is_admin order by id limit 1'))[0].id
    : (await sys("insert into auth.roles (name, record_access, knowledge_access, permissions) values ($1, 'own', $2, $3) returning id", [`${name} ${run}`, role.knowledge ?? 'none', role.permissions ?? []]))[0].id;
  for (const code of role.reads ?? []) await sys('insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_read_all) values ($1, $2, true, true)', [roleId, code]);
  for (const property of role.hides ?? []) {
    await sys("insert into auth.role_property_permissions (role_id, property_id, access) select $1, pc_0002_id, 'hidden' from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = $2", [roleId, property]);
  }
  // a new user starts with the View Only role
  await sys('delete from auth.role_assignments where user_id = $1', [user.id]);
  await sys('insert into auth.role_assignments (role_id, user_id) values ($1, $2)', [roleId, user.id]);
  const [client] = await sys("insert into auth.oauth_clients (client_id, kind, name, redirect_uris) values ($1, 'registered', $2, '{http://127.0.0.1/cb}') returning id", [`client-${name}-${run}`, name]);
  const [grant] = await sys('insert into auth.oauth_grants (user_id, client_id, scopes) values ($1, $2, $3) returning id', [user.id, client.id, scopes]);
  const token = `pcrm_at_${randomBytes(32).toString('base64url')}`;
  await sys("insert into auth.oauth_tokens (grant_id, family_id, kind, token_hash, scopes, resource, expires_at) values ($1, 1, 'access', $2, $3, $4, now() + interval '1 hour')",
    [grant.id, createHash('sha256').update(token).digest(), scopes, `${BASE}/mcp`]);
  return { token, userId: user.id };
}

const LONG = `Hello, ${'a long reply with its history. '.repeat(100)}`;
const callers: Record<string, Caller> = {};
let contact = '';
let company = '';
const emails: string[] = [];
const mails = [{ filters: [{ property: 'subject', operator: 'contains', value: run }] }];

before(async () => {
  if (skip) return;
  callers.admin = await caller('admin', ['read', 'write', 'schema'], { admin: true });
  callers.contacts = await caller('contacts only', ['read'], { reads: ['pc_0010'], hides: ['job_title'] });
  callers.views = await caller('views', ['read', 'write'], { reads: ['pc_0010', 'pc_0011', 'pc_0012'], permissions: ['views'], knowledge: 'edit' });
  callers.nothing = await caller('nothing', ['read'], {});
  contact = (await sys("insert into crm.pc_0010 (first_name, last_name, job_title) values ($1, 'Lee', 'Buyer') returning pc_0010_id as id", [run]))[0].id;
  company = (await sys('insert into crm.pc_0011 (name) values ($1) returning pc_0011_id as id', [`Company ${run}`]))[0].id;
  await sys("select meta.associate('pc_0010', $1, 'pc_0011', $2)", [contact, company]);
  for (let i = 0; i < 13; i++) {
    const id = (await sys('insert into crm.pc_0031 (subject, body) values ($1, $2) returning pc_0031_id as id', [`Mail ${i} ${run}`, LONG]))[0].id;
    await sys("select meta.associate('pc_0010', $1, 'pc_0031', $2)", [contact, id]);
    emails.push(id);
  }
}, { timeout: 60_000 });

test('callers of every kind at the same time each get their own tools and answers', { skip }, async () => {
  const asks: [string, string, unknown][] = [
    ['tools/list', '', {}],
    ['tools/call', 'list_objects', {}],
    ['tools/call', 'list_objects', { associations: true }],
    ['tools/call', 'describe_object', { object: 'contacts' }],
    ['tools/call', 'get_record', { object: 'contacts', id: contact, associations: ['companies'] }],
    ['tools/call', 'search_records', { object: 'companies', query: run }],
    ['tools/call', 'list_views', {}],
    ['tools/call', 'get_nav_menus', {}],
    ['tools/call', 'no_such_tool', {}]
  ];
  const ask = async (who: Caller, [method, name, args]: (typeof asks)[number]) => JSON.stringify(await rpc(who, method, name ? { name, arguments: args } : args));
  const alone = new Map<string, string>();
  for (const [name, who] of Object.entries(callers)) for (const [i, a] of asks.entries()) alone.set(`${name} ${i}`, await ask(who, a));
  // they differ, or this proves nothing
  // (a role that reads contacts is offered the same tools as one that reads nothing)
  for (const [i, kinds] of [[0, 3], [1, 4], [3, 3], [4, 3], [5, 2]] as const) assert.ok(new Set(Object.keys(callers).map((n) => alone.get(`${n} ${i}`))).size >= kinds, `ask ${i}`);
  assert.match(alone.get('contacts 6')!, /list_views not found/);
  assert.match(alone.get('views 7')!, /get_nav_menus not found/);
  assert.match(alone.get('admin 8')!, /no_such_tool not found/);
  assert.doesNotMatch(alone.get('contacts 3')!, /job_title/);
  assert.match(alone.get('admin 3')!, /job_title/);
  assert.match(alone.get('contacts 5')!, /isError/);

  const mixed = Array.from({ length: 4 }, () => Object.keys(callers).flatMap((name) => asks.map((_, i) => ({ name, i })))).flat().sort(() => Math.random() - 0.5);
  await Promise.all(mixed.map(async ({ name, i }) => assert.equal(await ask(callers[name]!, asks[i]!), alone.get(`${name} ${i}`), `${name} ${i}`)));
});

test('get_record says how many, gives the newest with names, and how to find the rest', { skip }, async () => {
  const r = await call(callers.admin!, 'get_record', { object: 'contacts', id: contact, associations: ['emails', 'companies', 'deals'] });
  assert.equal(r.associations.emails.total, 13);
  assert.deepEqual(r.associations.emails.records.map((e: Answer) => e.id), emails.slice(-10).reverse());
  assert.match(r.associations.emails.records[0].name, /Mail 12/);
  assert.deepEqual(r.associations.companies, { total: 1, records: [{ id: company, name: `Company ${run}` }] });
  assert.deepEqual(r.associations.deals, { total: 0, records: [] });
  assert.equal(r.properties.job_title, 'Buyer');
  assert.equal('preferred_name' in r.properties, false);
  assert.match(r.note, /blank/);

  const rest = await call(callers.admin!, 'search_records', { ...r.associations.emails.all_with_search_records, properties: ['subject'], limit: 100 });
  assert.equal(rest.total, 13);
  assert.deepEqual(rest.results.map((e: Answer) => e.id).sort(), [...emails].sort());

  const some = await call(callers.admin!, 'get_record', { object: 'contacts', id: contact, properties: ['first_name', 'preferred_name'], associations: ['emails'], associations_limit: 100 });
  assert.equal(some.associations.emails.records.length, 13);
  assert.equal(some.associations.emails.all_with_search_records, undefined);
  assert.deepEqual(some.properties, { first_name: run, preferred_name: null });
  assert.equal(some.note, undefined);
  const counted = await call(callers.admin!, 'get_record', { object: 'contacts', id: contact, associations: ['emails'], associations_limit: 0 });
  assert.deepEqual([counted.associations.emails.total, counted.associations.emails.records], [13, []]);

  // the caller's role decides what is counted
  const denied = await call(callers.contacts!, 'get_record', { object: 'contacts', id: contact, associations: ['companies'] });
  assert.equal(denied.error, 'forbidden');
});

test('label names stay on associated records', { skip }, async () => {
  const name = `Former ${run}`;
  const labelId = (await sys("select meta.create_association_label('contacts', 'companies', $1) as id", [name]))[0].id;
  const other = (await sys('insert into crm.pc_0011 (name) values ($1) returning pc_0011_id as id', [`Old ${run}`]))[0].id;
  await sys("select meta.associate('pc_0010', $1, 'pc_0011', $2, $3)", [contact, other, labelId]);
  const r = await call(callers.admin!, 'get_record', { object: 'contacts', id: contact, associations: ['companies'] });
  const found = r.associations.companies.records.find((c: Answer) => c.id === other);
  assert.deepEqual(found.labels, [name]);
});

test('lists of records shorten long texts, and a shortened text cannot be saved', { skip }, async () => {
  const listed = await call(callers.admin!, 'search_records', { object: 'emails', filter_groups: mails, limit: 2 });
  assert.match(listed.note, /blank/);
  const body = listed.results[0].properties.body as string;
  assert.ok(body.length < 700);
  assert.ok(body.includes(`first 500 of ${LONG.length} characters`));
  const named = await call(callers.admin!, 'search_records', { object: 'emails', filter_groups: mails, limit: 1, properties: ['body'] });
  assert.equal(named.results[0].properties.body, LONG);
  assert.equal((await call(callers.admin!, 'get_record', { object: 'emails', id: emails[0] })).properties.body, LONG);

  const refused = await call(callers.admin!, 'update_record', { object: 'emails', id: emails[0], properties: { body } });
  assert.match(refused.message, /get_record/);
  assert.equal((await pool.query('select body from crm.pc_0031 where pc_0031_id = $1', [emails[0]])).rows[0].body, LONG);
});

test('limit 0 only counts', { skip }, async () => {
  assert.deepEqual(await call(callers.admin!, 'search_records', { object: 'emails', filter_groups: mails, limit: 0 }), { total: 13 });
  const filters = [{ filters: [{ property: 'subject', operator: 'contains', value: `Mail 1 ${run}` }] }];
  assert.deepEqual(await call(callers.admin!, 'search_records', { object: 'emails', filter_groups: filters, limit: 0 }), { total: 1 });
});

test('the records of a list come the same way', { skip }, async () => {
  const list = await call(callers.admin!, 'create_record', { object: 'lists', properties: { name: `List ${run}`, list_object: 'emails', list_type: 'static' } });
  assert.ok(list.id, JSON.stringify(list));
  await call(callers.admin!, 'add_list_members', { list: list.id, ids: emails.slice(0, 2) });
  const r = await call(callers.admin!, 'get_list_records', { list: list.id });
  assert.equal(r.total, 2, JSON.stringify(r).slice(0, 300));
  assert.match(r.note, /blank/);
  assert.ok(r.results.every((e: Answer) => e.added_at && e.properties.body.includes('shortened by the CRM')));
  const named = await call(callers.admin!, 'get_list_records', { list: list.id, properties: ['body'] });
  assert.ok(named.results.every((e: Answer) => e.properties.body === LONG));
});

test('a call that only reads asks for the schema version once, one that writes every time', { skip }, async (t) => {
  // sign-in also asks, before the tool runs: count from the outside
  const original = pool.query.bind(pool) as (...args: unknown[]) => unknown;
  let asked = 0;
  t.mock.method(pool, 'query', (...args: unknown[]) => {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string }).text ?? '';
    if (text.includes('meta.schema_changes')) asked++;
    return original(...args);
  });
  const count = async (name: string, args: unknown) => { asked = 0; await call(callers.admin!, name, args); return asked; };
  const signIn = await count('no_such_tool', {});
  assert.equal(await count('get_record', { object: 'contacts', id: contact, associations: ['emails', 'companies', 'deals'] }) - signIn, 1);
  assert.equal(await count('search_records', { object: 'emails', limit: 1 }) - signIn, 1);

  // the same handler as a tool that reads and as one that writes
  const handlers = new Map<string, () => Promise<unknown>>();
  const server = { registerTool: (name: string, _config: unknown, handler: () => Promise<unknown>) => handlers.set(name, handler) } as unknown as Parameters<typeof chooseTools>[0];
  chooseTools(server, null);
  const thrice = async () => { for (let i = 0; i < 3; i++) await getRegistry(); return 'done'; };
  for (const [name, times] of [['get_record', 1], ['update_record', 3]] as const) {
    server.registerTool(name, {}, thrice as never);
    asked = 0;
    assert.equal(await handlers.get(name)!(), 'done');
    assert.equal(asked, times, name);
  }
  server.registerTool('get_record', {}, (() => { throw new Error('passed on'); }) as never);
  await assert.rejects(handlers.get('get_record')!(), /passed on/);
});

test('objects are described without the long lists, which can be asked for', { skip }, async () => {
  const all = await call(callers.admin!, 'describe_object', { object: 'contacts' });
  const by = (r: Answer, name: string) => r.properties.find((x: Answer) => x.api_name === name);
  assert.ok(by(all, 'address_country').options_left_out > 200);
  assert.equal(by(all, 'address_country').options, undefined);
  assert.equal(by(all, 'address_country').example_options.length, 3);
  assert.ok(by(all, 'lifecycle_stage').options.length > 0);
  assert.equal(by(all, 'name').writable, false);
  assert.equal(by(all, 'first_name').writable, undefined);
  const one = await call(callers.admin!, 'describe_object', { object: 'contacts', properties: ['address_country'] });
  assert.equal(one.properties.length, 1);
  assert.equal(one.properties[0].options.length, by(all, 'address_country').options_left_out);
  // a hidden property is not given by name either
  const hidden = await call(callers.contacts!, 'describe_object', { object: 'contacts', properties: ['job_title'] });
  assert.equal(hidden.error, 'invalid_request', JSON.stringify(hidden).slice(0, 400));

  const plain = await call(callers.admin!, 'list_objects');
  assert.ok(plain.every((o: Answer) => !('associates_with' in o) && !('associates_with_all_except' in o)));
  const full = await call(callers.admin!, 'list_objects', { associations: true });
  assert.ok(full.some((o: Answer) => 'associates_with_all_except' in o));
});

test('the guide gives several topics at once, and shared columns once', { skip }, async () => {
  const text = (await call(callers.admin!, 'view_guide', { topics: ['sql', 'schema'], object: 'contacts, deals' })).text as string;
  const [sql, schema] = await Promise.all(['sql', 'schema'].map(async (topic) => (await call(callers.admin!, 'view_guide', { topic, object: 'contacts,deals' })).text as string));
  assert.equal(text, `${sql}\n\n${schema}`);
  assert.match(schema!, /view_data\.contacts[\s\S]*view_data\.deals/);
  assert.match(schema!, /- created_by:/);
  const everything = (await call(callers.admin!, 'view_guide', { topic: 'schema' })).text as string;
  assert.doesNotMatch(everything, /- created_by:/);
  // whatever the heading says all objects have, they have, or their own part says not
  const reg = await getRegistry();
  for (const o of reg.objects.filter((x) => x.record_status === 'active')) {
    const part = everything.split('\n## ').find((s) => s.startsWith(`${o.api_name} (`))!;
    for (const column of ['name', 'created_at', 'updated_at', 'merged_ids', 'created_by', 'updated_by']) {
      const has = o.properties.some((x) => x.api_name === column && x.record_status === 'active');
      assert.equal(new RegExp(`^Without: .*\\b${column}\\b`, 'm').test(part), !has, `${o.api_name} ${column}`);
    }
  }
});

test('the first guide has the columns of the objects named, and its queries run', { skip }, async () => {
  const text = (await call(callers.admin!, 'view_guide', { topic: 'overview', object: 'deals,contacts' })).text as string;
  assert.match(text, /# Custom views[\s\S]*close_date[\s\S]*lifecycle_stage/);
  assert.ok(text.length < 32_000, String(text.length));
  const { LAST_SQL, LIST_QUERIES, REPORT_QUERIES } = await import('./view-quick-guide.js');
  const { parseQueries } = await import('./views.js');
  const VALUES: Record<string, unknown> = { text: 'all', number: 100, date: '2026-01-01', datetime: '2026-01-01T00:00:00Z', boolean: true };
  const specs = parseQueries({ ...LIST_QUERIES, ...REPORT_QUERIES, last: { sql: LAST_SQL, params: { owner: 'text', limit: 'number' } } });
  const queries = Object.values(specs).map(({ sql, params }) => ({ sql, params, values: Object.fromEntries(Object.entries(params).map(([k, t]) => [k, VALUES[t]])) }));
  for (let i = 0; i < queries.length; i += 8) {
    const answer = await call(callers.admin!, 'try_view_query', { queries: queries.slice(i, i + 8) });
    assert.doesNotMatch(JSON.stringify(answer), /"error"/);
    assert.equal(JSON.stringify(answer).match(/"ms":/g)?.length, queries.slice(i, i + 8).length);
  }
});

test('one wrong query does not hide the answers of the others', { skip }, async () => {
  const answer = JSON.stringify(await call(callers.admin!, 'try_view_query', { queries: [{ sql: 'select 7 as n' }, { sql: 'select nothing_here from contacts' }] }));
  assert.match(answer, /"n":7/);
  assert.match(answer, /nothing_here/);
});

test('a view with an icon that does not exist is saved with one that does', { skip }, async () => {
  const saved = await call(callers.admin!, 'create_view', { name: `Icon ${run}`, icon: 'not-an-icon-xyz', check: false, source: "import { Page } from '@pcrm/view'\nexport default function V() { return <Page title=\"x\" /> }" });
  assert.match(JSON.stringify(saved.warnings), /There is no icon/);
});

// Newer AI apps open with server/discover instead of initialize: both answers,
// and the guides for apps that show their AI neither, say who the user is.
test('the AI is told who the user is', { skip }, async () => {
  const who = callers.admin!;
  const line = `You act for admin ${run} Test (user id ${who.userId})`;
  const old = await rpc(who, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.ok(old.result.instructions.includes(line), old.result.instructions.slice(0, 400));
  const res = await app.inject({
    method: 'POST', url: '/mcp',
    payload: { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }
    } } },
    headers: { authorization: `Bearer ${who.token}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' }
  });
  assert.equal(res.statusCode, 200, res.body);
  const found = JSON.parse(res.body.startsWith('{') ? res.body : res.body.split('\n').find((l) => l.startsWith('data:'))!.slice(5)).result;
  assert.ok(found.instructions.includes(line), found.instructions.slice(0, 400));
  // a name in the answer: nobody else may be given a stored copy of it
  assert.equal(found.cacheScope, 'private');
  for (const guide of ['view_guide', 'automations_guide']) {
    assert.ok(((await call(who, guide)).text as string).includes(line), guide);
    assert.ok(!((await call(who, guide, { topic: guide === 'view_guide' ? 'sql' : 'settings' })).text as string).includes('You act for'), guide);
  }
});

test('records for an AI: blanks, ids and long texts', () => {
  const obj = { id_column: 'pc_0010_id' } as Parameters<typeof recordForAi>[0];
  const record = { id: '1', object_type_id: 'pc_0010', record_status: 'active', properties: { pc_0010_id: '1', object_type_id: 'pc_0010', zero: 0, no: false, empty: '', none: null, list: [], text: `${'a'.repeat(499)}\u{1F600}${'b'.repeat(50)}` } };
  const { properties, ...rest } = recordForAi(obj, record) as { properties: Record<string, unknown> };
  assert.deepEqual(rest, { id: '1' });
  assert.deepEqual(Object.keys(properties), ['zero', 'no', 'empty', 'text']);
  // cut before the emoji, not through it
  assert.ok((properties.text as string).startsWith(`${'a'.repeat(499)}… [shortened by the CRM: first 499 of 551 characters`));
  assert.throws(() => refuseShortened(properties), /shortened/);
  refuseShortened({ text: record.properties.text, none: null });
  assert.equal((recordForAi(obj, record, { whole: true }).properties as Record<string, unknown>).text, record.properties.text);
  assert.deepEqual(recordForAi(obj, record, { requested: ['none'] }), record);
  assert.equal(recordForAi(obj, { ...record, record_status: 'archived' }).record_status, 'archived');
  assert.equal(recordsForAi(obj, []).note, undefined);
  assert.equal(recordsForAi(obj, [record], ['none']).note, undefined);
});
