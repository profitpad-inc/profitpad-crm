import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_CELL_TEXT, xlsxStream } from './xlsx-stream.js';
import { readSheet } from './xlsx-read.testing.js';

async function* pagesOf(...pages: unknown[][][]) { yield* pages; }
async function make(columns: { label: string; type: string }[], pages: unknown[][][], sheetName = 'Contacts', timeZone = 'UTC') {
  const out: Buffer[] = [];
  for await (const b of xlsxStream(columns, pagesOf(...pages), { sheetName, timeZone })) out.push(b);
  return readSheet(Buffer.concat(out));
}

test('numbers, dates and times are typed, times in the time zone asked for', async () => {
  const columns = ['number', 'date', 'datetime', 'datetime', 'text'].map((type) => ({ label: type, type }));
  const { rows, styles } = await make(columns, [
    [['5', '2026-07-01', '2026-07-01T16:00:00Z', new Date('2026-01-01T17:00:00Z'), '007']],
    [[1.5, 'soon', 'x', null, null], ['', '1200-01-01', null, null, { a: 1 }]]
  ], 'Contacts', 'America/Toronto');
  const day = (iso: string) => (Date.parse(iso) - Date.UTC(1899, 11, 30)) / 86_400_000;
  // noon in Toronto in summer and in winter
  assert.deepEqual(rows[1], [5, day('2026-07-01T00:00Z'), day('2026-07-01T12:00Z'), day('2026-01-01T12:00Z'), '007']);
  assert.deepEqual(styles[1], [0, 1, 2, 2, 0]);
  assert.deepEqual(rows[2], [1.5, 'soon', 'x', null, null]);
  assert.deepEqual(rows[3], ['', '1200-01-01', null, null, '{"a":1}']);
});

test('text is kept as it is, without what XML or Excel refuse', async () => {
  const text = ' <b>Zoë & "co"</b>\r\n😀 ';
  const { rows, files } = await make([{ label: 'A & B', type: 'text' }], [[[text], ['a\u0000\u001fb'], ['x'.repeat(40_000)], ['_x0041_']]], "'Deals: won/lost [2026] and a long name'");
  assert.deepEqual(rows[0], ['A & B']);
  assert.equal(rows[1][0], text);
  assert.equal(rows[2][0], 'ab');
  assert.equal((rows[3][0] as string).length, MAX_CELL_TEXT);
  assert.equal(rows[4][0], '_x005F_x0041_');
  assert.match(files.get('xl/workbook.xml')!, /<sheet name="Deals  won lost  2026  and a l/);
});

test('no rows still make a workbook, and a failure while reading is passed on', async () => {
  assert.deepEqual((await make([{ label: 'A', type: 'text' }], [], '')).rows, [['A']]);
  async function* broken() { yield [['a']]; throw new Error('the database went away'); }
  await assert.rejects(async () => { for await (const _ of xlsxStream([{ label: 'A', type: 'text' }], broken(), { sheetName: 'A', timeZone: 'UTC' })); }, /went away/);
});
