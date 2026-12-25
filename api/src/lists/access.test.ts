import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { createRecord, updateRecord } from '../records.js';
import { getObject } from '../registry.js';
import type { ListCondition } from './compile.js';
import { currentMembersSql, previewDefinition, refreshList } from './members.js';
import './worker.js';

test('list previews and writes enforce property access before evaluating or saving filters', async (t) => {
  const access = { read: true, create: true, edit: true, delete: true, readAll: false, editAll: true, deleteAll: false };
  const caller: Principal = {
    keyId: null, name: 'rep', userId: '0000000001', actor: 'user:0000000001', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map(['pc_0010', 'pc_0012', 'pc_0064'].map((id) => [id, access])),
      propertyAccess: new Map([['private_note', 'hidden'], ['private_amount', 'hidden'], ['name', 'read_only']]),
      ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [['pc_0010', 'contacts'], ['pc_0012', 'deals'], ['pc_0064', 'lists']].map(([object_type_id, api_name]) =>
        ({ object_type_id, api_name, kind: 'native', record_status: 'active', activity_types: [], associates_with: ['deals'] })) };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: [
        ['pc_0010', 'name', 'text'], ['pc_0010', 'private_note', 'text'], ['pc_0010', 'score', 'number'],
        ['pc_0012', 'private_amount', 'number'], ['pc_0064', 'definition', 'text'], ['pc_0064', 'refresh_schedule', 'text']
      ].map(([object_type_id, api_name, type]) =>
        ({ pc_0002_id: api_name, object_type_id, api_name, type, options: {}, record_status: 'active' })) };
    }
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('left join meta.pc_0004')) return { rows: [{ code: 'pc_0012', forward: true, reverse: false }] };
    assert.fail(`Unexpected pool query: ${sql}`);
  });

  const id = '0000000002';
  const def = (condition: ListCondition) => ({ match: 'all' as const, groups: [{ conditions: [condition] }] });
  const deals = { object: 'deals' };
  const saved = {
    id, name: 'List', pc_0064_id: id, list_object: 'contacts', list_type: 'dynamic' as const,
    definition: JSON.stringify(def({ property: 'private_note', operator: 'has_property' })),
    record_status: 'active', refresh_schedule: 'manual', member_count: null, last_refreshed_at: null, refresh_error: null
  };
  const writes: string[] = [];
  const queries: string[] = [];
  const client = {
    async query(sql: string) {
      if (sql.includes('from crm."pc_0064"') || sql.includes('from crm.pc_0064')) return { rows: [saved] };
      if (sql.startsWith('update crm."pc_0064"')) writes.push(sql);
      else queries.push(sql);
      return { rows: [{ n: 3 }] };
    },
    release() {}
  } as unknown as pg.PoolClient;
  const connect = t.mock.method(pool, 'connect', async () => client);
  const lists = await getObject('lists');
  for (const condition of [
    { property: 'private_note', operator: 'has_property' },
    { property: 'private_amount', operator: 'has_property', association: deals },
    { property: 'name', operator: 'eq', compare_to: { property: 'private_note' } },
    { property: 'score', operator: 'lt', compare_to: { property: 'private_amount', association: deals } },
    { property: 'private_amount', operator: 'gt', association: deals, compare_to: { property: 'score' } }
  ]) {
    const definition = def(condition);
    await assert.rejects(previewDefinition(caller, 'contacts', definition), /unknown property "private_/);
    await assert.rejects(createRecord(client, lists, caller, { list_object: 'contacts', definition: JSON.stringify(definition) }), /unknown property "private_/);
    await assert.rejects(updateRecord(client, lists, caller, id, { Definition: JSON.stringify(definition) }), /unknown property "private_/);
  }
  assert.equal(connect.mock.callCount(), 0);
  await assert.rejects(updateRecord(client, lists, caller, id, { Refresh_Schedule: 'hourly' }), /unknown property "private_note"/);
  assert.deepEqual(writes, []);

  await assert.rejects(refreshList(id, caller), /unknown property "private_note"/);
  assert.ok(!queries.some((sql) => sql.includes('meta.list_members')));

  // Read-only properties are still readable, and the preview's documented
  // count covers all matches while the sample remains restricted.
  const visible = def({ property: 'name', operator: 'has_property' });
  const preview = await previewDefinition(caller, 'contacts', visible);
  assert.equal(preview.count, 3);
  assert.doesNotMatch(queries.find((sql) => sql.startsWith('select count(*)'))!, /created_by = any/);
  assert.match(queries.find((sql) => sql.includes('limit 5'))!, /created_by = any/);
  await updateRecord(client, lists, caller, id, { definition: JSON.stringify(visible) });
  assert.equal(writes.length, 1);

  // Live campaign evaluation continues to use the system's permissions.
  assert.match(await currentMembersSql(saved, []), /"private_note" is not null/);
});
