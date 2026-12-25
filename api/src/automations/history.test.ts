import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { getRun, listRuns } from './history.js';

test('history hides protected fields when a run has no saved version', async (t) => {
  const reader: Principal = {
    keyId: 1, name: 'Read key', scopes: new Set(['read']), userId: null, actor: 'api:test', permissions: null
  };
  const summary = {
    id: '1', version_id: '10', acts_as: 'automation',
    trigger: 'schedule', trigger_detail: {} as Record<string, unknown>, object_type_id: 'pc_0012',
    record_id: 'record', records_touched: ['record'], error: 'private run error'
  };
  const step = { seq: 1, kind: 'api', name: 'private step name', summary: 'step summary', error: 'private step error' };
  let versionRows: { config: { scopes: string[]; triggers?: object[] } }[] = [];
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('select config from ui.automation_versions')) return { rows: versionRows };
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [{ object_type_id: 'pc_0012', api_name: 'deals', activity_types: [], associates_with: [] }] };
    }
    if (sql.includes('from meta.pc_0002')) return { rows: [
      { pc_0002_id: 'amount-id', object_type_id: 'pc_0012', api_name: 'amount', record_status: 'active' }
    ] };
    if (sql.includes('from meta.pc_0003') || sql.includes('from crm.pc_0000')
      || sql.includes('from meta.option_list_members')) return { rows: [] };
    if (sql.includes('from auth.automation_runs r')) {
      return { rows: [sql.includes('r.input, r.output') ? { ...summary, input: 'private input', output: 'private output' } : summary] };
    }
    if (sql.includes('from auth.automation_steps where')) {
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

  summary.trigger = 'criteria';
  summary.trigger_detail = { trigger_index: 0, changed: ['amount'] };
  versionRows[0].config.triggers = [{ type: 'criteria', object: 'deals', filter_groups: [
    { filters: [{ property: 'amount', operator: 'has_property' }] }
  ] }];
  const legacyRun = await getRun(reader, summary.id);
  assert.equal(legacyRun.record_id, null);
  assert.deepEqual(legacyRun.steps, [{ ...step, name: 'api', summary: {}, error: 'failed' }]);
  assert.deepEqual((await listRuns(reader, {})).results[0].trigger_detail, {});
  assert.equal((await getRun(admin, summary.id)).record_id, summary.record_id);

  versionRows[0].config.scopes = ['deals:read'];
  assert.equal((await getRun(reader, summary.id)).record_id, summary.record_id);
  summary.object_type_id = 'pc_0010';
  assert.equal((await getRun(reader, summary.id)).record_id, null);
});
