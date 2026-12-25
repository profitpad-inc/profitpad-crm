import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL_OBJECT_ACCESS, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { exportDue, getRun, listRuns } from './history.js';

test('history requires the scopes of the saved parent and child versions', async (t) => {
  const reader: Principal = {
    keyId: 1, name: 'Read key', scopes: new Set(['read']), userId: null, actor: 'api:test', permissions: null
  };
  const summary = {
    id: '1', version_id: '10', acts_as: 'automation',
    trigger: 'schedule', child_history_scopes: null as string[] | null, trigger_detail: { view: 'private view' }, object_type_id: 'deals', record_id: 'record', records_touched: ['record'], error: 'private run error'
  };
  const step = { seq: 1, name: 'private recipient', kind: 'notify', summary: { path: '/private', step: 4 }, error: 'private step error' };
  const hiddenStep = { seq: 1, name: 'notify', kind: 'notify', summary: { step: 4 }, error: 'failed' };
  let versionRows: { config: { scopes: string[] } }[] = [];
  let runs: (typeof summary & { child_history_scopes?: string[] | null })[] = [summary];
  t.mock.method(pool, 'query', async (sql: string, args?: unknown[]) => {
    if (sql.includes('select config from ui.automation_versions')) return { rows: versionRows };
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{ api_name: 'automations', object_type_id: 'pc_0065', associates_with: [] }, { api_name: 'deals', object_type_id: 'pc_0012', associates_with: [] }] };
    if (sql.includes('from meta.pc_0002')
      || sql.includes('from meta.pc_0003') || sql.includes('from crm.pc_0000')
      || sql.includes('from meta.option_list_members')) return { rows: [] };
    if (sql.includes('from auth.automation_runs r')) {
      return { rows: sql.includes('r.input, r.output')
        ? runs.filter((r) => r.id === args?.[0]).map((r) => ({ ...r, input: 'private input', output: 'private output' }))
        : runs };
    }
    if (sql.includes('from auth.automation_steps where')) {
      if (args?.length === 2) {
        assert.match(sql, /child_history_scopes is not distinct from/);
        assert.deepEqual(args[1], runs.find((r) => r.id === args[0])?.child_history_scopes);
      }
      return { rows: [sql.includes('detail, kept') ? { ...step, detail: 'private detail', kept: 'private value' } : step] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  });

  const { results: [listed] } = await listRuns(reader, {});
  assert.equal(listed.id, summary.id);
  assert.equal(listed.record_id, null);
  assert.equal(listed.records_touched, null);
  assert.match(listed.error, /details hidden/);

  const run = await getRun(reader, summary.id);
  assert.equal(run.input, null);
  assert.equal(run.output, null);
  assert.equal(run.record_id, null);
  assert.equal(run.records_touched, null);
  assert.match(run.error, /details hidden/);
  assert.deepEqual(run.steps, [hiddenStep]);

  const admin: Principal = { ...reader, scopes: new Set(['admin']) };
  assert.equal((await getRun(admin, summary.id)).output, 'private output');

  versionRows = [{ config: { scopes: [] } }];
  assert.equal((await getRun(reader, summary.id)).input, 'private input');
  assert.equal((await listRuns(reader, {})).results[0].record_id, summary.record_id);

  // The saved version's scopes are covered for this reader. Cache that outcome
  // from a system run before encountering another person's run of the same version.
  versionRows = [{ config: { scopes: ['ai', 'notify_users', 'connection:anthropic'] } }];
  const personRun = { ...summary, id: '2', acts_as: 'owner' };
  const viewer: Principal = {
    ...reader, userId: 'viewer', actor: 'user:viewer', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0065', FULL_OBJECT_ACCESS]]), propertyAccess: new Map(), ownScope: 'own',
      teamUserIds: [], granted: new Set(['integrations']), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  runs = [summary, personRun];
  const { results: [covered, hidden] } = await listRuns(viewer, {});
  assert.equal(covered.record_id, summary.record_id);
  assert.equal(hidden.id, personRun.id);
  assert.equal(hidden.record_id, null);
  assert.equal(hidden.records_touched, null);
  assert.deepEqual(hidden.trigger_detail, {});
  assert.match(hidden.error, /Only the person/);
  const detail = await getRun(viewer, personRun.id);
  assert.equal(detail.input, null);
  assert.equal(detail.output, null);
  assert.deepEqual(detail.trigger_detail, {});
  assert.deepEqual(detail.steps, [hiddenStep]);
  assert.doesNotMatch(JSON.stringify(detail), /private/);
  for (const allowed of [{ ...viewer, userId: 'owner', actor: 'user:owner' }, admin]) {
    const visible = await getRun(allowed, personRun.id);
    assert.equal(visible.input, 'private input');
    assert.equal(visible.output, 'private output');
    assert.equal(visible.steps[0].detail, 'private detail');
    assert.equal(visible.steps[0].kept, 'private value');
  }

  // One parent version can have different requirements in different runs.
  // No child publication lookup is allowed (the query mock rejects it).
  versionRows = [{ config: { scopes: ['automation:child'] } }];
  runs = [
    { ...summary, id: '2', child_history_scopes: [] },
    { ...summary, id: '3', child_history_scopes: ['mailbox:send:any_user'] },
    { ...summary, id: '4', child_history_scopes: null }
  ];
  assert.deepEqual((await listRuns(reader, {})).results.map((r) => r.record_id), [summary.record_id, null, null]);
  assert.equal((await getRun(reader, '2')).output, 'private output');
  for (const id of ['3', '4']) {
    const restricted = await getRun(reader, id);
    assert.equal(restricted.input, null);
    assert.equal(restricted.output, null);
    assert.deepEqual(restricted.steps, [hiddenStep]);
    assert.equal((await getRun(admin, id)).output, 'private output');
  }

  // A run started by a record says the record met the trigger's filters, so
  // it also needs read access to the object, whatever the version's scopes.
  versionRows = [{ config: { scopes: ['ai'] } }];
  runs = [{ ...summary, trigger: 'criteria', object_type_id: 'pc_0012', trigger_detail: { view: 'private' } }];
  assert.equal((await getRun(viewer, summary.id)).record_id, null);
  assert.deepEqual((await listRuns(viewer, {})).results[0].trigger_detail, {});
  viewer.permissions!.objects.set('pc_0012', FULL_OBJECT_ACCESS);
  assert.equal((await getRun(viewer, summary.id)).record_id, summary.record_id);
});

test('a missing or stale export approval stops the job before reading any daily history', async (t) => {
  let revision: string | null = null;
  const errors: unknown[] = [];
  const query = t.mock.method(pool, 'query', async (sql: string, values?: unknown[]) => {
    if (sql.startsWith('select export_enabled')) {
      return { rows: [{ export_enabled: true, export_connection: 'archive', export_destination_revision: revision, last: '2020-01-01' }] };
    }
    if (sql.includes('from auth.automation_connections')) {
      assert.match(sql, /where name = \$1 and destination_revision = \$2 and type = 's3'/);
      assert.deepEqual(values, ['archive', revision]);
      return { rows: [] };
    }
    if (sql.startsWith('update auth.automation_settings set last_export_error')) {
      errors.push(values?.[0]);
      return { rows: [] };
    }
    assert.fail(`Unexpected query: ${sql}`);
  });
  await exportDue();
  assert.equal(query.mock.callCount(), 2);
  revision = '63a52f9b-78a6-4093-bbdb-497aeaf97834';
  await exportDue();
  assert.equal(query.mock.callCount(), 5);
  assert.equal(errors.length, 2);
  for (const error of errors) assert.match(String(error), /approve the history export destination/);
});
