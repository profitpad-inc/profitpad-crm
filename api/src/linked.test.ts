import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeOffset, encodeOffset, LINKED_MAX, pageLimit } from './linked.js';

test('linked page cursors round-trip and bad ones are refused', () => {
  assert.equal(decodeOffset(encodeOffset(30)), 30);
  assert.equal(decodeOffset(undefined), 0);
  assert.throws(() => decodeOffset(Buffer.from('-1').toString('base64url')), /cursor/);
  assert.throws(() => decodeOffset(Buffer.from('abc').toString('base64url')), /cursor/);
});

test('page limits: the default when left out, 1 to LINKED_MAX otherwise', () => {
  assert.equal(pageLimit(undefined, 10), 10);
  assert.equal(pageLimit('', 10), 10);
  assert.equal(pageLimit('25', 10), 25);
  assert.equal(pageLimit(LINKED_MAX, 10), LINKED_MAX);
  assert.throws(() => pageLimit('0', 10), /limit/);
  assert.throws(() => pageLimit(String(LINKED_MAX + 1), 10), /limit/);
  assert.throws(() => pageLimit('2.5', 10), /limit/);
});
