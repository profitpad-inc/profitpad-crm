import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { combinePropertyAccess, hasPermission, optionChangeByEditor, recordFilter, type ObjectPermission, type Permissions, type Principal, type PropertyAccessLevel } from './auth.js';
import { pool, withTx } from './db.js';
import { ApiError } from './errors.js';
import { createRecordWithUserAssociations, onWrite } from './records.js';
import { adminRoutes, normalizeObjectSwitches } from './routes/admin.js';
import { createProperty, setPropertyArchived, testCalculation, updateProperty } from './routes/schema.js';
import type { ObjectDef } from './registry.js';

const NONE: ObjectPermission = { read: false, create: false, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false };

const perms = (over: Partial<Permissions> = {}): Permissions => ({
  objects: new Map(), propertyAccess: new Map(), ownScope: 'own', teamUserIds: ['u1', 'u2'], granted: new Set(),
  sharingRules: [], knowledgeAccess: 'read', ...over
});

const user = (p: Permissions, extra: Partial<Principal> = {}): Principal => ({
  keyId: null, name: 'session', scopes: new Set(['read', 'write']), userId: 'u1', actor: 'user:u1', permissions: p,
  session: { id: '1', signedInAt: new Date() }, ...extra
});

const superAdmin: Principal = { keyId: null, name: 'session', scopes: new Set(['admin']), userId: 'a1', actor: 'user:a1', permissions: null };
const app = (p: Permissions | null): Principal => ({
  keyId: null, name: 'oauth:x', scopes: new Set(['read', 'write', 'schema']), userId: 'u1', actor: 'user:u1', permissions: p,
  oauth: { clientId: 'c', clientName: 'Claude', grantId: 1, expiresAt: new Date(Date.now() + 3600_000) }
});

// an object with an owner dropdown
const contacts = {
  object_type_id: 'pc_0010', id_column: 'pc_0010_id', api_name: 'contacts',
  byName: new Map([['owner', { type: 'dropdown' }]])
} as unknown as ObjectDef;

test('calculation SQL requires Super Admin access as well as the existing credential scope', async (t) => {
  const manager = user(perms({ granted: new Set(['properties']) }));
  const schemaKey: Principal = { ...superAdmin, keyId: 4, userId: null, scopes: new Set(['schema']) };
  const formula = { calc_sql: '1', calc_output_type: 'number' };
  const input = { api_name: 'score', label: 'Score', type: 'calculation', ...formula };
  const trial = { record_id: '0000000001', ...formula };
  const query = t.mock.method(pool, 'query', async () => { throw new Error('unexpected database query'); });
  const denied = (err: unknown) => err instanceof ApiError && err.status === 403;
  for (const p of [manager, schemaKey]) {
    await assert.rejects(testCalculation(p, 'contacts', trial), denied);
    await assert.rejects(createProperty(p, 'contacts', input), denied);
    await assert.rejects(updateProperty(p, 'contacts', 'score', { calc_sql: formula.calc_sql }), denied);
    await assert.rejects(updateProperty(p, 'contacts', 'score', { calc_output_type: 'text' }), denied);
    await assert.rejects(updateProperty(p, 'contacts', 'name', { type: 'calculation', calc_sql: "'Name'" }), denied);
  }
  await assert.rejects(testCalculation({ ...superAdmin, scopes: new Set(['read']) }, 'contacts', trial), denied);
  assert.equal(query.mock.callCount(), 0);
});

test('restoring an archived calculation needs Super Admin access; property metadata stays delegated', async (t) => {
  const manager = user(perms({ granted: new Set(['properties']) }));
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('max(id)')) return { rows: [{ v: 'calculation-permissions-test' }] };
    if (sql.includes('from meta.pc_0001 o where')) return { rows: [{
      object_type_id: contacts.object_type_id, api_name: 'contacts', kind: 'custom',
      activity_types: [], search_properties: []
    }] };
    if (sql.includes('from meta.pc_0002 order by')) return { rows: [{
      object_type_id: contacts.object_type_id, pc_0002_id: '1', api_name: 'score',
      type: 'calculation', record_status: 'archived', calc_sql: '1', calc_output_type: 'number'
    }] };
    return { rows: [] };
  });
  const writes: string[] = [];
  const connect = t.mock.method(pool, 'connect', async () => ({
    query: async (sql: string) => { if (sql.startsWith('select meta.')) writes.push(sql); },
    release() {}
  }));
  await assert.rejects(setPropertyArchived(manager, 'contacts', 'score', false),
    (err: unknown) => err instanceof ApiError && err.status === 403);
  assert.equal(connect.mock.callCount(), 0);

  await updateProperty(manager, 'contacts', 'score', { label: 'Updated score' });
  await setPropertyArchived(superAdmin, 'contacts', 'score', false);
  assert.deepEqual(writes, [
    'select meta.update_property($1, $2, $3, $4, $5)',
    'select meta.unarchive_property($1, $2)'
  ]);
});

test('Super Admins have every permission; others only what a role gives', () => {
  assert.equal(hasPermission(superAdmin, 'roles'), true);
  assert.equal(hasPermission(superAdmin, 'security_log', { write: false }), true);
  const p = user(perms({ granted: new Set(['import', 'integrations']) }));
  assert.equal(hasPermission(p, 'import'), true);
  assert.equal(hasPermission(p, 'integrations'), true);
  assert.equal(hasPermission(p, 'export'), false);
  assert.equal(hasPermission(p, 'roles'), false);
});

test('changes need the write scope; looking needs read', () => {
  const readOnlyKey = user(perms({ granted: new Set(['api_keys']) }), { keyId: 3, session: undefined, scopes: new Set(['read']) });
  assert.equal(hasPermission(readOnlyKey, 'api_keys', { write: false }), true);
  assert.equal(hasPermission(readOnlyKey, 'api_keys'), false);
});

test('Super Admin API keys need the credential scope for role permissions', () => {
  const readOnlyKey: Principal = { ...superAdmin, keyId: 3, scopes: new Set(['read']) };
  const writeOnlyKey: Principal = { ...readOnlyKey, scopes: new Set(['write']) };
  const bootstrapKey: Principal = { ...superAdmin, keyId: 4, userId: null };
  for (const permission of ['api_keys', 'roles', 'users'] as const) {
    assert.equal(hasPermission(readOnlyKey, permission, { write: false }), true);
    assert.equal(hasPermission(readOnlyKey, permission), false);
    assert.equal(hasPermission(writeOnlyKey, permission, { write: false }), false);
    assert.equal(hasPermission(writeOnlyKey, permission), true);
    assert.equal(hasPermission(bootstrapKey, permission), true);
  }
});

test('the database membership guard receives the caller’s role grant authority', async (t) => {
  const query = t.mock.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [] }));
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }));
  const granted = perms({ granted: new Set(['users']) });
  const stale = user(granted, { session: { id: '1', signedInAt: new Date(0) } });
  for (const [principal, expected] of [
    [user(perms()), ''],
    [app(null), ''],
    [stale, 'reauth'],
    [user(granted), 'on'],
    [superAdmin, 'on']
  ] as const) {
    await withTx({ principal }, async () => undefined);
    const config = query.mock.calls.find(({ arguments: [sql] }) => sql.includes('crm.team_membership_grant'));
    assert.ok(config);
    assert.equal(config.arguments[1]?.[7], expected);
    query.mock.resetCalls();
  }
});

test('key creation and rotation reject scopes outside the caller key', async (t) => {
  const principal: Principal = { ...superAdmin, keyId: 3, scopes: new Set(['write']) };
  const userId = '0000000001';
  const query = t.mock.method(pool, 'query', async (sql: string) => {
    assert.match(sql, /select id, name, user_id, scopes from auth\.api_keys/);
    return { rows: [{ id: 1, user_id: userId, name: 'Existing key', scopes: ['read'] }] };
  });
  const server = Fastify();
  t.after(() => server.close());
  server.addHook('onRequest', async (req) => { req.principal = principal; });
  server.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code });
    return reply.send(err);
  });
  await server.register(adminRoutes);

  const created = await server.inject({
    method: 'POST', url: '/v1/api-keys', payload: { user_id: userId, name: 'New key', scopes: ['read'] }
  });
  assert.equal(created.statusCode, 403);
  assert.equal(query.mock.callCount(), 0);

  const rotated = await server.inject({ method: 'POST', url: '/v1/api-keys/1/rotate' });
  assert.equal(rotated.statusCode, 403);
  assert.equal(query.mock.callCount(), 1);
});

test('connected apps never get access-handing permissions, and only admins\' apps get integrations', () => {
  assert.equal(hasPermission(app(null), 'roles'), false);
  assert.equal(hasPermission(app(null), 'api_keys'), false);
  assert.equal(hasPermission(app(null), 'integrations'), true);
  assert.equal(hasPermission({ ...app(null), scopes: new Set(['read']) }, 'integrations'), false);
  const granted = perms({ granted: new Set(['integrations', 'properties', 'roles', 'import']) });
  assert.equal(hasPermission(app(granted), 'integrations'), false);
  assert.equal(hasPermission(app(granted), 'properties'), false);
  assert.equal(hasPermission(app(granted), 'roles'), false);
  assert.equal(hasPermission(app(granted), 'import'), true);
});

test('record filter: "all records" per mode, otherwise own records', () => {
  const p = user(perms({ objects: new Map([['pc_0010', { ...NONE, read: true, edit: true, delete: true, readAll: true }]]) }));
  assert.equal(recordFilter(p, contacts, [], 't', 'read'), 'true');
  const params: unknown[] = [];
  assert.equal(recordFilter(p, contacts, params, 't', 'edit'), 't."owner" && $1::text[]');
  assert.deepEqual(params, [['u1']]);
  assert.notEqual(recordFilter(p, contacts, [], 't', 'delete'), 'true');

  const all = user(perms({ objects: new Map([['pc_0010', { ...NONE, read: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true }]]) }));
  for (const mode of ['read', 'edit', 'delete'] as const) assert.equal(recordFilter(all, contacts, [], 't', mode), 'true');
});

test('record filter: team scope uses teammates', () => {
  const p = user(perms({ ownScope: 'team', objects: new Map([['pc_0010', { ...NONE, read: true }]]) }));
  const params: unknown[] = [];
  recordFilter(p, contacts, params, 't', 'read');
  assert.deepEqual(params, [['u1', 'u2']]);
});

test('object switches: all includes own, changes include read', () => {
  const off = { can_read: false, can_create: false, can_edit: false, can_delete: false, can_read_all: false, can_edit_all: false, can_delete_all: false };
  assert.deepEqual(normalizeObjectSwitches({ ...off, can_edit_all: true }), { ...off, can_read: true, can_create: true, can_edit: true, can_read_all: true, can_edit_all: true });
  assert.deepEqual(normalizeObjectSwitches({ ...off, can_delete_all: true }), { ...off, can_read: true, can_delete: true, can_read_all: true, can_delete_all: true });
  // create and edit are one permission
  assert.deepEqual(normalizeObjectSwitches({ ...off, can_create: true }), { ...off, can_read: true, can_create: true, can_edit: true });
  assert.deepEqual(normalizeObjectSwitches({ ...off, can_edit: true }), { ...off, can_read: true, can_create: true, can_edit: true });
  assert.deepEqual(normalizeObjectSwitches({ ...off, can_read_all: true }), { ...off, can_read: true, can_read_all: true });
});

test('optionChangeByEditor: editors manage choices only on user-add dropdowns, label and archiving only', () => {
  const folder = { type: 'dropdown', options: { single_value: true, allow_user_add: true }, option_list: null } as const;
  assert.equal(optionChangeByEditor(folder, ['api_value', 'label']), null);
  assert.equal(optionChangeByEditor(folder, ['label']), null);
  assert.equal(optionChangeByEditor(folder, ['record_status']), null);
  assert.match(optionChangeByEditor(folder, ['label', 'color'])!, /not color/);
  assert.match(optionChangeByEditor(folder, ['display_order'])!, /not display_order/);
  assert.match(optionChangeByEditor({ ...folder, options: { single_value: true } }, ['label'])!, /may not add/);
  assert.match(optionChangeByEditor({ ...folder, options: { allow_user_add: true, auto_append_users: true } }, ['label'])!, /lists users/);
  assert.match(optionChangeByEditor({ ...folder, option_list: { id: '1', api_name: 'x', label: 'X' } }, ['label'])!, /option list/);
  assert.match(optionChangeByEditor({ ...folder, type: 'text' }, ['label'])!, /not a dropdown/);
});

test('owner rotations: a permission apps can be given, unlike Users', () => {
  const app = { keyId: null, name: 'Claude', scopes: new Set(['read', 'write']), userId: '0000000001', actor: 'user:0000000001',
    oauth: { clientId: 'c', clientName: 'Claude', grantId: 1, expiresAt: new Date() },
    permissions: { objects: new Map(), propertyAccess: new Map(), ownScope: 'own', granted: new Set(['owner_rotations', 'users']), teamUserIds: [], sharingRules: [], knowledgeAccess: 'none' }
  } as unknown as Principal;
  assert.equal(hasPermission(app, 'owner_rotations'), true);
  assert.equal(hasPermission(app, 'users'), false);
});

test('property access: role rows win over the default, most permissive role wins', () => {
  const defaults = new Map<string, PropertyAccessLevel>([['p_hidden', 'hidden'], ['p_view', 'read_only']]);
  const overrides = new Map<string, Map<string, PropertyAccessLevel>>([
    ['p_hidden', new Map([['r1', 'full']])],
    ['p_role_only', new Map([['r1', 'hidden']])]
  ]);
  // r1 is given p_hidden; p_view stays view-only; p_role_only is hidden for r1 alone
  assert.deepEqual([...combinePropertyAccess(['r1'], defaults, overrides)].sort(), [['p_role_only', 'hidden'], ['p_view', 'read_only']]);
  // r2 has no rows: the defaults
  assert.deepEqual([...combinePropertyAccess(['r2'], defaults, overrides)].sort(), [['p_hidden', 'hidden'], ['p_view', 'read_only']]);
  // both roles: the most permissive of each (a role without a row on p_role_only gets full)
  assert.deepEqual([...combinePropertyAccess(['r1', 'r2'], defaults, overrides)].sort(), [['p_view', 'read_only']]);
  // no roles: the defaults
  assert.deepEqual([...combinePropertyAccess([], defaults, overrides)].sort(), [['p_hidden', 'hidden'], ['p_view', 'read_only']]);
});

test('record creation checks every association before running creation hooks or writing', async (t) => {
  const target = {
    ...contacts, api_name: 'association_targets', label_plural: 'Targets', record_status: 'active',
    associates_with: [], activity_types: []
  };
  const source = {
    ...contacts, object_type_id: 'pc_0030', id_column: 'pc_0030_id',
    api_name: 'association_test_source', system_associations: []
  };
  t.mock.method(pool, 'query', async (sql: string) => ({
    rows: sql.includes('meta.schema_changes') ? [{ v: 'association-test' }]
      : sql.includes('from meta.pc_0001 o') ? [target] : []
  }));
  let visible = 0;
  const recordChecks = t.mock.fn(async (sql: string, params: unknown[]) => {
    assert.match(sql, /t\.created_by = any/);
    assert.deepEqual(params, [['first', 'second'], ['user:u1']]);
    return { rows: [{ n: visible }] };
  });
  const writes = t.mock.fn(async (sql: string, _params: unknown[]) => ({
    rows: [{ id: sql.startsWith('insert') ? 'created' : 'association' }]
  }));
  t.mock.method(pool, 'connect', async () => ({
    release() {},
    async query(sql: string, params: unknown[]) {
      if (sql.includes('count(*)')) return recordChecks(sql, params);
      if (sql.startsWith('insert') || sql.includes('meta.associate')) return writes(sql, params);
      return { rows: [] };
    }
  }));

  const hook = t.mock.fn(async () => ({}));
  onWrite(source.api_name, hook);
  const objects = new Map([[source.object_type_id, { ...NONE, create: true }]]);
  const principal = user(perms({ objects }));
  const associations = [{ object: target.api_name, id: 'first' }, { object: target.object_type_id, id: 'second', label_id: 'label' }];
  const create = () => createRecordWithUserAssociations(source, principal, {}, associations);

  await assert.rejects(create(), { status: 403 });
  assert.equal(recordChecks.mock.callCount(), 0);
  objects.set(target.object_type_id, { ...NONE, read: true });
  visible = 1;
  await assert.rejects(create(), { status: 404 });
  assert.equal(hook.mock.callCount(), 0);
  assert.equal(writes.mock.callCount(), 0);

  visible = 2;
  assert.equal(await create(), 'created');
  assert.equal(hook.mock.callCount(), 1);
  assert.equal(writes.mock.callCount(), 3);
  assert.deepEqual(writes.mock.calls[2].arguments[1], [source.object_type_id, 'created', target.object_type_id, 'second', 'label']);
});
