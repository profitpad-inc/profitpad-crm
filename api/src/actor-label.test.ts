import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actorLabel } from './actor-label.js';

test('actors read as names, system actors as words', () => {
  assert.equal(actorLabel('user:0000000001', { user: 'Chris Becher' }), 'Chris Becher');
  assert.equal(actorLabel('api:pk_abc', { apiKey: 'Zapier' }), 'Zapier');
  assert.equal(actorLabel('system:calculation'), 'Automatic (calculation)');
  assert.equal(actorLabel('system:migration'), 'Automatic (system update)');
  assert.equal(actorLabel('system:calendar_sync'), 'Automatic (calendar sync)');
  assert.equal(actorLabel('public'), 'Customer (public page)');
  assert.equal(actorLabel('user:0000000009'), 'Removed user');
  assert.equal(actorLabel(null), 'Unknown');
});
