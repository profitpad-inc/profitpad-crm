import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { campaignActivity, recipientTimeline } from './activity.js';

test('campaign activity and timelines require campaign access as well as contact access', async (t) => {
  const campaignId = '0000000001';
  const contactId = '0000000002';
  const userId = '0000000003';
  const own = { read: true, create: false, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false };
  const principal: Principal = {
    keyId: null, name: 'rep', userId, actor: `user:${userId}`, scopes: new Set(['read']),
    permissions: {
      objects: new Map([['pc_0058', own], ['pc_0010', own]]),
      propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'none'
    }
  };
  let campaignVisible = false;
  let activityReads = 0;
  const contact = { contact_id: contactId, email: 'recipient@example.test' };
  t.mock.method(pool, 'query', async (sql: string, params?: unknown[]) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [['pc_0058', 'email_campaigns'], ['pc_0010', 'contacts']].map(([object_type_id, api_name]) =>
        ({ object_type_id, api_name, kind: 'native', record_status: 'active', activity_types: [], associates_with: [] })) };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: [{ pc_0002_id: 'owner-id', object_type_id: 'pc_0010', api_name: 'owner', type: 'dropdown', record_status: 'active' }] };
    }
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from crm.pc_0058')) {
      assert.match(sql, /t\.created_by = any \(\$2::text\[\]\)/);
      assert.deepEqual(params, [campaignId, [`user:${userId}`]]);
      return { rows: campaignVisible ? [{}] : [] };
    }
    assert.match(sql, /from auth\.email_outbox/);
    assert.match(sql, /c\."owner" && \$2::text\[\]/);
    assert.deepEqual(params?.slice(0, 2), [campaignId, [userId]]);
    activityReads++;
    return { rows: sql.startsWith('select count(*)') ? [{ n: 1 }] : [contact] };
  });

  await assert.rejects(campaignActivity(principal, campaignId, {}), { status: 404 });
  await assert.rejects(recipientTimeline(principal, campaignId, contactId), { status: 404 });
  assert.equal(activityReads, 0);

  campaignVisible = true;
  const page = await campaignActivity(principal, campaignId, {});
  assert.deepEqual(page.results, [contact]);
  assert.equal(page.total, 1);
  assert.equal((await recipientTimeline(principal, campaignId, contactId)).contact_id, contactId);
  assert.equal(activityReads, 3);
});
