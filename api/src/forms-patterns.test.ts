import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanAnswers, patternMatches, type FormDefinition } from './forms.js';

const form = (pattern: string, pattern_message?: string): FormDefinition => ({
  fields: [{ name: 'code', label: 'Code', type: 'text', required: true, format: 'regex', pattern, ...(pattern_message ? { pattern_message } : {}) }],
  submit_label: 'Send', success_message: 'Thanks'
});

test('ordinary patterns match the whole answer, as before', () => {
  assert.deepEqual(cleanAnswers(form('[A-Z]\\d[A-Z] ?\\d[A-Z]\\d'), { code: 'K1A 0B1' }), { code: 'K1A 0B1' });
  assert.throws(() => cleanAnswers(form('\\d{3}'), { code: '1234' }), /Code is not in the expected format/);
  assert.throws(() => cleanAnswers(form('a|b', 'Pick a or b.'), { code: 'ab' }), /^ApiError: Pick a or b\.$|Pick a or b\./);
  assert.equal(patternMatches('(?<x>é+)\\k<x>', 'éé'), true);
  assert.equal(patternMatches('(\\w+\\s?)+', 'some ordinary words'), true);
});

test('a pattern that would take ages is stopped and the answer refused', () => {
  const start = Date.now();
  assert.throws(() => cleanAnswers(form('(a+)+'), { code: `${'a'.repeat(60)}!` }), /not in the expected format/);
  assert.ok(Date.now() - start < 2000);
  // the next answers are checked normally
  assert.equal(patternMatches('\\d+', '42'), true);
});
