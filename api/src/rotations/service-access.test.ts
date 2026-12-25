import assert from 'node:assert/strict';
import { test } from 'node:test';
import type pg from 'pg';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { routeRecord } from '../territories/service.js';
import { assignRecord } from './service.js';

test('ownership services apply record and field access before assignment or routing', async (t) => {
  const user = '0000000001';
  const record = '0000000002';
  const principal: Principal = {
    keyId: 1, name: 'Rep', actor: `user:${user}`, userId: user, scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0010', { read: true, create: false, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false }]]),
      propertyAccess: new Map([['name', 'hidden']]), ownScope: 'own', teamUserIds: [], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'none'
    }
  };

  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) {
      return { rows: [{
        object_type_id: 'pc_0010', api_name: 'contacts', label_singular: 'Contact', kind: 'native',
        record_status: 'active', activity_types: [], associates_with: []
      }] };
    }
    if (sql.includes('from meta.pc_0002')) {
      return { rows: ['owner', 'name', 'postal', 'old_track'].map((api_name) => ({
        pc_0002_id: api_name, object_type_id: 'pc_0010', api_name,
        type: api_name === 'owner' ? 'dropdown' : 'text', record_status: api_name === 'old_track' ? 'archived' : 'active', options: {}
      })) };
    }
    if (/from (meta\.(pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    assert.fail(`Unexpected pool query: ${sql}`);
  });

  let owner = '0000000003';
  let reads = 0;
  let logs = 0;
  const client = {
    async query(sql: string, values: unknown[] = []) {
      if (sql.includes('from auth.owner_rotations')) {
        return { rows: [{ id: 1, mode: 'round_robin', skip_if_owned: true, last_member_id: null }] };
      }
      if (sql.includes('from auth.territory_maps')) {
        return { rows: [{ id: 1, object_type_id: 'pc_0010', key_property: 'postal', track_property: 'old_track', tracks: [], track_rules: [], reroute: 'if_unowned' }] };
      }
      if (/from auth\.(owner_rotation_members|territories|territory_routes|territory_zips)\b/.test(sql)) return { rows: [] };
      if (/from crm\."?pc_0010/.test(sql)) {
        reads++;
        assert.match(sql, /"owner" && \$2::text\[\]/);
        assert.deepEqual(values, [record, [user]]);
        assert.doesNotMatch(sql, /t\."name"/);
        // archived: read as empty, not refused as hidden
        assert.doesNotMatch(sql, /old_track/);
        return { rows: owner === user ? [{ owner: [owner], postal: '12345' }] : [] };
      }
      if (/insert into auth\.(owner_rotation_assignments|territory_assignments)/.test(sql)) {
        logs++;
        assert.equal(values[5], null);
        return { rows: [{ id: logs }] };
      }
      assert.fail(`Unexpected transaction query: ${sql}`);
    }
  } as unknown as pg.PoolClient;
  const assign = (p = principal) => assignRecord(client, p, '1', 'contacts', record, 'api');
  const route = () => routeRecord(client, principal, '1', record, 'mcp');

  await assert.rejects(assign({ ...principal, scopes: new Set(['write']) }), { status: 403 });
  await assert.rejects(assign(), { status: 404 });
  await assert.rejects(route(), { status: 404 });
  assert.equal(logs, 0);

  owner = user;
  principal.permissions!.propertyAccess.set('owner', 'hidden');
  await assert.rejects(assign(), { status: 403 });
  principal.permissions!.propertyAccess.delete('owner');
  principal.permissions!.propertyAccess.set('postal', 'hidden');
  await assert.rejects(route(), { status: 403 });
  assert.equal(reads, 2);
  assert.equal(logs, 0);

  principal.permissions!.propertyAccess.delete('postal');
  const assigned = await assign();
  assert.equal(assigned.status, 'kept_existing');
  assert.equal(assigned.owner, user);
  const routed = await route();
  assert.equal(routed.status, 'kept_existing');
  assert.equal(routed.zip, '12345');
  assert.equal(logs, 2);
});
