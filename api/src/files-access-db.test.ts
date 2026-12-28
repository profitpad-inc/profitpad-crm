import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import fastify from 'fastify';
import type { Principal } from './auth.js';

// Who may open which files, against a real database: the answer for many
// files at once must be what asking file by file gave. Needs PCRM_TEST_DB=1
// and a throwaway migrated database (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';

const dir = await mkdtemp(path.join(tmpdir(), 'pcrm-files-'));
process.env.FILES_DIR = dir;

const { pool, quoteIdent, withTx } = await import('./db.js');
const { loadPermissions, phiFilesFilter, propertyAccess, recordFilter } = await import('./auth.js');
const { getObject, getRegistry } = await import('./registry.js');
const { accessibleFiles, fileRoutes, fileSummaries, openFiles, saveFileBytes, sameEtag } = await import('./files.js');
after(async () => {
  await pool.end();
  await rm(dir, { recursive: true, force: true });
});

const run = `z${process.pid}${Date.now().toString(36)}`;
const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];
const as = <T>(actor: string, sql: string, params: unknown[] = []) => withTx({ actor }, async (c) => (await c.query(sql, params)).rows[0] as T);

// One file, one question at a time, as it was written before accessibleFiles.
async function plain(p: Principal, fileId: string, mode: 'read' | 'edit'): Promise<boolean> {
  const files = await getObject('files');
  const phiParams: unknown[] = [fileId];
  const phiRule = phiFilesFilter(p, phiParams, 't');
  const { rows: phi } = await pool.query(`select coalesce(t.contains_phi, '{}') @> '{true}' as flagged, ${phiRule} as ok from crm.pc_0050 t where t.pc_0050_id = $1`, phiParams);
  if (phi[0]?.flagged) return phi[0].ok === true;
  if (!p.permissions) return true;
  if (p.permissions.objects.get(files.object_type_id)?.[mode]) {
    const params: unknown[] = [fileId];
    const { rows } = await pool.query(`select 1 from crm.pc_0050 t where t.pc_0050_id = $1 and ${recordFilter(p, files, params, 't', mode)}`, params);
    if (rows.length > 0) return true;
  }
  for (const obj of (await getRegistry()).objects) {
    if (obj.record_status !== 'active' || !p.permissions.objects.get(obj.object_type_id)?.[mode]) continue;
    for (const prop of obj.properties) {
      if (prop.type !== 'file' || prop.record_status !== 'active') continue;
      const access = propertyAccess(p, prop);
      if (access === 'hidden' || (mode === 'edit' && access === 'read_only')) continue;
      const params: unknown[] = [[fileId]];
      const { rows } = await pool.query(
        `select 1 from crm.${quoteIdent(obj.object_type_id)} t
         where t.${quoteIdent(prop.api_name)} @> $1::text[] and t.record_status in ('active', 'archived') and ${recordFilter(p, obj, params, 't', mode)} limit 1`, params);
      if (rows.length > 0) return true;
    }
  }
  return false;
}

test('many files at once give what one at a time gave, for every kind of user', { skip }, async () => {
  const id = async (sql: string, params: unknown[] = [], actor = 'system:test') => (await as<{ id: string }>(actor, sql, params)).id;
  const user = (name: string) => id('insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id', [`${name} ${run}`]);
  const owner = await user('Owner');
  const mate = await user('Mate');
  const stranger = await user('Stranger');
  const boss = await user('Boss');
  const viewer = await user('Viewer');
  const hidden = await user('Hidden');
  const team = await id('insert into crm.pc_0006 (name) values ($1) returning pc_0006_id as id', [`Team ${run}`]);
  const admin = { keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: null, actor: 'system:test', permissions: null } as Principal;
  for (const u of [owner, mate]) await withTx({ principal: admin }, (c) => c.query("select meta.associate('users', $1, 'teams', $2)", [u, team]));

  // a role of their own instead of the default one new users get
  const role = async (userId: string, cols: Record<string, unknown>, objects: Record<string, string[]>) => {
    const all: Record<string, unknown> = { name: `${userId} ${run}`, ...cols };
    const names = Object.keys(all);
    const r = (await one(`insert into auth.roles (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(all))).id as string;
    for (const [code, can] of Object.entries(objects)) {
      await pool.query(`insert into auth.role_object_permissions (role_id, object_type_id, ${can.join(', ')}) values ($1, $2, ${can.map(() => 'true').join(', ')})`, [r, code]);
    }
    const { rowCount } = await pool.query('update auth.role_assignments set role_id = $1 where user_id = $2', [r, userId]);
    if (!rowCount) await pool.query('insert into auth.role_assignments (role_id, user_id) values ($1, $2)', [r, userId]);
    return r;
  };
  await role(owner, { record_access: 'own', phi_files: 'contacts' }, { pc_0050: ['can_read'], pc_0010: ['can_read', 'can_create', 'can_edit'] });
  await role(mate, { record_access: 'team' }, { pc_0050: ['can_read', 'can_create', 'can_edit'], pc_0010: ['can_read'] });
  const shares = await role(stranger, { record_access: 'own', phi_files: 'contacts' }, { pc_0010: ['can_read', 'can_create', 'can_edit'] });
  await role(boss, { is_admin: true, phi_files: 'any' }, {});
  await role(viewer, { record_access: 'own' }, { pc_0050: ['can_read', 'can_read_all'], pc_0010: ['can_read', 'can_read_all'] });
  const hides = await role(hidden, { record_access: 'own' }, { pc_0010: ['can_read', 'can_read_all', 'can_create', 'can_edit', 'can_edit_all'] });
  const card = (await getObject('contacts')).byName.get('business_card')!;
  await pool.query("insert into auth.role_property_permissions (role_id, property_id, access) values ($1, $2, 'read_only')", [hides, card.pc_0002_id]);
  await pool.query("insert into auth.role_sharing_rules (role_id, name, object_type_id, filter_groups, access) values ($1, 'Shared', 'pc_0010', $2, 'read')",
    [shares, JSON.stringify([{ filters: [{ property: 'last_name', operator: 'eq', value: `Shared ${run}` }] }])]);

  const files: string[] = [];
  const contacts: string[] = [];
  for (const [i, by] of [owner, mate, stranger, null].entries()) {
    const actor = by ? `user:${by}` : 'system:test';
    for (const phi of [false, true]) {
      for (const kind of ['loose', 'card', 'shared', 'associated', 'archived']) {
        const f = await id(
          "insert into crm.pc_0050 (name, mime_type, size_bytes, status, contains_phi) values ($1, 'text/plain', 1, '{ready}', $2) returning pc_0050_id as id",
          [`${kind} ${i} ${run}`, [String(phi)]], actor);
        files.push(f);
        if (kind === 'loose') continue;
        const c = await id('insert into crm.pc_0010 (first_name, last_name, owner, business_card) values ($1, $2, $3, $4) returning pc_0010_id as id',
          [kind, kind === 'shared' ? `Shared ${run}` : run, by ? [by] : null, kind === 'associated' ? null : [f]], actor);
        contacts.push(c);
        if (kind === 'associated' || phi) await as('system:test', "select meta.associate('files', $1, 'contacts', $2)", [f, c]);
        if (kind === 'archived') await as('system:test', "select meta.set_record_status('pc_0010', $1, 'archived')", [[c]]);
      }
    }
  }
  // a file on a second record, an archived file, and one that never was
  await as('system:test', 'update crm.pc_0010 set business_card = $2 where pc_0010_id = $1', [contacts[0], [files[0]]]);
  await as('system:test', "select meta.set_record_status('pc_0050', $1, 'archived')", [[files[3]]]);
  const asked = [...files, 'ffffffffff'];

  const person = async (userId: string): Promise<Principal> => ({
    keyId: null, name: 'Someone', scopes: new Set(['read', 'write']), userId, actor: `user:${userId}`, permissions: await loadPermissions(pool, userId)
  } as Principal);
  const who: [string, Principal][] = [
    ['owner', await person(owner)], ['mate', await person(mate)], ['stranger', await person(stranger)], ['boss', await person(boss)],
    ['viewer', await person(viewer)], ['hidden', await person(hidden)],
    ['key without a user', { keyId: null, name: 'Key', scopes: new Set(['admin']), userId: null, actor: 'api_key:1', permissions: null } as Principal]
  ];
  const seen: Record<string, number> = {};
  for (const [name, p] of who) {
    for (const mode of ['read', 'edit'] as const) {
      const expected: string[] = [];
      for (const f of asked) if (await plain(p, f, mode)) expected.push(f);
      assert.deepEqual([...(await accessibleFiles(pool, p, asked, mode))].sort(), [...expected].sort(), `${name}, ${mode}, all together`);
      for (const f of asked) assert.equal((await accessibleFiles(pool, p, [f], mode)).has(f), expected.includes(f), `${name}, ${mode}, ${f} alone`);
      seen[`${name} ${mode}`] = expected.length;
    }
    // with the caller's own uploads, in the order asked
    const allowed: string[] = [];
    for (const f of files) {
      const row = await one("select created_by, contains_phi @> '{true}' as phi from crm.pc_0050 where pc_0050_id = $1", [f]);
      if ((row.created_by === p.actor && !row.phi) || (await plain(p, f, 'read'))) allowed.push(f);
    }
    assert.deepEqual((await fileSummaries(pool, p, asked)).map((f) => f.id), allowed, `${name}, listed`);
  }
  // the kinds of users really differ, and only the boss sees everything
  assert.equal(seen['boss read'], asked.length);
  assert.ok(new Set(Object.values(seen)).size >= 5, JSON.stringify(seen));
  for (const n of ['owner', 'mate', 'stranger', 'viewer', 'hidden']) {
    assert.ok(seen[`${n} read`]! > 0 && seen[`${n} read`]! < asked.length, `${n} ${seen[`${n} read`]}`);
  }
  assert.equal((await openFiles(pool, who[3]![1], ['ffffffffff'])).size, 0);

  // the number of questions does not grow with the number of files
  const count = async (ids: string[]) => {
    let n = 0;
    const db = { query: (...a: unknown[]) => { n++; return (pool.query as (...x: unknown[]) => unknown)(...a); } } as unknown as typeof pool;
    await openFiles(db, who[2]![1], ids);
    return n;
  };
  assert.ok((await count(asked)) <= (await count(asked.slice(0, 2))) + 1);
});

test('a picture the browser has is not sent again, but only to someone who may still open it', { skip }, async () => {
  const nobody = await withTx({ actor: 'system:test' }, async (c) => (await c.query('insert into crm.pc_0000 (name) values ($1) returning pc_0000_id as id', [`Nobody ${run}`])).rows[0].id as string);
  const boss: Principal = { keyId: null, name: 'Key', scopes: new Set(['read', 'write']), userId: null, actor: 'api_key:1', permissions: null } as Principal;
  const none = { ...boss, userId: nobody, actor: `user:${nobody}`, permissions: { objects: new Map(), propertyAccess: new Map(), sharingRules: [], ownScope: 'own', teamUserIds: [nobody], granted: new Set(), knowledgeAccess: 'none' } } as unknown as Principal;
  let caller = boss;
  const app = fastify();
  app.addHook('onRequest', async (req) => { req.principal = caller; });
  await app.register(fileRoutes);
  try {
    const bytes = Buffer.from('a picture');
    const id = await saveFileBytes(boss, 'a.png', 'image/png', bytes);
    const get = (tag?: string) => app.inject({ url: `/v1/files/${id}/content`, headers: tag ? { 'if-none-match': tag } : {} });
    const first = await get();
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['cache-control'], 'private, no-cache');
    assert.deepEqual(first.rawPayload, bytes);
    const tag = first.headers.etag as string;
    assert.match(tag, /^"[0-9a-f]{64}"$/);
    const again = await get(tag);
    assert.equal(again.statusCode, 304);
    assert.equal(again.headers['cache-control'], 'private, no-cache');
    assert.equal(again.rawPayload.length, 0);
    assert.equal((await get('"other"')).statusCode, 200);

    // access taken away: the same answer as for a file that does not exist
    caller = none;
    const refused = await get(tag);
    assert.notEqual(refused.statusCode, 304);
    assert.equal(refused.json().message, `file ${id} not found`);

    // PHI: never kept, so there is nothing to compare; its uploader may open it
    caller = { ...boss, userId: nobody, actor: `user:${nobody}` } as Principal;
    const secret = await saveFileBytes(caller, 'b.png', 'image/png', bytes);
    await withTx({ actor: `user:${nobody}` }, (c) => c.query("update crm.pc_0050 set contains_phi = '{true}' where pc_0050_id = $1", [secret]));
    const phi = await app.inject({ url: `/v1/files/${secret}/content`, headers: { 'if-none-match': tag } });
    assert.equal(phi.statusCode, 200);
    assert.equal(phi.headers.etag, undefined);
    assert.equal(phi.headers['cache-control'], 'no-store');
  } finally {
    await app.close();
  }
});

test('If-None-Match: lists and weak tags', () => {
  assert.equal(sameEtag(undefined, '"a"'), false);
  assert.equal(sameEtag('"b", W/"a"', '"a"'), true);
  assert.equal(sameEtag('"b"', '"a"'), false);
});
