import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { checkQueryAccess, runQuery, type QueryAnalysis } from './views.js';

test('query access applies source property permissions to generated columns', async (t) => {
  const object = 'pc_0010';
  const longName = 'secondary_phone_' + 'x'.repeat(44);
  const truncated = (longName + '__all').slice(0, 63);
  const properties = [
    ['email', 'email'], ['phone', 'phone'], [longName, 'phone'], ['owner', 'dropdown'],
  ].map(([api_name, type]) => ({
    pc_0002_id: api_name, object_type_id: object, api_name, label: api_name, type,
    record_status: 'active', is_base: false, options: {},
  }));
  const analysis = (...columns: string[]): QueryAnalysis => ({
    objects: [object], columns: columns.map((column) => ({ object, column })), output: [],
  });
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('meta.schema_changes')) return { rows: [{ v: 'views-access-test' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{
      object_type_id: object, api_name: 'contacts', label_plural: 'Contacts', kind: 'native',
      associates_with: [], system_associations: [], activity_types: [],
    }] };
    if (sql.includes('from meta.pc_0002')) return { rows: properties };
    if (sql.includes('meta.analyze_view_query')) return { rows: [{ info: analysis('email__all') }] };
    return { rows: [] };
  });
  const connect = t.mock.method(pool, 'connect', async () => assert.fail('denied query reached execution'));
  const p: Principal = {
    keyId: null, name: 'Viewer', scopes: new Set(['read']), userId: 'viewer', actor: 'user:viewer',
    permissions: {
      objects: new Map([[object, { read: true, create: false, edit: false, delete: false, readAll: true, editAll: false, deleteAll: false }]]),
      propertyAccess: new Map(properties.map((prop) => [prop.pc_0002_id, 'hidden'])),
      ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none',
    },
  };
  const hidden = { status: 403, message: /which your roles hide/ };
  for (const column of ['email', 'email__all', 'phone__all', truncated, 'owner']) {
    await assert.rejects(checkQueryAccess(p, 'view', analysis(column)), hidden);
  }
  await assert.rejects(checkQueryAccess(p, 'view', analysis('unmapped')), {
    status: 403, message: /unrecognized column/,
  });
  await assert.rejects(runQuery(p, 'view', { sql: 'select email__all from contacts', params: {} }), hidden);
  assert.equal(connect.mock.callCount(), 0);

  p.permissions!.propertyAccess.clear();
  await checkQueryAccess(p, 'view', analysis('email__all', 'phone__all', truncated, 'owner', 'record_status'));
});
