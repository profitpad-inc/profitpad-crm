import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'csv-parse/sync';
import Fastify from 'fastify';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { unescapeFormula } from '../csv-text.js';
import { ApiError } from '../errors.js';
import { unescapeFormula as unescapeInBrowser } from '../../../web/src/lib/csv-text.js';
import { adminRoutes } from './admin.js';
import { readSheet } from '../xlsx-read.testing.js';

test('exports bound the selected columns; a small one comes whole, a large one as it is made, and both are logged', async (t) => {
  // (the browser stand-in below keeps a connection open)
  const app = Fastify({ forceCloseConnections: true });
  t.after(() => app.close());
  const principal: Principal = {
    keyId: 1, name: 'export test', userId: null, actor: 'api:test', scopes: new Set(['admin']), permissions: null
  };
  app.addHook('onRequest', async (req) => { req.principal = principal; });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ message: err.message });
    return reply.send(err);
  });
  const id = 'pc_0010_id';
  const extra = Array.from({ length: 199 }, (_, i) => `extra_${i}`);
  let pages = 0;
  let history = 0;
  let large = false;
  const value = 'Zoë, "CRM"\nNotes';
  const bigValue = '😀'.repeat(25_000);
  const logged: { rows: number; stopped?: boolean }[] = [];
  t.mock.method(pool, 'query', async (sql: string, params: unknown[]) => {
    if (sql.includes('insert into auth.security_events')) logged.push(JSON.parse(params[7] as string));
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: 'export-test' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{
      object_type_id: 'pc_0010', api_name: 'contacts', kind: 'native', record_status: 'active', associates_with: []
    }] };
    if (sql.includes('from meta.pc_0002')) return { rows: [id, 'name', 'score', ...extra].map((api_name) => ({
      object_type_id: 'pc_0010', pc_0002_id: api_name, api_name, label: api_name,
      type: api_name === 'score' ? 'number' : 'text', record_status: 'active'
    })) };
    if (/from meta\.(?:pc_0003|option_list_members)|from crm\.pc_0000/.test(sql)) return { rows: [] };
    if (sql.includes('meta.record_count')) return { rows: [{ n: large ? 600 : 1 }] };
    // the order first, then the records page by page
    if (sql.startsWith('select string_agg(id')) return { rows: [{ ids: Array.from({ length: large ? 600 : 1 }, (_, i) => String(i + 1).padStart(10, '0')).join(',') }] };
    if (sql.startsWith(`select t."${id}" from crm."pc_0010"`)) assert.fail('ids are read as one text');
    if (sql.includes('from crm."pc_0010"')) {
      pages++;
      return { rows: large
        ? Array.from({ length: 200 }, (_, i) => ({ [id]: String(i + 200 * pages).padStart(10, '0'), name: bigValue }))
        : [{ [id]: '0000000001', name: value, score: '5' }] };
    }
    if (/insert into (auth\.security_events|meta\.export_jobs)/.test(sql)) {
      history++;
      return { rows: [] };
    }
    throw new Error(`unexpected query: ${sql}`);
  });
  await app.register(adminRoutes);
  const run = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/v1/objects/contacts/exports', payload });

  const properties = ['score', 'NAME', 'score', 'name', 'id', id];
  const csv = await run({ properties });
  assert.equal(csv.statusCode, 200);
  assert.equal(csv.body, 'id,score,name\n0000000001,5,"Zoë, ""CRM""\nNotes"\n');
  const workbook = await run({ properties, format: 'xlsx' });
  assert.equal(workbook.statusCode, 200);
  assert.match(String(workbook.headers['content-type']), /spreadsheetml/);
  assert.deepEqual(readSheet(workbook.rawPayload).rows, [['id', 'score', 'name'], ['0000000001', 5, value]]);
  assert.equal(workbook.headers['x-record-count'], '1');
  assert.equal(history, 4);

  pages = 0;
  const tooMany = await run({ properties: ['name', 'score', ...extra] });
  assert.equal(tooMany.statusCode, 400);
  assert.match(tooMany.json().message, /200 properties/);
  assert.equal(pages, 0);
  // no list means every property, however many there are
  const every = await run({});
  assert.equal(every.statusCode, 200, every.body);
  assert.equal(every.body.split('\n')[0].split(',').length, 202);
  assert.equal(history, 6);

  large = true;
  // 600 records of 100 KB: over what is made in memory
  logged.length = 0;
  pages = 0;
  const res = await run({ properties: ['name'] });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-length'], undefined);
  assert.equal(res.headers['x-record-count'], '600');
  assert.equal(pages, 3);
  assert.equal(res.rawPayload.length, 'id,name\n'.length + 600 * (Buffer.byteLength(bigValue) + 12));
  assert.deepEqual(logged.map((l) => [l.rows, l.stopped]), [[600, undefined]]);

  // someone who stops it halfway has what came so far, and that is logged
  logged.length = 0;
  pages = 0;
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const stop = new AbortController();
  const half = await fetch(`${url}/v1/objects/contacts/exports`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"properties":["name"]}', signal: stop.signal });
  await half.body!.getReader().read();
  stop.abort();
  for (let i = 0; i < 200 && !logged.length; i++) await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(logged.length, 1);
  assert.equal(logged[0].stopped, true);
  assert.ok(logged[0].rows >= 200);

  const zone = await run({ time_zone: 'Mars/Base' });
  assert.equal(zone.statusCode, 400);
});

test('CSV exports escape text a spreadsheet would run, not numbers or phones, and an import takes it off', async (t) => {
  const objectId = 'pc_0010';
  const label = '+Notes';
  const note = '\nPlain multiline text';
  const values = ['=1+1', '+Text', '-Text', '@Text', '\tText', '\rText', note, '＝Text', "'=1+1", 'Notes, with "quotes"', null];
  const rowId = (i: number) => String(i + 1).padStart(10, '0');
  const rows = values.map((name, i) => ({ pc_0010_id: rowId(i), name, amount: '-12.5', phone: [{ value: '+16045551234' }, { value: '+442071838750' }] }));
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{
      object_type_id: objectId, api_name: 'contacts', kind: 'native', record_status: 'active',
      associates_with: [], search_properties: ['name']
    }] };
    if (sql.includes('from meta.pc_0002')) return { rows: [
      { object_type_id: objectId, api_name: 'name', label, type: 'text', record_status: 'active' },
      { object_type_id: objectId, api_name: 'amount', label: 'Amount', type: 'number', record_status: 'active' },
      { object_type_id: objectId, api_name: 'phone', label: 'Phone', type: 'phone', record_status: 'active' }
    ] };
    if (sql.startsWith('select string_agg(id')) return { rows: [{ ids: rows.map((r) => r.pc_0010_id).join(',') }] };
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
    ['Record ID', "'+Notes", 'Amount', 'Phone'],
    ...values.map((v, i) => [rowId(i), i < 9 ? `'${v}` : v ?? '', '-12.5', '+16045551234; +442071838750'])
  ]);

  // read back as the import reads it, on the server and in the browser
  for (const undo of [unescapeFormula, unescapeInBrowser]) {
    const back = parse(csv.body).map((r: string[]) => r.map(undo));
    assert.equal(back[0][1], label);
    assert.deepEqual(back.slice(1).map((r: string[]) => r[1]), values.map((v) => v ?? ''));
  }

  const xlsx = await exportRecords('xlsx');
  assert.equal(xlsx.statusCode, 200);
  const [heads, ...cells] = readSheet(xlsx.rawPayload).rows;
  assert.equal(heads[1], label);
  assert.deepEqual(cells, values.map((v, i) => [rowId(i), v, -12.5, '+16045551234; +442071838750']));
});
