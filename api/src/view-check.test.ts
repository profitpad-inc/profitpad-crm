import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { pool } from './db.js';
import type { Box } from './render.js';
import { better, problems } from './view-check.js';
import type { RanQuery } from './view-speed.js';

after(() => pool.end());
const box = (b: Partial<Box>): Box => ({ tag: 'div', x: 0, y: 0, w: 10, h: 10, depth: 1, ...b });
const ran = (query: string, ms: number, more: Partial<RanQuery> = {}): RanQuery => ({ query, ms, rows: 1, runs: 1, ...more });

test('the same trouble in many elements is one problem', () => {
  const cut = () => box({ tag: 'td', class: 'name wide', text: 'Northwind', issues: ['text_cut'] });
  assert.deepEqual(problems([box({}), cut(), cut(), cut()]).map((p) => [p.issue, p.where, p.more]), [['text_cut', 'td.name', 2]]);
});

test('what the kit does on purpose is no problem', () => {
  assert.deepEqual(problems([
    box({ class: 'v-table', issues: ['off_right'], in_wide_table: true }),
    box({ tag: 'span', class: 'v-card-value', issues: ['text_cut'] }),
    box({ class: 'v-cards-outer', issues: ['overflow'] })
  ]), []);
  assert.equal(problems([box({ tag: 'td', issues: ['text_cut'], in_wide_table: true })]).length, 1);
  assert.equal(problems([box({ class: 'v-cards-outer', issues: ['off_right'] })]).length, 1);
});

test('the faster of two openings counts, unless it was a kept result', () => {
  assert.deepEqual(better([ran('a', 900), ran('b', 50), ran('c', 400)], [ran('a', 60), ran('b', 70), ran('c', 1, { from_cache: true })]).map((q) => q.ms), [60, 50, 400]);
});
