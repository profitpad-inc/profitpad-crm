// Files read and written in the browser by an import (web/src/lib).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unescapeFormula } from '../../web/src/lib/csv-text.js';

// loaded by address: the web app's own imports do not type check from here
const load = (name: string) => import(new URL(`../../web/src/lib/${name}.ts`, import.meta.url).href);
const { MAX_IMPORT_ROWS, parseDelimited, parseText, toSheet } = await load('import-parse');
const { toCsv } = await load('import-values');

test('a CSV of import problems holds no formulas, and reads back the same', () => {
  const rows = [
    ['Name', 'Amount', 'Phone', '=HYPERLINK("https://example.com")'],
    ['=1+1', '-5', '+1 (555) 010-2000', '@SUM(A1)'],
    ['-cmd', '+5.25', "'=quoted", '\t=1'],
    ['plain, text', '1e5', '555 010 2000', 'a=b']
  ];
  const csv = toCsv(rows);
  assert.match(csv, /^'=1\+1,-5,\+1 \(555\) 010-2000,'@SUM\(A1\)\r$/m);
  assert.ok(!/(^|,)"?=/m.test(csv), csv);
  assert.deepEqual(parseDelimited(csv, ',').map((r: string[]) => r.map(unescapeFormula)), rows);
});

test('one very wide row does not fill up every other row', () => {
  const wide = `a,b\n${'x,'.repeat(2000)}x\n${'1,2\n'.repeat(5000)}`;
  assert.throws(() => parseText(wide), /too large: 2,001 columns/);
  // only separators, no values: dropped
  assert.equal(parseText(`a,b\n${','.repeat(100_000)}\n1,2${','.repeat(100_000)}\n`).headers.length, 2);
});

test('rows are filled up to the widest one, and too many rows keep their count', () => {
  const s = toSheet('s', [['a', ''], ['1'], ['', ''], ['2', '3', '']]);
  assert.deepEqual(s, { name: 's', headers: ['a', 'Column 2'], rows: [['1', ''], ['2', '3']] });
  assert.equal(parseText(`a\n${'1\n'.repeat(200_000)}`).rows.length, 200_000);
  assert.ok(200_000 > MAX_IMPORT_ROWS);
});
