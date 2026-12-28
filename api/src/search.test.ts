import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ObjectDef, PropertyDef } from './registry.js';
import { compileFilterGroups, compileSearch, countMode, isShortQuery, pageSql, type AssociationFilterContext, type Filter } from './search.js';

const prop = (api_name: string, type: string): PropertyDef => ({
  api_name, label: api_name, type, options: {}, record_status: 'active', dropdown_options: []
} as unknown as PropertyDef);

const stage = {
  ...prop('stage', 'dropdown'),
  dropdown_options: [
    { api_value: 'new_lead', label: 'New lead' },
    { api_value: 'qualified', label: 'Qualified' },
    { api_value: 'closed_won', label: 'Closed Won' }
  ]
} as unknown as PropertyDef;
const props = [prop('name', 'text'), prop('amount', 'number'), prop('close_date', 'date'), prop('created_at', 'datetime'), stage];
const obj = { api_name: 'deals', object_type_id: 'pc_0100', id_column: 'pc_0100_id', associates_with: ['companies'], properties: props, byName: new Map(props.map((p) => [p.api_name, p])) } as unknown as ObjectDef;

function compile(f: Filter): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const sql = compileFilterGroups(obj, [{ filters: [f] }], params, () => false)!;
  return { sql, params };
}

test('text equality ignores case only when case_sensitive is false', () => {
  assert.deepEqual(compile({ property: 'name', operator: 'in', values: ['Acme', 'GLOBEX'], case_sensitive: false }),
    { sql: '((lower(t."name") = any ($1::text[])))', params: [['acme', 'globex']] });
  assert.deepEqual(compile({ property: 'name', operator: 'in', values: ['Acme'], case_sensitive: true }),
    { sql: '((t."name" = any ($1::text[])))', params: [['Acme']] });
  // omitted: exact, as before
  assert.equal(compile({ property: 'name', operator: 'eq', value: 'Acme' }).sql, '((t."name" = $1::text))');
});

test('contains, starts_with and ends_with ignore case unless case_sensitive is true', () => {
  assert.deepEqual(compile({ property: 'name', operator: 'contains', value: '50%' }),
    { sql: '((t."name" ilike $1::text))', params: ['%50\\%%'] });
  assert.deepEqual(compile({ property: 'name', operator: 'ends_with', value: 'Inc', case_sensitive: true }),
    { sql: '((t."name" like $1::text))', params: ['%Inc'] });
  assert.equal(compile({ property: 'name', operator: 'not_contains', value: 'x', case_sensitive: true }).sql,
    '((coalesce(t."name" not like $1::text, true)))');
});

test('contains on a dropdown searches the option labels and matches those options', () => {
  assert.deepEqual(compile({ property: 'stage', operator: 'contains', value: ' LEAD ' }),
    { sql: '((coalesce(t."stage" && $1::text[], false)))', params: [['new_lead']] });
  assert.deepEqual(compile({ property: 'stage', operator: 'contains', value: 'won', case_sensitive: true }).params, [['closed_won']]);
  assert.deepEqual(compile({ property: 'stage', operator: 'not_contains', value: 'e' }),
    { sql: '((not coalesce(t."stage" && $1::text[], false)))', params: [['new_lead', 'qualified', 'closed_won']] });
  assert.deepEqual(compile({ property: 'stage', operator: 'contains', value: 'nothing' }).params, [[]]);
});

test('relative date operators take a whole number of days', () => {
  assert.deepEqual(compile({ property: 'close_date', operator: 'last_n_days', value: 7 }),
    { sql: '((t."close_date" between current_date - $1::integer and current_date))', params: [7] });
  assert.equal(compile({ property: 'created_at', operator: 'more_than_n_days_ago', value: 30 }).sql,
    '((t."created_at" < now() - make_interval(days => $1::integer)))');
  assert.throws(() => compile({ property: 'close_date', operator: 'next_n_days', value: 1.5 }), /whole number of days/);
  assert.throws(() => compile({ property: 'amount', operator: 'last_n_days', value: 3 }), /only applies to date/);
});

const companyProps = [prop('country', 'text'), prop('secret', 'text')];
const companies = {
  api_name: 'companies', label_plural: 'Companies', object_type_id: 'pc_0101', id_column: 'pc_0101_id', associates_with: ['deals'], properties: companyProps,
  byName: new Map(companyProps.map((p) => [p.api_name, p]))
} as unknown as ObjectDef;
const ctx: AssociationFilterContext = {
  objects: new Map([['companies', companies]]),
  access: (_o, alias) => `${alias}.owner_ok`,
  isHidden: (p) => p.api_name === 'secret'
};

// associations with companies stored one way only, as default labels are
const oneWay: AssociationFilterContext = { ...ctx, directions: new Map([['pc_0101', { forward: true, reverse: false }]]) };

test('a filter on associated records is an exists over the associations table, with access and the other object\'s property', () => {
  const params: unknown[] = [];
  const sql = compileFilterGroups(obj, [{ filters: [{ property: 'country', operator: 'in', values: ['CA'], association: { object: 'companies', label_id: 'L1' } }] }], params, () => false, 't', oneWay)!;
  assert.equal(sql, '((exists (select 1 from crm.pc_0005 al4 join crm."pc_0101" ar4 on ar4."pc_0101_id" = al4.to_id'
    + ' where al4.from_object_type = $1::text and al4.from_id = t."pc_0100_id" and al4.to_object_type = $2::text and al4.label_id = $3::text'
    + ' and ar4.record_status = \'active\' and ar4.owner_ok and ar4."country" = any ($4::text[]))))');
  assert.deepEqual(params, ['pc_0100', 'pc_0101', 'L1', ['CA']]);
});

test('associations stored both ways (or unknown) are searched in both directions', () => {
  const params: unknown[] = [];
  const sql = compileFilterGroups(obj, [{ filters: [{ property: 'country', operator: 'in', values: ['CA'], association: { object: 'companies' } }] }], params, () => false, 't', ctx)!;
  assert.match(sql, /^\(\(\(exists \(select 1 from crm\.pc_0005 al3 .* on ar3\."pc_0101_id" = al3\.to_id where al3\.from_object_type = \$1::text and al3\.from_id = t\."pc_0100_id" .*ar3\."country" = any \(\$3::text\[\]\)\) or exists \(select 1 from crm\.pc_0005 al4 .* on ar4\."pc_0101_id" = al4\.from_id where al4\.to_object_type = \$1::text and al4\.to_id = t\."pc_0100_id" and al4\.from_object_type = \$2::text .*ar4\."country" = any \(\$4::text\[\]\)\)\)\)\)$/);
  assert.deepEqual(params, ['pc_0100', 'pc_0101', ['CA'], ['CA']]);
});

test('association filters are refused without a context, on objects it cannot be associated with and on hidden properties', () => {
  const f: Filter = { property: 'country', operator: 'has_property', association: { object: 'companies' } };
  assert.throws(() => compileFilterGroups(obj, [{ filters: [f] }], [], () => false), /not supported here/);
  assert.throws(() => compileFilterGroups(obj, [{ filters: [{ ...f, association: { object: 'tickets' } }] }], [], () => false, 't', ctx), /cannot be associated/);
  assert.throws(() => compileFilterGroups(obj, [{ filters: [{ ...f, property: 'secret' }] }], [], () => false, 't', ctx), /unknown property "secret"/);
});

test('property __count on an association filters on how many associated records there are', () => {
  const run = (f: Filter) => {
    const params: unknown[] = [];
    return { sql: compileFilterGroups(obj, [{ filters: [f] }], params, () => false, 't', oneWay)!, params };
  };
  const fromSql = 'from crm.pc_0005 al3 join crm."pc_0101" ar3 on ar3."pc_0101_id" = al3.to_id'
    + ' where al3.from_object_type = $1::text and al3.from_id = t."pc_0100_id" and al3.to_object_type = $2::text'
    + ' and ar3.record_status = \'active\' and ar3.owner_ok';
  assert.equal(run({ property: '__count', operator: 'not_has_property', association: { object: 'companies' } }).sql, `((not exists (select 1 ${fromSql})))`);
  assert.deepEqual(run({ property: '__count', operator: 'gte', value: 2, association: { object: 'companies' } }),
    { sql: `(((select count(distinct u.id) from (select ar3."pc_0101_id" as id ${fromSql}) u) >= $3::integer))`, params: ['pc_0100', 'pc_0101', 2] });
  assert.throws(() => run({ property: '__count', operator: 'contains', value: 'x', association: { object: 'companies' } }), /does not apply/);
  assert.throws(() => run({ property: '__count', operator: 'eq', value: -1, association: { object: 'companies' } }), /whole number/);
});

const contactProps = [prop('name', 'text'), prop('first_name', 'text'), prop('last_name', 'text'), prop('email', 'email'), prop('phone', 'phone'),
  prop('created_at', 'datetime'), prop('updated_at', 'datetime')];
const contacts = (built: string[] | null) => ({
  api_name: 'contacts', object_type_id: 'pc_0010', id_column: 'pc_0010_id', associates_with: [], properties: contactProps,
  byName: new Map(contactProps.map((p) => [p.api_name, p])),
  search_properties: ['name', 'first_name', 'last_name', 'email', 'phone'], search_text_properties: built
} as unknown as ObjectDef);
const all = ['name', 'first_name', 'last_name', 'email', 'phone'];

test('search uses the row_search_text column when it holds every searched property', () => {
  const params: unknown[] = [];
  const q = compileSearch(contacts(all), { query: 'Smit' }, params, () => false);
  assert.match(q.where, /^t\.record_status = \$1 and t\.row_search_text ilike \$2$/);
  assert.deepEqual(params, ['active', '%Smit%']);
  // phone digits are matched too, and each word on its own
  const p2: unknown[] = [];
  const q2 = compileSearch(contacts(all), { query: '(613) 555' }, p2, () => false);
  assert.match(q2.where, /\(t\.row_search_text ilike \$2 or t\.row_search_text like \$3\)/);
  assert.deepEqual(p2, ['active', '%(613) 555%', '%613555%', '%(613)%', '%555%']);
});

test('search ignores repeated spaces, matches words in any order, and allows a typo in longer names', () => {
  const params: unknown[] = [];
  const q = compileSearch(contacts(all), { query: '  Becher   Christopher ' }, params, () => false);
  assert.equal(q.where, 't.record_status = $1 and (t.row_search_text ilike $2 or (t.row_search_text ilike $3 and t.row_search_text ilike $4)'
    + ' or $5 operator(public.<%) t.name)');
  assert.deepEqual(params, ['active', '%Becher Christopher%', '%Becher%', '%Christopher%', 'Becher Christopher']);
  // short queries and digits only stay exact
  const p2: unknown[] = [];
  compileSearch(contacts(all), { query: '55501' }, p2, () => false);
  assert.equal(p2.length, 3);
});

test('search matches each property when the column is missing, stale or holds a hidden property', () => {
  for (const [built, hidden] of [[null, ''], [['name', 'email'], ''], [all, 'email']] as const) {
    const params: unknown[] = [];
    const q = compileSearch(contacts(built as string[] | null), { query: 'smith' }, params, (p) => p.api_name === hidden);
    assert.doesNotMatch(q.where, /row_search_text/);
    assert.match(q.where, /t\."name" ilike \$2/);
    assert.equal(q.where.includes('t."email"'), hidden !== 'email');
  }
});

test('created_at, updated_at and the record id sort without nulls last, so their indexes serve the sort', () => {
  const order = (property: string, direction: 'asc' | 'desc') =>
    compileSearch(contacts(all), { sorts: [{ property, direction }] }, [], () => false).orderBy;
  assert.equal(order('created_at', 'desc'), 't."created_at" desc, t."pc_0010_id" asc');
  assert.equal(order('updated_at', 'desc'), 't."row_updated_at" desc, t."pc_0010_id" asc');
  // equal values run the same way as the sort, so one index serves both directions
  assert.equal(order('name', 'desc'), 't."name" desc nulls last, t."pc_0010_id" desc');
  assert.equal(order('name', 'asc'), 't."name" asc nulls last, t."pc_0010_id" asc');
  assert.equal(order('email', 'asc'), '(t."email" -> 0 ->> \'value\') asc nulls last, t."pc_0010_id" asc');
});

test('a descending page reads the filled values first, the empty ones only when those run out', () => {
  const page = (sorts: { property: string; direction: 'asc' | 'desc' }[]) =>
    pageSql('t.*', 'crm.x', 'pc_0010_id', 'w', compileSearch(contacts(all), { sorts, limit: 50, after: Buffer.from('100').toString('base64url') }, [], () => false)).replace(/\s+/g, ' ');
  assert.equal(page([{ property: 'name', direction: 'desc' }]),
    'with filled as materialized (select t."pc_0010_id" as id from crm.x t where w and t."name" is not null order by t."name" desc, t."pc_0010_id" desc limit 150),'
    + ' empty as materialized (select t."pc_0010_id" as id from crm.x t where w and t."name" is null and (select count(*) from filled) < 150 order by t."pc_0010_id" desc limit 150)'
    + ' select t.* from crm.x t where t."pc_0010_id" in (select id from filled union all select id from empty) order by t."name" desc nulls last, t."pc_0010_id" desc limit 50 offset 100');
  assert.match(page([{ property: 'name', direction: 'desc' }, { property: 'last_name', direction: 'desc' }]),
    /order by t\."name" desc, t\."last_name" desc nulls last, t\."pc_0010_id" asc limit 150\), .* order by t\."last_name" desc nulls last, t\."pc_0010_id" asc limit 150\)/);
  // ascending, never empty, or only the second sort descending: read as is
  for (const sorts of [[{ property: 'name', direction: 'asc' }], [{ property: 'created_at', direction: 'desc' }], [{ property: 'created_at', direction: 'desc' }, { property: 'name', direction: 'desc' }]] as const) {
    assert.match(page([...sorts]), /^select t\.\* from crm\.x t where w order by .* limit 50 offset 100$/);
  }
});

test('email and phone filters use the property index, and the search column first where it can help', () => {
  const run = (property: string, operator: string, value: unknown, built: string[] | null = all, alias = 't') => {
    const params: unknown[] = [];
    const f = Array.isArray(value) ? { property, operator, values: value } : { property, operator, value };
    return { sql: compileFilterGroups(contacts(built), [{ filters: [f] }], params, () => false, alias)!.slice(2, -2), params };
  };
  assert.deepEqual(run('email', 'eq', ' Ana@Acme.com '), { sql: '(t."email" is not null and t."email" @> $1::jsonb)', params: ['[{"value":"ana@acme.com"}]'] });
  assert.equal(run('email', 'neq', 'a@b.co').sql, 'not (t."email" is not null and t."email" @> $1::jsonb)');
  assert.deepEqual(run('email', 'not_in', ['a@b.co']), { sql: 'not (t."email" is not null and t."email" @> any ($1::jsonb[]))', params: [['[{"value":"a@b.co"}]']] });
  const entries = 'exists (select 1 from jsonb_array_elements(t."email") e where e ->> \'value\' ilike $1::text)';
  assert.deepEqual(run('email', 'starts_with', 'a_na'), { sql: entries, params: ['a\\_na%'] });
  assert.deepEqual(run('email', 'starts_with', 'an_ana', all, 'c'),
    { sql: `(c.row_search_text ilike $2::text and ${entries.replace('t."email"', 'c."email"')})`, params: ['an\\_ana%', '%an\\_ana%'] });
  assert.deepEqual(run('phone', 'contains', '(613) 5').params, ['%6135%', '%(613) 5%', '%6135%']);
  // not held by the column, no such column, too short, or negated: the entries alone
  for (const [built, op, v] of [[['name'], 'contains', 'acme'], [null, 'contains', 'acme'], [all, 'contains', 'ac'], [all, 'not_contains', 'acme']] as const) {
    assert.doesNotMatch(run('email', op, v, built as string[] | null).sql, /row_search_text/);
  }
});

test('only searches of one or two letters stop counting early', () => {
  assert.deepEqual(['', '  ', 'a', ' al ', 'é', '👍👍', 'a b', 'ali'].map(isShortQuery), [false, false, true, true, true, true, false, false]);
  assert.equal(isShortQuery(undefined), false);
  assert.equal(countMode('exact'), 'exact');
  assert.throws(() => countMode('all'), /count must be/);
});

test('a hidden first, last or full name takes no part in a search', () => {
  const where = (hidden: string[], props = all) => compileSearch({ ...contacts(props), search_properties: props } as ObjectDef,
    { query: 'Smithson' }, [], (p) => hidden.includes(p.api_name)).where;
  assert.match(where([]), /row_search_text/);
  assert.doesNotMatch(where(['last_name']), /row_search_text|last_name/);
  assert.doesNotMatch(where(['first_name']), /row_search_text|first_name/);
  // the column holds "first last" even when only the first name is a search property
  assert.doesNotMatch(where(['last_name'], ['name', 'first_name']), /row_search_text|last_name/);
  assert.match(where([], ['name', 'first_name']), /row_search_text/);
  assert.doesNotMatch(where(['name']), /t\.name|"name"/);
  assert.match(where(['name', 'first_name'], ['name', 'first_name']), /false/);
});
