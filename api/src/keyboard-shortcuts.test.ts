import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BROWSER_KEYS, KEYS_RE, normalizeKeys, validTarget } from './keyboard-shortcuts.js';

test('keys are normalized to lowercase with single separators', () => {
  assert.equal(normalizeKeys(' Alt + Shift + D '), 'alt+shift+d');
  assert.equal(normalizeKeys('G   C'), 'g c');
  assert.equal(normalizeKeys('Option+K'), 'alt+k');
});

test('only alt combinations and two-key sequences are keys', () => {
  for (const k of ['alt+d', 'alt+shift+d', 'alt+7', 'g c', '1 2']) assert.ok(KEYS_RE.test(k), k);
  for (const k of ['ctrl+d', 'meta+k', 'x', 'g c d', 'alt+', 'shift+alt+d', 'alt+shift+?']) assert.ok(!KEYS_RE.test(k), k);
  assert.ok(BROWSER_KEYS.has('alt+d'));
});

test('targets are CRM paths or web addresses', () => {
  for (const t of ['/', '/objects/deals', '/view/#pipeline', '/objects/contacts?s=ann', 'https://example.com', 'http://example.com/a?b=c']) {
    assert.ok(validTarget(t), t);
  }
  for (const t of ['//evil.example', '/\\evil.example', 'javascript:alert(1)', 'objects/deals', 'mailto:a@b.c', 'https://', '/a b', '']) {
    assert.ok(!validTarget(t), t);
  }
});
