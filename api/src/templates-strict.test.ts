import { test } from 'node:test';
import assert from 'node:assert/strict';

// Strict mode is read when strict-mode.ts loads
process.env.PCRM_STRICT_MODE = '1';
process.env.UI_URL = 'https://crm.example.com';
process.env.PUBLIC_API_URL = '';
process.env.PAGES_URL = '';
const { pool } = await import('./db.js');
(pool as unknown as { query: (sql: string) => Promise<{ rows: unknown[] }> }).query = async (sql: string) =>
  ({ rows: /auth\.outbound_domains/.test(sql) ? [{ domain: 'cdn.example.org' }] : [] });
const { renderData } = await import('./templates.js');

test('Strict mode: a document may load only from the CRM and allowed domains, however an image is written', async () => {
  const body = '<img src=https://elsewhere.example/x.png?v={{ v }}><img srcset="https://elsewhere.example/y.png 2x">';
  const { html } = await renderData(`<!doctype html><!-- <head> --><html lang="en"><head></head><body>${body}</body></html>`, { v: 'secret' });
  const policy = /^<!doctype html><meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? '';
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /img-src data: https:\/\/crm\.example\.com https:\/\/cdn\.example\.org https:\/\/\*\.cdn\.example\.org;/);
  assert.doesNotMatch(policy, /elsewhere|https:[ ;]/);

  // nothing the template writes comes before the policy
  const late = await renderData('<img src=https://elsewhere.example/z.png><!doctype html><html></html>', {});
  assert.match(late.html, /^<!doctype html><meta http-equiv="Content-Security-Policy"/);
  const bare = await renderData('<p>Hi</p>', {});
  assert.match(bare.html, /^<!doctype html><meta http-equiv="Content-Security-Policy"/);
});
