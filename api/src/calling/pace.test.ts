import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowance, othersUsed, readTicks, threadsFor } from './pace.js';

test('a transcript always has a quarter of the processor, and more when it is free', () => {
  assert.equal(allowance(4, null), 1, 'a quarter until it is known to be quiet');
  assert.equal(allowance(4, 0), 3);
  assert.equal(allowance(4, 1), 2, 'three quarters with everything else');
  assert.equal(allowance(4, 3.8), 1);
  assert.equal(allowance(1, 0), 0.75);
  assert.equal(allowance(2, 2), 0.5);
  assert.deepEqual([0.25, 1, 1.5, 3, 12].map(threadsFor), [1, 1, 2, 3, 4]);
});

test('what everything else uses is the server\'s use without ours', () => {
  const a = readTicks('cpu  100 10 50 800 40 0 0 0 0 0\ncpu0 1 2 3 4 5\n');
  assert.deepEqual(a, { total: 1000, busy: 160 });
  assert.equal(readTicks(''), null, 'not Linux');
  // 400 ticks on 4 cores are one second: 3 cores busy, 1 of them ours
  assert.equal(othersUsed({ total: 1000, busy: 160, own: 0 }, { total: 1400, busy: 460, own: 100 }, 4), 2);
  assert.equal(othersUsed({ total: 1000, busy: 160, own: 0 }, { total: 1000, busy: 160, own: 0 }, 4), null);
});
