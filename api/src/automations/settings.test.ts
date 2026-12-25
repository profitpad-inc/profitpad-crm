import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { updateSettings } from './settings.js';

test('a Super Admin API key needs the admin scope to change automation settings', async (t) => {
  const query = t.mock.method(pool, 'query', async () => assert.fail('no query expected'));
  const key = (scope: 'read' | 'write' | 'admin'): Principal => ({
    keyId: 1, name: 'key', userId: '0000000001', actor: 'user:0000000001', scopes: new Set([scope]), permissions: null
  });
  for (const scope of ['read', 'write'] as const) {
    await assert.rejects(updateSettings(key(scope), { enabled: false }), { status: 403, message: /"admin" scope/ });
  }
  // past the access check: the value itself is refused
  await assert.rejects(updateSettings(key('admin'), { enabled: 'no' }), { status: 400 });
  assert.equal(query.mock.callCount(), 0);
});
