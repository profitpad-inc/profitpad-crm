import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Permissions, Principal } from '../auth.js';
import { pool } from '../db.js';
import { previewAudience, recentAudience } from './campaigns.js';
import { previewContactData } from './render.js';

const OWN = { read: true, create: true, edit: true, delete: true, readAll: false, editAll: false, deleteAll: false };

test('campaign samples and previews only reach contacts and fields the caller can read', async (t) => {
  const queries: string[] = [];
  const listReads: { sql: string; params: unknown[] }[] = [];
  t.mock.method(pool, 'query', async (sql: string, params: unknown[] = []) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [['pc_0010', 'contacts'], ['pc_0064', 'lists']].map(([object_type_id, api_name]) => (
        { object_type_id, api_name, kind: 'native', record_status: 'active', activity_types: [], associates_with: [] })) };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: ['name', 'email', 'owner'].map((api_name) => (
        { pc_0002_id: `${api_name}-id`, object_type_id: 'pc_0010', api_name, type: api_name === 'owner' ? 'dropdown' : 'text', options: {}, record_status: 'active' })) };
    }
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('from crm.pc_0064')) {
      listReads.push({ sql, params });
      if (params[0] === 'private' && sql.includes('t.created_by = any')) return { rows: [] };
      return { rows: [{ id: params[0], name: 'List', list_object: 'contacts', list_type: 'static', record_status: 'active' }] };
    }
    queries.push(sql);
    if (sql.startsWith('select count(*)')) return { rows: [{ n: 3 }] };
    if (sql.startsWith('select contact_id as id, email')) return { rows: [{ id: 'contact', email: 'reader@example.test' }] };
    return { rows: [] };
  });
  const caller = (over: Partial<Permissions> = {}): Principal => ({
    keyId: null, name: 'rep', userId: '0000000001', actor: 'user:0000000001', scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0010', OWN], ['pc_0064', OWN]]), propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'none', ...over
    }
  });

  await assert.rejects(previewAudience(caller({ objects: new Map([['pc_0064', OWN]]) }), ['list']), { status: 403 });
  await assert.rejects(previewAudience(caller({ objects: new Map([['pc_0010', OWN]]) }), ['list']), { status: 403 });
  await assert.rejects(previewAudience({ ...caller(), scopes: new Set(['write']) }, ['list']), { status: 403 });
  assert.equal(listReads.length, 0);

  await assert.rejects(previewAudience(caller(), ['list', 'private']), { status: 404 });
  assert.deepEqual(listReads.map(({ params }) => params), [['list', ['user:0000000001']], ['private', ['user:0000000001']]]);
  for (const { sql } of listReads) assert.match(sql, /t\.created_by = any \(\$2::text\[\]\)/);
  assert.equal(queries.length, 0);

  const noEmail = caller({ propertyAccess: new Map([['email-id', 'hidden']]) });
  assert.deepEqual(await previewAudience(noEmail, ['list']), { count: 3, sample: [] });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /^select count/);

  assert.deepEqual(await previewAudience(caller(), ['list']), {
    count: 3, sample: [{ id: 'contact', email: 'reader@example.test' }]
  });
  assert.match(queries.find((sql) => sql.startsWith('select contact_id as id, email'))!, /"owner" && \$/);
  await recentAudience(caller(), ['list']);
  assert.match(queries.at(-1)!, /"owner" && \$/);

  await recentAudience(noEmail, ['list']);
  assert.match(queries.at(-1)!, /null as email/);
  await assert.rejects(previewContactData(noEmail, '0000000002'), { status: 404 });
  assert.match(queries.at(-1)!, /"owner" && \$/);
  assert.doesNotMatch(queries.at(-1)!, /"email"/);
  await assert.rejects(previewContactData(caller({ objects: new Map() }), null), { status: 403 });
});
