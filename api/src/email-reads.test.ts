import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bareAddress, MAX_READ_IDS, readIds } from './email-reads.js';

test('a sender is matched by the address alone', () => {
  assert.equal(bareAddress('"Li, Ana" <Ana@Client.com>'), 'ana@client.com');
  assert.equal(bareAddress(' kim@z.com '), 'kim@z.com');
  assert.equal(bareAddress('Kim'), null);
  assert.equal(bareAddress(null), null);
});

test('only a short list of email ids can be marked read', () => {
  assert.deepEqual(readIds(['0000000001', '0000000001', '00000000af']), ['0000000001', '00000000af']);
  for (const bad of [undefined, [], ['nope'], [1], Array(MAX_READ_IDS + 1).fill('0000000001')]) assert.throws(() => readIds(bad), /email ids/);
});
