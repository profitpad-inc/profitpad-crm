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

test('history export approval requires a Super Admin and the reviewed revision', async (t) => {
  const admin: Principal = {
    keyId: 1, name: 'Admin', userId: '0000000001', actor: 'user:0000000001', scopes: new Set(['admin']), permissions: null
  };
  const revision = '63a52f9b-78a6-4093-bbdb-497aeaf97834';
  const approval = { export_destination_revision: revision };
  const query = t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('select full_days, partial_days')) {
      return { rows: [{ full_days: 7, partial_days: 90, export_enabled: true, export_connection: 'archive' }] };
    }
    if (sql.includes('select destination_revision')) {
      return { rows: [{ destination_revision: revision, ready: true }] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  await assert.rejects(updateSettings({ ...admin, userId: null, scopes: new Set(['write']) }, approval), { status: 403 });
  assert.equal(query.mock.callCount(), 0);
  await assert.rejects(updateSettings(admin, { export_enabled: true }), { status: 400 });
  await assert.rejects(updateSettings(admin, { export_destination_revision: 'stale' }), { status: 400 });

  // Stop after verifying the approval write, before audit and response reads.
  const written = new Error('observed approval write');
  query.mock.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes('select full_days, partial_days')) {
      return { rows: [{ full_days: 7, partial_days: 90, export_enabled: true, export_connection: 'archive' }] };
    }
    if (sql.includes('select destination_revision')) return { rows: [{ destination_revision: revision, ready: true }] };
    assert.match(sql, /set export_connection = \$1, export_destination_revision = \$2/);
    assert.deepEqual(params, ['archive', revision, admin.actor]);
    throw written;
  });
  await assert.rejects(updateSettings(admin, approval), written);
});
