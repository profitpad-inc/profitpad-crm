import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FULL_OBJECT_ACCESS, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { testAutomation } from './routes.js';

test('testing as the automation user checks and enqueues the same saved draft version', async (t) => {
  const editor: Principal = {
    keyId: null, name: 'Editor', scopes: new Set(['read', 'write']), userId: 'editor', actor: 'user:editor',
    permissions: {
      objects: new Map([['pc_0065', FULL_OBJECT_ACCESS]]), propertyAccess: new Map(), ownScope: 'own',
      teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const config = { scopes: ['webhook_source:inbound'] };
  const versionId = '17';
  let latest = versionId;
  let enqueued = 0;
  const stopAtEnqueue = new Error('stop before running the saved draft');
  t.mock.method(pool, 'query', async (sql: string, args?: unknown[]) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{ api_name: 'automations', object_type_id: 'pc_0065', associates_with: [] }] };
    if (/from (meta\.(pc_0002|pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from crm.pc_0065')) return { rows: [{ id: 'example', key: 'example', draft_config: JSON.stringify(config) }] };
    if (sql.includes('from ui.automation_versions') && sql.includes('order by id desc')) {
      assert.deepEqual(args, ['example', 'draft']);
      return { rows: [{ id: latest }] };
    }
    if (sql.includes('from ui.automation_versions')) {
      assert.deepEqual(args, [versionId]);
      latest = '18'; // A newer save becomes visible after the test selects its version.
      return { rows: [{ id: versionId, config }] };
    }
    if (sql.includes('insert into auth.automation_runs')) {
      enqueued++;
      assert.equal(latest, '18');
      assert.deepEqual(args?.slice(0, 5), ['example', versionId, true, true, 'test']);
      throw stopAtEnqueue;
    }
    assert.fail(`Unexpected query: ${sql}`);
  });

  await assert.rejects(testAutomation(editor, 'example', { as: 'automation' }), { status: 403, code: 'forbidden' });
  assert.equal(enqueued, 0);

  latest = versionId;
  editor.permissions!.granted.add('integrations');
  await assert.rejects(testAutomation(editor, 'example', { as: 'automation' }), stopAtEnqueue);
  assert.equal(enqueued, 1);
});
