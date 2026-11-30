import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowRequest, limitBucket, shouldLogFailure } from './rate-limit.js';

test('allowRequest lets the limit through, refuses the next, resets after a minute', () => {
  const t = 1_000_000;
  for (let i = 0; i < 3; i++) assert.equal(allowRequest('t', '1.2.3.4', 3, t + i), true);
  assert.equal(allowRequest('t', '1.2.3.4', 3, t + 10), false);
  assert.equal(allowRequest('t', '5.6.7.8', 3, t + 10), true);
  assert.equal(allowRequest('t', '1.2.3.4', 3, t + 60_000), true);
});

test('limitBucket covers sign-in and OAuth only', () => {
  assert.equal(limitBucket('/v1/auth/google/callback'), 'sign_in');
  assert.equal(limitBucket('/v1/auth/config'), null);
  assert.equal(limitBucket('/oauth/token'), 'oauth');
  assert.equal(limitBucket('/v1/objects/contacts'), null);
});

test('shouldLogFailure logs once a minute per address', () => {
  assert.equal(shouldLogFailure('9.9.9.9', 0), true);
  assert.equal(shouldLogFailure('9.9.9.9', 30_000), false);
  assert.equal(shouldLogFailure('9.9.9.9', 61_000), true);
});
