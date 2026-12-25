import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { McpServer } from '@modelcontextprotocol/server';
import Fastify from 'fastify';
import type pg from 'pg';
import type { Principal } from '../auth.js';
import { pool } from '../db.js';
import { ApiError } from '../errors.js';
import { emailRoutes } from '../routes/email.js';
import { registerEmailTools } from './mcp-tools.js';

test('campaign details and sequence changes check the selected campaign before touching its emails', async (t) => {
  const userId = '0000000001';
  const campaign = '0000000002';
  const p: Principal = {
    keyId: null, name: 'rep', userId, actor: `user:${userId}`, scopes: new Set(['read', 'write']),
    permissions: {
      objects: new Map([['pc_0058', {
        read: true, create: true, edit: true, delete: false, readAll: true, editAll: false, deleteAll: false
      }]]),
      propertyAccess: new Map(), ownScope: 'own', teamUserIds: [], granted: new Set(),
      sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const permission = p.permissions!.objects.get('pc_0058')!;
  let stepReads = 0;
  t.mock.method(pool, 'query', async (sql: string, params: unknown[]) => {
    if (sql.includes('from meta.schema_changes')) return { rows: [{ v: '1' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{
      object_type_id: 'pc_0058', api_name: 'email_campaigns', kind: 'native', label_plural: 'Email campaigns',
      record_status: 'active', activity_types: [], associates_with: []
    }] };
    if (/from (meta\.(pc_0002|pc_0003|option_list_members)|crm\.pc_0000)\b/.test(sql)) return { rows: [] };
    if (sql.includes('count(*)::int as n from crm."pc_0058"')) {
      if (sql.includes('t.created_by = any ($2::text[])')) {
        assert.deepEqual(params, [[campaign], [p.actor]]);
        return { rows: [{ n: 0 }] };
      }
      assert.deepEqual(params, [[campaign]]);
      return { rows: [{ n: 1 }] };
    }
    if (sql.includes('from auth.email_campaign_steps')) stepReads++;
    if (/from (auth\.email_campaign_steps|auth\.email_outbox|crm\.associations_both)\b/.test(sql)) return { rows: [] };
    assert.fail(`Unexpected pool query: ${sql}`);
  });
  let locks = 0;
  let rollbacks = 0;
  const client = {
    release() {},
    async query(sql: string, params: unknown[]) {
      if (sql === 'begin' || sql.includes("set_config('crm.actor'")) return { rows: [] };
      if (sql === 'rollback') { rollbacks++; return { rows: [] }; }
      assert.match(sql, /k\.record_status = 'active' and k\.created_by = any \(\$2::text\[\]\) for update/);
      assert.deepEqual(params, [campaign, [p.actor]]);
      locks++;
      return { rows: [] };
    }
  } as unknown as pg.PoolClient;
  t.mock.method(pool, 'connect', async () => client);

  const app = Fastify();
  t.after(() => app.close());
  app.addHook('preHandler', async (req) => { req.principal = p; });
  app.setErrorHandler((err, _req, reply) => {
    if (!(err instanceof ApiError)) throw err;
    return reply.code(err.status).send({ error: err.code });
  });
  await emailRoutes(app);

  const handlers = new Map<string, (args: Record<string, string>) => Promise<{ isError?: boolean }>>();
  registerEmailTools({ registerTool: (name: string, _config: unknown, handler: never) => handlers.set(name, handler) } as unknown as McpServer, p);
  const url = `/v1/email/campaigns/${campaign}/steps`;

  // Read All permits the step list but does not grant editing another campaign.
  const allowed = await app.inject({ method: 'GET', url });
  assert.equal(allowed.statusCode, 200, allowed.body);
  assert.deepEqual(allowed.json(), { steps: [] });
  assert.equal(stepReads, 1);
  for (const [method, path] of [['POST', url], ['PATCH', `${url}/2`], ['DELETE', `${url}/2`]] as const) {
    const response = await app.inject({ method, url: path });
    assert.equal(response.statusCode, 404, response.body);
  }
  for (const name of ['save_email_campaign_step', 'remove_email_campaign_step']) {
    assert.equal((await handlers.get(name)!({ campaign, step_id: '2' })).isError, true);
  }
  assert.equal(locks, 5);
  assert.equal(rollbacks, 5);

  permission.readAll = false;
  const denied = await app.inject({ method: 'GET', url });
  assert.equal(denied.statusCode, 404, denied.body);
  assert.equal((await handlers.get('email_campaign_status')!({ campaign })).isError, true);
  assert.equal(stepReads, 1);
});
