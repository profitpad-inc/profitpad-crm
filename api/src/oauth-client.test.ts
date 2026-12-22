import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canBePublicClient } from './oauth.js';

test('an app that lists "none" is accepted even when it prefers another method (ChatGPT)', () => {
  // from https://chatgpt.com/oauth/client.json, 2026-12-21
  assert.equal(canBePublicClient({
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_methods_supported: ['none', 'private_key_jwt']
  }), true);
});

test('an app that names no method, or only "none", is accepted', () => {
  assert.equal(canBePublicClient({}), true);
  assert.equal(canBePublicClient({ token_endpoint_auth_method: 'none' }), true);
});

test('an app that cannot work without a secret or key is refused', () => {
  assert.equal(canBePublicClient({ token_endpoint_auth_method: 'private_key_jwt' }), false);
  assert.equal(canBePublicClient({ token_endpoint_auth_method: 'client_secret_basic' }), false);
  assert.equal(canBePublicClient({ token_endpoint_auth_methods_supported: ['private_key_jwt'] }), false);
});
