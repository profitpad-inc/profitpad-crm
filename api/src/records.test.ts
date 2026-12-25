import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Principal } from './auth.js';
import type { Db } from './db.js';
import { batchReadRecords, getRecord, searchRecords } from './records.js';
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
