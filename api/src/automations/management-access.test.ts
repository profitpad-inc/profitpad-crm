import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FULL_OBJECT_ACCESS, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { getRun, listRuns } from './history.js';
import { callFromView, cancelRun, runAutomationNow, testAutomation } from './routes.js';
import { archiveAutomation, getVersion, listAutomationRows, listVersions, publishAutomation, restoreVersion, revertDraft, saveDraft, setAutomationState } from './store.js';

test('automation management applies Own/All to the parent record in the requested mode', async (t) => {
  const editor: Principal = {
    keyId: null, name: 'Editor', scopes: new Set(['read', 'write']), userId: 'editor', actor: 'user:editor',
    permissions: {
      objects: new Map([['pc_0065', { ...FULL_OBJECT_ACCESS, editAll: false, deleteAll: false }]]),
      propertyAccess: new Map(), ownScope: 'team', teamUserIds: ['editor', 'teammate'], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const row = { id: 'outside-id', key: 'outside', draft_source: 'private draft' };
  const team = ['user:editor', 'user:teammate'];
  const missing = { status: 404, code: 'not_found' };
  let cancelAllowed = false;
  let unenrolled = false;
  t.mock.method(pool, 'query', async (sql: string, params: unknown[] = []) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{ api_name: 'automations', object_type_id: 'pc_0065', associates_with: [] }] };
    if (/from (meta\.(pc_0002|pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('update auth.automation_runs')) {
      assert.match(sql, /a\.pc_0065_id = r\.automation_id/);
      assert.match(sql, /r\.status in \('queued', 'waiting'\)/);
      assert.match(sql, /a\.created_by = any \(\$3::text\[\]\)/);
      assert.deepEqual(params, ['42', 'canceled by user:editor', team]);
      return { rows: cancelAllowed ? [{ e: '7' }] : [] };
    }
    if (sql.includes('update auth.automation_enrollments')) {
      assert.deepEqual(params, ['7']);
      unenrolled = true;
      return { rows: [] };
    }
    if (sql.includes('from auth.automation_runs r join crm.pc_0065') || sql.includes('join crm.pc_0065 a on a.pc_0065_id = r.automation_id')) {
      assert.deepEqual(params, sql.includes('where r.id = $1') ? ['42', team] : [team]);
      assert.match(sql, /a\.created_by = any \(\$[12]::text\[\]\)/);
      return { rows: [] };
    }
    if (sql.includes('from crm.pc_0065 a')) {
      if (sql.includes('order by lower(')) {
        assert.deepEqual(params, ['Sales', null, team]);
        assert.match(sql, /a\.created_by = any \(\$3::text\[\]\)/);
        return { rows: [] };
      }
      if (params.length === 2) {
        assert.match(sql, /a\.created_by = any \(\$2::text\[\]\)/);
        assert.deepEqual(params[1], team);
        return { rows: [] };
      }
      return { rows: [row] };
    }
    if (sql.includes('from ui.automation_versions')) {
      assert.deepEqual(params, ['17']);
      return { rows: [{ automation_id: row.id, source: row.draft_source, config: {} }] };
    }
    assert.fail(`Unexpected query: ${sql}`);
  });

  assert.equal((await getVersion(editor, row.key, '17')).source, row.draft_source);
  for (const mutate of [
    () => saveDraft(editor, row.key, { source: 'changed' }),
    () => revertDraft(editor, row.id),
    () => restoreVersion(editor, row.key, '17'),
    () => publishAutomation(editor, row.key),
    () => setAutomationState(editor, row.key, false),
    () => archiveAutomation(editor, row.id),
    () => testAutomation(editor, row.key, {}),
    () => runAutomationNow(editor, row.id, {}),
    () => callFromView(editor, row.key, { draft: true })
  ]) await assert.rejects(mutate, missing);
  await assert.rejects(cancelRun(editor, '42'), { status: 400 });
  assert.equal(unenrolled, false);
  cancelAllowed = true;
  assert.deepEqual(await cancelRun(editor, '42'), { canceled: true });
  assert.equal(unenrolled, true);

  editor.permissions!.objects.get('pc_0065')!.readAll = false;
  assert.deepEqual(await listAutomationRows(editor, { folder: 'Sales' }), []);
  await assert.rejects(listVersions(editor, row.id), missing);
  await assert.rejects(getVersion(editor, row.key, '17'), missing);
  assert.deepEqual((await listRuns(editor, {})).results, []);
  await assert.rejects(getRun(editor, '42'), missing);
});
