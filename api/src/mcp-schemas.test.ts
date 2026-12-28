import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import * as z from 'zod/v4';
import type { Principal } from './auth.js';

const { pool } = await import('./db.js');
const { buildServer, calledTool } = await import('./mcp.js');
const { forgetToolInputs, shortSchema, toolInput } = await import('./mcp-schemas.js');
after(() => pool.end());
beforeEach(() => forgetToolInputs());

const access = (read: boolean, edit = false) => ({ read, create: edit, edit, delete: false, readAll: read, editAll: edit, deleteAll: false });
function caller(scopes: string[], perms: { read: string[] | 'all'; edit?: boolean; granted?: string[]; knowledge?: string } | null, userId = '0000000009'): Principal {
  return {
    keyId: null, name: 'oauth:Test', scopes: new Set(scopes), userId, actor: `user:${userId}`, channel: 'mcp',
    oauth: { clientId: 'test-client', clientName: 'Test', grantId: 1, expiresAt: new Date(Date.now() + 60_000) },
    permissions: perms && {
      objects: { get: (code: string) => access(perms.read === 'all' || perms.read.includes(code), perms.edit) },
      propertyAccess: new Map(), ownScope: 'own', teamUserIds: [userId], granted: new Set(perms.granted ?? []), sharingRules: [], knowledgeAccess: perms.knowledge ?? 'none'
    }
  } as unknown as Principal;
}
const CALLERS: Record<string, Principal> = {
  admin: caller(['read', 'write', 'schema'], null),
  'admin without schema': caller(['read', 'write'], null),
  'reads contacts': caller(['read'], { read: ['pc_0010'] }),
  'builds views, edits knowledge': caller(['read', 'write'], { read: 'all', edit: true, granted: ['views'], knowledge: 'edit' }),
  'reads all': caller(['read'], { read: 'all', knowledge: 'read' }),
  nothing: caller(['read'], { read: [] })
};

type Tool = { title: string; description: string; inputSchema?: z.ZodType; annotations: unknown; _meta: unknown; scopeChallenge?: unknown };
const toolsOf = (server: unknown) => (server as { _registeredTools: Record<string, Tool> })._registeredTools;
const json = (schema: z.ZodType | undefined) => schema && (schema as unknown as { '~standard': { jsonSchema: { input: (o: unknown) => unknown } } })['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
const offered = (p: Principal) => JSON.stringify(Object.entries(toolsOf(buildServer(p, []))).map(([name, t]) => [name, t.title, t.description, t.annotations, t._meta, json(t.inputSchema)]));

test('each kind of caller is offered the same tools and texts whoever came before', () => {
  const alone = new Map(Object.entries(CALLERS).map(([name, p]) => {
    forgetToolInputs();
    return [name, offered(p)];
  }));
  // which objects a role reads changes answers, not tools: two of the six are alike
  assert.equal(new Set(alone.values()).size, 5, 'the callers differ, or this proves nothing');
  const names = Object.keys(CALLERS);
  for (const first of names) {
    forgetToolInputs();
    offered(CALLERS[first]!);
    for (const next of names) assert.equal(offered(CALLERS[next]!), alone.get(next), `${next} after ${first}`);
  }
});

test('a call registers only its tool, the same one, and none the caller is not offered', () => {
  for (const [name, p] of Object.entries(CALLERS)) {
    const all = toolsOf(buildServer(p, []));
    const others = Object.keys(toolsOf(buildServer(CALLERS.admin!, []))).filter((t) => !all[t]);
    // a few of those not offered: each builds the full server
    for (const tool of [...Object.keys(all), ...others.filter((_, i) => i % 15 === 0), 'no_such_tool']) {
      const only = toolsOf(buildServer(p, [], undefined, null, tool));
      if (all[tool]) {
        assert.deepEqual(Object.keys(only), [tool], `${name}: ${tool}`);
        assert.equal(only[tool]!.description, all[tool]!.description);
        assert.equal(only[tool]!.inputSchema, all[tool]!.inputSchema);
      } else {
        // the full server, which says there is no such tool
        assert.equal(only[tool], undefined, `${name}: ${tool}`);
        assert.equal(Object.keys(only).length, Object.keys(all).length);
      }
    }
  }
});

test('which tool a request calls', () => {
  assert.equal(calledTool({ method: 'tools/call', params: { name: 'get_record' } }), 'get_record');
  for (const body of [undefined, null, 'x', [{ method: 'tools/call', params: { name: 'a' } }], { method: 'tools/list' }, { method: 'tools/call' }, { method: 'tools/call', params: { name: 1 } }]) assert.equal(calledTool(body), null);
});

test('a schema is made once, still checks what is sent, and is listed without padding', () => {
  let made = 0;
  const make = () => toolInput('t', () => { made++; return z.object({ $schema: z.string(), n: z.number().int(), few: z.number().int().max(5), map: z.record(z.string(), z.unknown()) }); });
  const s = make();
  assert.equal(make(), s);
  assert.equal(made, 1);
  assert.notEqual(toolInput('t', () => z.object({}), 'admin'), s);
  assert.equal(s.safeParse({ $schema: 'x', n: 1.5, few: 1, map: {} }).success, false);
  const listed = json(s) as { properties: Record<string, unknown>; $schema?: string };
  assert.equal(listed.$schema, undefined);
  assert.deepEqual(listed.properties, { $schema: { type: 'string' }, n: { type: 'integer' }, few: { type: 'integer', maximum: 5 }, map: { type: 'object', additionalProperties: {} } });
  assert.deepEqual(shortSchema({ default: { $schema: 'kept' } }), { default: { $schema: 'kept' } });
});
