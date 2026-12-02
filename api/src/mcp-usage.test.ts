import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_CHARS, MAX_REQUEST_CHARS, conversationId, cut, responseText, shownArguments, splitRequest } from './mcp-usage.js';

test('responseText keeps text parts and names images without their data', () => {
  const text = responseText({ content: [{ type: 'text', text: 'saved' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }] });
  assert.equal(text, 'saved\n[image image/png, 4 base64 characters]');
  assert.ok(!text.includes('AAAA'));
});

test('responseText handles answers that are not tool results', () => {
  assert.equal(responseText('boom'), 'boom');
  assert.equal(responseText(undefined), 'null');
});

test('cut shortens long text and says how much is missing', () => {
  assert.equal(cut('abc'), 'abc');
  const out = cut('x'.repeat(MAX_CHARS + 25));
  assert.ok(out.endsWith('[cut: 25 more characters]'));
  assert.equal(out.indexOf('\n'), MAX_CHARS);
});

test('shownArguments keeps small arguments as they are and cuts huge ones to text', () => {
  const small = { object: 'deals', limit: 5 };
  assert.equal(shownArguments(small), small);
  assert.deepEqual(shownArguments(undefined), {});
  const big = shownArguments({ html: 'x'.repeat(MAX_CHARS + 1) });
  assert.equal(typeof big, 'string');
});

test('conversationId is stable per token and never contains it', () => {
  const token = 'Bearer pcrm_at_secretsecretsecret';
  const id = conversationId(token);
  assert.equal(id, conversationId(token));
  assert.notEqual(id, conversationId('Bearer pcrm_at_other'));
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.ok(!token.includes(id));
});

test('splitRequest takes user_request out and leaves the tool its own arguments', () => {
  assert.deepEqual(splitRequest({ topic: 'overview', user_request: '  make me a dashboard ' }), { request: 'make me a dashboard', rest: { topic: 'overview' } });
  assert.deepEqual(splitRequest({ topic: 'overview' }), { request: null, rest: { topic: 'overview' } });
  assert.deepEqual(splitRequest({ user_request: 5 }), { request: null, rest: {} });
  const long = splitRequest({ user_request: 'x'.repeat(MAX_REQUEST_CHARS + 10) }).request!;
  assert.ok(long.endsWith('[cut: 10 more characters]'));
});
