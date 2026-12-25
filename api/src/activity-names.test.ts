import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import type { ObjectPermission, Principal } from './auth.js';
import { pool } from './db.js';
import { createRecord, createRecordWithUserAssociations } from './records.js';
import { getObject } from './registry.js';
import { callName, noteName, plainNoteText } from './activity-names.js';

const now = new Date('2026-12-02T15:00:00Z');

test('an unnamed call is named for its type, contact and day', () => {
  assert.equal(callName({}, now), 'Call, Dec 2, 2026');
  assert.equal(callName({ started_at: '2026-11-30T09:00:00Z' }, now, 'Rita Tester'), 'Call with Rita Tester, Nov 30, 2026');
  assert.equal(callName({ call_type: ['meeting'] }, now), 'Meeting, Dec 2, 2026');
  assert.equal(callName({ started_at: 'not a date' }, now), 'Call, Dec 2, 2026');
});

test('an unnamed note takes its first 60 characters of text, without markup', () => {
  assert.equal(noteName('<p>Called back about the <b>renewal</b>.</p>'), 'Called back about the renewal.');
  assert.equal(noteName('<p></p>'), null);
  assert.equal(noteName(null), null);
  const long = noteName('word '.repeat(30)) ?? '';
  assert.ok(long.length <= 61 && long.endsWith('…'), long);
});

test('an unnamed note keeps no mention code or Markdown markers', () => {
  assert.equal(noteName('Ask @[Rita Tester](u_12) about the **renewal**'), 'Ask @Rita Tester about the renewal');
  assert.equal(noteName('# Call notes\n- *quick* check of `price_list`\n> see [the quote](https://x.test/q)'), 'Call notes quick check of price_list see the quote');
  assert.equal(noteName('~~old~~ new terms for snake_case_name'), 'old new terms for snake_case_name');
  assert.equal(plainNoteText('2 * 3 = 6'), '2 * 3 = 6');
});

test('call creation checks association access before writing and only copies visible names', async (t) => {
  const objects = [['pc_0030', 'calls'], ['pc_0010', 'contacts'], ['pc_0011', 'companies']].map(([object_type_id, api_name]) => ({
    object_type_id, api_name, label_plural: api_name, kind: 'native', record_status: 'active',
    associates_with: [], system_associations: [], activity_types: []
  }));
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('meta.schema_changes')) return { rows: [{ v: 'activity-names-test' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: objects };
    if (sql.includes('from meta.pc_0002')) return { rows: objects.map(({ object_type_id }) => ({
      pc_0002_id: object_type_id + '_name', object_type_id, api_name: 'name', type: 'text', record_status: 'active', options: {}
    })) };
    return { rows: [] };
  });
  const calls = await getObject('calls');
  const permission: ObjectPermission = {
    read: true, create: true, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false
  };
  const principal: Principal = {
    keyId: null, name: 'Test user', scopes: new Set(['write']), userId: 'test-user', actor: 'user:test-user',
    permissions: {
      objects: new Map([['pc_0030', permission], ['pc_0010', permission], ['pc_0011', permission]]),
      propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const permissions = principal.permissions!;
  const associated: unknown[][] = [];
  const titles: unknown[] = [];
  const nameReads: string[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      if (/^(begin|commit|rollback|select set_config)/.test(sql)) return { rows: [] };
      if (sql.includes('count(*)')) {
        assert.match(sql, /t\.created_by = any/);
        assert.deepEqual(params[1], ['user:test-user']);
        return { rows: [{ n: (params[0] as string[]).filter((id) => id !== 'unavailable').length }] };
      }
      if (sql.includes('btrim(t.name)')) {
        assert.match(sql, /t\.created_by = any/);
        assert.deepEqual(params[1], ['user:test-user']);
        nameReads.push(params[0] as string);
        return { rows: params[0] === 'unavailable' ? [] : [{ name: params[0] === 'contact' ? 'Example Contact' : 'Example Company' }] };
      }
      if (sql.startsWith('insert into crm."pc_0030"')) {
        titles.push(params[0]);
        return { rows: [{ id: 'new-call' }] };
      }
      if (sql.includes('meta.associate')) {
        associated.push(params);
        return { rows: [] };
      }
      assert.fail(sql);
    },
    release() {}
  } as unknown as pg.PoolClient;
  t.mock.method(pool, 'connect', async () => client);
  const contact = { object: 'pc_0010', id: 'contact' };
  const company = { object: 'companies', id: 'company' };

  await assert.rejects(createRecordWithUserAssociations(calls, principal, {}, [contact, { ...company, id: 'unavailable' }]), { status: 404 });
  permissions.objects.set('pc_0011', { ...permission, read: false });
  await assert.rejects(createRecordWithUserAssociations(calls, principal, {}, [contact, company]), { status: 403 });
  assert.deepEqual([nameReads, titles, associated], [[], [], []]);
  permissions.objects.set('pc_0011', permission);

  await createRecordWithUserAssociations(calls, principal, {}, [contact, company]);
  assert.match(String(titles[0]), /^Call with Example Contact, /);
  permissions.propertyAccess.set('pc_0010_name', 'hidden');
  await createRecordWithUserAssociations(calls, principal, {}, [contact, company]);
  assert.match(String(titles[1]), /^Call with Example Company, /);
  assert.deepEqual(nameReads, ['contact', 'company']);
  assert.equal(associated.length, 4);

  // Even a hook called from an internal create path uses the caller's row filter.
  permissions.propertyAccess.delete('pc_0010_name');
  await createRecord(client, calls, principal, {}, [{ ...contact, id: 'unavailable' }]);
  assert.match(String(titles[2]), /^Call, /);
});
