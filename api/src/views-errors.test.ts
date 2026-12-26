import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { listViewErrors, logViewErrors } from './views.js';

const view = { id: '00000000aa', slug: 'sales', status: 'published', audience: 'everyone', source: 'x', draft_source: 'x', updated_at: new Date(), published_at: new Date() };
const person = (userId: string | null, over: Partial<Principal> = {}): Principal => ({
  keyId: null, name: 'Someone', scopes: new Set(['read', 'write']), userId, actor: `user:${userId}`,
  permissions: {
    objects: new Map(), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(['views']), sharingRules: [], knowledgeAccess: 'none'
  }, ...over
});

test('a view report\'s text goes to the person it came from and to Super Admins only', async (t) => {
  const seen = { kind: 'console', width: 390, count: 2, first_seen_at: new Date(), last_seen_at: new Date(), seen_by: 'Viewer' };
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('crm.pc_0055')) return { rows: [view] };
    if (sql.includes('from ui.view_errors')) return { rows: [
      { ...seen, message: 'salary 120000', detail: 'secret detail', user_id: 'viewer' },
      { ...seen, message: 'my own', detail: null, user_id: 'editor' }
    ] };
    return { rows: [] };
  });
  const forEditor = await listViewErrors(person('editor'), 'sales', { published: true });
  assert.doesNotMatch(JSON.stringify(forEditor), /120000|secret detail|user_id/);
  assert.deepEqual(forEditor.errors.map((e) => e.message), [null, 'my own']);
  assert.equal(forEditor.errors[0].count, 2);
  assert.match(forEditor.note ?? '', /text_hidden/);
  const forAdmin = await listViewErrors(person('boss', { permissions: null, scopes: new Set(['admin']) }), 'sales', { published: true });
  assert.deepEqual(forAdmin.errors.map((e) => e.message), ['salary 120000', 'my own']);
  assert.equal(forAdmin.note, undefined);
});

test('the same error from two people stays two reports', async (t) => {
  let update = '';
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('crm.pc_0055')) return { rows: [view] };
    if (sql.startsWith('update ui.view_errors')) update = sql;
    return { rows: [], rowCount: 0 };
  });
  assert.deepEqual(await logViewErrors(person('viewer'), 'sales', false, [{ kind: 'error', message: 'x' }]), { logged: 1 });
  assert.match(update, /message = \$4\s+and user_id is not distinct from \$7/);
});
