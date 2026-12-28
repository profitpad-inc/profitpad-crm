import assert from 'node:assert/strict';
import test from 'node:test';
import { nextSize, restFor, workCalculations, type CalcSteps } from './calc-worker.js';
import { pool, poolIdleMs } from './db.js';
import { drainCalcQueue } from './records.js';

// A made-up clock: steps take perRecord ms a record, rests are written down.
function fake(waiting: number, spreads: number, perRecord = 0.1) {
  let clock = 0;
  const s = { waiting, spreads, rests: [] as number[], sizes: [] as number[], order: [] as string[] };
  const steps: CalcSteps = {
    async calculate(limit) {
      const n = Math.min(limit, s.waiting);
      s.order.push('calculate');
      s.sizes.push(limit);
      s.waiting -= n;
      clock += 1 + n * perRecord;
      return n;
    },
    async spread() {
      s.order.push('spread');
      clock += 10;
      return s.spreads-- > 0;
    },
    async rest(took) { s.rests.push(took); clock += took; },
    now: () => clock
  };
  return { s, steps, clock: () => clock };
}

test('batches aim at a fifth of a second', () => {
  assert.equal(nextSize(500, 40, 5000), 1000);
  assert.equal(nextSize(4000, 40, 5000), 5000);
  assert.equal(nextSize(500, 250, 5000), 500);
  assert.equal(nextSize(1000, 1000, 5000), 200);
  assert.equal(nextSize(1000, 60_000, 5000), 100);
  assert.equal(nextSize(1, 60_000, 5000), 1);
});

test('the worker rests as long as it worked, longer on a busy server', () => {
  assert.equal(restFor(200, 0.5, 2), 200);
  assert.equal(restFor(200, 2, 2), 800);
  assert.equal(restFor(30_000, 9, 2), 5000);
});

test('works until nothing waits, resting after every batch', async () => {
  const f = fake(20_000, 0);
  const sizes = { batch: 500, notes: 200 };
  assert.equal(await workCalculations(f.steps, sizes, false), false);
  assert.equal(f.s.waiting, 0);
  assert.equal(f.s.rests.length, f.s.order.length);
  assert.ok(!f.s.order.includes('spread'), 'records further away only when due');
});

test('stops when its time is up and says that records further away still wait', async () => {
  const f = fake(1e9, 1e9);
  assert.equal(await workCalculations(f.steps, { batch: 500, notes: 200 }, true, 5000), true);
  assert.ok(f.clock() < 6500, `ran ${f.clock()} ms`);
  assert.ok(f.s.order.filter((x) => x === 'spread').length > 3, 'waiting changes do not hold them up');
});

test('another process at work: leaves it to that one', async () => {
  const f = fake(100, 0);
  let calls = 0;
  await workCalculations({ ...f.steps, calculate: async () => { calls++; return null; } }, { batch: 500, notes: 200 }, false);
  assert.equal(calls, 1);
});

test('a batch that times out is tried again smaller; one record that does is an error', async () => {
  const f = fake(100, 0);
  const tried: number[] = [];
  const timeout = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
  const sizes = { batch: 500, notes: 200 };
  await workCalculations({ ...f.steps, calculate: async (n) => { tried.push(n); if (n > 10) throw timeout; return f.steps.calculate(n); } }, sizes, false);
  assert.deepEqual(tried.slice(0, 3), [500, 50, 5]);
  await assert.rejects(workCalculations({ ...f.steps, calculate: async () => { throw timeout; } }, sizes, false));
});

test('a batch that gave way to a save is tried again', async () => {
  const f = fake(100, 0);
  let n = 0;
  const gaveWay = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
  await workCalculations({ ...f.steps, calculate: async (limit) => { if (n++ < 12) throw gaveWay; return f.steps.calculate(limit); } }, { batch: 4, notes: 200 }, false);
  assert.equal(f.s.waiting, 0);
});

test('a save asks for its own records only, and waits for a batch that has them', async (t) => {
  const answers = [{ done: 0, waiting: 1 }, { done: 0, waiting: 1 }, { done: 0, waiting: 0 }];
  const calls: unknown[][] = [];
  t.mock.method(pool, 'query', async (sql: string, params: unknown[]) => {
    assert.match(sql, /meta\.process_saved_calcs/);
    calls.push(params);
    return { rows: [answers[calls.length - 1]] };
  });
  await drainCalcQueue([{ object_type_id: 'pc_0010', ids: ['00000000aa', '00000000aa'] }, { object_type_id: 'pc_0011', ids: ['00000000bb'] }]);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], [['pc_0010', 'pc_0011'], ['00000000aa', '00000000bb'], 500]);
});

test('a save that is done does not fail on its calculations being busy', async (t) => {
  let n = 0;
  t.mock.method(pool, 'query', async () => {
    if (n++ === 0) throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
    return { rows: [{ done: 1, waiting: 0 }] };
  });
  await drainCalcQueue([{ object_type_id: 'pc_0010', ids: ['00000000aa'] }]);
  assert.equal(n, 2);
  t.mock.method(pool, 'query', async () => { throw Object.assign(new Error('relation missing'), { code: '42P01' }); });
  await assert.rejects(drainCalcQueue([{ object_type_id: 'pc_0010', ids: ['00000000aa'] }]));
});

test('unused connections close sooner on a small server', () => {
  const gb = 1024 ** 3;
  assert.equal(poolIdleMs(1.9 * gb), 30_000);
  assert.equal(poolIdleMs(3.8 * gb), 120_000);
  assert.equal(poolIdleMs(1.9 * gb, '5000'), 5000);
  assert.equal(poolIdleMs(8 * gb, ''), 120_000);
});
