import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, type Browser } from 'playwright-core';

process.env.RENDERER_LOCAL = '1';
delete process.env.RENDERER_WS_URL;
const { fileReader, withContext } = await import('./render.js');

const never = () => new Promise<never>(() => undefined);
// a browser whose contexts close as told; counts what it was asked
function fakeBrowser(close: () => Promise<void>) {
  const b = { contexts: 0, closed: 0, on: () => b, newContext: async () => { b.contexts++; return { close }; }, close: async () => { b.closed++; } };
  return b;
}

test('a drawing that never ends gives its slot back when its time is up', async (t) => {
  let closes = 0;
  const b = fakeBrowser(async () => { closes++; });
  t.mock.method(chromium, 'launch', async () => b as unknown as Browser);
  const stuck = [1, 2].map(() => withContext({}, 30, never));
  const next = withContext({}, 5000, async () => 'drawn');
  for (const s of stuck) await assert.rejects(s, { status: 504 });
  assert.equal(await next, 'drawn');
  assert.equal(closes, 3);
  assert.equal(b.closed, 0);

  // a context that cannot be closed: the browser is replaced
  const bad = fakeBrowser(never);
  const good = fakeBrowser(async () => undefined);
  const launch = t.mock.method(chromium, 'launch', async () => (launch.mock.callCount() ? good : bad) as unknown as Browser);
  b.newContext = bad.newContext as never;
  await assert.rejects(withContext({}, 20, never, 20), { status: 504 });
  assert.equal(b.closed, 1);
  await assert.rejects(withContext({}, 20, never, 20), { status: 504 });
  assert.equal(bad.closed, 1);
  assert.equal(await withContext({}, 5000, async () => 'again'), 'again');
  assert.equal(good.contexts, 1);
});

test('files a drawing reads: one at a time, within one budget, none after it ends', async () => {
  let running = 0;
  let most = 0;
  const asked: number[] = [];
  const files = fileReader(async (_id: string, max: number) => {
    asked.push(max);
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 2));
    running--;
    if (max < 40) throw new Error('too large');
    return { bytes: Buffer.alloc(40) };
  }, 100);
  const out = await Promise.allSettled(['a', 'b', 'c', 'd'].map((id) => files.read(id)));
  assert.deepEqual(out.map((o) => o.status), ['fulfilled', 'fulfilled', 'rejected', 'rejected']);
  assert.equal(most, 1);
  assert.deepEqual(asked, [100, 60, 20, 20]);
  files.stop();
  await assert.rejects(files.read('e'), /has ended/);
  assert.equal(asked.length, 4);
});
