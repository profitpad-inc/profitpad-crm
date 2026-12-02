import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callName, noteName, plainNoteText } from './activity-names.js';

const now = new Date('2026-12-02T15:00:00Z');

test('an unnamed call is named for its type, contact and day', () => {
  assert.equal(callName({}, now), 'Call, Dec 2, 2026');
  assert.equal(callName({ started_at: '2026-11-30T09:00:00Z' }, now, 'Rita Tester'), 'Call with Rita Tester, Nov 30, 2026');
  assert.equal(callName({ call_type: ['meeting'] }, now), 'Meeting, Dec 2, 2026');
  assert.equal(callName({ started_at: 'not a date' }, now), 'Call, Dec 2, 2026');
});

test('an unnamed note takes its first 60 characters of text, without markup', () => {
  assert.equal(noteName('<p>Called back about the <b>renewal</b>.</p>'), 'Called back about the renewal.');
  assert.equal(noteName('<p></p>'), null);
  assert.equal(noteName(null), null);
  const long = noteName('word '.repeat(30)) ?? '';
  assert.ok(long.length <= 61 && long.endsWith('…'), long);
});

test('an unnamed note keeps no mention code or Markdown markers', () => {
  assert.equal(noteName('Ask @[Rita Tester](u_12) about the **renewal**'), 'Ask @Rita Tester about the renewal');
  assert.equal(noteName('# Call notes\n- *quick* check of `price_list`\n> see [the quote](https://x.test/q)'), 'Call notes quick check of price_list see the quote');
  assert.equal(noteName('~~old~~ new terms for snake_case_name'), 'old new terms for snake_case_name');
  assert.equal(plainNoteText('2 * 3 = 6'), '2 * 3 = 6');
});
