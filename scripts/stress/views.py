#!/usr/bin/python3
"""The custom views of the stress test: 7 reports and 7 pages salespeople work from.

  PCRM_API_KEY=... PCRM_API_URL=https://... /usr/bin/python3 views.py          # creates and publishes them
  PCRM_API_KEY=... PCRM_API_URL=https://... /usr/bin/python3 views.py check    # runs every query once and prints its time

The key needs the read, write and schema scopes. Every slug starts with "stress-"; only admins see them, and they are not
added to anyone's menu. A view that is already there is left alone. cleanup.sql removes them. http_bench.py opens them
the way a browser does (PCRM_MIX=full).
"""
import json, os, sys, time, urllib.error, urllib.request

# ---- pieces the queries share ------------------------------------------------

OPEN = "left join property_options o on o.object_type_id = 'pc_0012' and o.property = 'stage' and o.api_value = d.stage where not coalesce(o.is_closed, false)"
WON = "join property_options o on o.object_type_id = 'pc_0012' and o.property = 'stage' and o.api_value = d.stage and o.is_won where true"
REPS = "select pc_0000_id as id, name from users where status = 'active' order by name"


def company_of(obj, rid):
    return (f"(select c.name from associations a join companies c on c.pc_0011_id = a.other_record_id "
            f"where a.object = '{obj}' and a.other_object = 'companies' and a.record_id = {rid} limit 1)")


def contact_of(obj, rid, col):
    return (f"(select ct.{col} from associations a join contacts ct on ct.pc_0010_id = a.other_record_id "
            f"where a.object = '{obj}' and a.other_object = 'contacts' and a.record_id = {rid} limit 1)")


# the last call or meeting of one contact. Lookups through associations are written as one subquery per row of an already
# limited, materialized list: joining the associations of a whole object at once can take minutes
def last_call(contact):
    return (f"(select max(k.started_at) from associations a join calls k on k.pc_0030_id = a.other_record_id "
            f"where a.object = 'contacts' and a.other_object = 'calls' and a.record_id = {contact})")


DAYS = {'days': 'number'}
OWNER = {'owner': 'text'}
SINCE = "now() - make_interval(days => :days::int)"

# col: (key, label, format or None). kind "report" has a period picker, "sales" a salesperson picker.
# stats: (label, column of the "totals" query, "number" | "money" | "percent"). chart: (query, x, [(column, label)], "bar" | "line")
# table: (query, title, columns, object its rows open)
VIEWS = [
    dict(slug='stress-pipeline', name='Pipeline by stage', kind='report', icon='chart-column',
         description='Open deals by stage, with the biggest ones.',
         queries={
             'totals': f"select count(*) as deals, sum(d.amount_base) as value, avg(d.amount_base) as average from deals d {OPEN}",
             'chart': f"select coalesce(max(o.label), d.stage) as stage, count(*) as deals, sum(d.amount_base) as value from deals d {OPEN} group by d.stage, o.display_order order by o.display_order",
             'rows': f"select d.pc_0012_id as id, d.name, d.stage__label as stage, d.amount, d.currency as amount_currency, d.close_date, d.owner__label as owner, {company_of('deals', 'd.pc_0012_id')} as company from deals d {OPEN} order by d.amount_base desc nulls last limit 50"},
         stats=[('Open deals', 'deals', 'number'), ('Total value', 'value', 'money'), ('Average deal', 'average', 'money')],
         chart=('chart', 'stage', [('value', 'Value')], 'bar'),
         table=('rows', 'Top 50 by amount', [('name', 'Deal', None), ('company', 'Company', None), ('stage', 'Stage', None), ('amount', 'Amount', 'money'), ('close_date', 'Close date', 'date'), ('owner', 'Owner', None)], 'deals')),
    dict(slug='stress-won-by-month', name='Won deals by month', kind='report', icon='trophy', description='What was won each month, and by whom.',
         queries={
             'totals': {'sql': f"select count(*) as deals, sum(d.amount_base) as value, avg(d.amount_base) as average from deals d {WON} and d.close_date between ({SINCE})::date and now()::date", 'params': DAYS},
             'chart': {'sql': f"select to_char(date_trunc('month', d.close_date), 'YYYY-MM') as month, sum(d.amount_base) as value, count(*) as deals from deals d {WON} and d.close_date between ({SINCE})::date and now()::date group by 1 order by 1", 'params': DAYS},
             'rows': {'sql': f"select d.owner as id, max(d.owner__label) as owner, count(*) as deals, sum(d.amount_base) as value from deals d {WON} and d.close_date between ({SINCE})::date and now()::date group by d.owner order by 4 desc nulls last", 'params': DAYS}},
         stats=[('Won deals', 'deals', 'number'), ('Won value', 'value', 'money'), ('Average deal', 'average', 'money')],
         chart=('chart', 'month', [('value', 'Won')], 'line'),
         table=('rows', 'By salesperson', [('owner', 'Salesperson', None), ('deals', 'Deals', 'number'), ('value', 'Won', 'money')], None)),
    dict(slug='stress-leaderboard', name='Sales leaderboard', kind='report', icon='medal', description='Calls, meetings, emails and texts by salesperson.',
         queries={
             'totals': {'sql': f"select count(*) filter (where call_type = 'call') as calls, count(*) filter (where call_type = 'meeting') as meetings, sum(duration_seconds) / 3600 as hours from calls where started_at >= {SINCE}", 'params': DAYS},
             'rows': {'sql': f"with k as (select owner, count(*) filter (where call_type = 'call') as calls, count(*) filter (where call_type = 'meeting') as meetings from calls where started_at >= {SINCE} group by owner), e as (select owner, count(*) as emails from emails where direction = 'outbound' and sent_at >= {SINCE} group by owner), s as (select owner, count(*) as texts from sms_messages where direction = 'outbound' and sent_at >= {SINCE} group by owner) select u.pc_0000_id as id, u.name as rep, coalesce(k.calls, 0) as calls, coalesce(k.meetings, 0) as meetings, coalesce(e.emails, 0) as emails, coalesce(s.texts, 0) as texts from users u left join k on k.owner = u.pc_0000_id left join e on e.owner = u.pc_0000_id left join s on s.owner = u.pc_0000_id where u.status = 'active' order by 3 desc", 'params': DAYS}},
         stats=[('Calls', 'calls', 'number'), ('Meetings', 'meetings', 'number'), ('Hours talked', 'hours', 'number')],
         chart=('rows', 'rep', [('calls', 'Calls'), ('meetings', 'Meetings'), ('emails', 'Emails')], 'bar'),
         table=('rows', 'By salesperson', [('rep', 'Salesperson', None), ('calls', 'Calls', 'number'), ('meetings', 'Meetings', 'number'), ('emails', 'Emails sent', 'number'), ('texts', 'Texts sent', 'number')], None)),
    dict(slug='stress-activity-trend', name='Activity by week', kind='report', icon='activity', description='Calls and emails each week, and how calls ended.',
         queries={
             'totals': {'sql': f"select count(*) as calls, count(*) filter (where call_outcome = 'answered') as answered, avg(duration_seconds) / 60 as minutes from calls where call_type = 'call' and started_at >= {SINCE}", 'params': DAYS},
             'chart': {'sql': f"with k as (select date_trunc('week', started_at)::date as week, count(*) as calls from calls where started_at >= {SINCE} group by 1), e as (select date_trunc('week', sent_at)::date as week, count(*) as emails from emails where sent_at >= {SINCE} group by 1) select coalesce(k.week, e.week) as week, k.calls, e.emails from k full join e on e.week = k.week order by 1", 'params': DAYS},
             'rows': {'sql': f"select coalesce(call_outcome, 'none') as id, coalesce(max(call_outcome__label), 'No outcome') as outcome, count(*) as calls, avg(duration_seconds) / 60 as minutes from calls where call_type = 'call' and started_at >= {SINCE} group by call_outcome order by 3 desc", 'params': DAYS}},
         stats=[('Calls', 'calls', 'number'), ('Answered', 'answered', 'number'), ('Average minutes', 'minutes', 'number')],
         chart=('chart', 'week', [('calls', 'Calls and meetings'), ('emails', 'Emails')], 'line'),
         table=('rows', 'How calls ended', [('outcome', 'Outcome', None), ('calls', 'Calls', 'number'), ('minutes', 'Average minutes', 'number')], None)),
    dict(slug='stress-email-results', name='Email results', kind='report', icon='mail', description='Emails sent, delivered and opened.',
         queries={
             'totals': {'sql': f"select count(*) as sent, count(delivered_at)::numeric / nullif(count(*), 0) as delivered, count(first_opened_at)::numeric / nullif(count(delivered_at), 0) as opened from emails where direction = 'outbound' and sent_at >= {SINCE}", 'params': DAYS},
             'chart': {'sql': f"select to_char(date_trunc('month', sent_at), 'YYYY-MM') as month, count(*) as sent, count(first_opened_at) as opened from emails where direction = 'outbound' and sent_at >= {SINCE} group by 1 order by 1", 'params': DAYS},
             'rows': {'sql': f"select subject as id, subject, count(*) as sent, count(first_opened_at)::numeric / nullif(count(delivered_at), 0) as opened from emails where direction = 'outbound' and sent_at >= {SINCE} group by subject order by 3 desc limit 50", 'params': DAYS}},
         stats=[('Sent', 'sent', 'number'), ('Delivered', 'delivered', 'percent'), ('Opened', 'opened', 'percent')],
         chart=('chart', 'month', [('sent', 'Sent'), ('opened', 'Opened')], 'bar'),
         table=('rows', 'Top 50 subjects by number sent', [('subject', 'Subject', None), ('sent', 'Sent', 'number'), ('opened', 'Opened', 'percent')], None)),
    dict(slug='stress-lead-sources', name='Lead sources', kind='report', icon='funnel', description='Where new contacts come from, and how many became customers.',
         queries={
             'totals': {'sql': f"select count(*) as contacts, count(*) filter (where lifecycle_stage = 'customer') as customers, count(*) filter (where lifecycle_stage = 'customer')::numeric / nullif(count(*), 0) as rate from contacts where created_at >= {SINCE}", 'params': DAYS},
             'rows': {'sql': f"select coalesce(contact_source, 'none') as id, coalesce(max(contact_source__label), 'No source') as source, count(*) as contacts, count(*) filter (where lifecycle_stage = 'customer') as customers, count(*) filter (where lifecycle_stage = 'customer')::numeric / nullif(count(*), 0) as rate from contacts where created_at >= {SINCE} group by contact_source order by 3 desc", 'params': DAYS}},
         stats=[('New contacts', 'contacts', 'number'), ('Customers', 'customers', 'number'), ('Became customers', 'rate', 'percent')],
         chart=('rows', 'source', [('contacts', 'Contacts'), ('customers', 'Customers')], 'bar'),
         table=('rows', 'By source', [('source', 'Source', None), ('contacts', 'Contacts', 'number'), ('customers', 'Customers', 'number'), ('rate', 'Became customers', 'percent')], None)),
    dict(slug='stress-industries', name='Revenue by industry', kind='report', icon='factory', description='Won deals by the industry of the company they are with.',
         queries={
             'totals': "select count(*) as companies, avg(employee_count) as employees, avg(annual_revenue) as revenue from companies",
             'rows': {'sql': f"with d as materialized (select d.pc_0012_id as id, d.amount_base from deals d {WON} and d.close_date >= ({SINCE})::date), a as materialized (select record_id, min(other_record_id) as company from associations where object = 'deals' and other_object = 'companies' group by record_id), c as materialized (select pc_0011_id as id, industry from companies) select coalesce(c.industry, 'none') as id, coalesce(c.industry, 'No industry') as industry, count(distinct c.id) as companies, count(*) as deals, sum(d.amount_base) as value from d join a on a.record_id = d.id join c on c.id = a.company group by c.industry order by 5 desc nulls last", 'params': DAYS}},
         stats=[('Companies', 'companies', 'number'), ('Average employees', 'employees', 'number'), ('Average revenue', 'revenue', 'money')],
         chart=('rows', 'industry', [('value', 'Won')], 'bar'),
         table=('rows', 'By industry', [('industry', 'Industry', None), ('companies', 'Companies', 'number'), ('deals', 'Won deals', 'number'), ('value', 'Won', 'money')], None)),

    dict(slug='stress-my-day', name='My day', kind='sales', icon='sun', description='The tasks due by the end of today.',
         queries={
             'totals': {'sql': "select count(*) as open, count(*) filter (where due_at < now()) as overdue, count(*) filter (where priority = 'high') as high from tasks where owner = :owner and status <> 'completed'", 'params': OWNER},
             'rows': {'sql': f"select t.pc_0033_id as id, t.name, t.priority__label as priority, t.due_at, t.status__label as status, {contact_of('tasks', 't.pc_0033_id', 'name')} as contact, {contact_of('tasks', 't.pc_0033_id', 'phone')} as phone from tasks t where t.owner = :owner and t.status <> 'completed' and t.due_at < date_trunc('day', now()) + interval '1 day' order by t.due_at limit 100", 'params': OWNER}},
         stats=[('Open tasks', 'open', 'number'), ('Overdue', 'overdue', 'number'), ('High priority', 'high', 'number')], chart=None,
         table=('rows', 'Due today or overdue, oldest first', [('name', 'Task', None), ('contact', 'Contact', None), ('phone', 'Phone', 'phone'), ('priority', 'Priority', None), ('due_at', 'Due', 'datetime'), ('status', 'Status', None)], 'tasks')),
    dict(slug='stress-my-pipeline', name='My pipeline', kind='sales', icon='briefcase', description='Your open deals, soonest close date first.',
         queries={
             'totals': {'sql': f"select count(*) as deals, sum(d.amount_base) as value, count(*) filter (where d.close_date < now()::date) as late from deals d {OPEN} and d.owner = :owner", 'params': OWNER},
             'chart': {'sql': f"select coalesce(max(o.label), d.stage) as stage, sum(d.amount_base) as value from deals d {OPEN} and d.owner = :owner group by d.stage, o.display_order order by o.display_order", 'params': OWNER},
             'rows': {'sql': f"select d.pc_0012_id as id, d.name, d.stage__label as stage, d.amount, d.currency as amount_currency, d.close_date, {company_of('deals', 'd.pc_0012_id')} as company from deals d {OPEN} and d.owner = :owner and d.close_date >= now()::date order by d.close_date, d.pc_0012_id limit 100", 'params': OWNER}},
         stats=[('Open deals', 'deals', 'number'), ('Total value', 'value', 'money'), ('Past their close date', 'late', 'number')],
         chart=('chart', 'stage', [('value', 'Value')], 'bar'),
         table=('rows', 'Next 100 to close', [('name', 'Deal', None), ('company', 'Company', None), ('stage', 'Stage', None), ('amount', 'Amount', 'money'), ('close_date', 'Close date', 'date')], 'deals')),
    dict(slug='stress-call-list', name='Call list', kind='sales', icon='phone', description='Leads with a phone number, newest first.',
         queries={
             'totals': {'sql': "select count(*) as leads, count(*) filter (where lifecycle_stage = 'sql') as qualified from contacts where owner = :owner and lifecycle_stage in ('lead', 'mql', 'sql')", 'params': OWNER},
             'rows': {'sql': f"with p as materialized (select pc_0010_id as id, name, phone, job_title, address_city, lifecycle_stage__label as stage, created_at from contacts where owner = :owner and lifecycle_stage in ('lead', 'mql', 'sql') and phone is not null order by created_at desc limit 100) select p.*, {last_call('p.id')} as last_call from p order by p.created_at desc", 'params': OWNER}},
         stats=[('Leads', 'leads', 'number'), ('Sales qualified', 'qualified', 'number')], chart=None,
         table=('rows', 'Newest 100 leads', [('name', 'Name', None), ('phone', 'Phone', 'phone'), ('job_title', 'Job title', None), ('address_city', 'City', None), ('stage', 'Stage', None), ('last_call', 'Last call', 'datetime')], 'contacts')),
    dict(slug='stress-stale-deals', name='Deals going quiet', kind='sales', icon='hourglass', description='Open deals past their close date, with the last time anyone met or called the contact.',
         queries={
             'totals': {'sql': f"select count(*) as deals, sum(d.amount_base) as value from deals d {OPEN} and d.owner = :owner and d.close_date < now()::date", 'params': OWNER},
             'rows': {'sql': f"with p as materialized (select d.pc_0012_id as id, d.name, d.stage__label as stage, d.amount, d.currency as amount_currency, d.close_date from deals d {OPEN} and d.owner = :owner and d.close_date < now()::date order by d.amount_base desc nulls last limit 50), c as materialized (select p.*, {contact_of('deals', 'p.id', 'pc_0010_id')} as contact from p) select c.id, c.name, c.stage, c.amount, c.amount_currency, c.close_date, {last_call('c.contact')} as last_contact from c order by c.amount desc nulls last", 'params': OWNER}},
         stats=[('Deals', 'deals', 'number'), ('Value at risk', 'value', 'money')], chart=None,
         table=('rows', 'Biggest 50', [('name', 'Deal', None), ('stage', 'Stage', None), ('amount', 'Amount', 'money'), ('close_date', 'Close date', 'date'), ('last_contact', 'Last call or meeting', 'datetime')], 'deals')),
    dict(slug='stress-warm-emails', name='Opened but not called', kind='sales', icon='mail-open', description='Contacts who opened your email in the last 60 days and have not had a call since.',
         queries={
             'totals': {'sql': "select count(*) as opened from emails where owner = :owner and direction = 'outbound' and first_opened_at > now() - interval '60 days'", 'params': OWNER},
             'rows': {'sql': f"with e as materialized (select pc_0031_id as id, subject, first_opened_at, open_count from emails where owner = :owner and direction = 'outbound' and first_opened_at > now() - interval '60 days' order by first_opened_at desc limit 200), c as materialized (select e.*, {contact_of('emails', 'e.id', 'pc_0010_id')} as contact from e), k as materialized (select c.*, {last_call('c.contact')} as last_call from c) select k.id, ct.name, ct.phone, k.subject, k.first_opened_at, k.open_count from k join contacts ct on ct.pc_0010_id = k.contact where k.last_call is null or k.last_call < k.first_opened_at order by k.first_opened_at desc", 'params': OWNER}},
         stats=[('Emails opened', 'opened', 'number')], chart=None,
         table=('rows', 'Latest opens first', [('name', 'Contact', None), ('phone', 'Phone', 'phone'), ('subject', 'Email', None), ('first_opened_at', 'Opened', 'datetime'), ('open_count', 'Times', 'number')], None)),
    dict(slug='stress-meetings', name='My recent meetings', kind='sales', icon='calendar', description='Your meetings in the last 30 days and who they were with.',
         queries={
             'totals': {'sql': "select count(*) as meetings, count(*) filter (where status = 'no_show') as no_shows, avg(duration_seconds) / 60 as minutes from calls where owner = :owner and call_type = 'meeting' and started_at > now() - interval '30 days'", 'params': OWNER},
             'rows': {'sql': f"with p as materialized (select pc_0030_id as id, name, started_at, status__label as status, meeting_platform__label as platform, duration_seconds / 60 as minutes from calls where owner = :owner and call_type = 'meeting' and started_at > now() - interval '30 days' order by started_at desc limit 100) select p.*, {contact_of('calls', 'p.id', 'name')} as contact, {company_of('calls', 'p.id')} as company from p order by p.started_at desc", 'params': OWNER}},
         stats=[('Meetings', 'meetings', 'number'), ('No shows', 'no_shows', 'number'), ('Average minutes', 'minutes', 'number')], chart=None,
         table=('rows', 'Newest first', [('name', 'Meeting', None), ('contact', 'Contact', None), ('company', 'Company', None), ('started_at', 'When', 'datetime'), ('platform', 'On', None), ('status', 'Status', None), ('minutes', 'Minutes', 'number')], 'calls')),
    dict(slug='stress-company-finder', name='Company finder', kind='sales', icon='building', description='Search companies and see their contacts and open deals.', search=True,
         queries={
             'totals': {'sql': "select count(*) as companies, sum(employee_count) as employees from companies where :q is null or name ilike '%' || :q || '%'", 'params': {'q': 'text'}},
             'rows': {'sql': f"with p as materialized (select pc_0011_id as id, name, industry, address_city, phone, owner__label as owner from companies where :q is null or name ilike '%' || :q || '%' order by name, pc_0011_id limit 50) select p.*, (select count(*) from associations a join contacts ct on ct.pc_0010_id = a.other_record_id where a.object = 'companies' and a.other_object = 'contacts' and a.record_id = p.id) as contacts, (select sum(d.amount_base) from associations a join deals d on d.pc_0012_id = a.other_record_id {OPEN} and a.object = 'companies' and a.other_object = 'deals' and a.record_id = p.id) as open_value from p order by p.name", 'params': {'q': 'text'}}},
         stats=[('Companies', 'companies', 'number'), ('Employees', 'employees', 'number')], chart=None,
         table=('rows', 'First 50 by name', [('name', 'Company', None), ('industry', 'Industry', None), ('address_city', 'City', None), ('phone', 'Phone', 'phone'), ('contacts', 'Contacts', 'number'), ('open_value', 'Open deals', 'money'), ('owner', 'Owner', None)], 'companies')),
]
for v in VIEWS:
    if v['kind'] == 'sales' and not v.get('search'):
        v['queries']['reps'] = REPS

SOURCE = """import { useEffect, useState } from 'react'
import { Page, Grid, Stack, Card, Stat, Table, Select, TextInput, Loading, ErrorBox, useQuery, useMe, openRecord, formatNumber, formatMoney, formatPercent, chartColors } from '@pcrm/view'
import { ResponsiveContainer, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts'

// Made by the stress test (scripts/stress/views.py).
const SPEC = __SPEC__
const show = (v, how) => v == null ? '--' : how === 'money' ? formatMoney(v) : how === 'percent' ? formatPercent(v) : formatNumber(v, Number.isInteger(v) ? 0 : 1)

function Picker({ value, onChange }) {
  const reps = useQuery('reps')
  return <Select small value={value} onChange={onChange} options={reps.data.map((r) => ({ value: r.id, label: r.name }))} />
}

function Chart({ spec, params }) {
  const [query, x, series, kind] = spec
  const q = useQuery(query, params)
  if (q.error) return <ErrorBox error={q.error} />
  if (q.loading && !q.data.length) return <Loading />
  const money = series.some(([k]) => k === 'value')
  const axes = [<CartesianGrid key="g" strokeDasharray="3 3" vertical={false} />, <XAxis key="x" dataKey={x} fontSize={12} />,
    <YAxis key="y" fontSize={12} width={70} />, <Tooltip key="t" formatter={(v) => show(v, money ? 'money' : 'number')} />, series.length > 1 ? <Legend key="l" /> : null]
  return <ResponsiveContainer width="100%" height={260}>
    {kind === 'line'
      ? <LineChart data={q.data}>{axes}{series.map(([k, label], i) => <Line key={k} dataKey={k} name={label} stroke={chartColors[i]} dot={false} strokeWidth={2} />)}</LineChart>
      : <BarChart data={q.data}>{axes}{series.map(([k, label], i) => <Bar key={k} dataKey={k} name={label} fill={chartColors[i]} radius={[4, 4, 0, 0]} />)}</BarChart>}
  </ResponsiveContainer>
}

export default function View() {
  const me = useMe()
  const [days, setDays] = useState('365')
  const [owner, setOwner] = useState('')
  const [text, setText] = useState('')
  useEffect(() => { if (me && !owner) setOwner(me.id) }, [me?.id])
  const all = { days: Number(days), owner: owner || null, q: text || null }
  const pick = (name) => Object.fromEntries((SPEC.params[name] || []).map((p) => [p, all[p]]))
  const totals = useQuery('totals', pick('totals'))
  const [rowsQuery, title, columns, opens] = SPEC.table
  const rows = useQuery(rowsQuery, pick(rowsQuery))
  const t = totals.data[0] || {}
  const actions = SPEC.search ? <TextInput type="search" small value={text} onChange={setText} debounce={300} placeholder="Search companies" />
    : SPEC.kind === 'sales' ? <Picker value={owner} onChange={setOwner} />
    : SPEC.period ? <Select small value={days} onChange={setDays} options={[{ value: '90', label: 'Last 90 days' }, { value: '365', label: 'Last 12 months' }, { value: '700', label: 'Last 23 months' }]} /> : null
  return <Page title={SPEC.name} subtitle={SPEC.description} actions={actions}>
    <Stack gap={16}>
      {totals.error ? <ErrorBox error={totals.error} /> : null}
      <Grid columns={SPEC.stats.length > 2 ? 3 : 2}>{SPEC.stats.map(([label, key, how]) => <Stat key={key} label={label} value={totals.loading ? '...' : show(t[key], how)} />)}</Grid>
      {SPEC.chart ? <Card><Chart spec={SPEC.chart} params={pick(SPEC.chart[0])} /></Card> : null}
      <Card title={title}>
        {rows.error ? <ErrorBox error={rows.error} /> : rows.loading && !rows.data.length ? <Loading /> : <Table rows={rows.data} onRowClick={opens ? (r) => openRecord(opens, r.id) : undefined}
          columns={columns.map(([key, label, format]) => ({ key, label, ...(format ? { format } : {}), ...(['number', 'money', 'percent'].includes(format) ? { align: 'right' } : {}) }))} />}
      </Card>
    </Stack>
  </Page>
}
"""


def params_of(q):
    return list(q.get('params', {})) if isinstance(q, dict) else []


def source(v):
    spec = {k: v[k] for k in ('name', 'description', 'kind', 'stats', 'chart', 'table')}
    spec['search'] = bool(v.get('search'))
    spec['params'] = {n: params_of(q) for n, q in v['queries'].items()}
    spec['period'] = any('days' in p for p in spec['params'].values())
    return SOURCE.replace('__SPEC__', json.dumps(spec))


def main():
    base = os.environ.get('PCRM_API_URL', 'http://127.0.0.1:3000').rstrip('/')
    key = os.environ.get('PCRM_API_KEY') or open(os.environ['PCRM_API_KEY_FILE']).read().strip()

    def call(method, path, body=None):
        req = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None, method=method,
                                     headers={'Authorization': 'Bearer ' + key, **({'Content-Type': 'application/json'} if body is not None else {})})
        t = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, json.loads(r.read() or b'null'), (time.perf_counter() - t) * 1000
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b'null'), (time.perf_counter() - t) * 1000

    if sys.argv[1:] == ['check']:
        bad = 0
        for v in VIEWS:
            for name, q in v['queries'].items():
                values = {'days': 365, 'owner': '0000000003', 'q': 'acme'}
                s, r, ms = call('POST', f"/v1/views/{v['slug']}/queries/{name}", {'params': {p: values[p] for p in params_of(q)}})
                bad += s != 200
                print(f"{v['slug']:26} {name:8} {ms:7.0f} ms  " + (f"{len(r['rows'])} rows" if s == 200 else f'FAILED {s} {str(r)[:300]}'), flush=True)
        sys.exit(1 if bad else 0)

    have = {v['slug'] for v in call('GET', '/v1/views')[1]['results']}
    for v in VIEWS:
        if v['slug'] in have:
            print('already there', v['slug'])
            continue
        s, r, _ = call('POST', '/v1/views', {'name': f"Stress test: {v['name']}", 'slug': v['slug'], 'icon': v['icon'], 'description': v['description'],
                                             'audience': 'admins', 'source': source(v), 'queries': v['queries']})
        if s == 201:
            s, r, _ = call('POST', f"/v1/views/{v['slug']}/publish")
        if s not in (200, 201):
            raise SystemExit(f"{v['slug']}: {s} {json.dumps(r)[:600]}")
        print('published', v['slug'])


if __name__ == '__main__':
    main()
