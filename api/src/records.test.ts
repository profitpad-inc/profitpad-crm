import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Principal } from './auth.js';
import type { Db } from './db.js';
import { batchReadRecords, bulkUpdateRecords, createRecord, getRecord, searchRecords, updateRecord } from './records.js';
import type { ObjectDef, PropertyDef } from './registry.js';

const reader: Principal = {
  keyId: 1, name: 'read scope', scopes: new Set(['read']), userId: null, actor: 'api:test', permissions: null
};

function fixture(object_type_id: string, api_name: string) {
  const properties = ['name', 'public_key'].map((name) => ({
    object_type_id, api_name: name, type: 'text', record_status: 'active', options: {}
  }) as PropertyDef);
  const id_column = object_type_id + '_id';
  const obj = {
    object_type_id, api_name, id_column, properties, byName: new Map(properties.map((p) => [p.api_name, p]))
  } as ObjectDef;
  const statements: string[] = [];
  const db = {
    async query(sql: string) {
      statements.push(sql);
      return { rows: [{ [id_column]: 'fixture', record_status: 'active', name: 'Example', public_key: 'synthetic-key' }] };
    }
  } as unknown as Db;
  return { obj, db, statements };
}

test('generic reads omit signer credentials, even with unrestricted record visibility', async () => {
  const { obj, db, statements } = fixture('pc_0068', 'signing_recipients');
  const rec = await getRecord(db, obj, reader, 'fixture');
  const batch = await batchReadRecords(db, obj, reader, { ids: ['fixture'] });
  assert.deepEqual(rec.properties, { name: 'Example' });
  assert.deepEqual(batch.results[0]?.properties, rec.properties);
  assert.equal(statements.length, 2);
  for (const sql of statements) assert.doesNotMatch(sql, /"public_key"/);
});

test('explicit signer key projections, filters and sorts are rejected before a query runs', async () => {
  const { obj, db, statements } = fixture('pc_0068', 'signing_recipients');
  await assert.rejects(getRecord(db, obj, reader, 'fixture', ['PUBLIC_KEY']), /unknown property/);
  await assert.rejects(batchReadRecords(db, obj, reader, { ids: ['fixture'], properties: ['public_key'] }), /unknown property/);
  await assert.rejects(searchRecords(obj, reader, { properties: ['public_key'] }), /unknown property/);
  await assert.rejects(searchRecords(obj, reader, {
    filter_groups: [{ filters: [{ property: 'public_key', operator: 'has_property' }] }]
  }), /unknown property/);
  await assert.rejects(searchRecords(obj, reader, { sorts: [{ property: 'public_key', direction: 'asc' }] }), /unknown sort property/);
  assert.deepEqual(statements, []);
});

test('unrelated public link properties retain their existing projection', async () => {
  const { obj, db } = fixture('pc_0022', 'quotes');
  const rec = await getRecord(db, obj, reader, 'fixture', ['public_key']);
  assert.deepEqual(rec.properties, { public_key: 'synthetic-key' });
});

function tripFixture(status = 'pending_approval', approver: string | null = '00000000a1') {
  const { obj } = fixture('pc_0900', 'trips');
  const editorId = '00000000a2';
  const approverId = '00000000a1';
  const property = (api_name: string, type: PropertyDef['type']): PropertyDef => ({
    pc_0002_id: api_name, object_type_id: obj.object_type_id, api_name, label: api_name, type,
    description: null, calc_sql: null, calc_output_type: null, calc_last_error: null,
    is_base: false, is_native: false, read_only: false, record_status: 'active',
    options: {}, dropdown_options: [], option_list: null
  });
  const dropdown = (name: string, values: string[]): PropertyDef => ({
    ...property(name, 'dropdown'), options: { single_value: true },
    dropdown_options: values.map((api_value, display_order) => ({
      api_value, label: api_value, display_order, record_status: 'active', parent_values: [],
      is_closed: false, is_won: false, probability: null, color: null
    }))
  });
  for (const prop of [
    dropdown('status', ['planning', 'pending_approval', 'approved', 'rejected', 'completed', 'cancelled']),
    dropdown('approver', [editorId, approverId]),
    property('approved_date', 'date'),
    property('approval_notes', 'text')
  ]) obj.byName.set(prop.api_name, prop);
  const editor: Principal = {
    ...reader, userId: editorId, scopes: new Set(['write']),
    permissions: {
      objects: new Map([[obj.object_type_id, { read: true, create: true, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false }]]),
      propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const writes: unknown[][] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      if (sql.includes('for update')) return { rows: [{ status: [status], approver: approver ? [approver] : null, approved_date: null, approval_notes: null }] };
      writes.push(params);
      return { rows: [{ id: 'trip' }] };
    }
  } as unknown as Parameters<typeof updateRecord>[0];
  return { obj, client, editor, approverId, designated: { ...editor, userId: approverId }, writes };
}

test('ordinary trip saves leave approval intact; the designated approver can decide', async () => {
  const { obj, client, editor, approverId, designated, writes } = tripFixture();
  await updateRecord(client, obj, editor, 'trip', { name: 'Updated itinerary', status: 'pending_approval', approver: approverId });
  await updateRecord(client, obj, designated, 'trip', { status: 'approved', approved_date: '2026-12-25' });
  assert.deepEqual(writes, [
    ['trip', 'Updated itinerary', ['pending_approval'], [approverId]],
    ['trip', ['approved'], '2026-12-25']
  ]);
});

test('trip approval and assignment checks apply before any record write', async () => {
  const { obj, client, editor, approverId, designated, writes } = tripFixture();
  await assert.rejects(bulkUpdateRecords(client, obj, editor, ['trip'], { STATUS: ['rejected'] }), { status: 403 });
  await assert.rejects(updateRecord(client, obj, editor, 'trip', { approver: null }), { status: 403 });
  await assert.rejects(updateRecord(client, obj, editor, 'trip', { approval_notes: 'Approval note' }), { status: 403 });
  await assert.rejects(updateRecord(client, obj, editor, 'trip', { approved_date: '2026-12-25' }), { status: 403 });
  await assert.rejects(updateRecord(client, obj, designated, 'trip', { status: 'completed' }), { status: 400 });
  await assert.rejects(updateRecord(tripFixture('pending_approval', null).client, obj, editor, 'trip', { status: 'approved' }), { status: 403 });
  await assert.rejects(createRecord(client, obj, editor, { approver: editor.userId }), { status: 403 });
  await assert.rejects(createRecord(client, obj, editor, { status: 'approved', approver: approverId }), { status: 403 });
  assert.deepEqual(writes, []);

  await createRecord(client, obj, editor, { name: 'New trip', approver: approverId });
  await updateRecord(client, obj, { ...editor, permissions: null }, 'trip', { approver: editor.userId });
  assert.deepEqual(writes, [['New trip', [approverId]], ['trip', [editor.userId]]]);
});
