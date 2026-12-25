import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { getObject } from './registry.js';
import { bulkUpdateRecords, createRecord, updateRecord } from './records.js';
import { checkTripMerge } from './trip-approval.js';

const TRIPS = 'pc_2001';
const approverId = '00000000a1';
const editorId = '00000000a2';
const editor: Principal = {
  keyId: null, name: 'session', actor: `user:${editorId}`, userId: editorId, scopes: new Set(['read', 'write']),
  permissions: {
    objects: new Map([[TRIPS, { read: true, create: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true }]]),
    propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
  }
};
const approver: Principal = { ...editor, userId: approverId, actor: `user:${approverId}` };
const superAdmin: Principal = { ...editor, permissions: null };
const automation: Principal = { ...editor, userId: '00000000a9', actor: 'user:00000000a9', automation: { id: '1', runId: '1', name: 'Trips' } };

test('trips: only the named approver or a Super Admin decides, on the defense package\'s object', async (t) => {
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('meta.schema_changes')) return { rows: [{ v: 'trips-test' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{
      object_type_id: TRIPS, api_name: 'trips', label_singular: 'Trip', label_plural: 'Trips', kind: 'custom', record_status: 'active',
      associates_with: [], system_associations: [], activity_types: [], search_properties: []
    }] };
    const types = { name: 'text', status: 'dropdown', approver: 'dropdown', approved_date: 'date', approval_notes: 'text' };
    if (sql.includes('from meta.pc_0002')) return { rows: Object.entries(types).map(([api_name, type]) => ({
      pc_0002_id: api_name, object_type_id: TRIPS, api_name, label: api_name, type, record_status: 'active', options: type === 'dropdown' ? { single_value: true } : {}
    })) };
    if (sql.includes('from meta.pc_0003')) return { rows: [
      ...['planning', 'pending_approval', 'approved', 'rejected', 'completed'].map((v) => ['status', v]), ['approver', approverId], ['approver', editorId]
    ].map(([property_id, api_value]) => ({ property_id, api_value, label: api_value, record_status: 'active', parent_values: [] })) };
    return { rows: [] };
  });
  const trips = await getObject('trips');
  let owned = true;
  let row: Record<string, unknown> = {};
  let mergeRows: { id: string; data: Record<string, unknown> }[] = [];
  let writes = 0;
  const c = {
    async query(sql: string) {
      if (sql.includes('meta.package_items')) return { rows: owned ? [{}] : [] };
      if (sql.includes('to_jsonb(t)')) return { rows: mergeRows };
      if (sql.includes('for update')) return { rows: [row] };
      if (/^(insert into|update) crm/.test(sql)) { writes++; return { rows: [{ id: 'trip' }] }; }
      assert.fail(sql);
    }
  } as unknown as pg.PoolClient;
  const trip = (status: string, who: string | null = approverId) => { row = { name: 'Trip', status: [status], approver: who ? [who] : null, approved_date: null, approval_notes: null }; };
  const ok = async (run: Promise<unknown>) => { const before = writes; await run; assert.equal(writes, before + 1); };
  const no = async (run: Promise<unknown>, status: number) => { const before = writes; await assert.rejects(run, { status }); assert.equal(writes, before); };

  trip('pending_approval');
  await ok(updateRecord(c, trips, editor, 'trip', { name: 'New name', status: 'pending_approval', approver: approverId, approval_notes: '' }));
  await no(updateRecord(c, trips, editor, 'trip', { STATUS: 'approved' }), 403);
  await no(bulkUpdateRecords(c, trips, editor, ['trip'], { status: ['rejected'] }), 403);
  await no(updateRecord(c, trips, automation, 'trip', { status: 'approved' }), 403);
  await no(updateRecord(c, trips, editor, 'trip', { approver: editorId }), 403);
  await no(updateRecord(c, trips, editor, 'trip', { approval_notes: 'Fine' }), 403);
  await no(updateRecord(c, trips, approver, 'trip', { status: 'completed' }), 400);
  await ok(updateRecord(c, trips, approver, 'trip', { status: 'approved', approved_date: '2026-12-25' }));
  await ok(updateRecord(c, trips, superAdmin, 'trip', { status: 'approved', approved_date: '2026-12-25' }));
  trip('pending_approval', null);
  await no(updateRecord(c, trips, editor, 'trip', { status: 'approved' }), 403);
  await ok(updateRecord(c, trips, superAdmin, 'trip', { approver: approverId }));
  trip('planning');
  await no(updateRecord(c, trips, approver, 'trip', { status: 'approved' }), 400);
  trip('approved');
  await ok(updateRecord(c, trips, editor, 'trip', { status: 'completed' }));

  await ok(createRecord(c, trips, editor, { name: 'Trip', status: 'planning', approver: approverId }));
  await no(createRecord(c, trips, editor, { name: 'Trip', approver: editorId }), 403);
  await no(createRecord(c, trips, editor, { name: 'Trip', status: 'approved', approver: approverId }), 403);
  await no(createRecord(c, trips, editor, { name: 'Trip', status: 'completed' }), 400);
  // past trips
  await ok(createRecord(c, trips, superAdmin, { name: 'Trip', status: 'completed', approved_date: '2026-01-05' }));
  await ok(createRecord(c, trips, superAdmin, { name: 'Trip', status: 'approved', approver: approverId }));

  mergeRows = [{ id: 'winner', data: { status: ['planning'], approver: null } }, { id: 'loser', data: { status: ['approved'], approver: [approverId] } }];
  await assert.rejects(checkTripMerge(c, trips, editor, 'winner', 'loser'), { status: 400 });
  await checkTripMerge(c, trips, superAdmin, 'winner', 'loser');

  // a client's own object called trips keeps its own rules
  owned = false;
  trip('planning');
  await ok(updateRecord(c, trips, editor, 'trip', { status: 'approved' }));
  await checkTripMerge(c, trips, editor, 'winner', 'loser');
});
