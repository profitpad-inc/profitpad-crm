import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, type Browser } from 'playwright-core';

// Customers' PDFs have places of their own in the renderer. In a file of its
// own: the module keeps the first browser it opens.
process.env.RENDERER_LOCAL = '1';
delete process.env.RENDERER_WS_URL;
const { documentSlots, withContext } = await import('./render.js');
const { renderPdf } = await import('./templates.js');

const never = () => new Promise<never>(() => undefined);

test('a customer\'s PDF does not wait behind drawings someone is checking', async (t) => {
  const page = { setContent: async () => undefined, pdf: async () => Buffer.from('%PDF') };
  const b = { on: () => b, newContext: async () => ({ route: async () => undefined, newPage: async () => page, close: async () => undefined }), close: async () => undefined };
  t.mock.method(chromium, 'launch', async () => b as unknown as Browser);
  let done = false;
  let finish = () => undefined as void;
  const gate = new Promise<void>((r) => { finish = r; });
  const checks = [1, 2, 3, 4].map(() => withContext({}, 5000, () => gate).then(() => { done = true; }));
  const template = { page_size: 'letter', orientation: 'portrait', page_margin: null } as Parameters<typeof renderPdf>[0];
  assert.equal((await renderPdf(template, '<p>x</p>')).toString(), '%PDF');
  assert.equal(done, false);
  // the PDF of a template someone is trying waits its turn with them
  let tried = false;
  const trial = renderPdf(template, '<p>x</p>', true).then(() => { tried = true; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(tried, false);
  finish();
  await Promise.all([...checks, trial]);
  // two at once here too, and a stuck one gives its place back
  let running = 0;
  let most = 0;
  await Promise.all(Array.from({ length: 6 }, () => documentSlots(async () => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 2));
    running--;
  })));
  assert.equal(most, 2);
  const stuck = [1, 2].map(() => withContext({}, 20, never, 20, documentSlots));
  const next = withContext({}, 5000, async () => 'drawn', 20, documentSlots);
  for (const s of stuck) await assert.rejects(s, { status: 504 });
  assert.equal(await next, 'drawn');
});
