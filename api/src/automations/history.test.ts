import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { exportDue, getRun, listRuns } from './history.js';

test('history hides protected fields when a run has no saved version', async (t) => {
  const reader: Principal = {
    keyId: 1, name: 'Read key', scopes: new Set(['read']), userId: null, actor: 'api:test', permissions: null
  };
  const summary = {
    id: '1', version_id: '10', acts_as: 'automation',
    record_id: 'record', records_touched: ['record'], error: 'private run error'
  };
  const step = { seq: 1, summary: 'step summary', error: 'private step error' };
  let versionRows: { config: { scopes: string[] } }[] = [];
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('select config from ui.automation_versions')) return { rows: versionRows };
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o') || sql.includes('from meta.pc_0002')
      || sql.includes('from meta.pc_0003') || sql.includes('from crm.pc_0000')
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
