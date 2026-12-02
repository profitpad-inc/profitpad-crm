import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, storedConfig } from './model.js';
import type { Registry } from '../registry.js';

const reg = { byKey: new Map([['deals', { api_name: 'deals' }]]) } as unknown as Registry;

test('callable: read_only and interactive default off, and stored configs without them read as off', () => {
  const c = parseConfig(reg, { callable: { from_views: true, audience: 'everyone' } });
  assert.deepEqual(c.callable, { from_views: true, audience: 'everyone', read_only: false, interactive: false });
  assert.deepEqual(storedConfig({ callable: { from_views: true, audience: 'admins' } }).callable, { from_views: true, audience: 'admins', read_only: false, interactive: false });
});

test('callable.read_only: only with scopes that change nothing in the CRM', () => {
  const ok = parseConfig(reg, { callable: { from_views: true, read_only: true }, scopes: ['deals:read', 'ai', 'connection:anthropic', 'fetch:api.example.com'] });
  assert.equal(ok.callable.read_only, true);
  for (const scope of ['deals:update', 'deals:create', 'deals:delete', 'notify_users', 'mailbox:send:self', 'automation:other']) {
    assert.throws(() => parseConfig(reg, { callable: { read_only: true }, scopes: [scope] }), /read_only cannot go with scopes that change things/, scope);
  }
});

test('callable.interactive needs read_only; unknown callable keys are refused', () => {
  assert.throws(() => parseConfig(reg, { callable: { from_views: true, interactive: true } }), /interactive needs callable.read_only/);
  assert.equal(parseConfig(reg, { callable: { from_views: true, read_only: true, interactive: true } }).callable.interactive, true);
  assert.throws(() => parseConfig(reg, { callable: { from_views: true, confirm: false } }), /unknown keys: confirm/);
});
