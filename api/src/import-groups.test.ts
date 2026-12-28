import assert from 'node:assert/strict';
import { after, test, type TestContext } from 'node:test';
import type pg from 'pg';
import type { Principal } from './auth.js';

// Imports, bulk edits and exports work on many records at a time. What they
// answer and store must be what one record at a time gives. The parts with a
// database run with PCRM_TEST_DB=1 against a migrated test database, as in
// records-access.test.ts; everything they write is rolled back.
const skip = process.env.PCRM_TEST_DB !== '1';
const { pool, withTx } = await import('./db.js');
const { getObject } = await import('./registry.js');
const { bulkUpdateRecords, createRecord, importRecords, searchPages, searchRecords, updateRecord } = await import('./records.js');
await import('./email/campaigns.js'); // the contacts write hook
const { forgetAutoMaps, withoutGeocoding } = await import('./territories/service.js');
const { matchOption } = await import('./values.js');
// (as string: the browser's own type checks cover it, with its module settings)
const web = await import('../../web/src/lib/import-values.js' as string) as { matchOption: typeof matchOption };
const { changedOrder } = await import('../../web/src/lib/choice-order.js');
after(() => pool.end());

const admin: Principal = { keyId: null, name: 'import test', userId: null, actor: 'api:import-test', scopes: new Set(['read', 'write', 'admin', 'schema']), permissions: null };
type Row = Record<string, unknown>;

// ---- without a database: which statements are sent ---------------------------------

// Stands in for Postgres: a table of items with a unique "code"; names with a
// "!" are refused, as a check would.
function fakeTable() {
  const saved = new Map<string, string>();
  const choices = new Set<string>(); // added by a row; undone with it, as saved
  const log: string[] = [];
  const points: { name: string; saved: Map<string, string>; choices: string[] }[] = [];
  let ids = 0;
  const query = async (sql: string, params: unknown[] = []) => {
    const at = /^(rollback to|release)? ?savepoint (\w+)/.exec(sql);
    if (at) {
      const i = points.map((p) => p.name).lastIndexOf(at[2]);
      if (!at[1]) points.push({ name: at[2], saved: new Map(saved), choices: [...choices] });
      else if (at[1] === 'release') points.length = i;
      else {
        saved.clear();
        for (const [k, v] of points[i].saved) saved.set(k, v);
        choices.clear();
        for (const c of points[i].choices) choices.add(c);
        points.length = i + 1;
      }
      if (at[1] === 'rollback to') log.push(`undo ${at[2]}`);
      return { rows: [] };
    }
    if (sql.includes('from pg_attribute')) return { rows: [{ name: 'name', type: 'text' }, { name: 'code', type: 'text' }] };
    if (sql.includes('from pg_trigger')) return { rows: [] };
    if (sql.includes('meta.add_option')) {
      if (choices.has(String(params[2]))) throw new Error(`choice ${params[2]} already exists`);
      choices.add(String(params[2]));
      return { rows: [] };
    }
    if (sql.startsWith('insert into crm."pc_2001"')) {
      const width = /\(([^)]*)\) values/.exec(sql)![1].split(',').length;
      log.push(`insert ${params.length / width}`);
      const rows = Array.from({ length: params.length / width }, (_, i) => params.slice(i * width, (i + 1) * width) as string[]);
      for (const [name, code] of rows) {
        if (name.includes('!')) throw new Error(`${name} is refused`);
        if (saved.has(code)) throw new Error(`${code} is taken`);
        saved.set(code, name);
      }
      return { rows: rows.map(() => ({ id: String(++ids).padStart(10, '0') })) };
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  const prop = (api_name: string, options = {}, type = 'text') => ({
    pc_0002_id: `id_${api_name}`, api_name, label: api_name, type, options, record_status: 'active', is_base: false, read_only: false, dropdown_options: []
  });
  const properties = [prop('name'), prop('code', { unique: true }), prop('tag', { allow_user_add: true, single_value: true }, 'dropdown')];
  const obj = {
    object_type_id: 'pc_2001', api_name: 'items', kind: 'custom', label_singular: 'Item', id_column: 'pc_2001_id', properties,
    byName: new Map(properties.map((p) => [p.api_name, p]))
  };
  return { client: { query } as unknown as pg.PoolClient, obj: obj as never, saved, log };
}

// settings read outside the import's transaction: none are set
const noDatabase = (ctx: TestContext) => ctx.mock.method(pool, 'query', async () => ({ rows: [] }));

test('an import writes groups of 100, and finds a bad row by halving its group', async (ctx) => {
  noDatabase(ctx);
  const t = fakeTable();
  const rows = Array.from({ length: 250 }, (_, i) => ({ name: i === 130 ? 'bad!' : `n${i}`, code: `c${i}` }));
  const out = await importRecords(t.client, t.obj, admin, rows);
  assert.deepEqual([out.created, out.updated, out.errors], [249, 0, [{ index: 130, error: 'bad! is refused' }]]);
  assert.equal(new Set(out.savedIds).size, 249);
  assert.equal(t.saved.size, 249);
  assert.equal(t.log[0], 'insert 100');
  assert.equal(t.log.at(-1), 'insert 50');
  assert.ok(t.log.length < 30, `${t.log.length} statements`);
});

test('rows that share a unique value are written in file order, and the second one is refused', async (ctx) => {
  noDatabase(ctx);
  const t = fakeTable();
  const rows = Array.from({ length: 150 }, (_, i) => ({ name: `n${i}`, code: `c${i === 40 || i === 140 ? 7 : i}` }));
  const out = await importRecords(t.client, t.obj, admin, rows);
  assert.deepEqual(out.errors, [40, 140].map((index) => ({ index, error: 'c7 is taken' })));
  assert.equal(t.saved.get('c7'), 'n7');
});

test('a dry run undoes each group, but not one a later row still meets', async (ctx) => {
  noDatabase(ctx);
  const t = fakeTable();
  const rows = Array.from({ length: 400 }, (_, i) => ({ name: `n${i}`, code: i === 250 ? ' C105 '.trim().toLowerCase() : `c${i}` }));
  const out = await importRecords(t.client, t.obj, admin, rows, { release: true });
  assert.deepEqual(out.errors, [{ index: 250, error: 'c105 is taken' }]);
  assert.equal(t.saved.size, 0);
  // group 1; groups 2 and 3 together, once row 250 is checked; what is left
  assert.equal(t.log.indexOf('undo import_check'), 1);
  assert.ok(t.log.slice(2, 5).every((x) => x !== 'undo import_check'), t.log.join(', '));
});

test('a dry run answers as the import does when rows add choices themselves', async (ctx) => {
  noDatabase(ctx);
  const rows = Array.from({ length: 260 }, (_, i) => ({ name: `n${i}`, code: `c${i}`, ...(i === 20 || i === 230 ? { tag: 'fresh' } : {}) }));
  const run = async (opts: object) => { const t = fakeTable(); const { created, errors } = await importRecords(t.client, t.obj, admin, rows, opts); return { created, errors }; };
  const single = await run({ group: 1 });
  assert.equal(single.errors.length, 1);
  assert.deepEqual(await run({}), single);
  assert.deepEqual(await run({ release: true }), single);
});

test('a cell finds the same choice as by reading the list from the top, here and in the browser', () => {
  const dropdown_options = Array.from({ length: 60 }, (_, i) => ({ api_value: ['a', 'A', 'b_', 'B_'][i % 4] + (i % 13), label: ` ${['a', 'C', 'b_'][i % 3]}${i % 17} ` }));
  const prop = { type: 'dropdown', options: {}, dropdown_options };
  const slow = (input: string) => {
    const v = input.trim(), lower = v.toLowerCase();
    return (dropdown_options.find((o) => o.api_value === v) ?? dropdown_options.find((o) => o.api_value.toLowerCase() === lower)
      ?? dropdown_options.find((o) => o.label.trim().toLowerCase() === lower))?.api_value ?? null;
  };
  let hits = 0;
  for (const start of ['a', 'A', 'b_', 'B_', 'c', 'C', 'x']) {
    for (let i = 0; i < 20; i++) {
      const text = ` ${start}${i}`;
      if (slow(text)) hits++;
      assert.equal(matchOption(prop as never, text), slow(text), text);
      assert.equal(web.matchOption(prop as never, text), slow(text), text);
    }
  }
  assert.ok(hits > 50 && hits < 140, String(hits));
  // a choice added to the same list is found
  dropdown_options.push({ api_value: 'late', label: 'Late one' });
  assert.equal(matchOption(prop as never, 'late ONE'), 'late');
  assert.equal(web.matchOption(prop as never, 'late ONE'), 'late');
});

test('the order of choices is saved only when it is not the one they come in', () => {
  const saved = ['a', 'b', 'c', 'd'].map((api_value, i) => ({ api_value, display_order: i * 3 }));
  assert.equal(changedOrder(saved, ['a', 'b', 'c', 'd']), null);
  assert.equal(changedOrder([...saved].reverse(), ['a', 'b', 'c', 'd']), null);
  assert.equal(changedOrder(saved, ['b', 'd']), null); // two removed
  assert.equal(changedOrder(saved, ['b', 'c', 'd', 'new', 'newer']), null); // added at the end
  assert.deepEqual(changedOrder(saved, ['b', 'a', 'c', 'd']), ['b', 'a', 'c', 'd']);
  assert.deepEqual(changedOrder(saved, ['a', 'new', 'b', 'c', 'd']), ['a', 'new', 'b', 'c', 'd']);
  assert.equal(changedOrder([], ['x', 'y']), null);
});

// ---- with a database ------------------------------------------------------------------

const UNDO = new Error('undo');
const undone = (fn: (c: pg.PoolClient) => Promise<void>) =>
  withTx({ principal: admin, source: 'import' }, async (c) => { await fn(c); throw UNDO; }).catch((err) => { if (err !== UNDO) throw err; });

// records that had to be committed, for another connection to see them
const remove = (ids: string[]) => withTx({ principal: admin }, async (c) => {
  for (const id of ids) await c.query("select meta.delete_record('contacts', $1)", [id]);
});

// every fourth row has a problem or meets another row, 24 ways
function contactFile(tag: string, n: number, known: string[]): Row[] {
  const mail = (k: string | number) => `${tag}${k}@import-test.example.com`;
  return Array.from({ length: n }, (_, i) => {
    const r: Row = { first_name: `F${i}`, last_name: `L${i % 9}`, email: mail(i), phone: `+1613555${String(1000 + i)}`, lifecycle_stage: ['lead', 'customer', 'mql'][i % 3], address_street_2: `${tag} row ${i}` };
    if (i % 5 === 0) delete r.phone;
    if (i % 7 === 0) delete r.last_name;
    if (i % 3 === 1) r.email = known[(i * 7) % known.length];
    if (i % 4 !== 2) return r;
    switch ((i >> 2) % 24) {
      case 0: r.phone = '12'; break;
      case 1: r.lifecycle_stage = 'nothing like it'; break;
      case 2: r.email = mail(i - 2); break;
      case 3: r.email = mail(i >> 1).toUpperCase(); break;
      case 4: r.nonsense = 'x'; break;
      case 5: r.first_name = 'two\nlines'; break;
      case 6: r.first_name = 42; break;
      case 7: r.email = 'not an email'; break;
      case 8: r.updated_at = '2020-01-01T00:00:00Z'; break;
      case 9: r.email = `${mail(i)};${known[i % known.length]}`; break;
      case 10: r.email = `${mail('a' + i)};${mail('b' + i)}`; break;
      case 11: r.email = mail(`b${i - 4}`); break;
      case 12: r.created_at = '2019-03-04T05:06:07Z'; break;
      case 13: r.created_at = 'yesterday'; break;
      case 14: delete r.email; break;
      case 15: r.email = '   '; break;
      case 16: r.email = ['a@b.co']; break;
      case 17: r.last_name = null; break;
      case 18: r.last_name = ''; break;
      case 19: r.First_Name = 'Twice'; break;
      case 20: r.email = `${known[0]} ${mail('z')}`; break;
      case 21: r.email = mail('z'); break;
      case 22: r.email_opt_out = 'true'; break;
      default: r.email = known[1]; r.phone = null;
    }
    return r;
  }).concat([{}, { email: mail('z'), first_name: 'last, by a second address' }, { email: known[2].toUpperCase(), first_name: 'last' }]);
}

const contactsBefore = async (c: pg.PoolClient, n: number): Promise<string[]> => {
  const { rows } = await c.query(
    `insert into crm.pc_0010 (first_name, email) select 'Known ' || i, jsonb_build_array(jsonb_build_object('value', 'known' || i || '@import-test.example.com'), jsonb_build_object('value', 'other' || i || '@import-test.example.com'))
     from generate_series(1, $1) i returning email -> 0 ->> 'value' as one, email -> 1 ->> 'value' as two`, [n]);
  return rows.flatMap((r) => [r.one as string, r.two as string]);
};

// everything about the contacts of a file but their ids and the time of the write
const stored = async (c: pg.PoolClient) => {
  const strip = "- 'pc_0010_id' - 'created_at' - 'updated_at' - 'row_created_at' - 'row_updated_at' - 'row_dropdown_dates'";
  const { rows } = await c.query(
    `select (to_jsonb(t) ${strip})::text as contact, case when created_at < now() - interval '1 day' then created_at::text end as made,
       (select string_agg(h.property || ' ' || coalesce(h.old_value::text, '-') || ' ' || coalesce(h.new_value::text, '-') || ' ' || h.source, e'\\n' order by h.property, h.old_value::text, h.new_value::text)
        from meta.record_history h where h.object_type_id = 'pc_0010' and h.record_id = t.pc_0010_id) as history,
       (select string_agg(u.value || u.is_primary, ' ' order by u.value) from crm.unique_values u where u.record_id = t.pc_0010_id) as uniques
     from crm.pc_0010 t where t.email::text like '%import-test%' or t.address_street_2 like '% row %' order by 1`);
  // the moment of the write itself, as the opt-out date has it
  const today = new Date().toISOString().slice(0, 10);
  const clock = new RegExp(`${today}T[\\d:.]+(\\+00:00|Z)`, 'g');
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v.replace(clock, 'now') : v])));
};

test('in groups an import answers and stores what row by row does, dry runs too', { skip }, async () => {
  const contacts = await getObject('contacts');
  for (const idProperty of [null, 'email']) {
    await undone(async (c) => {
      const known = await contactsBefore(c, 60);
      const rows = contactFile('g', 420, known);
      const run = async (opts: { group?: number; release?: boolean }) => {
        await c.query('savepoint whole');
        const out = await importRecords(c, contacts, admin, structuredClone(rows), { idProperty, ...opts });
        const answer = { created: out.created, updated: out.updated, errors: out.errors.map((e) => `${e.index} ${e.error.replace(/\b[0-9a-f]{10}\b/g, 'ID')}`) };
        const state = opts.release ? null : await stored(c);
        await c.query('rollback to savepoint whole');
        return { answer, state };
      };
      const single = await run({ group: 1 });
      const grouped = await run({});
      assert.ok(single.answer.errors.length > 20 && single.answer.created > 100, JSON.stringify(single.answer).slice(0, 300));
      if (idProperty) assert.ok(single.answer.updated > 80);
      assert.deepEqual(grouped.answer, single.answer);
      assert.deepEqual(grouped.state, single.state);
      assert.deepEqual((await run({ release: true })).answer, single.answer);
    });
  }
});

test('companies are matched by their domain, whatever the case, and a value Postgres refuses fails its own row', { skip }, async () => {
  const companies = await getObject('companies');
  await undone(async (c) => {
    await c.query("insert into crm.pc_0011 (name, domain) select 'Known ' || i, 'known' || i || '.import-test.example.com' from generate_series(1, 40) i");
    const rows = Array.from({ length: 230 }, (_, i): Row => ({ name: `Company ${i}`, domain: i % 3 ? `new${i % 150}.import-test.example.com` : `KNOWN${i % 45}.import-test.example.com` }));
    rows[7].domain = 'a\u0000b';
    rows[60].domain = 5;
    rows[61] = { name: 'No domain' };
    const run = async (opts: object) => {
      await c.query('savepoint whole');
      const { created, updated, errors } = await importRecords(c, companies, admin, structuredClone(rows), { idProperty: 'domain', ...opts });
      const { rows: now } = await c.query("select name, domain from crm.pc_0011 where name like 'Company %' or name like 'Known %' or name = 'No domain' order by 1, 2");
      await c.query('rollback to savepoint whole');
      return { answer: { created, updated, errors }, now };
    };
    const single = await run({ group: 1 });
    assert.deepEqual(single.answer.errors.map((e) => e.index), [7, 60]);
    assert.ok(single.answer.updated > 80, String(single.answer.updated));
    assert.deepEqual(await run({}), single);
    assert.deepEqual((await run({ release: true })).answer, single.answer);
  });
});

test('a dry run lets go of the contacts it checked before it is done', { skip }, async () => {
  const contacts = await getObject('contacts');
  const ids: string[] = [];
  await withTx({ principal: admin }, async (c) => {
    for (const n of [1, 2]) ids.push(await createRecord(c, contacts, admin, { first_name: 'Lock', email: `lock${n}@import-test.example.com` }));
  });
  const free = async (id: string) => (await pool.query('select 1 from crm.pc_0010 where pc_0010_id = $1 for update skip locked', [id])).rows.length === 1;
  try {
    const rows = ids.map((_, n) => ({ email: `lock${n + 1}@import-test.example.com`, last_name: 'Checked' }));
    await undone(async (c) => {
      const out = await importRecords(c, contacts, admin, rows, { idProperty: 'email', release: true });
      assert.equal(out.updated, 2);
      assert.deepEqual(await Promise.all(ids.map(free)), [true, true]);
    });
    await undone(async (c) => {
      await importRecords(c, contacts, admin, rows, { idProperty: 'email' });
      assert.deepEqual(await Promise.all(ids.map(free)), [false, false]);
    });
  } finally {
    await remove(ids);
  }
});

test('a bulk edit in groups stores what one edit at a time does, and names the record that is refused', { skip }, async () => {
  const contacts = await getObject('contacts');
  await undone(async (c) => {
    await contactsBefore(c, 130);
    const { rows } = await c.query("select pc_0010_id as id from crm.pc_0010 where first_name like 'Known %' order by random()");
    const ids = rows.map((r) => r.id as string);
    const changes = { lifecycle_stage: 'customer', last_name: 'Same', job_title: null };
    await c.query('savepoint whole');
    for (const id of ids) await updateRecord(c, contacts, admin, id, { ...changes });
    const one = await stored(c);
    await c.query('rollback to savepoint whole');
    await bulkUpdateRecords(c, contacts, admin, ids, { ...changes });
    assert.deepEqual(await stored(c), one);
    assert.equal(one.length, 130);
    await c.query('rollback to savepoint whole');
    await assert.rejects(bulkUpdateRecords(c, contacts, admin, [...ids.slice(0, 110), 'ffffffffff'], { ...changes }), /^Error: record ffffffffff: This contact was not found|record ffffffffff/);
    await c.query('rollback to savepoint whole');
    await assert.rejects(bulkUpdateRecords(c, contacts, admin, ids, { lifecycle_stage: 'nothing like it' }), new RegExp(`record ${ids[0]}: `));
  });
});

test('an export has the records of the pages of a search, in the same order, whatever the sort', { skip }, async () => {
  const contacts = await getObject('contacts');
  const made: string[] = [];
  await withTx({ principal: admin }, async (c) => {
    // many equal and many empty values
    const { rows } = await c.query(
      `insert into crm.pc_0010 (first_name, last_name, job_title, lifecycle_stage, email)
       select 'Export', case when i % 3 = 0 then null else 'Last ' || i % 5 end, case when i % 4 = 0 then 'Buyer' end, case when i % 7 > 2 then array[(array['lead', 'customer'])[1 + i % 2]] end,
         case when i % 2 = 0 then jsonb_build_array(jsonb_build_object('value', 'export' || i || '@import-test.example.com')) end
       from generate_series(1, 530) i returning pc_0010_id as id`);
    made.push(...rows.map((r) => r.id as string));
  });
  try {
    const paged = async (req: Row) => {
      const out: string[] = [];
      let next: string | undefined;
      do {
        const page = await searchRecords(contacts, admin, { ...req, limit: 200, after: next, count: 'none' });
        out.push(...page.results.map((r) => JSON.stringify(r)));
        next = page.next ?? undefined;
      } while (next);
      return out;
    };
    const exported = async (req: Row, max = 10000) => {
      const out: string[] = [];
      for await (const page of searchPages(contacts, admin, req, max)) out.push(...page.map((r) => JSON.stringify(r)));
      return out;
    };
    const buyers = [{ filters: [{ property: 'job_title', operator: 'eq', value: 'Buyer' }] }];
    for (const property of [null, 'last_name', 'job_title', 'lifecycle_stage', 'email', 'created_at', 'updated_at', 'name']) {
      for (const direction of property ? ['asc', 'desc'] : ['asc']) {
        for (const more of [{}, { query: 'Export' }, { filter_groups: buyers }, { query: 'Export', filter_groups: buyers }]) {
          const req = { ...more, ...(property ? { sorts: [{ property, direction }] } : {}), properties: ['first_name', 'last_name', 'email'] };
          const want = await paged(req);
          assert.deepEqual(await exported(req), want, `${property} ${direction} ${JSON.stringify(more)}`);
          assert.deepEqual(await exported(req, 30), want.slice(0, 30));
        }
      }
    }
    const two = { sorts: [{ property: 'lifecycle_stage', direction: 'desc' as const }, { property: 'last_name', direction: 'asc' as const }] };
    assert.deepEqual(await exported(two), await paged(two));
    assert.deepEqual(await exported({ query: 'no contact has this name at all' }), []);

    // someone works on the records while they are exported
    const seen: { id: string; last: unknown }[] = [];
    let pages = 0;
    const req = { filter_groups: [{ filters: [{ property: 'id', operator: 'in', values: made.slice(0, 450) }] }], sorts: [{ property: 'id' }], properties: ['last_name'] };
    for await (const page of searchPages(contacts, admin, req, 10000)) {
      seen.push(...page.map((r) => ({ id: r.id, last: r.properties.last_name })));
      if (++pages > 1) continue;
      await withTx({ principal: admin }, async (c) => {
        await c.query("select meta.set_record_status('contacts', $1, 'archived')", [[made[5], made[300]]]);
        await updateRecord(c, contacts, admin, made[310], { last_name: 'Changed meanwhile' });
      });
    }
    // read before it was archived, left out after; nothing twice, nothing missing
    assert.deepEqual(seen.map((r) => r.id), made.slice(0, 450).filter((id) => id !== made[300]));
    assert.equal(seen.find((r) => r.id === made[310])?.last, 'Changed meanwhile');
  } finally {
    await remove(made);
  }
});

test('a dry run asks Google nothing, whatever way the territory map works', { skip }, async () => {
  const contacts = await getObject('contacts');
  const { rows: [map] } = await pool.query(
    "insert into auth.territory_maps (name, object_type_id, key_property, reroute, unit) values ('Import test', 'pc_0010', 'address_postalcode', 'always', 'county') returning id");
  try {
    const { rows: [land] } = await pool.query("insert into auth.territories (map_id, name) values ($1, 'Somewhere') returning id", [map.id]);
    await pool.query(`insert into auth.territory_shapes (territory_id, geojson) values ($1, '{"type":"Polygon","coordinates":[[[0,0],[0,1],[1,1],[0,0]]]}')`, [land.id]);
    const row = { first_name: 'Routed', address_street_1: '1 Test Street', address_city: 'Austin', address_postalcode: '78701' };
    // without a Google key, asking leaves this in the routing log
    const reasons = async (dry: boolean) => {
      let out: string[] = [];
      forgetAutoMaps();
      await undone(async (c) => {
        const work = () => importRecords(c, contacts, admin, [row, { ...row, first_name: 'Routed too' }]);
        const r = dry ? await withoutGeocoding(c, work) : await work();
        assert.deepEqual([r.created, r.errors], [2, []]);
        out = (await c.query('select reason from auth.territory_assignments where map_id = $1', [map.id])).rows.map((x) => x.reason as string);
      });
      assert.equal(out.length, 2);
      return out.join(' ');
    };
    assert.match(await reasons(false), /could not be looked up/);
    assert.match(await reasons(true), /Google was not asked/);
    await pool.query("update auth.territory_maps set unit = 'zip', use_address = true where id = $1", [map.id]);
    assert.match(await reasons(false), /could not be looked up/);
    assert.doesNotMatch(await reasons(true), /looked up/);
  } finally {
    await pool.query('delete from auth.territory_maps where id = $1', [map.id]);
    forgetAutoMaps();
  }
});
