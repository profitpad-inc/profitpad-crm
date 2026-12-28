import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { createHash, createHmac } from 'node:crypto';
import Fastify from 'fastify';

// addresses are read when the module loads
process.env.UI_URL = 'https://crm.example.com';
process.env.PAGES_URL = 'https://pages.example.com';
process.env.PUBLIC_API_URL = 'https://api.example.com';
process.env.CORS_ORIGINS = 'https://app.example.com';
process.env.MASTER_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
const lp = await import('./landing-pages.js');

const row = (over: Partial<import('./landing-pages.js').LandingPageRow> = {}) => ({
  id: '00000000aa', name: 'Demo', slug: 'acme-demo', description: null, status: 'published' as const,
  draft_html: '<p>draft</p>', html: '<p>live</p>', published_at: new Date(), record_status: 'active', updated_at: new Date(), ...over
});

test('sameOriginAllowed: only the configured page origin can keep its origin', () => {
  for (const host of ['crm.example.com', 'api.example.com', 'unknown.example.com', 'pages.example.com:444', undefined]) {
    assert.equal(lp.sameOriginAllowed(host, 'https'), false, host ?? 'missing Host');
  }
  assert.equal(lp.sameOriginAllowed('pages.example.com', 'http'), false);
  assert.equal(lp.sameOriginAllowed('PAGES.example.com', 'https'), true);
});

test('dedicatedPageOrigin rejects absent or shared content hosts', () => {
  const ui = 'https://crm.example.com';
  const api = 'https://api.example.com';
  const browsers = ['https://app.example.com'];
  for (const pages of ['', 'invalid', ui, api, 'https://api.example.com:8443', 'https://crm.example.com.', browsers[0]]) {
    assert.equal(lp.dedicatedPageOrigin(pages, ui, api, browsers), '', pages);
  }
  assert.equal(lp.dedicatedPageOrigin('https://pages.example.com', ui, '', browsers), '');
  assert.equal(lp.dedicatedPageOrigin('https://pages.example.com', ui, api, browsers), 'https://pages.example.com');
});

test('pageCsp: sandboxed, same-origin only when allowed, drafts framed by the CRM only', () => {
  const crm = lp.pageCsp(false, false);
  assert.match(crm, /^sandbox /);
  assert.match(crm, /allow-scripts/);
  assert.doesNotMatch(crm, /allow-same-origin/);
  assert.match(crm, /frame-ancestors \*/);
  assert.match(lp.pageCsp(true, false), /allow-same-origin/);
  assert.match(lp.pageCsp(false, true), /frame-ancestors 'self' https:\/\/crm\.example\.com$/);
  // outside Strict mode (no allow list) loading stays open, as before
  assert.doesNotMatch(crm, /script-src|img-src|connect-src|default-src/);
});

test('preparePageHtml: helper script goes first in <head>, or at the top', () => {
  const withHead = lp.preparePageHtml('<!doctype html><html><head><title>x</title></head><body></body></html>');
  assert.match(withHead, /^<!doctype html><html><head><script data-pcrm-page>/);
  assert.match(withHead, /var UI="https:\/\/crm\.example\.com"/);
  assert.match(lp.preparePageHtml('<!DOCTYPE html><p>hi</p>'), /^<!DOCTYPE html><script data-pcrm-page>/);
  assert.match(lp.preparePageHtml('<p>hi</p>'), /^<script data-pcrm-page>[\s\S]*<\/script><p>hi<\/p>$/);
  // <header> is not <head>
  assert.match(lp.preparePageHtml('<header>x</header>'), /^<script data-pcrm-page>/);
});

test('draft links: signed for the page, refused when changed or for another page', async () => {
  const page = row();
  const url = new URL(lp.draftHtmlUrl(page));
  assert.equal(url.origin, 'https://pages.example.com');
  assert.equal(url.pathname, '/v1/public/pages/acme-demo/html');
  const token = url.searchParams.get('draft')!;
  assert.equal(await lp.draftTokenOk(page, token), true);
  assert.equal(await lp.draftTokenOk(row({ id: '00000000bb' }), token), false);
  const [exp, sig] = token.split('.');
  assert.equal(await lp.draftTokenOk(page, `${Number(exp) + 60}.${sig}`), false);
  assert.equal(await lp.draftTokenOk(page, `${Math.floor(Date.now() / 1000) - 10}.${sig}`), false);
  assert.equal(await lp.draftTokenOk(page, 'garbage'), false);
  const { deriveKey } = await import('./secret-box.js');
  const legacy = createHmac('sha256', deriveKey('landing-page-draft')!).update(`${page.id}:${exp}`).digest('base64url');
  assert.equal(await lp.draftTokenOk(page, `${exp}.${legacy}`), false);
});

test('shared preview HTML requires its original link to remain active', async (t) => {
  const { pool } = await import('./db.js');
  const { landingPageRoutes } = await import('./routes/landing-pages.js');
  const page = row();
  const started = Date.now();
  const clock = t.mock.method(Date, 'now', () => started);
  const link = { id: '9007199254740993', page_id: page.id, expires_at: new Date(started + 120_000) };
  const shareToken = 'example-test-preview-token-value';
  const tokenHash = createHash('sha256').update(shareToken).digest('hex');
  let revoked = false;
  let dbNow = started;
  t.mock.method(pool, 'query', async (sql: string, args: string[]) => {
    if (sql.includes('crm.pc_0059')) return { rows: args[0] === page.id || args[0] === page.slug ? [page] : [] };
    assert.match(sql, /revoked_at is null and expires_at > now\(\)/);
    const active = !revoked && link.expires_at.getTime() > dbNow;
    if (sql.startsWith('update')) {
      assert.deepEqual(args, [tokenHash]);
      return { rows: active ? [link] : [] };
    }
    assert.match(sql, /where id = \$1 and page_id = \$2/);
    return { rows: active && args[0] === link.id && args[1] === page.id ? [{}] : [] };
  });
  const app = Fastify();
  t.after(() => app.close());
  await app.register(landingPageRoutes);
  const path = `/v1/public/pages/${page.slug}`;
  const exchange = () => app.inject(`${path}/preview?token=${shareToken}`);
  const response = await exchange();
  assert.equal(response.statusCode, 200);
  const url = new URL(response.json().html_url);
  const draft = url.searchParams.get('draft')!;
  const [exp, sig] = draft.split('.');
  assert.ok(Number(exp) * 1000 <= link.expires_at.getTime());
  const fetchDraft = (token = draft) => app.inject(`${path}/html?draft=${token}`);
  // the value that shows draft forms in it follows the same link
  const forms: string = response.json().form_preview;
  const formsOk = async (token = forms) => (await lp.pageForFormPreview(page.slug, token)) !== null;
  assert.equal(await formsOk(), true);
  assert.equal(await formsOk(forms.split('.').slice(0, 2).join('.')), false);

  const allowed = await fetchDraft();
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.headers['cache-control'], 'private, no-store');
  assert.match(allowed.body, /<p>draft<\/p>/);
  assert.equal((await fetchDraft(`${exp}.${sig}`)).statusCode, 404);

  revoked = true;
  page.draft_html = '<p>later edit</p>';
  assert.equal((await exchange()).statusCode, 404);
  assert.equal(await formsOk(), false);
  assert.equal(await formsOk(lp.formPreviewToken(page)), true); // an admin's own
  const denied = await fetchDraft();
  assert.equal(denied.statusCode, 404);
  assert.equal(denied.headers['cache-control'], 'private, no-store');
  assert.doesNotMatch(denied.body, /later edit/);
  const adminDraft = new URL(lp.draftHtmlUrl(page)).searchParams.get('draft')!;
  assert.match((await fetchDraft(adminDraft)).body, /later edit/);
  assert.match((await app.inject(`${path}/html`)).body, /<p>live<\/p>/);

  revoked = false;
  dbNow = link.expires_at.getTime();
  assert.equal((await fetchDraft()).statusCode, 404); // parent expired on the DB clock
  assert.equal(await formsOk(), false);
  dbNow = started;
  clock.mock.mockImplementation(() => link.expires_at.getTime());
  assert.equal((await fetchDraft()).statusCode, 404); // delegated token expired on the API clock
});

test('pageTitle: the <title>, else the name', () => {
  assert.equal(lp.pageTitle(row(), '<title> Acme &amp; Co\n demo </title>'), 'Acme & Co demo');
  assert.equal(lp.pageTitle(row(), '<p>no title</p>'), 'Demo');
  assert.equal(lp.publicPageOut(row()).html_url, 'https://pages.example.com/v1/public/pages/acme-demo/html');
});

test('renderRequestAllowed: https on named public hosts only', () => {
  assert.equal(lp.renderRequestAllowed('https://www.youtube.com/embed/x'), true);
  assert.equal(lp.renderRequestAllowed('data:image/png;base64,AAAA'), true);
  for (const bad of ['http://example.com/', 'https://api:3100/v1/x', 'https://localhost/', 'https://10.0.0.5/', 'https://[::1]/', 'https://db.internal/', 'https://u:p@example.com/', 'file:///etc/passwd']) {
    assert.equal(lp.renderRequestAllowed(bad), false, bad);
  }
});

test('helper script: valid JavaScript, bridges only the public form routes, loads embed.js from the CRM', () => {
  const html = lp.preparePageHtml('<p>x</p>');
  const code = html.match(/<script data-pcrm-page>([\s\S]*?)<\/script>/)![1];
  assert.doesNotThrow(() => new Script(code));
  assert.match(code, /\^\\\/v1\\\/public\\\/\(forms\|booking\|phone\)\\\//);
  assert.match(code, /UI\+'\/p\/embed\.js'/);
  // messages to the shell go only to the CRM's origin
  assert.match(code, /parent\.postMessage\(m,UI\|\|'\*'\)/);
});

test('helper script: reports the scroll position and restores it when the shell says so', () => {
  const js = lp.preparePageHtml('<p>x</p>').match(/<script data-pcrm-page>([\s\S]*?)<\/script>/)![1];
  const body = js.slice(js.indexOf('var moved=false'), js.indexOf('var CARRY=[];'));
  const on: Record<string, (e?: unknown) => void> = {};
  const posted: unknown[] = [];
  const scrolled: unknown[] = [];
  const events: Array<{ detail: unknown }> = [];
  const parent = {};
  const window = { scrollY: 640.4, scrollTo: (o: unknown) => scrolled.push(o), addEventListener: (t: string, fn: () => void) => { on[t] = fn; } };
  const document = { readyState: 'complete', dispatchEvent: (e: { detail: unknown }) => events.push(e), addEventListener: (t: string, fn: () => void) => { on[t] = fn; } };
  class CustomEvent { detail: unknown; constructor(_: string, o: { detail: unknown }) { this.detail = o.detail; } }
  new Function('window', 'document', 'parent', 'framed', 'post', 'CustomEvent', 'setTimeout', body)(
    window, document, parent, true, (m: unknown) => posted.push(m), CustomEvent, (fn: () => void) => fn()
  );
  on.DOMContentLoaded();
  on.scroll();
  assert.deepEqual(posted, [{ pcrmPage: 'ready' }, { pcrmPage: 'scroll', y: 640 }]);
  on.message({ source: {}, data: { pcrmShell: 'restore', y: 900 } });
  assert.equal(scrolled.length, 0);
  on.message({ source: parent, data: { pcrmShell: 'restore', y: 900, state: '4' } });
  assert.deepEqual(scrolled, [{ top: 900, behavior: 'instant' }]);
  assert.deepEqual(events.map((e) => e.detail), [{ y: 900, state: '4' }]);
});

test('helper script: says again what the shell missed before its script ran', () => {
  const js = lp.preparePageHtml('<p>x</p>').match(/<script data-pcrm-page>([\s\S]*?)<\/script>/)![1];
  const body = js.slice(js.indexOf('var moved=false'), js.indexOf('var CARRY=[];'));
  const on: Record<string, (e?: unknown) => void> = {};
  const posted: unknown[] = [];
  const parent = {};
  const window = { scrollY: 0, addEventListener: (t: string, fn: () => void) => { on[t] = fn; } };
  const document = { readyState: 'loading', addEventListener: () => undefined };
  const asked = { 3: { pcrmBridge: 'fetch', id: 3, path: '/v1/public/forms/a' } };
  new Function('window', 'document', 'parent', 'framed', 'post', 'sendTitle', 'asked', body)(
    window, document, parent, true, (m: unknown) => posted.push(m), () => posted.push('title'), asked
  );
  on.message({ source: {}, data: { pcrmShell: 'hello' } });
  assert.deepEqual(posted, []);
  // still loading: it will say its title and that it is ready by itself
  on.message({ source: parent, data: { pcrmShell: 'hello' } });
  assert.deepEqual(posted, [{ again: true, ...asked[3] }]);
  posted.length = 0;
  document.readyState = 'complete';
  on.message({ source: parent, data: { pcrmShell: 'hello' } });
  assert.deepEqual(posted, ['title', { pcrmPage: 'ready' }, { again: true, ...asked[3] }]);
});

test('sniffType: reads the file type from its first bytes', () => {
  assert.equal(lp.sniffType(Buffer.from('89504e470d0a1a0a0000', 'hex')), 'image/png');
  assert.equal(lp.sniffType(Buffer.from('ffd8ffe000104a46', 'hex')), 'image/jpeg');
  assert.equal(lp.sniffType(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(lp.sniffType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])), 'image/webp');
  assert.equal(lp.sniffType(Buffer.from('%PDF-1.7')), 'application/pdf');
  assert.equal(lp.sniffType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">')), null);
  assert.equal(lp.sniffType(Buffer.from('<!doctype html>')), null);
});

test('shellWithHead: title, description, canonical and preview tags; noindex removed; text escaped', () => {
  const shell = '<!doctype html><html><head><meta name="robots" content="noindex" /><title>&#8203;</title></head><body></body></html>';
  const out = lp.shellWithHead(shell, row({
    slug: 'acme-demo', html: '<title>Acme &amp; Co</title><meta name="description" content="From the page">', meta_title: null, meta_description: null,
    og_image: 'https://cdn.example.com/og.png'
  }));
  assert.doesNotMatch(out, /noindex/);
  assert.match(out, /<title>Acme &amp; Co<\/title>/);
  assert.match(out, /<meta name="description" content="From the page">/);
  assert.match(out, /<link rel="canonical" href="https:\/\/crm\.example\.com\/p\/page\/acme-demo">/);
  assert.match(out, /og:image" content="https:\/\/cdn\.example\.com\/og\.png"/);
  assert.match(out, /summary_large_image/);
  const own = lp.shellWithHead(shell, row({ meta_title: 'Hi "there" <b>', meta_description: 'Ours', og_image: null }));
  assert.match(own, /<title>Hi &quot;there&quot; &lt;b&gt;<\/title>/);
  assert.match(own, /content="Ours"/);
  assert.doesNotMatch(own, /og:image/);
});

test('shellWithHead: the page\'s frame is in the shell, with the visitor\'s params and not the CRM own ones', () => {
  const shell = '<!doctype html><html><head><title>&#8203;</title></head><body><div id="root"></div></body></html>';
  const page = row({ slug: 'acme-demo', html: `<title>Save $& "now" <b></title>`, meta_title: null });
  const frame = (query: string) => lp.shellWithHead(shell, page, new URLSearchParams(query)).match(/<div id="root">.*?(<iframe [^>]*><\/iframe>)<\/div>/)![1];
  assert.match(frame(''), /src="https:\/\/[^"?]*\/v1\/public\/pages\/acme-demo\/html"/);
  assert.match(frame(''), /title="Save \$&amp; &quot;now&quot; &lt;b&gt;"/);
  assert.match(frame('utm_source=a%22b&draft=0&preview=&x=1'), /\/html\?utm_source=a%22b&amp;x=1"/);
  // the same rights as a frame the shell's script makes (web/src/public/page.ts)
  const script = readFileSync(new URL('../../web/src/public/page.ts', import.meta.url), 'utf8');
  const listed = [...script.slice(script.indexOf('const SANDBOX = ['), script.indexOf("].join(' ')")).matchAll(/'(allow-[a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual(frame('').match(/sandbox="([^"]*)"/)![1].split(' '), listed);
  assert.equal(frame('').match(/ allow="([^"]*)"/)![1], script.match(/const ALLOW = '([^']*)'/)![1]);
});

test('page addresses: the path form', () => {
  const out = lp.pageOut(row({ slug: 'acme-demo' }), false);
  assert.equal(out.url, 'https://crm.example.com/p/page/acme-demo');
  assert.equal(out.draft_url, 'https://crm.example.com/p/page/acme-demo?draft=1');
  assert.equal(out.url_path, '/p/page/acme-demo');
});

test('renderRequestAllowed: https on named public hosts only', () => {
  assert.equal(lp.renderRequestAllowed('https://fonts.googleapis.com/css2?family=Inter'), true);
  assert.equal(lp.renderRequestAllowed('https://fonts.gstatic.com/s/inter/v1/x.woff2'), true);
  assert.equal(lp.renderRequestAllowed('data:image/png;base64,AA'), true);
  assert.equal(lp.renderRequestAllowed('http://example.com/'), false);
  assert.equal(lp.renderRequestAllowed('https://10.0.0.1/'), false);
  assert.equal(lp.renderRequestAllowed('https://[::1]/'), false);
  assert.equal(lp.renderRequestAllowed('https://api:3100/'), false);
  assert.equal(lp.renderRequestAllowed('https://db.internal/'), false);
  assert.equal(lp.renderRequestAllowed('https://user:pw@example.com/'), false);
});

test('links carry the visitor address params on, not the CRM own ones', () => {
  const html = lp.preparePageHtml('<html><head></head></html>');
  const js = html.match(/<script data-pcrm-page>([\s\S]*?)<\/script>/)![1];
  const body = js.slice(js.indexOf('var CARRY=[];'), js.indexOf('function linkOf'));
  const carry = new Function('location', 'URLSearchParams', `${body}; return carry;`)(
    { search: '?utm_source=google&gclid=abc&draft=123.sig&x=1' }, URLSearchParams
  ) as (a: unknown) => void;
  const run = (href: string, keep = false) => {
    let h = href;
    carry({ getAttribute: () => h, setAttribute: (_: string, v: string) => { h = v; }, hasAttribute: () => keep });
    return h;
  };
  assert.equal(run('/p/page/pricing'), '/p/page/pricing?utm_source=google&gclid=abc&x=1');
  assert.equal(run('https://example.com/a?utm_source=mine#top'), 'https://example.com/a?utm_source=mine&gclid=abc&x=1#top');
  assert.equal(run('pricing.html'), 'pricing.html?utm_source=google&gclid=abc&x=1');
  for (const same of ['#section', 'mailto:a@b.com', 'tel:123', '']) assert.equal(run(same), same);
  assert.equal(run('/p/page/pricing', true), '/p/page/pricing');
});

test('links, mailto: and tel: included, open in the whole window, not the sandboxed frame', () => {
  const html = lp.preparePageHtml('<html><head></head></html>');
  const js = html.match(/<script data-pcrm-page>([\s\S]*?)<\/script>/)![1];
  const body = js.slice(js.indexOf('function linkOf'), js.indexOf('var BRIDGED='));
  let onClick: ((e: unknown) => void) | undefined;
  const document = { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'click') onClick = fn; } };
  new Function('document', 'carry', 'UI', `${body}`)(document, () => {}, 'https://crm.example.com');
  const click = (href: string, target = '') => {
    const a = { target, getAttribute: () => href, setAttribute: () => {}, hasAttribute: () => false };
    onClick!({ target: { closest: () => a }, defaultPrevented: false });
    return a.target;
  };
  for (const href of ['mailto:a@b.com', 'tel:123', 'sms:123', 'https://example.com/', '/p/page/x']) assert.equal(click(href), '_top', href);
  assert.equal(click('#section'), '');
  assert.equal(click('javascript:void(0)'), '');
  assert.equal(click('mailto:a@b.com', '_blank'), '_blank');
});

test('form preview value: good for its page for an hour, not for another page, not as a draft link', async () => {
  const page = row();
  const token = lp.formPreviewToken(page);
  assert.equal(await lp.formPreviewTokenOk(page, token), true);
  assert.equal(await lp.formPreviewTokenOk(row({ id: '00000000bb' }), token), false);
  assert.equal(await lp.formPreviewTokenOk(page, token.slice(0, -2) + 'xx'), false);
  assert.equal(await lp.formPreviewTokenOk(page, `1.${token.split('.')[1]}`), false);
  assert.equal(await lp.formPreviewTokenOk(page, ''), false);
  // the two signed values do not stand in for each other
  assert.equal(await lp.draftTokenOk(page, token), false);
  const draftToken = new URL(lp.draftHtmlUrl(page)).searchParams.get('draft')!;
  assert.equal(await lp.draftTokenOk(page, draftToken), true);
  assert.equal(await lp.formPreviewTokenOk(page, draftToken), false);
  // the draft's page info carries it; the published page's does not
  assert.equal(await lp.formPreviewTokenOk(page, lp.draftPageOut(page).form_preview), true);
  assert.equal('form_preview' in lp.publicPageOut(page), false);
});

test('draftEmbedsForm: only a form embedded in the HTML itself, by slug or key', () => {
  const html = `<main><div data-pcrm-form="Contact-Us"></div><div data-pcrm-form='AbCdEfGhIjKlMnOpQrStUv'></div><div data-pcrm-form=bare-one></div></main>`;
  assert.equal(lp.draftEmbedsForm(html, ['contact-us', null]), true);
  assert.equal(lp.draftEmbedsForm(html, [null, 'AbCdEfGhIjKlMnOpQrStUv']), true);
  assert.equal(lp.draftEmbedsForm(html, ['bare-one']), true);
  assert.equal(lp.draftEmbedsForm(html, ['other-form', 'ZZZZZZZZZZZZZZZZZZZZZZ']), false);
  assert.equal(lp.draftEmbedsForm(html, ['contact']), false);
  assert.equal(lp.draftEmbedsForm(html, [null, undefined]), false);
  assert.equal(lp.draftEmbedsForm(null, ['contact-us']), false);
  assert.equal(lp.draftEmbedsForm('<div data-pcrm-booking="contact-us"></div>', ['contact-us']), false);
});

test('withFormPreview: only the form read on the CRM\'s own addresses', async () => {
  const page = row();
  const out = new URL(lp.withFormPreview('https://crm.example.com/v1/public/forms/contact-us', 'GET', page));
  assert.equal(out.searchParams.get('preview_page'), 'acme-demo');
  assert.equal(await lp.formPreviewTokenOk(page, out.searchParams.get('preview_token')!), true);
  for (const [url, method] of [
    ['https://crm.example.com/v1/public/forms/contact-us', 'POST'],
    ['https://crm.example.com/v1/public/forms/contact-us/submissions', 'GET'],
    ['https://crm.example.com/v1/public/booking/intro', 'GET'],
    ['https://evil.example.net/v1/public/forms/contact-us', 'GET'],
    ['not a url', 'GET']
  ]) assert.equal(lp.withFormPreview(url, method, page), url);
});
