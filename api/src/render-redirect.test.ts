import assert from 'node:assert/strict';
import { test } from 'node:test';

// addresses and the mode are read when the modules load
process.env.PCRM_STRICT_MODE = '1';
process.env.UI_URL = 'https://crm.example.com';
const { pool } = await import('./db.js');
const { fetchPublic } = await import('./safe-fetch.js');
const { checkRenderRedirect } = await import('./landing-pages.js');

test('Strict mode: drawing a page follows redirects to allowed domains only', async (t) => {
  t.mock.method(pool, 'query', async () => ({ rows: [{ domain: 'allowed.example' }] }));
  const asked: string[] = [];
  const from = (location: string) => fetchPublic('https://cdn.allowed.example/a.js', { method: 'POST', body: 'data', checkRedirect: checkRenderRedirect }, async (url) => {
    asked.push(url.href);
    const first = asked.length === 1;
    return { status: first ? 307 : 200, headers: {}, body: Buffer.from('ok'), location: first ? location : undefined };
  });
  await assert.rejects(from('https://evil.test/collect'), /not an allowed domain/);
  assert.deepEqual(asked, ['https://cdn.allowed.example/a.js']);
  for (const ok of ['https://img.allowed.example/b.js', 'https://crm.example.com/files/x']) {
    asked.length = 0;
    assert.equal((await from(ok)).url, ok);
  }
});
