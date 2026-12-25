import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Principal } from '../auth.js';
import { pool } from '../db.js';
import { sendStatus } from './send.js';
import { fetchLoggedAttachments, loggedSource } from './sync.js';

test('mailbox helpers deny email metadata and attachment retrieval without Emails read access', async (t) => {
  const actor = 'user:0000000001';
  const principal: Principal = {
    keyId: null, name: 'session', scopes: new Set(['read', 'write']), userId: '0000000001', actor,
    permissions: {
      objects: new Map([['pc_0050', {
        read: false, create: true, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false
      }]]),
      propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'read'
    }
  };

  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [{ object_type_id: 'pc_0031', api_name: 'emails', kind: 'activity', associates_with: [], activity_types: [] }] };
    }
    if (/from (meta\.(pc_000[23]|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    assert.fail('A denied caller must not reach email or mailbox data queries');
  });

  for (const operation of [loggedSource, fetchLoggedAttachments, sendStatus]) {
    await assert.rejects(operation(principal, '0000000002'), {
      status: 403, code: 'forbidden', message: 'your role cannot read emails'
    });
  }
});
