import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Principal } from './auth.js';
import type { Filter, SearchRequest } from './search.js';

// Fast filters and sorts find what the plain ones do, in the same order. The
// plain SQL is written out here. Needs PCRM_TEST_DB=1 and a throwaway migrated
// database (db/test-local.sh): it leaves rows behind.
const skip = process.env.PCRM_TEST_DB !== '1';

const { pool, withTx } = await import('./db.js');
const { getObject } = await import('./registry.js');
const { searchRecords, matchingIdsSql } = await import('./records.js');
const { compileFilterGroups } = await import('./search.js');
const { memberRecords } = await import('./lists/members.js');

const admin: Principal = { keyId: null, name: 'Admin', scopes: new Set(['admin']), userId: null, actor: 'system:test', permissions: null };
const tag = `zq${process.pid}x${Date.now().toString(36)}`;
const entries = (...v: string[]) => (v.length ? JSON.stringify(v.map((value, i) => (i % 2 ? { value, label: 'work' } : { value }))) : null);
const ins = (code: string, cols: Record<string, unknown>) => withTx({ actor: 'system:test' }, async (c) => {
  const names = Object.keys(cols);
  return (await c.query(`insert into crm.${code} (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')}) returning ${code}_id as id`, Object.values(cols))).rows[0].id as string;
});

const EMAILS = [[], ['ana@acme.com'], ['ana@acme.com', 'ana.li@globex.com'], ['a%b@acme.com'], ['a_b@acme.com'], ['axb@acme.com'], ['back\\slash@x.io'], ['o"brien@acme.com'], ['ab@x.io'], ['école@acme.com']];
const PHONES = [[], ['+16135550100'], ['+16135550100', '+442079460958'], ['+18882345678ext9'], ['+16045550199'], ['+15550100613']];
const TEXTS = ['ana@acme.com', 'ANA@ACME.COM', 'ana', 'acme', 'ACME', 'a%b', 'a_b', 'back\\slash', 'o"brien', 'ab', 'a', 'x.io', 'éco', 'ÉCOLE', 'zzz', 'com',
  '+16135550100', '(613) 555-0100', '613-555', '555 0100', '(6) 13', '+1', '55', '613', 'ext9', '5678ext', '+44 20 7946 0958', '0100', ' 0199 ', 'e.c', '@'];

// the conditions before the indexes were used
function plain(col: string, type: string, f: Filter, params: unknown[]): string {
  const p = (v: unknown, c = 'text') => `$${params.push(v)}::${c}`;
  const norm = (v: string) => { // as multiScalar
    const t = v.trim();
    if (type === 'email') return t.toLowerCase();
    return t === '(613) 555-0100' ? '+16135550100' : t.startsWith('+') ? t.replace(/ /g, '') : t;
  };
  const some = (cond: string) => `exists (select 1 from jsonb_array_elements(${col}) e where ${cond})`;
  if (f.operator === 'eq' || f.operator === 'neq') return `${f.operator === 'neq' ? 'not ' : ''}${some(`e ->> 'value' = ${p(norm(f.value as string))}`)}`;
  if (f.operator === 'in' || f.operator === 'not_in') return `${f.operator === 'not_in' ? 'not ' : ''}${some(`e ->> 'value' = any (${p((f.values as string[]).map(norm), 'text[]')})`)}`;
  const s = (f.value as string).trim();
  const like = (x: string) => {
    const e = x.replace(/[\\%_]/g, (c) => '\\' + c);
    return f.operator === 'starts_with' ? e + '%' : f.operator === 'ends_with' ? '%' + e : '%' + e + '%';
  };
  const d = s.replace(/[^0-9]/g, '');
  const digits = type === 'phone' && d.length >= 3 ? ` or regexp_replace(e ->> 'value', '[^0-9]', '', 'g') like ${p(like(d))}` : '';
  return `${f.operator === 'not_contains' ? 'not ' : ''}${some(`e ->> 'value' ${f.case_sensitive ? 'like' : 'ilike'} ${p(like(s))}${digits}`)}`;
}

// an address belongs to one contact only, also when the database is used again
const address = (v: string, i: number) => v.replace('@', `+${i}@${tag}.`);
const alt = `alt_${tag.slice(2).toLowerCase()}`;
const mine = { property: 'job_title', operator: 'eq', value: tag };
const ids: string[] = [];
let company = '';

before(async () => {
  if (skip) return;
  // a phone of one's own: its index exists, the search text does not hold it
  await pool.query(`select meta.create_property('contacts', $1, $1, 'phone', '{}')`, [alt]);
  let i = 0;
  for (const e of EMAILS) for (const p of PHONES) {
    i++;
    ids.push(await ins('pc_0010', {
      job_title: tag, email: entries(...e.map((v) => address(v, i))),
      phone: entries(...p), [alt]: entries(...PHONES[(i * 5) % PHONES.length]!), first_name: `F${i % 3}`,
      ...(i % 3 ? { last_name: ['Ng', 'Ng', 'ng', 'Zed', 'Abel'][i % 5] } : {})
    }));
  }
  company = await ins('pc_0011', { name: tag, phone: entries('+16135550100') });
  await withTx({ principal: admin }, (c) => c.query('select meta.associate($1, $2, $3, $4)', ['companies', company, 'contacts', ids[1]]));
});
after(async () => { await pool.end(); });

test('email and phone filters find the same records as reading every entry', { skip }, async () => {
  const contacts = await getObject('contacts');
  const sameAs = async (groups: { filters: Filter[] }[], obj = contacts) => {
    const where = (g: (f: Filter, params: unknown[]) => string, params: unknown[]) => '(' + groups.map((x) => '(' + x.filters.map((f) => g(f, params)).join(' and ') + ')').join(' or ') + ')';
    const run = async (sql: string, params: unknown[]) => (await pool.query(`select x.pc_0010_id as id from crm.pc_0010 x where x.job_title = $${params.push(tag)} and ${sql} order by 1`, params)).rows.map((r) => r.id as string);
    const p1: unknown[] = [], p2: unknown[] = [];
    const now = await run(compileFilterGroups(obj, groups, p1, () => false, 'x')!, p1);
    const was = await run(where((f, params) => plain(`x."${f.property}"`, f.property === 'email' ? 'email' : 'phone', f, params), p2), p2);
    assert.deepEqual(now, was, JSON.stringify(groups));
    return now.length;
  };
  const found = new Map<string, number>();
  // with and without the search column
  for (const obj of [contacts, { ...contacts, search_text_properties: null }]) {
    for (const property of ['email', 'phone', alt]) {
      for (const operator of ['eq', 'neq', 'contains', 'not_contains', 'starts_with', 'ends_with']) {
        // only these read the search column, and only like cares about case
        if (obj !== contacts && !['contains', 'starts_with', 'ends_with'].includes(operator)) continue;
        for (const value of TEXTS) for (const case_sensitive of operator.endsWith('eq') ? [undefined] : [undefined, true]) {
          const n = await sameAs([{ filters: [{ property, operator, value, case_sensitive }] }], obj);
          found.set(`${property} ${operator}`, Math.max(found.get(`${property} ${operator}`) ?? 0, n));
        }
      }
      for (const operator of ['in', 'not_in']) {
        found.set(`${property} ${operator}`, await sameAs([{ filters: [{ property, operator, values: ['+16135550100', address('a%b@acme.com', 19), address('ana@acme.com', 7), 'zzz'] }] }], obj));
      }
    }
  }
  // eq on emails: every address is one of a kind here, so check one that exists
  const mail = (await pool.query(`select email -> 0 ->> 'value' as v from crm.pc_0010 where pc_0010_id = $1`, [ids[10]])).rows[0].v as string;
  found.set('email eq', await sameAs([{ filters: [{ property: 'email', operator: 'eq', value: mail.toUpperCase() }] }]));
  for (const [k, n] of found) assert.ok(n > 0, `${k} never matched, so it proves nothing`);
  // or-groups, with an empty property on one side
  await sameAs([{ filters: [{ property: 'email', operator: 'contains', value: 'acme' }, { property: 'phone', operator: 'not_in', values: ['+16135550100'] }] }, { filters: [{ property: 'phone', operator: 'neq', value: '+16045550199' }] }]);
  // a half of an emoji is not valid JSON text: no match, no error
  await sameAs([{ filters: [{ property: 'email', operator: 'eq', value: 'a\ud83d@x.com' }] }]);
});

test('a phone filter on associated records reaches them through its own alias', { skip }, async () => {
  const companies = await getObject('companies');
  for (const [operator, value, n] of [['contains', '555 0100', 0], ['eq', '+16135550100', 1], ['contains', '613 555', 1], ['neq', '+16135550100', 0]] as const) {
    const r = await searchRecords(companies, admin, { filter_groups: [{ filters: [{ property: 'name', operator: 'eq', value: tag }, { property: 'phone', operator, value, association: { object: 'contacts' } }] }] });
    // the contact with +16135550100
    const own = (await pool.query('select phone from crm.pc_0010 where pc_0010_id = $1', [ids[1]])).rows[0].phone;
    assert.equal(own[0].value, '+16135550100');
    assert.equal(r.total, operator === 'contains' && value === '555 0100' ? 1 : n, `${operator} ${value}`);
  }
});

test('descending pages run through the filled values into the empty ones without a gap', { skip }, async () => {
  const contacts = await getObject('contacts');
  const pages = async (req: SearchRequest, limit: number) => {
    const out: string[] = [];
    let after: string | undefined;
    do {
      const r = await searchRecords(contacts, admin, { ...req, limit, after, count: 'none', properties: ['last_name'] });
      out.push(...r.results.map((x) => x.id));
      after = r.next ?? undefined;
    } while (after);
    return out;
  };
  const cases: [NonNullable<SearchRequest['sorts']>, string][] = [
    [[{ property: 'last_name', direction: 'desc' }], 'last_name desc nulls last, pc_0010_id desc'],
    [[{ property: 'last_name', direction: 'asc' }], 'last_name asc nulls last, pc_0010_id asc'],
    [[{ property: 'last_name', direction: 'desc' }, { property: 'first_name', direction: 'desc' }], 'last_name desc nulls last, first_name desc nulls last, pc_0010_id asc'],
    [[{ property: 'phone', direction: 'desc' }, { property: 'last_name', direction: 'asc' }], `(phone -> 0 ->> 'value') desc nulls last, last_name asc nulls last, pc_0010_id asc`],
    [[{ property: 'owner', direction: 'desc' }], 'owner[1] desc nulls last, pc_0010_id desc']
  ];
  // few matches fetch by id, the whole table goes through pageSql
  const all = (order: string, where = 'true') => pool.query(`select pc_0010_id as id from crm.pc_0010 where record_status = 'active' and ${where} order by ${order}`).then((r) => r.rows.map((x) => x.id as string));
  for (const [sorts, order] of cases) {
    for (const limit of [7, 40, 200]) {
      assert.deepEqual(await pages({ sorts }, limit), await all(order), `${order}, ${limit} a page`);
      assert.deepEqual(await pages({ sorts, filter_groups: [{ filters: [mine] }] }, limit), await all(order, `job_title = '${tag}'`), `${order}, filtered, ${limit} a page`);
    }
  }
});

test('a search for one or two letters stops counting at 10,000 unless asked for all, and still selects every match', { skip }, async () => {
  const deals = await getObject('deals');
  // a few at a time: other test files use this database too
  for (let from = 1; from <= 10_005; from += 250) {
    await withTx({ actor: 'system:test' }, async (c) => {
      await c.query("select set_config('crm.skip_history', 'on', true)");
      await c.query(`insert into crm.pc_0012 (name, amount) select 'qz ${tag} ' || i, nullif(i % 4000, 0) from generate_series($1::int, least($1::int + 249, 10005)) i`, [from]);
    });
  }
  const short: SearchRequest = { query: ' QZ ', limit: 2, sorts: [{ property: 'amount', direction: 'desc' }] };
  const all = (await pool.query(`select count(*)::int as n from crm.pc_0012 where record_status = 'active' and name ilike '%qz%'`)).rows[0].n as number;
  assert.ok(all > 10_000);
  for (const count of [undefined, 'only'] as const) {
    const r = await searchRecords(deals, admin, { ...short, count });
    assert.deepEqual([r.total, 'total_capped' in r && r.total_capped, r.results.length], [10_000, true, count ? 0 : 2]);
  }
  assert.deepEqual(await searchRecords(deals, admin, { ...short, count: 'exact' }), { total: all, results: [], next: null });
  assert.equal((await searchRecords(deals, admin, { ...short, count: 'none' })).total, null);
  // also beside a filter
  const ofRun = [{ filters: [{ property: 'name', operator: 'contains', value: tag }] }];
  const both = await searchRecords(deals, admin, { ...short, filter_groups: ofRun });
  assert.deepEqual([both.total, 'total_capped' in both && both.total_capped], [10_000, true]);
  // three letters, with and without a filter, and filters alone count them all
  // (a search is for this run's deals, the last filter for any earlier run's too)
  const cases: [SearchRequest, number][] = [
    [{ query: 'qz ' + tag }, 10_005],
    [{ query: 'qz ' + tag, filter_groups: ofRun }, 10_005],
    [{ filter_groups: ofRun }, 10_005],
    [{ filter_groups: [{ filters: [{ property: 'name', operator: 'contains', value: 'qz' }] }] }, all]
  ];
  for (const [req, total] of cases) for (const count of ['with', 'only'] as const) {
    const r = await searchRecords(deals, admin, { ...req, count, limit: 1 });
    assert.equal(r.total, total, JSON.stringify([req, count]));
    assert.ok(!('total_capped' in r));
  }
  // fewer than that: the real number
  const few = await searchRecords(deals, admin, { ...short, filter_groups: [{ filters: [...ofRun[0]!.filters, { property: 'amount', operator: 'eq', value: 5 }] }] });
  assert.deepEqual([few.total, 'total_capped' in few], [3, false]);
  // a list's own page always counts them all
  const list = await ins('pc_0064', { name: tag, list_object: 'deals', list_type: ['static'] });
  await pool.query(`insert into meta.list_members (list_id, record_id) select $1, pc_0012_id from crm.pc_0012 where name like $2`, [list, `qz ${tag} %`]);
  for (const query of [undefined, 'qz']) {
    const r = await memberRecords(admin, list, { query, limit: 1 });
    assert.equal(r.total, 10_005);
    assert.ok(!('total_capped' in r));
  }
  // more matches than fit the probe, and past the filled amounts
  const want = (await pool.query(`select pc_0012_id as id from crm.pc_0012 where record_status = 'active' and name ilike '%qz%' order by amount desc nulls last, pc_0012_id desc offset 9900 limit 200`)).rows.map((r) => r.id);
  const got = await searchRecords(deals, admin, { ...short, limit: 200, after: Buffer.from('9900').toString('base64url'), properties: ['amount'] });
  assert.deepEqual(got.results.map((r) => r.id), want);
  // what a bulk job works through
  const params: unknown[] = [];
  const sql = await matchingIdsSql(deals, admin, short, params, 'edit');
  assert.equal((await pool.query(`select count(*)::int as n from (${sql}) m`, params)).rows[0].n, all);
});
