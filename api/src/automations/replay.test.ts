import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL_OBJECT_ACCESS, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { getRun } from './history.js';
import { replayRun } from './routes.js';

test('replay requires access to details of the original run', async (t) => {
  const editor: Principal = {
    keyId: null, name: 'Editor', scopes: new Set(['read', 'write']), userId: 'editor', actor: 'user:editor',
    permissions: {
      objects: new Map([['pc_0065', FULL_OBJECT_ACCESS]]), propertyAccess: new Map(), ownScope: 'own',
      teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const source = { automation_id: 'source', version_id: '17', acts_as: 'automation', input: { value: 'retained' }, record_id: 'record', child_history_scopes: null as string[] | null };
  let versionExists = true;
  let scopes = ['webhook_source:inbound'];
  let targetLookups = 0;
  t.mock.method(pool, 'query', async (sql: string, args?: unknown[]) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{ api_name: 'automations', object_type_id: 'pc_0065', associates_with: [] }] };
    if (/from (meta\.(pc_0002|pc_0003|option_list_members)|crm\.pc_0000|auth\.automation_steps)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from auth.automation_runs')) return { rows: [source] };
    if (sql.includes('from ui.automation_versions')) {
      assert.deepEqual(args, [source.version_id]);
      return { rows: versionExists ? [{ config: { scopes } }] : [] };
    }
    if (sql.includes('from crm.pc_0065')) {
      targetLookups++;
      return { rows: [] }; // Stop after authorization, before execution.
    }
    assert.fail(`Unexpected query: ${sql}`);
  });

  for (const exists of [true, false]) {
    versionExists = exists;
    const history = await getRun(editor, '42');
    assert.ok(history.details_hidden);
    assert.equal(history.input, null);
    assert.equal(history.record_id, null);
    for (const draft of [true, false]) {
      await assert.rejects(replayRun(editor, '42', { draft }), { status: 403, code: 'forbidden' });
    }
  }
  assert.equal(targetLookups, 0);

  const missingTarget = { status: 404, message: 'no automation "source"' };
  await assert.rejects(replayRun({ ...editor, permissions: null }, '42', {}), missingTarget);
  source.acts_as = 'editor';
  await assert.rejects(replayRun(editor, '42', {}), missingTarget);
  source.acts_as = 'automation';
  versionExists = true;
  editor.permissions!.granted.add('integrations');
  await assert.rejects(replayRun(editor, '42', {}), missingTarget);
  assert.equal(targetLookups, 3);
  source.acts_as = 'another-user';
  await assert.rejects(replayRun(editor, '42', {}), { status: 403, code: 'forbidden' });
  assert.equal(targetLookups, 3);
  source.acts_as = 'automation';

  scopes = ['automation:child'];
  // The saved child's requirement still applies to replay, even when the
  // editor covers the parent and has Integrations.
  source.child_history_scopes = ['mailbox:send:any_user'];
  await assert.rejects(replayRun(editor, '42', {}), { status: 403 });
  source.child_history_scopes = null;
  await assert.rejects(replayRun(editor, '42', {}), { status: 403 });
  assert.equal(targetLookups, 3);
  source.child_history_scopes = ['webhook_source:inbound'];
  await assert.rejects(replayRun(editor, '42', {}), missingTarget);
});
