-- A view every CRM ships with, beside Prospecting and Reporting: Deals board.
-- One pipeline's deals as cards in a column per stage (the kit's <Kanban>), with
-- each column's count and total, drag and drop between stages, and the CRM's
-- side panel per deal. Published for everyone; people see only the records
-- their roles allow (row-level security).
-- Skipped where a view already uses the address, or where a deal property it
-- reads or writes is gone, so it never overwrites a view and never arrives
-- broken. The sidebar changes only on a new CRM (no users yet), as in 0217; an
-- existing CRM gets the view and an admin adds it in Settings > Navigation.
-- Checked by db/tests/088_deals_board_view.sql, db/tests/061_stock_views_and_menu.sql
-- and api/src/stock-views.test.ts.

select set_config('crm.actor', 'system:migration', true);

insert into crm.pc_0055 (name, slug, icon, description, status, audience, draft_source, draft_queries, source, queries, published_at)
select 'Deals board', 'deals-board', 'kanban',
  'Deals as cards in a column per stage, with counts and totals: drag a deal to change its stage, search, filter by owner and pipeline, and edit or create deals in a side panel.',
  '{published}', '{everyone}', v.source, v.queries, v.source, v.queries, now()
from (select
$src$import { useState, useEffect } from 'react'
import {
  Page, Kanban, Button, Select, TextInput, DateInput, FieldGrid, Field, SplitView, SidePanel, Loading, ErrorBox,
  useQuery, useParams, setParams, useMe, useDebounced, useDirty, createRecord, updateRecord, openRecord,
  formatMoney, formatNumber, formatDate, type KanbanColumn
} from '@pcrm/view'

// Deals board: one pipeline's deals as cards in a column per stage. Drag a card
// to change its stage, or click it to edit the deal in the CRM's side panel
// (the way to change a stage on a phone or with the keyboard).
// Pipelines and stages come from the properties' options, so new, renamed or
// reordered ones show up by themselves. Column counts and totals cover every
// deal in the column; only the first PAGE cards of a column are loaded.
// Address params: pipeline, owner (me | none | a user id), q (search),
// stages (open: hides the closed ones), new (1: the create panel).
export const frame = 'fill'

const PAGE = 50
const MAX = 400

const CSS = `
.db-root { height: 100vh; }
.db-split .v-split-main { overflow: hidden; display: flex; flex-direction: column; gap: 10px; }
.db-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.db-tools > .v-search { flex: 0 1 240px; width: auto; min-width: 120px; }
.db-tools > .v-select { flex: 0 1 170px; width: 170px; min-width: 0; }
.db-seg { flex: none; display: inline-flex; gap: 2px; padding: 2px; height: 28px; box-sizing: border-box; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.db-seg button { border: 0; background: transparent; height: 22px; padding: 0 10px; border-radius: var(--radius-sm); font: inherit; font-size: 13px; color: var(--muted-text); cursor: pointer; white-space: nowrap; }
.db-seg button.on { background: var(--page-background); color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.08); }
.db-card { display: flex; flex-direction: column; gap: 4px; }
.db-card b { font-weight: 600; line-height: 1.3; }
.db-line { display: flex; justify-content: space-between; gap: 8px; }
.db-amount { color: var(--money); font-weight: 600; font-variant-numeric: tabular-nums; }
.db-late { color: var(--danger); }
@media (max-width: 720px) {
  .db-tools > .v-search { flex: 1 1 100%; }
  .db-tools > .v-select { flex: 1 1 120px; }
}
`

const choices = (rows, property) => rows.filter((o) => o.property === property).map((o) => ({ value: o.value, label: o.label }))
// the stages of a pipeline: a stage with no pipelines of its own is in all of them
const stagesOf = (stages, pipeline) => stages.filter((s) => !pipeline || !(s.pipelines || []).length || s.pipelines.includes(pipeline))
const today = () => new Date().toLocaleDateString('en-CA')

// Column totals: whole amounts, short from a million.
function total(v, currency) {
  const n = Number(v) || 0
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency, currencyDisplay: 'narrowSymbol',
    ...(Math.abs(n) >= 1e6 ? { notation: 'compact', maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })
  }).format(n)
}

function DealCard({ deal, closed }) {
  const late = !closed && deal.close_date && deal.close_date < today()
  return (
    <div className="db-card">
      <b>{deal.name || 'Unnamed deal'}</b>
      {deal.company ? <span className="small muted">{deal.company}</span> : null}
      <span className="db-line">
        <span className="db-amount">{deal.amount == null ? '--' : formatMoney(deal.amount, deal.currency || 'USD')}</span>
        {deal.close_date ? <span className={`small ${late ? 'db-late' : 'muted'}`} title={late ? 'The close date has passed' : 'Close date'}>{formatDate(deal.close_date)}</span> : null}
      </span>
      {deal.owner_name ? <span className="small muted">{deal.owner_name}</span> : null}
    </div>
  )
}

function CreateDeal({ pipeline, stages, options, users, base, me, onClose, onSaved }) {
  const first = (p) => { const own = stagesOf(stages, p); return (own.find((s) => !s.is_closed) || own[0])?.value || '' }
  const [form, setForm] = useState({
    name: '', amount: '', currency: base, pipeline: pipeline || '', stage: first(pipeline), close_date: '', owner: users.some((u) => u.id === me) ? me : ''
  })
  const { dirty } = useDirty(form, 'new')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const pipelines = choices(options, 'pipeline')
  const amount = String(form.amount).trim()
  const badAmount = amount !== '' && !Number.isFinite(Number(amount))
  const disabled = busy || !dirty || !form.name.trim() || badAmount
  async function save() {
    if (disabled) return
    setBusy(true); setError(null)
    try {
      const props = { name: form.name.trim() }
      for (const k of ['pipeline', 'stage', 'close_date', 'owner']) if (form[k]) props[k] = form[k]
      if (amount !== '') { props.amount = Number(amount); if (form.currency) props.currency = form.currency }
      await createRecord('deals', props)
      onSaved()
    } catch (e) {
      setError(e.message || String(e))
      setBusy(false)
    }
  }
  return (
    <SidePanel title="Create deal" onClose={onClose} error={error} onSubmit={save} submitDisabled={disabled} submitWord="create"
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={disabled} onClick={save} title={form.name.trim() ? undefined : 'Give the deal a name.'}>{busy ? 'Saving…' : 'Create'}</Button>
      </>}>
      <FieldGrid>
        <Field label="Name" wide required><TextInput value={form.name} onChange={set('name')} /></Field>
        <Field label="Amount" hint={badAmount ? 'Give a number.' : undefined}><TextInput type="number" value={form.amount} onChange={set('amount')} /></Field>
        <Field label="Currency"><Select value={form.currency} onChange={set('currency')} options={choices(options, 'currency')} /></Field>
        {pipelines.length > 1 ? (
          <Field label="Pipeline"><Select value={form.pipeline} options={pipelines}
            onChange={(v) => setForm((f) => ({ ...f, pipeline: v, stage: stagesOf(stages, v).some((s) => s.value === f.stage) ? f.stage : first(v) }))} /></Field>
        ) : null}
        <Field label="Stage"><Select value={form.stage} onChange={set('stage')} options={stagesOf(stages, form.pipeline).map((s) => ({ value: s.value, label: s.label }))} /></Field>
        <Field label="Close date"><DateInput value={form.close_date} onChange={set('close_date')} /></Field>
        <Field label="Owner"><Select value={form.owner} onChange={set('owner')} placeholder="No owner" options={users.map((u) => ({ value: u.id, label: u.name }))} /></Field>
      </FieldGrid>
    </SidePanel>
  )
}

export default function DealsBoard() {
  const params = useParams()
  const me = useMe()
  const stagesQ = useQuery('stages')
  const optionsQ = useQuery('options')
  const usersQ = useQuery('users')
  const baseQ = useQuery('base')
  const base = baseQ.data[0]?.code || 'USD'

  const pipelines = choices(optionsQ.data, 'pipeline')
  // Until the pipelines are here the address is taken at its word; with none in
  // it the query picks the first pipeline itself, so nothing waits.
  const known = !pipelines.length || pipelines.some((p) => p.value === params.pipeline)
  const asked = params.pipeline && known ? params.pipeline : null
  const pipeline = asked || pipelines[0]?.value || null
  const openOnly = params.stages === 'open'

  const [text, setText] = useState(params.q || '')
  const q = useDebounced(text.trim(), 300)
  useEffect(() => { setParams({ q: q || undefined }) }, [q])
  const [per, setPer] = useState(PAGE)
  const cardsQ = useQuery('cards', {
    pipeline: asked, owner: params.owner || null, open_only: openOnly,
    pattern: q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null, per
  })

  // every card carries its column's count and total over all its deals
  const sums = Object.fromEntries(cardsQ.data.map((d) => [d.col, d]))
  const column = (s): KanbanColumn => {
    const c = sums[s.value]
    const left = Number(c?.col_unconverted) || 0
    return {
      key: s.value, label: s.label, muted: s.is_closed, locked: !s.value,
      color: s.color || (s.is_won ? 'var(--money)' : s.is_closed ? 'var(--danger)' : s.value ? null : 'var(--border)'),
      count: Number(c?.col_count) || 0, total: Number(c?.col_total) || 0,
      note: left ? `(${formatNumber(left)} left out: no exchange rate)` : null
    }
  }
  const stages = stagesOf(stagesQ.data, pipeline).filter((s) => !openOnly || !s.is_closed)
  // deals with no stage, or one this pipeline no longer has, come first
  const columns = stages.length ? [...(sums[''] ? [{ value: '', label: 'No stage' }] : []), ...stages].map(column) : []
  const closed = new Set(stages.filter((s) => s.is_closed).map((s) => s.value))

  // a deal shown here without this pipeline gets it with its stage
  async function move(deal, stage) {
    await updateRecord('deals', deal.id, { stage, ...(pipeline && deal.pipeline !== pipeline ? { pipeline } : {}) })
    cardsQ.refresh()
  }

  const close = () => setParams({ new: undefined })
  // loaded once is enough: a query running again must not reset the form
  const ready = [stagesQ, optionsQ, usersQ, baseQ].every((x) => x.columns.length > 0 || x.error)
  const panel = !params.new ? null : ready ? (
    <CreateDeal key="new" pipeline={pipeline} stages={stagesQ.data} options={optionsQ.data} users={usersQ.data} base={base} me={me?.id}
      onClose={close} onSaved={() => { close(); cardsQ.refresh() }} />
  ) : <SidePanel title="Create deal" onClose={close}><Loading /></SidePanel>

  const open = columns.filter((c) => !closed.has(c.key))
  const openCount = open.reduce((n, c) => n + c.count, 0)
  const openSum = open.reduce((n, c) => n + c.total, 0)
  const filtered = !!(q || params.owner)
  const error = stagesQ.error || optionsQ.error || cardsQ.error
  const first = !stagesQ.columns.length || !cardsQ.columns.length

  return (
    <Page className="db-root" title="Deals board"
      subtitle={first || error ? undefined : `${formatNumber(openCount)} open deal${openCount === 1 ? '' : 's'}${filtered ? ' found' : ''}, ${total(openSum, base)} in ${base}`}
      actions={<Button variant="primary" onClick={() => setParams({ new: '1' }, { push: true })}>Create deal</Button>}>
      <style>{CSS}</style>
      <SplitView className="db-split" panel={panel}>
        <div className="db-tools">
          <TextInput small type="search" value={text} onChange={setText} placeholder="Search deals or companies" />
          {pipelines.length > 1 ? <Select small value={pipeline || ''} options={pipelines} onChange={(v) => setParams({ pipeline: v })} /> : null}
          <Select small value={params.owner || ''} placeholder="All owners" onChange={(v) => setParams({ owner: v || undefined })}
            options={[...(me?.id ? [{ value: 'me', label: 'My deals' }] : []), { value: 'none', label: 'No owner' }, ...usersQ.data.filter((u) => u.id !== me?.id).map((u) => ({ value: u.id, label: u.name }))]} />
          <div className="db-seg" role="group" aria-label="Stages shown">
            <button type="button" aria-pressed={!openOnly} className={openOnly ? '' : 'on'} onClick={() => setParams({ stages: undefined })}>All stages</button>
            <button type="button" aria-pressed={openOnly} className={openOnly ? 'on' : ''} onClick={() => setParams({ stages: 'open' })}>Open only</button>
          </div>
        </div>
        {error ? <ErrorBox error={error} /> : first ? <Loading /> : (
          <Kanban style={{ flex: '1 1 auto' }} columns={columns} cards={cardsQ.data} columnOf={(d) => d.col}
            renderCard={(d, { column: c }) => <DealCard deal={d} closed={closed.has(c.key)} />}
            onMove={move} onCardClick={(d) => openRecord('deals', d.id, { as: 'panel' })}
            amountOf={(d) => d.amount_base} formatTotal={(n) => total(n, base)}
            loading={cardsQ.loading} empty="This pipeline has no stages yet. Add them in Settings > Properties."
            emptyColumn={filtered ? 'No deals match.' : 'No deals.'}
            more={() => (per < MAX
              ? <Button small disabled={cardsQ.loading} onClick={() => setPer((n) => Math.min(MAX, n * 2))}>Show more</Button>
              : <span>Search or pick an owner to find the rest.</span>)} />
        )}
      </SplitView>
    </Page>
  )
}
$src$::text as source,
$q${
  "stages": {
    "sql": "select api_value as value, label, parent_values as pipelines, coalesce(is_closed, false) as is_closed, coalesce(is_won, false) as is_won, color from property_options where object_type_id = 'pc_0012' and record_status = 'active' and property = 'stage' order by display_order",
    "params": {}
  },
  "options": {
    "sql": "select property, api_value as value, label from property_options where object_type_id = 'pc_0012' and record_status = 'active' and property in ('pipeline', 'currency') order by property, display_order",
    "params": {}
  },
  "users": {
    "sql": "select pc_0000_id as id, name from users where status = 'active' order by name",
    "params": {}
  },
  "base": {
    "sql": "select code from currencies where is_base limit 1",
    "params": {}
  },
  "cards": {
    "sql": "with f as (select (select api_value from property_options where object_type_id = 'pc_0012' and record_status = 'active' and property = 'pipeline' order by display_order limit 1) as first_one), p as (select coalesce(:pipeline, first_one) as v, coalesce(:pipeline, first_one) is not distinct from first_one as is_first from f), st as (select o.api_value, coalesce(o.is_closed, false) as is_closed from property_options o cross join p where o.object_type_id = 'pc_0012' and o.record_status = 'active' and o.property = 'stage' and (p.v is null or coalesce(cardinality(o.parent_values), 0) = 0 or p.v = any(o.parent_values))), r as materialized (select d.pc_0012_id as id, coalesce(st.api_value, '') as col, row_number() over (partition by st.api_value order by case when st.is_closed then null else d.close_date end nulls last, d.close_date desc nulls last, d.pc_0012_id) as n, count(*) over (partition by st.api_value) as col_count, sum(d.amount_base) over (partition by st.api_value) as col_total, count(*) filter (where d.amount is not null and d.amount_base is null) over (partition by st.api_value) as col_unconverted from deals d cross join p left join st on st.api_value = d.stage where (d.pipeline = p.v or (p.is_first and (d.pipeline is null or d.pipeline not in (select api_value from property_options where object_type_id = 'pc_0012' and record_status = 'active' and property = 'pipeline')))) and (:owner is null or (:owner = 'me' and d.owner = :me) or (:owner = 'none' and d.owner is null) or d.owner = :owner) and (not coalesce(:open_only, false) or not coalesce(st.is_closed, false)) and (:pattern is null or d.name ilike :pattern or d.pc_0012_id in (select a.other_record_id from companies c join associations a on a.record_id = c.pc_0011_id where a.object = 'companies' and a.other_object = 'deals' and c.name ilike :pattern))) select d.pc_0012_id as id, d.name, d.amount, d.currency, d.amount_base, d.pipeline, d.close_date, d.owner__label as owner_name, (select min(c.name) from associations a join companies c on c.pc_0011_id = a.other_record_id where a.object = 'deals' and a.other_object = 'companies' and a.record_id = d.pc_0012_id) as company, r.col, r.col_count, r.col_total, r.col_unconverted from r join deals d on d.pc_0012_id = r.id where r.n <= :per order by r.col, r.n",
    "params": {
      "pipeline": "text",
      "owner": "text",
      "open_only": "boolean",
      "pattern": "text",
      "per": "number"
    }
  }
}$q$::text as queries) v
where not exists (select 1 from crm.pc_0055 where lower(slug) = 'deals-board')
  and (select count(*) from meta.pc_0002 p
       where p.object_type_id = 'pc_0012' and p.record_status = 'active'
         and p.api_name in ('amount', 'amount_base', 'currency', 'pipeline', 'stage', 'close_date', 'owner')) = 7;

-- In a new CRM's sidebar, right above Prospecting.
do $$
begin
  if exists (select 1 from crm.pc_0000) then return; end if;

  update ui.nav_menus m
  set items = (
    select jsonb_agg(x.item order by e.n, x.k)
    from jsonb_array_elements(m.items) with ordinality e(i, n)
    cross join lateral (
      select 0 as k, '{"type": "custom_view", "slug": "deals-board", "label": "Deals board"}'::jsonb as item
      where e.i ->> 'type' = 'custom_view' and e.i ->> 'slug' = 'prospecting-lead-stages'
      union all
      select 1, e.i
    ) x)
  where m.scope = 'default'
    and m.items @> '[{"type": "custom_view", "slug": "prospecting-lead-stages"}]'
    and not m.items @> '[{"type": "custom_view", "slug": "deals-board"}]'
    and exists (select 1 from crm.pc_0055 where slug = 'deals-board' and record_status = 'active');
end $$;
