import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileSource } from './views.js';
import { coveredBy, frameCsp, frameParts, normalizeDomain, outsideHosts, sameEtag, urlImportProblem, urlImports } from './view-outside-code.js';

test('urlImportProblem: pinned https modules pass', () => {
  for (const u of [
    'https://esm.sh/canvas-confetti@1.9.3',
    'https://esm.sh/@dnd-kit/core@6.1.0',
    'https://esm.sh/@dnd-kit/core@6.1.0?bundle',
    'https://cdn.jsdelivr.net/npm/date-fns@4.1.0/+esm',
    'https://esm.sh/pkg@2.0.0-beta.1/sub/path'
  ]) assert.equal(urlImportProblem(u), null, u);
});

test('urlImportProblem: unpinned, http and odd addresses are refused', () => {
  assert.match(urlImportProblem('https://esm.sh/canvas-confetti') ?? '', /no exact version/);
  assert.match(urlImportProblem('https://esm.sh/canvas-confetti@latest') ?? '', /no exact version/);
  assert.match(urlImportProblem('https://esm.sh/canvas-confetti@1') ?? '', /no exact version/);
  assert.match(urlImportProblem('https://esm.sh/canvas-confetti@^1.9.3') ?? '', /no exact version/);
  assert.match(urlImportProblem('http://esm.sh/canvas-confetti@1.9.3') ?? '', /https/);
  assert.match(urlImportProblem('https://esm.sh/x@1.0.0#frag') ?? '', /not a module address/);
  assert.match(urlImportProblem('https://localhost/x@1.0.0') ?? '', /not a module address/);
});

test('compileSource: a pinned URL import compiles to a require the frame loads', () => {
  const code = compileSource("import confetti from 'https://esm.sh/canvas-confetti@1.9.3'\nexport default function V() { confetti(); return null }\n");
  assert.deepEqual(urlImports(code), ['https://esm.sh/canvas-confetti@1.9.3']);
});

test('compileSource: unpinned URL imports and bare packages are refused', () => {
  assert.throws(() => compileSource("import c from 'https://esm.sh/canvas-confetti'\nexport default function V() { c(); return null }\n"), /no exact version/);
  assert.throws(() => compileSource("import c from 'lodash'\nexport default function V() { c(); return null }\n"), /views can only import .* \(not "lodash"\)/);
});

test('outsideHosts: imports and loadScript literals, not links', () => {
  const src = `import a from 'https://esm.sh/a@1.0.0';
const b = await import('https://cdn.jsdelivr.net/npm/b@1.0.0/+esm');
loadScript('https://maps.googleapis.com/maps/api/js?key=' + key);
openUrl('https://sam.gov/x'); <ExternalLink href="https://partner.example.com" />`;
  assert.deepEqual(outsideHosts(src).sort(), ['cdn.jsdelivr.net', 'esm.sh', 'maps.googleapis.com']);
});

test('coveredBy: a domain covers itself and its subdomains only', () => {
  assert.ok(coveredBy(['googleapis.com'], 'maps.googleapis.com'));
  assert.ok(coveredBy(['esm.sh'], 'esm.sh'));
  assert.ok(!coveredBy(['googleapis.com'], 'evilgoogleapis.com'));
});

test('normalizeDomain: addresses and wildcards become domains, others are refused', () => {
  assert.equal(normalizeDomain('https://Maps.GoogleAPIs.com/maps/api/js'), 'maps.googleapis.com');
  assert.equal(normalizeDomain('*.esm.sh.'), 'esm.sh');
  assert.throws(() => normalizeDomain('localhost'), /not a domain/);
  assert.throws(() => normalizeDomain('10.0.0.1'), /not a domain/);
});

test('frameParts: drops the meta policy and hashes every inline script, the import map too', () => {
  const html = '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">\n<script type="importmap">{"imports":{}}</script></head><body><script>run()</script><script src="x.js"></script></body>';
  const { html: out, scriptHashes } = frameParts(html);
  assert.ok(!/Content-Security-Policy/.test(out));
  const h = (t: string) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`;
  assert.deepEqual(scriptHashes, [h('{"imports":{}}'), h('run()')]);
});

test('frameCsp: with no domains it is the strict policy', () => {
  const csp = frameCsp(["'sha256-a'"], [], ["'self'"]);
  assert.match(csp, /script-src 'sha256-a' 'unsafe-eval'(;|$)/);
  assert.match(csp, /connect-src 'none'/);
  assert.ok(!/https:/.test(csp));
  assert.ok(!/worker-src/.test(csp));
  assert.match(csp, /frame-ancestors 'self'$/);
});

test('frameCsp: allowed domains open scripts, connections, workers and frames to them', () => {
  const csp = frameCsp(["'sha256-a'"], ['googleapis.com'], null);
  assert.match(csp, /script-src 'sha256-a' 'unsafe-eval' 'wasm-unsafe-eval' blob: data: https:\/\/googleapis\.com https:\/\/\*\.googleapis\.com/);
  assert.match(csp, /connect-src https:\/\/googleapis\.com https:\/\/\*\.googleapis\.com data: blob:/);
  assert.match(csp, /worker-src blob: https:\/\/googleapis\.com/);
  assert.match(csp, /img-src data: blob: https:\/\/googleapis\.com/);
  assert.ok(!/frame-ancestors/.test(csp));
});

test('sameEtag: weak and strong tags match, lists and * too; others do not', () => {
  assert.equal(sameEtag('W/"a"', 'W/"a"'), true);
  assert.equal(sameEtag('"a"', 'W/"a"'), true);
  assert.equal(sameEtag('"b", W/"a"', 'W/"a"'), true);
  assert.equal(sameEtag('*', 'W/"a"'), true);
  assert.equal(sameEtag('W/"b"', 'W/"a"'), false);
  assert.equal(sameEtag(undefined, 'W/"a"'), false);
});
