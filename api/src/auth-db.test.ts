import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { FastifyRequest } from 'fastify';
import type { Permissions, Principal, PropertyAccessLevel } from './auth.js';

// Sign-in lookups against a real database. Needs PCRM_TEST_DB=1 and a throwaway
// migrated database (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';

const { pool, withTx } = await import('./db.js');
const { authenticate, combinePropertyAccess, generateKey, hashKey, loadPermissions } = await import('./auth.js');
const { getRegistry } = await import('./registry.js');
const { listActivities } = await import('./activities.js');
after(() => pool.end());

const run = `z${process.pid}${Date.now().toString(36)}`;
const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];
const admin: Principal = { keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: null, actor: 'system:test', permissions: null };
const sys = <T>(fn: (q: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>) =>
  withTx({ principal: admin }, (c) => fn(async (sql, params = []) => (await c.query(sql, params)).rows));
const make = async (code: string, name: string) => (await sys((q) => q(`insert into crm.${code} (name) values ($1) returning ${code}_id as id`, [`${name} ${run}`])))[0]!.id as string;
const associate = (a: string, aId: string, b: string, bId: string) => sys((q) => q('select meta.associate($1, $2, $3, $4)', [a, aId, b, bId]));

// The permissions worked out step by step, as before they were read in one query.
async function plainPermissions(userId: string): Promise<Omit<Permissions, 'sharingRules'> & { rules: unknown[] } | null> {
  const rows = async (sql: string, ...params: unknown[]) => (await pool.query(sql, params)).rows;
  const teams = (await rows("select other_record_id as id from crm.associations_both where object_type_id = 'pc_0000' and record_id = $1 and other_object_type_id = 'pc_0006'", userId)).map((r) => r.id as string);
  const roles = await rows('select distinct r.* from auth.roles r join auth.role_assignments a on a.role_id = r.id where a.user_id = $1 or a.team_id = any ($2)', userId, teams);
  if (roles.some((r) => r.is_admin)) return null;
  const ids = roles.map((r) => r.id);
  const objects: Permissions['objects'] = new Map();
  for (const p of await rows('select * from auth.role_object_permissions where role_id = any ($1)', ids)) {
    const c = objects.get(p.object_type_id);
    objects.set(p.object_type_id, {
      read: !!c?.read || p.can_read, create: !!c?.create || p.can_create, edit: !!c?.edit || p.can_edit, delete: !!c?.delete || p.can_delete,
      readAll: !!c?.readAll || p.can_read_all, editAll: !!c?.editAll || p.can_edit_all, deleteAll: !!c?.deleteAll || p.can_delete_all
    });
  }
  const granted = new Set(roles.flatMap((r) => r.permissions)) as Permissions['granted'];
  const all = granted.has('views');
  objects.set('pc_0055', { read: all, create: all, edit: all, delete: all, readAll: all, editAll: all, deleteAll: all });
  const defaults = new Map<string, PropertyAccessLevel>((await rows('select property_id, access from auth.property_access_defaults')).map((d) => [d.property_id, d.access]));
  const overrides = new Map<string, Map<string, PropertyAccessLevel>>();
  for (const p of await rows('select role_id::text as role_id, property_id, access from auth.role_property_permissions where role_id = any ($1)', ids)) {
    overrides.set(p.property_id, (overrides.get(p.property_id) ?? new Map()).set(p.role_id, p.access));
  }
  const ownScope = roles.some((r) => r.record_access === 'team') ? 'team' : 'own';
  const mates = ownScope === 'team' && teams.length
    ? (await rows("select distinct other_record_id as id from crm.associations_both where object_type_id = 'pc_0006' and record_id = any ($1) and other_object_type_id = 'pc_0000'", teams)).map((r) => r.id as string)
    : [];
  const rules = await rows(
    `select r.id, r.name, r.object_type_id, r.filter_groups, r.access,
            coalesce(json_agg(json_build_object('object_type_id', a.object_type_id, 'label_id', a.label_id, 'access', a.access) order by a.id) filter (where a.id is not null), '[]') as associations
     from auth.role_sharing_rules r left join auth.role_sharing_rule_associations a on a.rule_id = r.id where r.role_id = any ($1) group by r.id order by r.id`, ids);
  const rank = { none: 0, read: 1, edit: 2 } as Record<string, number>;
  const knowledgeAccess = roles.map((r) => r.knowledge_access as string).reduce((a, b) => (rank[b]! > rank[a]! ? b : a), 'none') as Permissions['knowledgeAccess'];
  return {
    objects, propertyAccess: combinePropertyAccess(ids.map(String), defaults, overrides), ownScope, teamUserIds: [userId, ...mates], granted, knowledgeAccess,
    rules: rules.map((r) => ({ ...r, id: Number(r.id) }))
  };
}
const flat = (p: (Omit<Permissions, 'sharingRules'> & { rules: unknown[] }) | null) => p && {
  objects: [...p.objects].sort(), propertyAccess: [...p.propertyAccess].sort(), ownScope: p.ownScope,
  teamUserIds: [p.teamUserIds[0], ...p.teamUserIds.slice(1).sort()], granted: [...p.granted].sort(), knowledgeAccess: p.knowledgeAccess, rules: p.rules
};
async function same(userId: string, what: string) {
  const p = await loadPermissions(pool, userId);
  const got = p && { ...p, rules: p.sharingRules.map((r) => ({ id: r.id, name: r.name, object_type_id: r.anchor.object_type_id, filter_groups: r.filterGroups, access: r.access, associations: r.associations })) };
  assert.deepEqual(flat(got), flat(await plainPermissions(userId)), what);
  return p;
}

test('permissions in one query are what the separate ones gave, after every kind of change', { skip }, async () => {
  const user = await make('pc_0000', 'Rep');
  const mate = await make('pc_0000', 'Mate');
  const team = await make('pc_0006', 'West');
  const other = await make('pc_0006', 'East');
  const role = async (name: string, cols: Record<string, unknown> = {}) => {
    const all: Record<string, unknown> = { name: `${name} ${run}`, ...cols };
    return (await one(`insert into auth.roles (${Object.keys(all).join(', ')}) values (${Object.keys(all).map((_, i) => `$${i + 1}`).join(', ')}) returning id::text as id`, Object.values(all))).id as string;
  };
  await pool.query('delete from auth.role_assignments where user_id = any ($1)', [[user, mate]]); // the default role
  assert.equal((await same(user, 'no role'))!.objects.get('pc_0010'), undefined);

  const own = await role('Own', { permissions: ['import', 'views'], knowledge_access: 'none' });
  const wide = await role('Team', { record_access: 'team', permissions: ['export'], knowledge_access: 'edit' });
  await pool.query("insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_create, can_edit) values ($1, 'pc_0010', true, true, true), ($1, 'pc_0012', true, false, false)", [own]);
  await pool.query("insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_delete, can_read_all) values ($1, 'pc_0010', true, true, true), ($1, 'pc_0011', true, false, true)", [wide]);
  const assigned = (await one('insert into auth.role_assignments (role_id, user_id) values ($1, $2) returning id', [own, user])).id;
  assert.equal((await same(user, 'own role'))!.objects.get('pc_0010')!.readAll, false);
  await pool.query('insert into auth.role_assignments (role_id, team_id) values ($1, $2)', [wide, team]);
  assert.equal((await same(user, 'team role, not in it'))!.ownScope, 'own');
  await associate('users', user, 'teams', team);
  await associate('teams', team, 'users', mate);
  await associate('users', user, 'teams', other);
  const joined = (await same(user, 'in the team'))!;
  assert.equal(joined.objects.get('pc_0010')!.readAll, true);
  assert.equal(joined.teamUserIds.includes(mate), true);
  await same(mate, 'a team role only');

  const props = (await pool.query("select pc_0002_id as id from meta.pc_0002 where object_type_id = 'pc_0010' and not is_base order by 1 limit 3")).rows.map((r) => r.id as string);
  const had = (await pool.query('select property_id, access from auth.property_access_defaults')).rows;
  await pool.query("insert into auth.property_access_defaults (property_id, access) values ($1, 'hidden'), ($2, 'read_only') on conflict (property_id) do update set access = excluded.access", props.slice(0, 2));
  await pool.query("insert into auth.role_property_permissions (role_id, property_id, access) values ($1, $2, 'full'), ($1, $3, 'hidden'), ($4, $3, 'hidden')", [own, props[0], props[2], wide]);
  const limited = (await same(user, 'property access'))!;
  assert.deepEqual([limited.propertyAccess.get(props[0]!), limited.propertyAccess.get(props[1]!), limited.propertyAccess.get(props[2]!)], [undefined, 'read_only', 'hidden']);

  const filter = JSON.stringify([{ filters: [{ property: 'name', operator: 'eq', value: 'x' }] }]);
  for (const name of ['A', 'B']) {
    const rule = (await one("insert into auth.role_sharing_rules (role_id, name, object_type_id, filter_groups, access) values ($1, $2, 'pc_0011', $3, 'read') returning id", [wide, name, filter])).id;
    if (name === 'B') await pool.query("insert into auth.role_sharing_rule_associations (rule_id, object_type_id, access) values ($1, 'pc_0010', 'edit'), ($1, 'pc_0012', 'read')", [rule]);
  }
  assert.deepEqual((await same(user, 'sharing rules'))!.sharingRules.map((r) => [r.name, r.associations.length]), [['A', 0], ['B', 2]]);
  await same(mate, 'sharing rules, team only');

  await pool.query('update auth.roles set is_admin = true, record_access = $2 where id = $1', [wide, 'own']);
  assert.equal(await same(user, 'an admin team'), null);
  await pool.query('update auth.roles set is_admin = false, record_access = $2 where id = $1', [wide, 'team']);
  await pool.query('delete from auth.role_assignments where id = $1', [assigned]);
  await same(user, 'own role taken away');
  await sys((q) => q('select meta.dissociate($1, $2, $3, $4)', ['users', user, 'teams', team]));
  assert.equal((await same(user, 'out of the team'))!.objects.get('pc_0010'), undefined);
  await sys((q) => q('select meta.merge_records($1, $2, $3)', ['pc_0006', other, team]));
  assert.equal((await same(user, 'the team merged into theirs')) !== undefined, true);

  await pool.query('delete from auth.property_access_defaults where property_id = any ($1)', [props]);
  for (const d of had) await pool.query('insert into auth.property_access_defaults (property_id, access) values ($1, $2) on conflict (property_id) do update set access = excluded.access', [d.property_id, d.access]);
  await pool.query('delete from auth.roles where id = any ($1)', [[own, wide]]);
});

const request = (headers: Record<string, string>) => ({ method: 'GET', url: '/v1/me', headers: { host: 'crm.test', ...headers }, protocol: 'http', ip: '127.0.0.1', log: { error() {} } }) as unknown as FastifyRequest;

test('a session or key that ends is refused on the next request, and a key writes its use once a minute', { skip }, async () => {
  const user = await make('pc_0000', 'Signer');
  const token = `session-${run}`;
  await pool.query("insert into auth.sessions (user_id, token_hash, expires_at) values ($1, $2, now() + interval '1 hour')", [user, hashKey(token)]);
  const signIn = () => authenticate(request({ cookie: `pcrm_session=${token}` }));
  const { key, prefix } = generateKey();
  const id = (await one("insert into auth.api_keys (name, key_prefix, key_hash, scopes, user_id) values ($1, $2, $3, '{read}', $4) returning id", [run, prefix, hashKey(key), user])).id;
  const withKey = () => authenticate(request({ authorization: `Bearer ${key}` }));
  const used = async () => (await one('select last_used_at, last_used_ip::text as ip from auth.api_keys where id = $1', [id])) as { last_used_at: Date | null; ip: string };

  // more than five times: from the sixth on a connection may keep one plan
  for (let i = 0; i < 8; i++) assert.equal((await signIn()).userId, user);
  assert.equal((await used()).last_used_at, null);
  assert.equal((await withKey()).userId, user);
  const first = await used();
  assert.match(first.ip, /^127\.0\.0\.1/);
  for (let i = 0; i < 8; i++) await withKey();
  assert.deepEqual((await used()).last_used_at, first.last_used_at);
  await pool.query("update auth.api_keys set last_used_at = now() - interval '61 seconds' where id = $1", [id]);
  await withKey();
  assert.ok((await used()).last_used_at! > first.last_used_at!);

  // a role given after the plans were kept
  const adminRole = (await one('select id from auth.roles where is_admin order by id limit 1')).id;
  assert.notEqual((await signIn()).permissions, null);
  await pool.query('insert into auth.role_assignments (role_id, user_id) values ($1, $2)', [adminRole, user]);
  assert.equal((await signIn()).permissions, null);
  await pool.query('delete from auth.role_assignments where role_id = $1 and user_id = $2', [adminRole, user]);
  assert.notEqual((await signIn()).permissions, null);
  assert.notEqual((await withKey()).permissions, null);

  const refused = async (what: string, change: string, undo: string, both = true) => {
    await pool.query(change);
    await assert.rejects(withKey(), { status: 401 }, what);
    if (both) await assert.rejects(signIn(), { status: 401 }, what);
    await pool.query(undo);
    await withKey();
    await signIn();
  };
  const u = `update crm.pc_0000 set`;
  const w = `where pc_0000_id = '${user}'`;
  await refused('deactivated', `${u} status = '{deactivated}' ${w}`, `${u} status = '{active}' ${w}`);
  await refused('archived', `select meta.set_record_status('pc_0000', '{${user}}', 'archived')`, `select meta.set_record_status('pc_0000', '{${user}}', 'active')`);
  await refused('revoked key', `update auth.api_keys set revoked_at = now() where id = ${id}`, `update auth.api_keys set revoked_at = null where id = ${id}`, false);
  await refused('expired key', `update auth.api_keys set expires_at = now() where id = ${id}`, `update auth.api_keys set expires_at = null where id = ${id}`, false);
  await pool.query('update auth.sessions set revoked_at = now() where user_id = $1', [user]);
  await assert.rejects(signIn(), { status: 401 });
});

test('kept plans go on working when the tables they read change', { skip }, async () => {
  const user = await make('pc_0000', 'Planned');
  const c = await pool.connect();
  try {
    for (let i = 0; i < 8; i++) await loadPermissions(c, user);
    const names = (await c.query("select name from pg_prepared_statements where name = 'pcrm_user_permissions'")).rows;
    assert.equal(names.length, 1, 'planned once for the connection');
    const before = await loadPermissions(c, user);
    // sign-in reads the users table itself, by session and by key
    const token = `planned-${run}`;
    const { key, prefix } = generateKey();
    await pool.query("insert into auth.sessions (user_id, token_hash, expires_at) values ($1, $2, now() + interval '1 hour')", [user, hashKey(token)]);
    await pool.query("insert into auth.api_keys (name, key_prefix, key_hash, scopes, user_id) values ($1, $2, $3, '{read}', $4)", [token, prefix, hashKey(key), user]);
    const signIns = async () => {
      for (const headers of [{ cookie: `pcrm_session=${token}` }, { authorization: `Bearer ${key}` }] as Record<string, string>[]) assert.equal((await authenticate(request(headers))).userId, user);
    };
    for (let i = 0; i < 8; i++) await signIns();
    const kept = (await pool.query("select name from pg_prepared_statements where name in ('pcrm_session', 'pcrm_api_key')")).rows;
    assert.equal(kept.length, 2, 'the same connection answers again');
    await sys((q) => q("select meta.create_property(p_object => 'users', p_api_name => $1, p_label => $1, p_type => 'text')", [`p_${run}`]));
    assert.deepEqual(await loadPermissions(c, user), before);
    await signIns();
  } finally {
    c.release();
  }
});

test('a schema change that commits after a newer one is noticed', { skip }, async () => {
  const add = (c: { query(s: string): Promise<unknown> }) => c.query("insert into meta.schema_changes (action) values ('test')");
  // only the functions that change the schema write this table: as its owner here
  const slow = await pool.connect();
  const quick = await pool.connect();
  try {
    for (const c of [slow, quick]) { await c.query('begin'); await c.query('set local role none'); }
    await add(slow);
    await add(quick);
    await quick.query('commit');
    const between = (await getRegistry()).version;
    await slow.query('commit');
    assert.notEqual((await getRegistry()).version, between);
  } finally {
    for (const c of [slow, quick]) { await c.query('rollback'); c.release(); }
  }
});

test('the activity stream counts what each type has, on any page', { skip }, async () => {
  const reg = await getRegistry();
  const contacts = reg.byKey.get('contacts')!;
  const contact = await sys((q) => q('insert into crm.pc_0010 (first_name) values ($1) returning pc_0010_id as id', ['Busy'])).then((r) => r[0]!.id as string);
  assert.equal(Object.values((await listActivities(contacts, contact, admin, {})).counts).every((n) => n === 0), true);
  const notes: string[] = [];
  for (let i = 0; i < 5; i++) { notes.push(await make('pc_0032', i === 3 ? 'Note qqwwx' : 'Note')); await associate('contacts', contact, 'notes', notes[i]!); }
  for (let i = 0; i < 2; i++) await associate('contacts', contact, 'tasks', await make('pc_0033', `Task ${i}`));
  await sys((q) => q('select meta.set_record_status($1, $2, $3)', ['pc_0032', [notes[0]], 'archived']));
  const want = { notes: 4, tasks: 2, calls: 0, emails: 0 };
  const check = async (query: Parameters<typeof listActivities>[3], rows: number) => {
    const r = await listActivities(contacts, contact, admin, query);
    for (const [k, n] of Object.entries(want)) assert.equal(r.counts[k], n, `${k} ${JSON.stringify(query)}`);
    assert.equal(r.results.length, rows, JSON.stringify(query));
    return r;
  };
  await check({}, 6);
  await check({ types: ['tasks'] }, 2);
  await check({ q: 'note qqwwx' }, 1);
  await check({ since: '2100-01-01' }, 0);
  await check({ callType: 'meeting' }, 6);
  const seen: string[] = [];
  let after: string | undefined;
  do {
    const r = await listActivities(contacts, contact, admin, { limit: 2, after });
    assert.deepEqual([r.counts.notes, r.counts.tasks], [4, 2]);
    seen.push(...r.results.map((x) => `${x.object} ${x.record.id}`)); // ids are only unique per object
    after = r.next ?? undefined;
  } while (after);
  assert.equal(new Set(seen).size, 6);
  assert.equal(seen.length, 6);
});
