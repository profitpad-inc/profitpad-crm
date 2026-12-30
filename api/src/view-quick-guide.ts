// The overview of view_guide: one answer with what nearly every custom view
// needs (views-guide.ts adds the objects it is about and the views there are).
// An AI reads it once and again with every step it takes, so each line has to
// earn its place: what only some views need stays in the other topics. Timed
// with new subagents, see scripts/stress/VIEW_SPEED_AUDIT.md.

// The two examples below are saved as real views in views-compile.test.ts.
export const LIST_SOURCE = `import { useQuery, useParams, setParams, useMe, openRecord, Page, Table, Select, Button, Row, RecordLink, Badge, formatNumber } from '@pcrm/view';

const PAGE = 100;

export default function OpenTickets() {
  const me = useMe();
  const { owner = me.id, limit = String(PAGE) } = useParams();
  const list = useQuery('tickets', { owner, limit: Number(limit) });
  const total = useQuery('total', { owner }, { hold: false });
  const owners = useQuery('owners', {}, { hold: false });
  const n = total.data[0]?.n;
  return (
    <Page title="Open tickets" subtitle={'Waiting longest first' + (n === undefined ? '' : ' · ' + formatNumber(n) + ' tickets')}
      actions={<Select small value={owner} onChange={(v) => setParams({ owner: v === me.id ? '' : v, limit: '' })} style={{ minWidth: 160 }}
        options={[{ value: me.id, label: 'My tickets' }, { value: 'all', label: 'Everyone' }, ...owners.data.filter((o) => o.id !== me.id).map((o) => ({ value: o.id, label: o.name }))]} />}>
      <Table rows={list.data} loading={list.loading} error={list.error} onRowClick={(r) => openRecord('tickets', r.id)}
        empty="No open tickets here. Pick another person above."
        columns={[
          { key: 'name', label: 'Ticket', render: (r) => <RecordLink object="tickets" id={r.id}>{r.name}</RecordLink> },
          { key: 'contact', label: 'Contact' },
          { key: 'phone', label: 'Phone', format: 'phone' },
          { key: 'priority', label: 'Priority', render: (r) => r.priority && <Badge tone={r.priority_value === 'high' ? 'danger' : 'muted'}>{r.priority}</Badge>, sortValue: (r) => r.priority },
          { key: 'created_at', label: 'Opened', format: 'date' },
          { key: 'owner', label: 'Owner' }
        ]} />
      {list.data.length >= Number(limit) && Number(limit) < 5000 && <Row><Button small onClick={() => setParams({ limit: String(Number(limit) + PAGE) })}>Show more</Button></Row>}
    </Page>
  );
}`;
export const LIST_QUERIES = {
  tickets: {
    sql: "with p as materialized (select pc_0013_id as id, created_at from tickets where (:owner = 'all' or owner = :owner) and stage is distinct from 'closed' order by created_at, pc_0013_id limit :limit) select p.id, t.name, t.priority as priority_value, t.priority__label as priority, t.owner__label as owner, p.created_at, c.contact, c.phone from p join tickets t on t.pc_0013_id = p.id left join lateral (select ct.name as contact, ct.phone from associations a join contacts ct on ct.pc_0010_id = a.other_record_id where a.object = 'tickets' and a.other_object = 'contacts' and a.record_id = p.id order by ct.name, ct.pc_0010_id limit 1) c on true order by p.created_at, p.id",
    params: { owner: 'text', limit: 'number' }
  },
  total: { sql: "select count(*) as n from tickets where (:owner = 'all' or owner = :owner) and stage is distinct from 'closed'", params: { owner: 'text' } },
  owners: { sql: "select pc_0000_id as id, name from users where status = 'active' order by name" }
};
export const REPORT_SOURCE = `import { useMemo } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer } from 'recharts';
import { useQuery, useParams, setParams, Page, Grid, Stat, Card, Table, Select, ErrorBox, chartColors, formatNumber, formatPercent } from '@pcrm/view';

// this one opens on 12 months because it is a trend by month; without a trend, open on '30d'
const PERIODS = [{ value: '30d', label: 'Last 30 days' }, { value: '12m', label: 'Last 12 months' }, { value: 'all', label: 'All time' }];
const day = (d: Date) => d.toLocaleDateString('en-CA'); // the viewer's day
function since(period: string) {
  const d = new Date();
  if (period === 'all') return '1900-01-01';
  return day(period === '12m' ? new Date(d.getFullYear(), d.getMonth() - 11, 1) : new Date(d.getFullYear(), d.getMonth(), d.getDate() - 29));
}

export default function TicketVolume() {
  const { period = '12m' } = useParams();
  const q = useQuery('grouped', { since: since(period) });
  const { months, people, total, closed } = useMemo(() => {
    const months = new Map(), people = new Map();
    let total = 0, closed = 0;
    for (const r of q.data) {
      total += r.n; closed += r.closed;
      months.set(r.month, (months.get(r.month) ?? 0) + r.n);
      const p = people.get(r.owner) ?? { id: r.owner ?? 'none', name: r.owner_name ?? 'No owner', n: 0, closed: 0 };
      p.n += r.n; p.closed += r.closed;
      people.set(r.owner, p);
    }
    return { total, closed, months: [...months].map(([month, n]) => ({ month, n })).sort((a, b) => a.month.localeCompare(b.month)), people: [...people.values()].sort((a, b) => b.n - a.n) };
  }, [q.data]);
  const label = PERIODS.find((p) => p.value === period)?.label;
  return (
    <Page title="Ticket volume" subtitle={label + ', by the day a ticket was opened'} actions={<Select small value={period} onChange={(v) => setParams({ period: v === '12m' ? '' : v })} options={PERIODS} />}>
      {q.error && <ErrorBox error={q.error} />}
      <Grid columns={3}>
        <Stat label="Opened" value={formatNumber(total)} />
        <Stat label="Closed of those" value={formatNumber(closed)} />
        <Stat label="Share closed" value={total ? formatPercent(closed / total) : '--'} />
      </Grid>
      <Card title="Opened per month">
        <ResponsiveContainer width="100%" height={240}>
          <BarChart data={months}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="month" fontSize={12} /><YAxis fontSize={12} allowDecimals={false} />
            <Tooltip formatter={(v) => formatNumber(v)} />
            <Bar dataKey="n" name="Tickets" fill={chartColors[0]} radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </Card>
      <Table rows={people} loading={q.loading} columns={[
        { key: 'name', label: 'Owner' }, { key: 'n', label: 'Opened', align: 'right', format: 'number' }, { key: 'closed', label: 'Closed', align: 'right', format: 'number' }]} />
    </Page>
  );
}`;
export const REPORT_QUERIES = {
  grouped: {
    sql: "with g as materialized (select date_trunc('month', created_at)::date as month, owner, count(*) as n, count(*) filter (where stage = 'closed') as closed from tickets where created_at >= :since::date group by 1, 2) select to_char(g.month, 'YYYY-MM') as month, g.owner, u.name as owner_name, g.n, g.closed from g left join users u on u.pc_0000_id = g.owner order by g.month",
    params: { since: 'date' }
  }
};

// Checked against a million records: the short way gives the same rows in the
// same order as the full one.
export const LAST_SQL = `with near as materialized (select pc_0011_id as id, created_at from companies where (:owner = 'all' or owner = :owner) order by created_at, pc_0011_id limit 300),
 none as materialized (select id, created_at from near where not exists (select 1 from associations a join associations b on b.object = 'contacts' and b.other_object = 'emails' and b.record_id = a.other_record_id join emails e on e.pc_0031_id = b.other_record_id where a.object = 'companies' and a.other_object = 'contacts' and a.record_id = near.id and e.sent_at <= now()) order by created_at, id limit :limit),
 d as materialized (select pc_0011_id as id, created_at from companies where (:owner = 'all' or owner = :owner)),
 cc as materialized (select record_id as company_id, other_record_id as contact_id from associations where object_type_id = 'pc_0011' and other_object_type_id = 'pc_0010'),
 l as materialized (select a.record_id as contact_id, max(e.sent_at) as last_at from associations a join emails e on e.pc_0031_id = a.other_record_id where a.object_type_id = 'pc_0010' and a.other_object_type_id = 'pc_0031' and e.sent_at <= now() group by 1),
 k as materialized (select cc.company_id, max(l.last_at) as last_at from cc join l on l.contact_id = cc.contact_id group by 1),
 every as materialized (select d.id, d.created_at, k.last_at from d left join k on k.company_id = d.id where (select count(*) from none) < :limit order by k.last_at nulls first, d.created_at, d.id limit :limit),
 p as materialized (select id, created_at, null::timestamptz as last_at from none where (select count(*) from none) = :limit union all select id, created_at, last_at from every)
 select p.id, c.name, c.owner__label as owner, p.last_at from p join companies c on c.pc_0011_id = p.id order by p.last_at nulls first, p.created_at, p.id`;

const queriesText = (q: object) => JSON.stringify(q, null, 1);

export const QUICK_GUIDE = `# Custom views

A custom view is a page in the CRM: one TSX module plus named, read-only SQL queries. This page has all that most views need, with the data of the objects you named at the end. Read another topic only when it says so: every topic you read makes the build slower.

## The way to build one: about four calls
1. This guide, with object naming every object the view reads ("deals,contacts,calls").
2. try_view_query with queries: every query of the page in one call, each with its heaviest values. Do not explore the data first (the schema below has the values); look only at what decides something you cannot know.
3. create_view with source, queries, icon, description, audience ("everyone" when it is for the team or salespeople, else admins) and check_params (the heaviest choices the page offers, such as everyone or all time). It opens the saved view at every screen size and answers with pictures, times, errors and what does not fit.
4. Only if something is wrong there: one save_view_draft with all the fixes (edits for the code, set_queries for queries). It checks again. Then stop and reply with the draft_url.
Do not polish what already works: no second look at a view whose check is clean. Build what was asked and a choice of person or period: no further tabs, filters, tiles or splits of your own, above all none that needs a slow query. Mention the idea in your reply instead. Never publish unless asked.

## Opening fast
People wait for the page every time. It stays blank until every query it starts with has answered, except those with { hold: false }. So:
- The rows or numbers the page is about come first, within 0.2 s. Counts, totals and lists for dropdowns that are not free follow with useQuery(name, params, { hold: false }) (leave a blank until they are there).
- It opens on the cheap choice that is also the useful one: the viewer's own records, and the last 30 days for a report that adds up results (by industry, by source, by person). Only a page about change over time opens on more (12 weeks by week, 12 months by month). Everyone, 12 months and all time are choices, under 0.5 s each.
- Counts beside a list use the object's own columns. One that needs associations ("never called") makes everything on the page slower: only when asked for.
- Totals, a chart and a table over the same records are one grouped query, added up on the page (example 2).
- Never pay for speed with what was asked: the order, the filter and the records that count stay as the user said. A slower query that is right is better than a fast one that answers something else.
- If one real change does not bring a slow query under its limit, leave it when it is under 0.5 s. Above that read topic sql, "Fast queries".

## SQL that is fast at a million records
One SELECT or WITH per query, reading the objects as tables. Params are :name, declared with a type (text, number, date, datetime, boolean); :me is the viewer's user id. No comments, no semicolon, no select *. At most 5000 rows and 10 s.
- A dropdown column holds the api_value; <name>__label is what people read (multi-value ones are arrays). owner is a user id, owner__label the name. Filter on the value, show the label.
- The id column is <code>_id (pc_0010_id for contacts): select it "as id". End every order by before a limit with it.
- Pick first, look up after: a "with p as materialized (select id and sort columns ... order by ... limit 100)" on the object's own columns, then labels, contacts, companies or the last call for those rows only (example 1). Repeat the order by at the end; no row_number() or count(*) over () before the limit.
- Associations: one table for all pairs, seen from both sides. For the rows you show: "from associations a join contacts ct on ct.pc_0010_id = a.other_record_id where a.object = 'deals' and a.other_object = 'contacts' and a.record_id = p.id". Always filter object and other_object.
- For thousands of records (a total, a chart, a sort by something associated), never look up one by one: read each list once and join them, filtered by the codes object_type_id and other_object_type_id, as cc, l and k do in example 3. Associations and the records at their end go in one with, grouped there, carrying ids and max(date) only.
- A report over a period follows associations from its own records while they are few, and reads the list once when they are many. With d holding the period's records: "pairs as materialized (select a.record_id as deal_id, a.other_record_id as company_id from d join associations a on a.record_id = d.id and a.object = 'deals' and a.other_object = 'companies' where (select count(*) from d) <= 5000 union all select record_id, other_record_id from associations where object_type_id = 'pc_0012' and other_object_type_id = 'pc_0011' and (select count(*) from d) > 5000)", then min(company_id) per deal, so a deal with two companies counts once.
- A list sorted by when something last happened (longest without a call first): copy example 3, which opens at once because those with nothing come first. That is the order asked for, so the page opens on it even when they fill the first pages. When they are most of the list, one second choice ("Contacted before", every without near and none, "where k.last_at is not null") is worth having; it may take 0.5 s, and needs no more tuning. For the newest first, take l, k and every without near and none.
- A list that leaves out records by something associated ("without a call", "no reply since"): take the first 300 by the object's own order, look up only those, keep what passes, limit 100. When that gives fewer than 100, run the full query (a second one, with enabled). Its exact total is a query of its own with hold: false.
- Filters on plain columns: "(status is null or status = 'x')", never coalesce(status, 'x') = 'x'. "Not x" must keep empty ones: is distinct from.
- Group by plain columns (the api_value, date_trunc) and join labels to the few grouped rows. No array_agg(... order by ...) or distinct on over all records: take max(date).
- Search: ilike '%' || :q || '%', from 3 characters, with debounce. Find the matches in a with of their own (id and sort column, no limit), then sort and limit in the next one.
- Stages: never write closed_won and the like. Open: "stage in (select api_value from property_options where object_type_id = 'pc_0012' and property = 'stage' and not is_closed)"; won: "and is_won".
- Money: sum(amount_base) on deals, quotes, invoices, orders and carts is in the base currency ("select code from currencies where is_base"). A row shows amount with its own currency: select currency as amount_currency for format 'money'.
- Won in a period: by close_date, never later than today. Pass the viewer's today and the period's first day as params.
- Meetings are calls with call_type 'meeting'. Planned ones have a later started_at, and cancelled ones and no-shows a status of their own, so filter status = 'completed' for what took place.

## The code
Imports: react, recharts and @pcrm/view, nothing else. export default the page. No fetch, no localStorage.
- useQuery(name, params?, { enabled?, hold? }) gives { data, loading, error, refresh }; data is [] at first. Numbers are numbers, dates "YYYY-MM-DD", datetimes ISO text.
- useParams() reads the address, setParams({ key: value }) changes it ('' removes one): keep every filter, tab and Show more there. Text only. useMe() gives { id, name }.
- openRecord('deals', id): the CRM's side panel, for every row click. navigate('/view/#slug') opens another view.
- <Page title subtitle actions>, <Grid columns={2|3|4}>, <Stack>, <Row>, <Card title subtitle actions>, <Stat label value hint tone="money"|"danger">, <Tabs tabs={[{ key, label, count }]} value onChange>, <Badge tone="primary"|"money"|"danger"|"warning"|"muted">, <Empty>, <Loading>, <ErrorBox error>.
- <Table rows columns loading error empty onRowClick>: sorts, freezes its header and becomes cards on phones by itself (first column the title, then the first five that have a value). column: { key, label, align, format: 'date'|'datetime'|'phone'|'email'|'number'|'money'|'percent', render(row), sortValue(row), wrap, width, card: false }. Sorting is over the rows it has: with more rows in the CRM than shown, set sortable={false} or say what the list is sorted by.
- <Select small value onChange options={[{ value, label }]}>, <TextInput small type="search" value onChange debounce={300} placeholder>, <DateInput value onChange>, <Button small variant="primary" onClick>. Never a raw select or date input.
- formatNumber, formatMoney(v, currency), formatPercent(0.25), formatDate, formatDateTime, formatMonth('2026-07'), formatRelative, formatCompact, formatPhone, chartColors[0..7].
- Charts: in <ResponsiveContainer width="100%" height={240}>; axes format months, dates and numbers themselves, money needs tickFormatter={formatCompact} and a Tooltip formatter. A bar chart of names is layout="vertical" with a YAxis width of about 120.

## How it should look
- The name the user gave is the title; the subtitle says what is in it, the period and the order. Filters small, in Page actions. At most 4 Stat tiles, then the main chart or table at full width. 3 to 7 columns.
- Every number about results has a period, with a Select. Lists by owner open on "mine", with Everyone and each person. Every row opens its record. Records without an owner count under "No owner".
- Plain words, sentence case, property labels, never api names. Empty: say what is empty and what to do. Color only for meaning. Whole units in headline money.
- Phones: nothing wider than the screen (minWidth: 'min(320px, 100%)'), Row for buttons.

## Example 1: a list to work through
\`\`\`tsx
${LIST_SOURCE}
\`\`\`
queries: ${queriesText(LIST_QUERIES)}

## Example 2: a report from one grouped query
\`\`\`tsx
${REPORT_SOURCE}
\`\`\`
queries: ${queriesText(REPORT_QUERIES)}

## Example 3: a list sorted by when something last happened
Companies whose contacts were longest without an email. near and none answer at once when 100 of the first 300 have none at all; otherwise cc to every read each list once. Type, name and phone of what was last come in the last select, looked up for the rows shown. The count beside it is a query of its own, as in example 1.
\`\`\`sql
${LAST_SQL}
\`\`\`

## Other topics, only when the view needs them
- workflow: changing, publishing, archiving a view, menus, who sees it, what views cannot do.
- runtime: changing records, files, automations, printing, exports, saved settings, views that fill the screen.
- ui_kit: side panels of your own, forms, boards (<Kanban>), emails and texts of a record, advanced filters, pickers, code and markdown.
- design: dashboards, forms and saving, side panels, phones in depth. styling: colors and spacing.
- sql: "Fast queries" in full, every function allowed, when a dropdown changed, property history, searches that pick one record, currencies.
- schema: all objects, or one with every description. examples: finished views to copy (a record page, a table that edits, a board, a dashboard, a scored form).
- outside_services, outside_code, properties, document_templates, landing_pages.`;
