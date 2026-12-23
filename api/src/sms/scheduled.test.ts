import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withPdfLinks } from '../files.js';
import { sendTime, visibleSenders } from './scheduled.js';
import type { Principal } from '../auth.js';

test('a text is scheduled for an exact moment, from a minute to a year ahead', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  assert.equal(sendTime('2026-12-24T09:00:00-05:00', now).toISOString(), '2026-12-24T14:00:00.000Z');
  assert.throws(() => sendTime('2026-12-24T09:00', now), /time zone/);
  assert.throws(() => sendTime('tomorrow', now), /time zone/);
  assert.throws(() => sendTime(undefined, now), /time zone/);
  assert.throws(() => sendTime('2026-12-23T12:00:10Z', now), /at least a minute/);
  assert.throws(() => sendTime('2028-01-01T00:00:00Z', now), /a year ahead/);
});

test('someone who sees only their own texts sees only their own scheduled ones', () => {
  const p = (readAll: boolean, ownScope: 'own' | 'team') => ({
    userId: 'u1', permissions: { objects: new Map([['pc_0069', { readAll }]]), ownScope, teamUserIds: ['u2'] }
  }) as unknown as Principal;
  assert.equal(visibleSenders({ userId: 'u1', permissions: null } as Principal), null);
  assert.equal(visibleSenders(p(true, 'own')), null);
  assert.deepEqual(visibleSenders(p(false, 'own')), ['u1']);
  assert.deepEqual(visibleSenders(p(false, 'team')), ['u1', 'u2']);
});

test('a PDF goes as its public link under the words, or on its own', () => {
  const pdf = { token: 'a'.repeat(22), name: 'My quote (1).pdf' };
  assert.match(withPdfLinks('Your quote', [pdf]), /^Your quote\n\S*\/files\/a{22}\/My-quote-1-.pdf$/);
  assert.match(withPdfLinks('', [pdf]), /^\S*\/files\/a{22}\/\S+$/);
  assert.equal(withPdfLinks('Hi', []), 'Hi');
});
