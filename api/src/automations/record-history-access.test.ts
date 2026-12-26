import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FULL_OBJECT_ACCESS, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { listRuns, recordAutomations } from './history.js';

test("a record's automation history needs read permission on its object", async (t) => {
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{ api_name: 'automations', object_type_id: 'pc_0065', id_column: 'pc_0065_id', associates_with: [] }, { api_name: 'deals', object_type_id: 'pc_0012', id_column: 'pc_0012_id', label_plural: 'Deals', associates_with: [] }] };
    // the row check alone would let this caller in
    if (sql.includes('count(*)::int as n')) return { rows: [{ n: 1 }] };
    return { rows: [] };
  });
  const viewer: Principal = {
    keyId: null, name: 'Viewer', scopes: new Set(['read']), userId: '0000000001', actor: 'user:0000000001',
    permissions: {
      objects: new Map([['pc_0065', FULL_OBJECT_ACCESS]]), propertyAccess: new Map(), ownScope: 'own',
      teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const denied = { status: 403 };
  await assert.rejects(recordAutomations(viewer, 'deals', '0000000001'), denied);
  await assert.rejects(listRuns(viewer, { object: 'deals', record_id: '0000000001' }), denied);
  viewer.permissions!.objects.set('pc_0012', FULL_OBJECT_ACCESS);
  assert.deepEqual((await recordAutomations(viewer, 'deals', '0000000001')).enrollments, []);
  assert.deepEqual((await listRuns(viewer, { object: 'deals', record_id: '0000000001' })).results, []);
});
