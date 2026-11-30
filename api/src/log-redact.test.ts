import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripQuery } from './log-redact.js';

test('stripQuery keeps a path without a query string', () => {
  assert.equal(stripQuery('/v1/objects/contacts/abc'), '/v1/objects/contacts/abc');
});

test('stripQuery drops searches and filters', () => {
  const out = stripQuery('/v1/objects/contacts?s=jane%40example.com&filters=%5B%5D');
  assert.equal(out, '/v1/objects/contacts?…');
  assert.ok(!out.includes('jane'));
});
