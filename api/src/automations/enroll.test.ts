import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickTrigger, readIds, readMode } from './enroll.js';

test('enroll modes: the four known ones, nothing else', () => {
  for (const m of ['criteria', 'list_new', 'list_all', 'records']) assert.equal(readMode(m), m);
  assert.throws(() => readMode('everything'), /mode/);
  assert.throws(() => readMode(undefined), /mode/);
});

test('picked records: ids, deduplicated, at most 100', () => {
  assert.deepEqual(readIds(['0000000001', ' 0000000001', '0000000002']), ['0000000001', '0000000002']);
  assert.throws(() => readIds([]), /ids/);
  assert.throws(() => readIds('0000000001'), /ids/);
  assert.throws(() => readIds(['abc']), /record ids/);
  assert.throws(() => readIds(Array.from({ length: 101 }, (_, i) => String(i + 1))), /at most 100/);
});

test('the trigger: record and criteria triggers only, the first by default', () => {
  const triggers = [{ type: 'schedule' }, { type: 'record' }, { type: 'criteria' }];
  assert.equal(pickTrigger(triggers, undefined), 1);
  assert.equal(pickTrigger(triggers, 2), 2);
  assert.equal(pickTrigger(triggers, '2'), 2);
  assert.throws(() => pickTrigger(triggers, 0), /record or criteria/);
  assert.throws(() => pickTrigger([{ type: 'schedule' }], undefined), /record or criteria trigger/);
});
