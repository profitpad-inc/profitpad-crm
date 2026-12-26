import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { findFolds } from '../../web/src/lib/code-folds.js';
import { previewDocument } from '../../web/src/view-runtime/preview-policy.js';

test('previewed HTML loads only from the CRM\'s files and allowed domains', () => {
  const doc = previewDocument('<!doctype html><img src="https://evil.test/?d=1">', [
    'https://pages.example.com/files/', 'https://cdn.example', 'https://*.cdn.example',
    // none of these may widen or end the policy
    'https:', '*', 'http://x.test', "https://x.test; img-src *", 'https://crm.example.com/oauth/', 7
  ], ['https://crm.example.com', '']);
  const policy = /^<meta http-equiv="Content-Security-Policy" content="([^"]*)"><!doctype html>/.exec(doc)![1];
  assert.match(policy, /^default-src 'none'; /);
  const src = 'https://crm.example.com/files/ https://pages.example.com/files/ https://cdn.example https://*.cdn.example';
  assert.ok(policy.includes(`img-src data: blob: ${src};`), policy);
  assert.doesNotMatch(policy, /evil|x\.test|oauth|https:[ ;]|\*[ ;]/);
  assert.match(previewDocument('', undefined, ['https://crm.example.com']), /img-src data: blob: https:\/\/crm\.example\.com\/files\/;/);
});

test('folds: nested code still folds, text made to be slow does not hang', () => {
  assert.deepEqual([...findFolds('<div>\n  <p>\n    a\n  </p>\n</div>', 'html')], [[1, 2], [0, 3]]);
  assert.deepEqual([...findFolds('{\n  a\n}', 'js')], [[0, 1]]);
  const n = 40_000;
  const started = Date.now();
  assert.equal(findFolds('<a>'.repeat(n) + '</b>'.repeat(n), 'html').size, 0);
  assert.equal(findFolds('['.repeat(n) + ')'.repeat(n), 'js').size, 0);
  const steps = Array.from({ length: 500 }, (_, i) => ' '.repeat(i) + 'x').join('\n');
  assert.equal(findFolds(steps + '\n'.repeat(n), 'text').size, 0);
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
});

test('chart ticks: tiny and huge maximums end', () => {
  const html = readFileSync(new URL('./display/record-display.html', import.meta.url), 'utf8');
  const code = /function niceTicks\(max\) \{[\s\S]*?\n  \}/.exec(html)![0];
  // the old loop never ended here and grew without limit: stop it instead of the test run
  const guarded = code.replace('ticks.push(v)', '(ticks.length > 1000 ? stop() : ticks.push(v))');
  const niceTicks = new Function('stop', `${guarded}; return niceTicks;`)(() => { throw new Error('endless'); }) as (max: number) => number[];
  assert.deepEqual(niceTicks(100), [0, 25, 50, 75, 100]);
  assert.deepEqual(niceTicks(7), [0, 2, 4, 6, 8]);
  assert.deepEqual(niceTicks(0), [0, 1]);
  for (const max of [5e-324, 1e-323, 1e-320, 1e-300, 1.7e308, Infinity]) {
    const ticks = niceTicks(max);
    assert.ok(ticks.length >= 2 && ticks.length <= 10 && ticks.every(Number.isFinite), `${max}: ${ticks}`);
  }
});
