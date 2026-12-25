import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Permissions, Principal } from '../auth.js';
import { pool } from '../db.js';
import { recentAudience, sampleAudience } from './campaigns.js';
import { previewContactData } from './render.js';

const OWN = { read: true, create: true, edit: true, delete: true, readAll: false, editAll: false, deleteAll: false };

test('campaign samples and previews only reach contacts and fields the caller can read', async (t) => {
  const queries: string[] = [];
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [{ object_type_id: 'pc_0010', api_name: 'contacts', kind: 'native', record_status: 'active', activity_types: [], associates_with: [] }] };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: ['name', 'email', 'owner'].map((api_name) => (
        { pc_0002_id: `${api_name}-id`, object_type_id: 'pc_0010', api_name, type: api_name === 'owner' ? 'dropdown' : 'text', options: {}, record_status: 'active' })) };
    }
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from crm.pc_0064')) {
      return { rows: [{ id: 'list', name: 'List', list_object: 'contacts', list_type: 'static', record_status: 'active' }] };
    }
    queries.push(sql);
    return { rows: [] };
  });
  const caller = (over: Partial<Permissions> = {}): Principal => ({
    keyId: null, name: 'rep', userId: '0000000001', actor: 'user:0000000001', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0010', OWN]]), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(),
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
  await recentAudience(caller(), ['list']);
  for (const sql of queries) assert.match(sql, /"owner" && \$/);

  await recentAudience(noEmail, ['list']);
  assert.match(queries.at(-1)!, /null as email/);
  await assert.rejects(previewContactData(noEmail, '0000000002'), { status: 404 });
  assert.match(queries.at(-1)!, /"owner" && \$/);
  assert.doesNotMatch(queries.at(-1)!, /"email"/);
  await assert.rejects(previewContactData(caller({ objects: new Map() }), null), { status: 403 });
});
