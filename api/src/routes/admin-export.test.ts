import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { parse } from 'csv-parse/sync';
import { pool } from '../db.js';
import { adminRoutes } from './admin.js';

test('record export escapes CSV headings and text without changing numbers or XLSX rows', async (t) => {
  const objectId = 'pc_0010';
  const label = '+Notes';
  const note = '\nPlain multiline text';
  const values = ['=1+1', '+Text', '-Text', '@Text', '\tText', '\rText', note, '＝Text', 'Notes, with "quotes"', null];
  const rowId = (i: number) => String(i + 1).padStart(10, '0');
  const rows = values.map((name, i) => ({ pc_0010_id: rowId(i), name, amount: '-12.5' }));
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{
      object_type_id: objectId, api_name: 'contacts', kind: 'native', record_status: 'active',
      associates_with: [], search_properties: ['name']
    }] };
    if (sql.includes('from meta.pc_0002')) return { rows: [
      { object_type_id: objectId, api_name: 'name', label, type: 'text', record_status: 'active' },
      { object_type_id: objectId, api_name: 'amount', label: 'Amount', type: 'number', record_status: 'active' }
    ] };
    if (sql.includes('from crm."pc_0010" t')) return { rows };
    if (sql.includes('meta.record_count')) return { rows: [{ n: rows.length }] };
    if (/from (meta\.pc_0003|crm\.pc_0000|meta\.option_list_members)|insert into (auth\.security_events|meta\.export_jobs)/.test(sql)) return { rows: [] };
    assert.fail(`unexpected query: ${sql}`);
  });

  const server = Fastify();
  t.after(() => server.close());
  server.addHook('onRequest', async (req) => {
    req.principal = { keyId: null, name: 'session', scopes: new Set(['admin']), userId: 'a1', actor: 'user:a1', permissions: null };
  });
  await server.register(adminRoutes);
  const exportRecords = (format: 'csv' | 'xlsx') => server.inject({
    method: 'POST', url: '/v1/objects/contacts/exports', payload: { headings: 'labels', format }
  });

  const csv = await exportRecords('csv');
  assert.equal(csv.statusCode, 200, csv.body);
  assert.match(csv.headers['content-type'] ?? '', /^text\/csv/);
  assert.deepEqual(parse(csv.body), [
    ['Record ID', "'+Notes", 'Amount'],
    ...values.map((v, i) => [rowId(i), i < 8 ? `'${v}` : v ?? '', '-12.5'])
  ]);

  const xlsx = await exportRecords('xlsx');
  assert.equal(xlsx.statusCode, 200, xlsx.body);
  assert.equal(xlsx.json().columns[1].label, label);
  assert.deepEqual(xlsx.json().rows, values.map((v, i) => [rowId(i), v, -12.5]));
});
