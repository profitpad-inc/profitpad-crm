import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkInputs, compileSource, parseQueries } from './views.js';

// Views a migration puts in every CRM never go through the save that checks a
// view's code, so check it here. Their SQL is checked in db/tests.
const STOCK = [
  { slug: 'prospecting-lead-stages', file: '0215_prospecting_view.sql' },
  { slug: 'deals-board', file: '0245_deals_board_view.sql' }
];

for (const { slug, file } of STOCK) {
  test(`stock view ${slug}: compiles and its queries parse`, () => {
    const sql = readFileSync(new URL(`../../db/migrations/${file}`, import.meta.url), 'utf8');
    const source = sql.split('$src$')[1];
    const queries = parseQueries(JSON.parse(sql.split('$q$')[1]));
    checkInputs(source);
    assert.match(compileSource(source), /exports\.default/);
    // every query the code asks for exists, and none is left over
    const used = new Set([...source.matchAll(/useQuery\('([a-z_]+)'/g)].map((m) => m[1]));
    assert.deepEqual([...used].sort(), Object.keys(queries).sort());
  });
}

// Views the sample data script adds (scripts/generate_sample_data.py, VIEWS).
for (const name of ['nps-surveys']) {
  test(`sample view ${name}: compiles and its queries parse`, () => {
    const read = (ext: string) => readFileSync(new URL(`../../scripts/sample-views/${name}.${ext}`, import.meta.url), 'utf8');
    const source = read('tsx');
    const queries = parseQueries(JSON.parse(read('queries.json')));
    checkInputs(source);
    assert.match(compileSource(source), /exports\.default/);
    const used = new Set([...source.matchAll(/useQuery\('([a-z_]+)'/g)].map((m) => m[1]));
    assert.deepEqual([...used].sort(), Object.keys(queries).sort());
  });
}
