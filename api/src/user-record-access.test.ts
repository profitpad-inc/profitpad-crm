import assert from 'node:assert/strict';
import { test } from 'node:test';
import type pg from 'pg';
import { FULL_OBJECT_ACCESS, type Principal } from './auth.js';
import { updateRecord, upsertProperties } from './records.js';
import type { ObjectDef, OptionDef, PropertyDef } from './registry.js';

function property(api_name: string, type: PropertyDef['type'], options = {}, dropdown_options: OptionDef[] = []): PropertyDef {
  return { api_name, type, options, dropdown_options, record_status: 'active' } as PropertyDef;
}
const properties = [
  property('email', 'email', { unique: true }),
  property('status', 'dropdown', { single_value: true }, [{ api_value: 'deactivated' } as OptionDef]),
  property('first_name', 'text')
];
const users = {
  object_type_id: 'pc_0000', api_name: 'users', id_column: 'pc_0000_id', label_singular: 'User',
  byName: new Map(properties.map((p) => [p.api_name, p]))
} as ObjectDef;
const id = '0000000001';

function editor(managesUsers = false): Principal {
  return {
    keyId: null, name: 'session', actor: 'user:editor', userId: 'editor', scopes: new Set(['write']),
    session: { id: '1', signedInAt: new Date() },
    permissions: {
      objects: new Map([[users.object_type_id, FULL_OBJECT_ACCESS]]), propertyAccess: new Map(),
      granted: new Set(managesUsers ? ['users', 'import'] : ['import']), ownScope: 'own', teamUserIds: [],
      sharingRules: [], knowledgeAccess: 'none'
    }
  };
}

function fixture(targetIsTeamAdmin = false) {
  const writes: unknown[][] = [];
  const db = { async query(sql: string, params: unknown[]) {
    if (sql.includes('for update')) return { rows: [{ email: [{ value: 'user@example.com', label: 'Work' }], status: ['active'] }] };
    if (sql.includes('from crm.associations_both')) return { rows: [{ team_id: 'team' }] };
    if (sql.includes('join auth.role_assignments')) {
      assert.deepEqual(params, [id, ['team']]);
      return { rows: targetIsTeamAdmin ? [{ is_admin: true }] : [] };
    }
    if (sql.includes('where role_id = any') || sql.includes('from auth.property_access_defaults')) return { rows: [] };
    if (sql.startsWith('update crm."pc_0000"')) {
      writes.push(params);
      return { rows: [] };
    }
    assert.fail(`unexpected query: ${sql}`);
  } } as unknown as pg.PoolClient;
  return { db, writes };
}

test('Users edit and Import permissions cannot change login email or status', async () => {
  const { db, writes } = fixture();
  const p = editor();
  for (const changes of [{ Email: 'new@example.com' }, { STATUS: 'deactivated' }]) {
    await assert.rejects(updateRecord(db, users, p, id, changes), { status: 403, message: /Users permission/ });
  }
  assert.deepEqual(writes, []);
});

test('an upsert can match an existing login email and edit a profile field', async () => {
  const { db, writes } = fixture(true);
  const row = await upsertProperties(db, users, 'email', id, { email: 'USER@example.com', first_name: 'New name' });
  await updateRecord(db, users, editor(), id, row);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][2], 'New name');
});

test('Users management cannot change the sign-in fields of a team Super Admin', async () => {
  const { db, writes } = fixture(true);
  await assert.rejects(updateRecord(db, users, editor(true), id, { status: 'deactivated' }),
    { status: 403, message: /only Super Admins/ });
  assert.deepEqual(writes, []);
});

test('a stale browser session and a connected app cannot make sensitive changes', async () => {
  const { db, writes } = fixture();
  const p = editor(true);
  p.session!.signedInAt = new Date(0);
  await assert.rejects(updateRecord(db, users, p, id, { status: 'deactivated' }), { code: 'reauth_required' });
  await assert.rejects(updateRecord(db, users, {
    ...p, permissions: null, session: undefined,
    oauth: { clientId: 'test', clientName: 'Test', grantId: 1, expiresAt: new Date() }
  }, id, { status: 'deactivated' }), { status: 403, message: /Users permission/ });
  assert.deepEqual(writes, []);
});

test('a recent Users manager can change a regular account, and a Super Admin can change a Super Admin', async () => {
  const regular = fixture();
  await updateRecord(regular.db, users, editor(true), id, { status: 'deactivated' });
  assert.deepEqual(regular.writes, [[id, ['deactivated']]]);

  const admin = fixture(true);
  await updateRecord(admin.db, users, { ...editor(), permissions: null }, id, { email: ['new@example.com'] });
  assert.deepEqual(admin.writes, [[id, '[{"value":"new@example.com"}]']]);
});
