import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Permissions, Principal } from '../auth.js';
import { pool } from '../db.js';
import { recentAudience, sampleAudience } from './campaigns.js';
import { previewContactData } from './render.js';
import { previewCampaign, sendCampaignTest } from '../routes/email.js';

const OWN = { read: true, create: true, edit: true, delete: true, readAll: false, editAll: false, deleteAll: false };

test('campaign samples and previews only reach contacts and fields the caller can read', async (t) => {
  const queries: string[] = [];
  const campaignId = '0000000003';
  const listQueries: unknown[][] = [];
  const campaignQueries: unknown[][] = [];
  let readableList = true;
  t.mock.method(pool, 'query', async (sql: string, params: unknown[]) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [['pc_0010', 'contacts'], ['pc_0058', 'email_campaigns'], ['pc_0064', 'lists']].map(([object_type_id, api_name]) => (
        { object_type_id, api_name, kind: 'native', record_status: 'active', activity_types: [], associates_with: [] })) };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: ['name', 'email', 'owner'].map((api_name) => (
        { pc_0002_id: `${api_name}-id`, object_type_id: 'pc_0010', api_name, type: api_name === 'owner' ? 'dropdown' : 'text', options: {}, record_status: 'active' })) };
    }
    assert.doesNotMatch(sql, /pc_0000_id = any/);
    if (sql.includes('from crm.pc_0058 k')) {
      assert.match(sql, /k\.created_by = any/);
      campaignQueries.push(params);
      return { rows: [] };
    }
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from crm.pc_0005 a')) {
      assert.match(sql, /t\.created_by = any/);
      listQueries.push(params);
      return { rows: readableList ? [{ id: 'list' }] : [] };
    }
    if (sql.includes('from crm.pc_0064')) {
      return { rows: [{ id: 'list', name: 'List', list_object: 'contacts', list_type: 'static', record_status: 'active' }] };
    }
    assert.match(sql, /from crm\.pc_0010/);
    queries.push(sql);
    return { rows: [] };
  });
  const caller = (over: Partial<Permissions> = {}): Principal => ({
    keyId: null, name: 'rep', userId: '0000000001', actor: 'user:0000000001', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0010', OWN], ['pc_0058', OWN], ['pc_0064', OWN]]), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'none', ...over
    }
  });

  // a role that cannot read contacts, or their email, gets no examples
  assert.deepEqual(await sampleAudience(caller({ objects: new Map() }), ['list']), []);
  const noEmail = caller({ propertyAccess: new Map([['email-id', 'hidden']]) });
  assert.deepEqual(await sampleAudience(noEmail, ['list']), []);
  assert.equal(queries.length, 0);

  // "records they own" is part of the query
  await sampleAudience(caller(), ['list']);
  await recentAudience(caller(), campaignId);
  for (const sql of queries) assert.match(sql, /"owner" && \$/);

  await recentAudience(noEmail, campaignId);
  assert.match(queries.at(-1)!, /null as email/);
  await assert.rejects(previewContactData(noEmail, '0000000002'), { status: 404 });
  assert.match(queries.at(-1)!, /"owner" && \$/);
  assert.doesNotMatch(queries.at(-1)!, /"email"/);
  await assert.rejects(previewContactData(caller({ objects: new Map() }), null), { status: 403 });

  // An unreadable campaign is rejected before reading steps, contacts or test recipients.
  await assert.rejects(previewCampaign(caller({ objects: new Map() }), campaignId, null), { status: 403 });
  assert.equal(campaignQueries.length, 0);
  await assert.rejects(previewCampaign(caller(), campaignId, null), { status: 404 });
  await assert.rejects(sendCampaignTest(caller(), campaignId, null, ['0000000004']), { status: 404 });
  assert.deepEqual(campaignQueries, [
    [campaignId, ['user:0000000001']],
    [campaignId, ['user:0000000001'], ['user:0000000001']]
  ]);

  // No list object access skips list lookup; an out-of-scope list never supplies members.
  const contactReads = queries.length;
  const listReads = listQueries.length;
  assert.deepEqual(await recentAudience(caller({ objects: new Map([['pc_0010', OWN]]) }), campaignId), []);
  assert.equal(listQueries.length, listReads);
  readableList = false;
  assert.deepEqual(await recentAudience(caller(), campaignId), []);
  assert.deepEqual(listQueries.at(-1), [campaignId, ['user:0000000001']]);
  assert.equal(queries.length, contactReads);
});
