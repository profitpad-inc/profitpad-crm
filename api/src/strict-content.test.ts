import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';

// Strict mode is read when strict-mode.ts loads, and so are the addresses
process.env.PCRM_STRICT_MODE = '1';
process.env.UI_URL = 'https://crm.example.com';
process.env.PUBLIC_API_URL = 'https://api.example.com';
process.env.PAGES_URL = 'https://pages.example.com';

// No database here: the allow list and the one landing page come from a stub.
const { pool } = await import('./db.js');
const page = {
  id: '00000000aa', name: 'Demo', slug: 'acme-demo', description: null, status: 'published' as const, draft_html: '<p>draft</p>',
  html: '<!doctype html><html><head><title>Demo</title></head><body><p>live</p></body></html>', published_at: new Date(),
  record_status: 'active', updated_at: new Date(), meta_title: null, meta_description: null, og_image: null
};
(pool as unknown as { query: (sql: string) => Promise<{ rows: unknown[] }> }).query = async (sql: string) => {
  if (/auth\.outbound_domains/.test(sql)) return { rows: [{ domain: 'youtube.com' }, { domain: 'cdn.example.org' }] };
  if (/crm\.pc_0059/.test(sql)) return { rows: [page] };
  return { rows: [] };
};

const sm = await import('./strict-mode.js');
const lp = await import('./landing-pages.js');
const { inlineImages } = await import('./templates.js');
const { landingPageRoutes } = await import('./routes/landing-pages.js');

const directive = (csp: string, name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';

test('Strict mode: allowed domains become https-only CSP sources with their subdomains', async () => {
  assert.equal(sm.STRICT_MODE, true);
  assert.deepEqual(await sm.strictSourceDomains(), ['youtube.com', 'cdn.example.org']);
  assert.deepEqual(sm.cspSources(['youtube.com']), ['https://youtube.com', 'https://*.youtube.com']);
  assert.deepEqual(sm.ownOrigins(), ['https://crm.example.com', 'https://api.example.com', 'https://pages.example.com']);
  const images = await sm.strictImageSources();
  assert.ok(images?.includes('https://crm.example.com'));
  assert.ok(images?.includes('https://*.cdn.example.org'));
  assert.ok(!images?.includes('https:'));
});

test('Strict mode: a landing page loads only from itself, the CRM and the allowed domains', () => {
  const csp = lp.pageCsp(false, false, ['youtube.com']);
  assert.match(csp, /^sandbox allow-scripts /);
  assert.doesNotMatch(csp, /allow-same-origin/);
  assert.match(csp, /; frame-ancestors \*$/);
  for (const name of ['default-src', 'script-src', 'style-src', 'img-src', 'font-src', 'frame-src', 'connect-src', 'media-src', 'form-action']) {
    const d = directive(csp, name);
    assert.ok(d, `${name} is set`);
    assert.match(d, / 'self' /, `${name} allows the page's own host`);
    assert.match(d, / https:\/\/crm\.example\.com /, `${name} allows the CRM`);
    assert.match(d, / https:\/\/youtube\.com https:\/\/\*\.youtube\.com/, `${name} allows the allowed domain`);
    // never any https site, never plain http
    assert.doesNotMatch(d, / https:( |$)/, `${name} has no bare https:`);
    assert.doesNotMatch(d, /http:/, `${name} has no http`);
    assert.doesNotMatch(d, / \*( |$)/, `${name} has no wildcard`);
  }
  assert.match(directive(csp, 'script-src'), /'unsafe-inline' 'unsafe-eval'$/);
  assert.match(directive(csp, 'style-src'), /'unsafe-inline'$/);
  assert.match(directive(csp, 'img-src'), / data: blob:$/);
  assert.equal(directive(csp, 'object-src'), "object-src 'none'");
  // a draft is still framed by the CRM only
  assert.match(lp.pageCsp(false, true, []), /; frame-ancestors 'self' https:\/\/crm\.example\.com$/);
  // with no allowed domains, only the page and the CRM
  assert.doesNotMatch(directive(lp.pageCsp(false, false, []), 'script-src'), /youtube/);
});

test('Strict mode: the landing page HTML route sends the strict CSP', async () => {
  const app = Fastify();
  await app.register(landingPageRoutes);
  const res = await app.inject({ method: 'GET', url: '/v1/public/pages/acme-demo/html', headers: { host: 'crm.example.com' } });
  await app.close();
  assert.equal(res.statusCode, 200);
  const csp = String(res.headers['content-security-policy']);
  assert.match(directive(csp, 'connect-src'), /https:\/\/\*\.cdn\.example\.org/);
  assert.match(directive(csp, 'frame-src'), /https:\/\/youtube\.com/);
  assert.match(csp, /frame-ancestors \*$/);
  assert.match(res.body, /<script data-pcrm-page>/);
});

test('published and authorized draft HTML remain opaque on the authenticated API host', async () => {
  const app = Fastify({ trustProxy: true });
  await app.register(landingPageRoutes);
  try {
    const published = '/v1/public/pages/acme-demo/html';
    const draft = new URL(lp.draftHtmlUrl(page));
    for (const [url, body] of [[published, '<p>live</p>'], [draft.pathname + draft.search, '<p>draft</p>']]) {
      for (const host of ['api.example.com', 'pages.example.com']) {
        const res = await app.inject({ method: 'GET', url, headers: { host, 'x-forwarded-proto': 'https' } });
        assert.equal(res.statusCode, 200);
        assert.ok(res.body.includes(body));
        const sandbox = directive(String(res.headers['content-security-policy']), 'sandbox');
        assert.match(sandbox, /allow-scripts/);
        assert.equal(sandbox.split(' ').includes('allow-same-origin'), host === 'pages.example.com');
      }
    }
  } finally {
    await app.close();
  }
});

test('Strict mode: document images on other domains are neither fetched nor left for the browser', async () => {
  const warnings: string[] = [];
  const html = await inlineImages(
    '<img src="https://tracker.example.net/q.png?quote=Q-1"><img src="https://barcode.invalid/qrcode?text=Q-1"><div style="background:url(https://evil.example.net/x.png)"></div>',
    warnings
  );
  assert.doesNotMatch(html, /tracker\.example\.net|evil\.example\.net/);
  assert.match(html, /<img src="data:image\/gif;base64,/);
  // barcodes are drawn by the CRM, so they still work
  assert.match(html, /<img src="data:image\/svg\+xml;base64,/);
  assert.equal(warnings.length, 2);
  assert.ok(warnings.every((w) => /Strict mode is on and [a-z.]+ is not an allowed domain/.test(w)));
});
