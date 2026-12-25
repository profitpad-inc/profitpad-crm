import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, storedConfig } from './model.js';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { callFromView } from './routes.js';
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

test('a writable view call requires credential write scope even for a Super Admin', async (t) => {
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from crm.pc_0065')) return { rows: [{
      id: 'test', key: 'test', config: JSON.stringify({ callable: { from_views: true, audience: 'admins' } })
    }] };
    assert.fail(`Unexpected query: ${sql}`);
  });
  const readOnly: Principal = {
    keyId: 1, name: 'Read only', userId: 'admin', actor: 'user:admin', permissions: null, scopes: new Set(['read'])
  };
  await assert.rejects(callFromView(readOnly, 'test', { confirmed: true }), { status: 403 });
  const oauth = { ...readOnly, keyId: null, oauth: { clientId: 'app', clientName: 'App', grantId: 1, expiresAt: new Date() } };
  await assert.rejects(callFromView(oauth, 'test', { confirmed: true }), { status: 403 });
  for (const scope of ['write', 'admin'] as const) {
    await assert.rejects(callFromView({ ...readOnly, scopes: new Set([scope]) }, 'test', {}), {
      status: 428, code: 'confirm_needed'
    });
  }
});
