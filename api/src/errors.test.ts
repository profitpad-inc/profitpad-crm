import { test } from 'node:test';
import assert from 'node:assert/strict';
import { friendlyPgMessage, fromPg } from './errors.js';

test('property name clashes read as a plain sentence without internal ids', () => {
  const m = friendlyPgMessage('a property labeled "Phone" already exists on pc_0010');
  assert.match(m ?? '', /^A property with this name already exists on .+\. Pick another name\.$/);
  assert.match(friendlyPgMessage('a property with api_name "uxt_text" already exists on pc_0010') ?? '', /internal name "uxt_text"/);
});

test('min above max says how to fix it', () => {
  assert.equal(friendlyPgMessage('min cannot be greater than max'), 'The minimum is larger than the maximum. Make the minimum smaller or the maximum larger.');
});

test('a missing record keeps "not found" for pages that look for it', () => {
  assert.match(friendlyPgMessage('record contacts/0000000001 does not exist') ?? '', /not found/);
  assert.match(friendlyPgMessage('record 0000000001 does not exist') ?? '', /not found/);
});

test('unknown messages pass through, and the raw text stays in details', () => {
  assert.equal(friendlyPgMessage('something else'), null);
  const err = fromPg({ code: '22023', message: 'min cannot be greater than max', detail: 'private diagnostic' });
  assert.equal(err?.status, 400);
  assert.equal(err?.code, 'invalid_request');
  assert.deepEqual(err?.details, { raw: 'min cannot be greater than max' });
});

test('database check failures do not expose row values or constraint identifiers', () => {
  const err = fromPg({
    code: '23514',
    message: 'new row for relation "pc_0010" violates check constraint "pcc_00000000a4_single_line"',
    constraint: 'pcc_00000000a4_single_line',
    detail: 'Failing row contains (hidden value).'
  });
  assert.equal(err?.status, 400);
  assert.equal(err?.code, 'rule_violation');
  assert.match(err?.message ?? '', /^A value does not meet a record rule/);
  assert.equal(err?.details, undefined);
});

test('application rules raised by the database keep their message without diagnostics', () => {
  const err = fromPg({
    code: '23514',
    message: 'existing records break the new rule',
    detail: 'private diagnostic'
  });
  assert.equal(err?.message, 'existing records break the new rule');
  assert.equal(err?.details, undefined);
});
