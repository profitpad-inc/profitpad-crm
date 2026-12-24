import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isQuiet } from './idle.js';
import { downloadNow } from './calling/speech.js';

test('quiet: ten minutes without a request and a server at less than half load', () => {
  assert.equal(isQuiet(10 * 60_000, 0.5, 2), true);
  assert.equal(isQuiet(9 * 60_000, 0, 2), false);
  assert.equal(isQuiet(60 * 60_000, 1, 2), false);
});

test('the speech model downloads when quiet, at once when a recording waits, and an hour after a failure', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  assert.equal(downloadNow({ state: 'none', failedAt: 0, waiting: false, idle: false, now }), false);
  assert.equal(downloadNow({ state: 'none', failedAt: 0, waiting: false, idle: true, now }), true);
  assert.equal(downloadNow({ state: 'none', failedAt: 0, waiting: true, idle: false, now }), true);
  assert.equal(downloadNow({ state: 'failed', failedAt: now - 59 * 60_000, waiting: true, idle: true, now }), false);
  assert.equal(downloadNow({ state: 'failed', failedAt: now - 60 * 60_000, waiting: false, idle: true, now }), true);
  assert.equal(downloadNow({ state: 'downloading', failedAt: 0, waiting: true, idle: true, now }), false);
  assert.equal(downloadNow({ state: 'ready', failedAt: 0, waiting: true, idle: true, now }), false);
});
