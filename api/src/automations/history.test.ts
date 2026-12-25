import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL_OBJECT_ACCESS, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { getRun, listRuns } from './history.js';

test('history hides protected fields when a run has no saved version', async (t) => {
  const reader: Principal = {
    keyId: 1, name: 'Read key', scopes: new Set(['read']), userId: null, actor: 'api:test', permissions: null
  };
  const summary = {
    id: '1', version_id: '10', acts_as: 'automation',
    trigger_detail: { view: 'private view' }, object_type_id: 'deals', record_id: 'record', records_touched: ['record'], error: 'private run error'
  };
  const step = { seq: 1, name: 'private recipient', kind: 'notify', summary: { path: '/private' }, error: 'private step error' };
  let runs = [summary];
  let versionRows: { config: { scopes: string[] } }[] = [];
  t.mock.method(pool, 'query', async (sql: string, args?: unknown[]) => {
    if (sql.includes('select config from ui.automation_versions')) return { rows: versionRows };
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{ api_name: 'automations', object_type_id: 'pc_0065', associates_with: [] }] };
    if (sql.includes('from meta.pc_0002')
      || sql.includes('from meta.pc_0003') || sql.includes('from crm.pc_0000')
      || sql.includes('from meta.option_list_members')) return { rows: [] };
    if (sql.includes('from auth.automation_runs r')) {
      return { rows: sql.includes('r.input, r.output') ? [{ ...runs.find((r) => r.id === args?.[0]), input: 'private input', output: 'private output' }] : runs };
    }
    if (sql.includes('from auth.automation_steps where')) {
      if (sql.includes('kind as name')) return { rows: [{ ...step, name: step.kind, summary: {} }] };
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
  assert.deepEqual(run.steps, [{ ...step, error: 'failed' }]);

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
  assert.deepEqual(detail.steps, [{ ...step, name: step.kind, summary: {}, error: 'failed' }]);
  assert.doesNotMatch(JSON.stringify(detail), /private/);
  for (const allowed of [{ ...viewer, userId: 'owner', actor: 'user:owner' }, admin]) {
    const visible = await getRun(allowed, personRun.id);
    assert.equal(visible.input, 'private input');
    assert.equal(visible.output, 'private output');
    assert.equal(visible.steps[0].detail, 'private detail');
    assert.equal(visible.steps[0].kept, 'private value');
  }
});
