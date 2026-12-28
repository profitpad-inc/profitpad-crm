import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FULL_OBJECT_ACCESS, type Permissions, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { missingCoverage, personIdentity, recordTriggerIssue, requireCoverage, requireRecordTriggers } from './access.js';
import { runAsPerson } from './engine.js';
import { getRegistry } from '../registry.js';
import { parseConfig, parseScope } from './model.js';
import { executeRun, type RunRow } from './runtime.js';
import { loadAutomation } from './store.js';

test('automation scope approval covers the effective field access on the scoped object', async (t) => {
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [{ object_type_id: 'pc_0012', api_name: 'deals', activity_types: [], associates_with: [] }] };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: [
        { pc_0002_id: 'amount-id', object_type_id: 'pc_0012', api_name: 'amount', record_status: 'active' },
        { pc_0002_id: 'archived-id', object_type_id: 'pc_0012', api_name: 'old_amount', record_status: 'archived' }
      ] };
    }
    if (/from (meta\.pc_0003|crm\.pc_0000|meta\.option_list_members)/.test(sql)) return { rows: [] };
    assert.fail(`unexpected query: ${sql}`);
  });

  const p = (propertyAccess: Permissions['propertyAccess']): Principal => ({
    keyId: null, name: 'Automation editor', userId: 'editor', actor: 'user:editor', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0012', FULL_OBJECT_ACCESS]]), propertyAccess, ownScope: 'own',
      teamUserIds: ['editor'], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  });
  const hidden = p(new Map([['amount-id', 'hidden']]));
  const readOnly = p(new Map([['amount-id', 'read_only']]));
  const unrestricted = p(new Map([['different-object-field', 'hidden'], ['archived-id', 'hidden']]));
  const admin: Principal = { ...hidden, permissions: null };

  for (const action of ['read', 'create', 'update', 'delete']) {
    const text = `deals:${action}`;
    const scopes = [parseScope(text)];
    assert.ok((await missingCoverage(hidden, scopes)).some((reason) => reason.startsWith(text)), text);
    assert.deepEqual(await missingCoverage(unrestricted, scopes), [], text);
    assert.deepEqual(await missingCoverage(admin, scopes), [], text);

    if (action === 'create' || action === 'update') {
      await assert.rejects(requireCoverage(readOnly, scopes, 'approve this automation'), { status: 403 });
    } else {
      assert.deepEqual(await missingCoverage(readOnly, scopes), [], text);
    }
  }

  const reg = await getRegistry();
  const amount = [{ filters: [{ property: 'amount', operator: 'has_property' }] }];
  for (const trigger of [{ type: 'record', events: ['updated'], filter_groups: amount }, { type: 'criteria', filter_groups: amount }]) {
    const triggers = [{ ...trigger, object: 'deals' }];
    for (const scopes of [[], ['deals:update']]) {
      await assert.rejects(requireRecordTriggers(readOnly, parseConfig(reg, { triggers, scopes })), /needs the scope "deals:read"/);
    }
    const config = parseConfig(reg, { triggers, scopes: ['pc_0012:read'] });
    await requireRecordTriggers(readOnly, config);
    await assert.rejects(requireCoverage(hidden, config.scopes.map(parseScope), 'publish this automation'), { status: 403 });
    await requireCoverage(readOnly, config.scopes.map(parseScope), 'publish this automation');
  }
  const issue = (filter: object, more: object = {}) => {
    const config = parseConfig(reg, { triggers: [{ type: 'criteria', object: 'deals', filter_groups: [{ filters: [filter] }] }], scopes: ['deals:read'], ...more });
    return recordTriggerIssue(reg, config, config.triggers[0] as never);
  };
  // lists, automations and campaign activity work in triggers; filters on
  // associated records and unknown properties never did
  for (const property of ['__list', '__automation', '__campaign_opened']) assert.equal(issue({ property, operator: 'in', values: ['0000000001'] }), null);
  assert.match(issue({ property: 'amount', operator: 'eq', value: 1, association: { object: 'contacts' } })!, /associated records/);
  assert.match(issue({ property: 'gone', operator: 'eq', value: 1 })!, /not a property/);
  // a re-enrollment property that is archived or on another object does nothing
  assert.equal(issue({ property: 'amount', operator: 'has_property' }, { enrollment: { reenroll: 'changed', reenroll_properties: ['amount', 'gone'] } }), null);

  unrestricted.permissions!.objects.clear();
  await assert.rejects(requireCoverage(unrestricted, [parseScope('deals:read')], 'approve this automation'), { status: 403 });
});

test('personal draft runs check stored connection access at submission and on resume', async (t) => {
  const scopes = ['connection:service'];
  const editor: Principal = {
    keyId: null, name: 'Editor', scopes: new Set(['read', 'write']), userId: 'editor', actor: 'user:editor',
    permissions: {
      objects: new Map(), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [],
      granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const error = 'running a draft with stored connections needs the Integrations permission';
  t.mock.method(pool, 'query', async (sql: string, args?: unknown[]) => {
    if (sql.includes('from crm.pc_0065')) {
      // The row was read before the selected version added a connection.
      return { rows: [{ id: 'example', key: 'example', draft_config: JSON.stringify({ scopes: [] }) }] };
    }
    if (sql.includes('from ui.automation_versions')) {
      if (sql.includes('kind = $2')) {
        assert.deepEqual(args, ['example', 'draft']);
        return { rows: [{ id: '17' }] };
      }
      assert.deepEqual(args, ['17']);
      return { rows: [{ config: { scopes }, source: 'export default () => null;' }] };
    }
    if (sql.includes('select 1 from crm.pc_0000 u')) return { rows: [{}] }; // can still sign in
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from auth.roles')) return { rows: [{ roles: [{ id: '1', permissions: [] }], rest: { objects: [], defaults: [], properties: [], team_users: null, rules: [] } }] };
    if (/from (meta\.(pc_000[123]|option_list_members)|crm\.pc_0000)/.test(sql)) return { rows: [] };
    assert.fail(`Unexpected query: ${sql}`);
  });

  const draft = await loadAutomation('example');
  await assert.rejects(runAsPerson(editor, draft, { trigger: 'test', draft: true, dryRun: true }), { status: 403, message: error });
  assert.deepEqual((await personIdentity(editor, scopes, false)).scopes, scopes.map(parseScope));
  assert.deepEqual((await personIdentity(editor, [], true)).scopes, []);

  editor.permissions!.granted.add('integrations');
  const allowed = await personIdentity(editor, scopes, true);
  assert.deepEqual(allowed.scopes, scopes.map(parseScope));
  assert.equal(allowed.principal.permissions?.granted.has('integrations'), false);
  const appEditor = { ...editor, oauth: { clientId: 'app', clientName: 'App', grantId: 1, expiresAt: new Date() } };
  await assert.rejects(runAsPerson(appEditor, draft, { trigger: 'test', draft: true }), { status: 403, message: /connected app/ });

  // The role loaded for the persisted run no longer grants Integrations.
  const resumed = { id: '42', automation_id: 'example', acts_as: 'editor', version_id: '17', draft: true, attempt: 2, person_scopes: ['read', 'write'] } as RunRow;
  assert.deepEqual(await executeRun(resumed), { outcome: { status: 'failed', error, retryable: false }, exec: null });
});
