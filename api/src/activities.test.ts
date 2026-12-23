import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCursor, encodeCursor, PREVIEW_CHARS, previewText, searchPatterns } from './activities.js';
import { activityTypes } from './registry.js';

test('cursors round-trip and bad ones are refused', () => {
  const c = { at: '2026-11-28T10:00:00.123456Z', object: 'pc_0031', id: 'abc' };
  assert.deepEqual(decodeCursor(encodeCursor(c)), c);
  assert.throws(() => decodeCursor('nope'), /cursor/);
  assert.throws(() => decodeCursor(Buffer.from('["not a date","a","b"]').toString('base64url')), /cursor/);
  assert.throws(() => decodeCursor(Buffer.from('["2026-01-01",1,"b"]').toString('base64url')), /cursor/);
});

test('previews are plain text, cut at PREVIEW_CHARS', () => {
  assert.deepEqual(previewText('<style>p{}</style><p>Hi <b>there</b></p>\n\n  bye'), { text: 'Hi there bye', cut: false });
  const long = previewText('x'.repeat(PREVIEW_CHARS + 5));
  assert.equal(long?.text.length, PREVIEW_CHARS);
  assert.equal(long?.cut, true);
  assert.equal(previewText(null), null);
});

test('search words become literal ILIKE patterns', () => {
  assert.deepEqual(searchPatterns('  Acme 50%_off '), ['%acme%', '%50\\%\\_off%']);
  assert.deepEqual(searchPatterns(undefined), []);
});

test('custom objects show notes, tasks and what is turned on; built-in ones all they associate with', () => {
  const custom = { api_name: 'projects', kind: 'custom', associates_with: ['calls', 'emails', 'notes', 'tasks', 'form_submissions', 'contacts'], activity_types: [] as string[] };
  assert.deepEqual(activityTypes(custom), ['notes', 'tasks']);
  assert.deepEqual(activityTypes({ ...custom, activity_types: ['sms_messages', 'calls'] }), ['calls', 'sms_messages', 'notes', 'tasks']);
  const builtIn = { ...custom, api_name: 'deals', kind: 'native' };
  assert.deepEqual(activityTypes(builtIn), ['calls', 'emails', 'sms_messages', 'notes', 'tasks', 'form_submissions']);
  assert.equal(activityTypes({ ...builtIn, api_name: 'products' }).includes('sms_messages'), false);
});
