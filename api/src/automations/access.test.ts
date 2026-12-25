import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FULL_OBJECT_ACCESS, type Permissions, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { missingCoverage, requireCoverage } from './access.js';
import { parseScope } from './model.js';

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

  unrestricted.permissions!.objects.clear();
  await assert.rejects(requireCoverage(unrestricted, [parseScope('deals:read')], 'approve this automation'), { status: 403 });
});
