import assert from 'node:assert/strict';
import { test } from 'node:test';

const { newer } = await import('./signal-version.js');
const { tooOld } = await import('./signal.js');

test('versions compare by number', () => {
  assert.equal(newer('0.14.11', '0.14.9'), true);
  assert.equal(newer('0.14.9', '0.14.11'), false);
  assert.equal(newer('0.15.0', '0.14.11'), true);
  assert.equal(newer('0.14.11', '0.14.11'), false);
});

test('Signal saying the client is too old is told apart from other errors', () => {
  assert.equal(tooOld('Failed to send message: [499] StatusCode: 499 (DeprecatedVersionException)'), true);
  assert.equal(tooOld('StatusCode: 499'), true);
  for (const s of ['Rate limited', 'Sent to +14995550100', 'timestamp 1499000000', null]) assert.equal(tooOld(s), false);
});
