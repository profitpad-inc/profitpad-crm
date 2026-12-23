-- A view every CRM ships with, beside Reporting: Prospecting by lead stage.
-- Contacts by lifecycle stage with counts, two metric boxes, owner filters, and
-- a side panel per lead with its companies, emails and texts. Published for
-- everyone; people see only the records their roles allow (row-level security).
-- 0217 puts it in the sidebar of a new CRM.
-- Skipped where a view already uses the address, or where a contact property
-- it reads is gone, so it never overwrites a view and never arrives broken.
-- Checked by db/tests/059_prospecting_view.sql and api/src/stock-views.test.ts.

select set_config('crm.actor', 'system:migration', true);

insert into crm.pc_0055 (name, slug, icon, description, status, audience, draft_source, draft_queries, source, queries, published_at)
select 'Prospecting by lead stage', 'prospecting-lead-stages', 'target',
  'Leads by lifecycle stage: stage tabs with counts, leads qualified and new customers, owner filters, and a side panel per lead with its companies, emails and texts.',
  '{published}', '{everyone}', v.source, v.queries, v.source, v.queries, now()
from (select
$src$import { useState, useEffect, useRef, useMemo } from 'react'
import {
  Button, Table, Select, TextInput, MultiValueInput, PropertyList, PropertyField, Loading, ErrorBox, SplitView, SidePanel,
  Tabs, Empty, RecordLink, RecordTabs, formatDateTime,
  useQuery, useParams, useMe, setParams, useDirty, createRecord, updateRecord, openRecord, formatPhone, type Column
} from '@pcrm/view'

// Prospecting by lead stage: contacts (leads) by their Lifecycle stage. Stage
// tabs with counts,
// two metric boxes (leads qualified, new customers: this year, last month,
// this month), a filter box, My / All owners and an owner picker, the
// stage's description, a sortable table and a side panel per lead with an
// editable stage and the contact page's own Emails and SMS tabs (RecordTabs).
// Stages come from the property's options, so new or renamed stages show up
// by themselves.
export const frame = 'fill'

const OBJECT = 'contacts'
// The stage that counts as "qualified" and the one that counts as "customer"
// for the metric boxes.
const QUALIFIED = 'sql'
const WON = 'customer'
// Short tab labels and one-line descriptions (the picked stage's shows beside
// the lead count). Stages not listed use their label.
const SHORT = { mql: 'MQL', sql: 'SQL' }
const DESC = {
  lead: 'New lead, not worked yet.',
  mql: 'Showed interest through marketing: a form, an email click or an event.',
  sql: 'Sales has talked to them and confirmed a real need.',
  opportunity: 'An open deal is being worked.',
  customer: 'Has bought at least once.',
  other: 'Not a fit right now, or not a buyer (partner, vendor, other).'
}

const CSS = `
.lp-root { height: 100vh; display: flex; flex-direction: column; padding: 20px 24px; box-sizing: border-box; }
.lp-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.lp-title { display: flex; align-items: baseline; gap: 10px; min-width: 0; overflow: hidden; }
.lp-title h1 { margin: 0; font-size: 24px; font-weight: 700; white-space: nowrap; }
.lp-title .muted { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.lp-head .v-btn { flex: none; }
.lp-title .lp-count { flex: none; }
/* the stage tabs over the filters at the left and the two boxes at the right;
   where it is narrow the boxes take their own row above (wrap-reverse) */
.lp-band { display: flex; flex-wrap: wrap-reverse; align-items: center; gap: 14px 16px; }
.lp-controls { flex: 1 1 448px; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.lp-metrics { order: 1; flex: 0 1 auto; min-width: 0; margin-left: auto; display: flex; gap: 9px; }
.lp-metric { flex: 0 1 244px; width: 244px; min-width: 0; box-sizing: border-box; padding: 10px 8px; border: 1px solid var(--border); border-radius: var(--radius-lg); text-align: center; cursor: default; }
.lp-metric-title { font-size: 14px; font-weight: 600; line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lp-metric-cols { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; margin-top: 1px; }
.lp-metric-cols .muted { font-size: 13px; line-height: 18px; white-space: nowrap; }
.lp-metric-cols b { display: block; font-size: 20px; font-weight: 700; line-height: 26px; font-variant-numeric: tabular-nums; }
.lp-short { display: none; }
.lp-stages { display: flex; gap: 2px; padding: 2px; height: 28px; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); overflow-x: auto; align-self: flex-start; max-width: 100%; box-sizing: border-box; scrollbar-width: none; }
.lp-stages::-webkit-scrollbar { display: none; }
.lp-stage { flex: none; display: inline-flex; align-items: center; gap: 6px; border: 0; background: transparent; height: 22px; padding: 0 10px; border-radius: var(--radius-sm); font: inherit; font-size: 13px; font-weight: 600; color: var(--muted-text); cursor: pointer; white-space: nowrap; }
.lp-stage:hover { color: var(--text); }
.lp-stage .small { font-weight: 500; font-variant-numeric: tabular-nums; }
.lp-stage.on { background: var(--page-background); color: var(--text); box-shadow: 0 1px 2px rgba(0,0,0,.08); }
.lp-toolbar { display: flex; gap: 8px; align-items: center; }
.lp-toolbar > .v-search { flex: 0 1 240px; width: auto; min-width: 80px; }
.lp-toolbar > .v-btn { flex: none; }
.lp-seg { flex: none; display: inline-flex; gap: 2px; padding: 2px; height: 28px; box-sizing: border-box; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.lp-seg button { border: 0; background: transparent; height: 22px; padding: 0 10px; font-size: 13px; border-radius: var(--radius-sm); font: inherit; color: var(--muted-text); cursor: pointer; white-space: nowrap; }
.lp-seg button.on { background: var(--page-background); color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.08); }
/* the stage's description sits beside the lead count; on phones, above the list */
.lp-desc { display: none; margin-top: -6px; }
.lp-tabs { margin: -4px 0 12px; }
.lp-list { display: flex; flex-direction: column; }
.lp-item { display: block; width: 100%; text-align: left; border: 0; border-bottom: 1px solid var(--border); background: transparent; padding: 10px 0; font: inherit; color: inherit; }
.lp-item-top { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; }
.lp-item-top b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.lp-item .small { margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.v-panel-foot:has(.lp-meta) { padding-top: 8px !important; padding-bottom: 8px !important; min-height: 0 !important; height: 34px !important; max-height: 34px !important; box-sizing: border-box !important; align-items: center !important; flex: 0 0 34px !important; }
@media (max-width: 899px) { .v-panel-foot:has(.lp-meta) { height: auto !important; max-height: none !important; flex: 0 0 auto !important; } }
.v-panel-foot:has(.lp-meta) > * { flex: 1 1 auto; min-height: 0 !important; height: auto !important; padding: 0 !important; margin: 0 !important; }
.v-panel-foot:has(.lp-meta) * { min-height: 0 !important; }
.v-panel-foot:has(.lp-meta) { flex-wrap: nowrap !important; row-gap: 0 !important; gap: 0 !important; }
.v-panel-foot:has(.lp-meta) > :not(:has(.lp-meta)):not(.lp-meta) { display: none !important; }
.lp-meta { line-height: 17px; font-size: 12px !important; }
.lp-meta { display: flex; justify-content: space-between; gap: 4px 12px; flex-wrap: wrap; width: 100%; color: var(--text); opacity: .72; font-size: 13px; font-weight: 500; }
.lp-meta span { white-space: nowrap; }
/* Create contact: the fields of the CRM's own Create contact panel. A grey label over
   a value with no box of its own, a light tint on hover and the editing frame
   around the field being typed in. */
.lp-form { display: flex; flex-direction: column; gap: 2px; margin-top: -4px; }
.lp-form .lp-f.v-prop.editing { display: block; margin: 0 -8px; padding: 7px 8px; background: transparent; box-shadow: none; cursor: text; transition: background 80ms; }
@media (hover: hover) { .lp-form .lp-f.v-prop.editing:hover { background: var(--surface); } }
.lp-form .lp-f.v-prop.editing:focus-within { background: var(--page-background); box-shadow: 0 0 0 1px color-mix(in srgb, var(--primary) 35%, transparent), 0 0 0 4px var(--primary-soft); }
.lp-form .lp-f.v-prop .v-input { width: 100%; height: auto; box-sizing: border-box; padding-block: 1px; font-size: 14px; line-height: 1.45; }
.lp-form .lp-f.v-prop .v-input::placeholder { color: var(--muted-text); opacity: .7; }
.lp-form .lp-f.v-prop .v-multi .v-input { padding-block: 4px; }
.lp-form .lp-f.v-prop .v-multi .phone-country { width: auto; }
.lp-form .lp-f.v-prop .v-multi .mv-label .v-input { width: auto; font-size: 12px; }
.lp-form .mv-editor { container-type: inline-size; }
/* a narrow phone: the label goes under the value, as in the CRM */
@container (max-width: 330px) {
  .lp-form .v-multi .mv-table, .lp-form .v-multi .mv-table tbody { display: block; }
  .lp-form .v-multi .mv-table tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: 'value actions' 'label label'; align-items: center; column-gap: 6px; padding: 4px 0; }
  .lp-form .v-multi .mv-table tr + tr { border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent); }
  .lp-form .v-multi .mv-table td { display: block; }
  .lp-form .v-multi .mv-value { grid-area: value; padding-right: 0; }
  .lp-form .lp-f.v-prop .v-multi .mv-label { grid-area: label; width: auto; }
  .lp-form .v-multi .mv-actions { grid-area: actions; }
}
.lp-split { flex: 1; min-height: 0; }
.lp-split .v-split-main { overflow: hidden; display: flex; flex-direction: column; gap: 14px; }
.lp-split .v-split-main > .v-table-wrap { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.lp-split .v-table.v-follow-head th { position: sticky; top: 0; transform: none !important; }
/* Below 900px the panel covers the screen, so the list always takes the full
   width (it could stay at its desktop share after resizing with a lead open). */
@media (max-width: 899px) {
  .lp-split .v-split-main { width: auto !important; max-width: none !important; flex: 1 1 auto !important; }
}
@media (max-width: 720px) {
  .lp-root { padding: 16px; }
  .lp-split .v-split-main { gap: 10px; }
  .lp-title h1 { font-size: 20px; }
  .lp-add-label { display: none; }
  .lp-title .lp-title-desc { display: none; }
  .lp-desc { display: block; }
  .lp-band { gap: 10px; }
  .lp-metrics, .lp-controls { flex: 1 1 100%; }
  .lp-controls { gap: 10px; }
  .lp-toolbar { flex-wrap: wrap; }
  .lp-toolbar > .v-search { flex: 1 1 100%; }
  /* side by side on phones too, with shorter labels */
  .lp-metric { flex: 1 1 0; padding: 8px 6px; }
  .lp-metric-title { font-size: 13px; }
  .lp-metric-cols { gap: 2px; }
  .lp-metric-cols .muted { font-size: 12px; }
  .lp-metric-cols b { font-size: 18px; line-height: 24px; }
  .lp-long { display: none; }
  .lp-short { display: inline; }
  .lp-split .v-cards-outer { flex: 1; min-height: 0; }
  .lp-split .v-cards-wrap { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
}
`

// The viewer's period bounds, worked out once in their own time zone.
function periods() {
  const now = new Date()
  const ymd = (d) => d.toLocaleDateString('en-CA')
  const y = now.getFullYear(), m = now.getMonth()
  return {
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    y0: ymd(new Date(y, 0, 1)),
    mlast: ymd(new Date(y, m - 1, 1)),
    mthis: ymd(new Date(y, m, 1)),
    mnext: ymd(new Date(y, m + 1, 1))
  }
}

// A metric box: the title over three columns, label then number.
// What it counts shows on hover.
function MetricBox({ title, tip, a, b, c }) {
  const col = (long, short, x) => (
    <div>
      <div className="muted"><span className="lp-long">{long}</span><span className="lp-short">{short}</span></div>
      <b>{x ?? '--'}</b>
    </div>
  )
  return (
    <div className="lp-metric" title={tip} tabIndex={0}>
      <div className="lp-metric-title">{title}</div>
      <div className="lp-metric-cols">
        {col('This year', 'This yr', a)}
        {col('Last month', 'Last mo', b)}
        {col('This month', 'This mo', c)}
      </div>
    </div>
  )
}

function CompaniesTab({ q }) {
  if (q.error) return <ErrorBox error={q.error} />
  if (q.loading && !q.data.length) return <Loading />
  if (!q.data.length) return <Empty>No companies associated with this lead.</Empty>
  return (
    <div className="lp-list">
      {q.data.map((c) => (
        <div className="lp-item" key={c.id}>
          <div className="lp-item-top">
            <RecordLink object="companies" id={c.id}><b>{c.name || 'Unnamed company'}</b></RecordLink>
            <span className="muted small">{c.contacts} contact{Number(c.contacts) === 1 ? '' : 's'}</span>
          </div>
          <div className="muted small">{[c.domain, [c.address_city, c.address_province].filter(Boolean).join(', '), c.phone && formatPhone(c.phone)].filter(Boolean).join(' · ') || '--'}</div>
          {c.owner_name ? <div className="muted small">Owner: {c.owner_name}</div> : null}
        </div>
      ))}
    </div>
  )
}

const PANEL_TABS = ['companies', 'emails', 'sms']

function LeadPanel({ id, seed, stages, owners, onClose, onChanged }) {
  const record = useQuery('record', { id })
  // Details / Companies / Emails / SMS tabs; the tab is kept in the address
  // (?tab=), so coming back from a record finds it again.
  const cosQ = useQuery('lead_companies', { id })
  const params = useParams()
  const tab = PANEL_TABS.includes(params.tab) ? params.tab : 'details'
  // how many emails and texts there are, from RecordTabs
  const [counts, setCounts] = useState(null)
  // The row from the list shows at once; the record query replaces it.
  const r = record.data[0] || seed
  if (record.loading && !r) return <SidePanel title="Lead" onClose={onClose}><Loading /></SidePanel>
  if (!r) return <SidePanel title="Lead" onClose={onClose} error={record.error || 'This lead was not found.'} />
  async function save(key, value) {
    await updateRecord(OBJECT, id, { [key]: value })
    record.refresh()
    onChanged()
  }
  const n = (q) => (q.loading && !q.data.length ? '' : ` (${q.data.length})`)
  // Created left, Updated right.
  const meta = r.created_at || r.updated_at ? (
    <div className="lp-meta">
      <span>{r.created_at ? `Created ${formatDateTime(r.created_at)}` : ''}</span>
      {r.updated_at ? <span>Updated {formatDateTime(r.updated_at)}</span> : null}
    </div>
  ) : null
  return (
    <SidePanel
      title={r.name || 'Unnamed lead'}
      subtitle={[r.job_title, r.company].filter(Boolean).join(' at ') || null}
      onClose={onClose}
      onOpenRecord={() => openRecord(OBJECT, id)}
      footer={meta}
    >
      <Tabs className="lp-tabs" value={tab} onChange={(k) => setParams({ tab: k === 'details' ? undefined : k })}
        tabs={[
          { key: 'details', label: 'Details' },
          { key: 'companies', label: `Companies${n(cosQ)}` },
          { key: 'emails', label: `Emails${counts ? ` (${counts.emails})` : ''}` },
          { key: 'sms', label: `SMS${counts ? ` (${counts.sms})` : ''}` }
        ]} />
      {/* The contact page's own Emails and SMS tabs. Emails stays, only hidden,
          so an email being written survives a look at another tab. */}
      <RecordTabs object={OBJECT} id={id} tabs="emails" hidden={tab !== 'emails'} onCounts={setCounts} />
      {tab === 'sms' && <RecordTabs object={OBJECT} id={id} tabs="sms" />}
      {tab === 'companies' && <CompaniesTab q={cosQ} />}
      {tab === 'details' && (
      <PropertyList>
        <PropertyField label="Lifecycle stage" description="How far along this person is, from lead through to customer." type="dropdown"
          value={r.lifecycle_stage} options={stages.map((s) => ({ value: s.value, label: s.label }))} onSave={(v) => save('lifecycle_stage', v)} />
        <PropertyField label="Owner" description="The user responsible for this contact." type="dropdown"
          value={r.owner} options={owners.map((u) => ({ value: u.id, label: u.name }))} onSave={(v) => save('owner', v)} />
        <PropertyField label="Email" type="email" value={r.email__all} onSave={(v) => save('email', v)} />
        <PropertyField label="Phone" type="phone" value={r.phone__all} onSave={(v) => save('phone', v)} />
        <PropertyField label="Job title" type="text" value={r.job_title} onSave={(v) => save('job_title', v)} />
        <PropertyField label="City" type="text" value={r.address_city} onSave={(v) => save('address_city', v)} />
      </PropertyList>
      )}
    </SidePanel>
  )
}

// One field of the Create contact form, drawn like the CRM's Create contact panel:
// a click anywhere in it goes to its box.
function FormField({ label, children }) {
  return (
    <label className="v-prop editing lp-f">
      <span className="v-prop-label"><span>{label}</span></span>
      {children}
    </label>
  )
}

function AddLead({ stage, stages, owners, me, onClose, onSaved }) {
  const start = { first_name: '', last_name: '', email: [], phone: [], job_title: '', lifecycle_stage: stage || '', owner: owners.some((u) => u.id === me) ? me : '' }
  const [form, setForm] = useState(start)
  const { dirty } = useDirty(form, 'new')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const ready = !!(form.first_name.trim() || form.last_name.trim() || form.email.length || form.phone.length)
  async function save() {
    setBusy(true); setError(null)
    try {
      const props = {}
      for (const [k, v] of Object.entries(form)) {
        if (Array.isArray(v)) { if (v.length) props[k] = v } else if (String(v).trim()) props[k] = String(v).trim()
      }
      await createRecord(OBJECT, props)
      onSaved()
    } catch (e) {
      setError(e.message || String(e))
    } finally {
      setBusy(false)
    }
  }
  const disabled = busy || !dirty || !ready
  // typing starts in First name, as in the CRM's panel (a browser refuses it
  // when the form was opened by a link, before any click)
  const formRef = useRef(null)
  useEffect(() => { if (navigator.userActivation?.hasBeenActive !== false) formRef.current?.querySelector('input')?.focus() }, [])
  return (
    <SidePanel title="Create contact" subtitle="Give a name, an email or a phone." onClose={onClose} error={error}
      onSubmit={save} submitDisabled={disabled} submitWord="create"
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={disabled} onClick={save} title={ready ? undefined : 'Give a name, an email or a phone.'}>{busy ? 'Saving…' : 'Create'}</Button>
      </>}>
      <div className="lp-form" ref={formRef}>
        <FormField label="First name"><TextInput value={form.first_name} onChange={set('first_name')} /></FormField>
        <FormField label="Last name"><TextInput value={form.last_name} onChange={set('last_name')} /></FormField>
        <FormField label="Email"><MultiValueInput type="email" value={form.email} onChange={set('email')} /></FormField>
        <FormField label="Phone"><MultiValueInput type="phone" value={form.phone} onChange={set('phone')} /></FormField>
        <FormField label="Job title"><TextInput value={form.job_title} onChange={set('job_title')} /></FormField>
        <FormField label="Lifecycle stage"><Select value={form.lifecycle_stage} onChange={set('lifecycle_stage')} placeholder="None" options={stages.map((s) => ({ value: s.value, label: s.label }))} /></FormField>
        <FormField label="Owner"><Select value={form.owner} onChange={set('owner')} placeholder="None" options={owners.map((u) => ({ value: u.id, label: u.name }))} /></FormField>
      </div>
    </SidePanel>
  )
}

export default function Prospecting() {
  const params = useParams()
  const me = useMe()
  const p = useMemo(periods, [])
  const stagesQ = useQuery('stages')
  const ownersQ = useQuery('owners')
  const mineQ = useQuery('my_count')
  const stages = stagesQ.data
  const stage = stages.some((s) => s.value === params.stage) ? params.stage : stages[0]?.value
  // Every query starts at once (none waits for another): with no stage in the
  // address the rows query picks the first stage itself, and owner mode
  // 'auto' is My leads, or All owners when the viewer owns no leads, worked
  // out in SQL.
  const stageArg = params.stage && (!stages.length || stages.some((s) => s.value === params.stage)) ? params.stage : null
  const myCount = mineQ.data[0]?.n
  const ownerParam = params.owner === 'all' || params.owner === 'mine' ? params.owner : null
  const ownerId = params.owner_id || ''
  const mode = ownerId ? (ownerId === 'none' ? 'none' : 'id') : ownerParam || 'auto'
  const shownMode = mode === 'auto' ? (myCount === 0 ? 'all' : myCount > 0 ? 'mine' : '') : mode
  const filter = { mode, oid: ownerId && ownerId !== 'none' ? ownerId : null }

  const countsQ = useQuery('counts', filter)
  const rowsQ = useQuery('rows', { ...filter, stage: stageArg })
  const metricsQ = useQuery('metrics', { ...filter, qual: QUALIFIED, won: WON, tz: p.tz, y0: p.y0, mlast: p.mlast, mthis: p.mthis, mnext: p.mnext })

  const [q, setQ] = useState(params.q || '')
  useEffect(() => { setParams({ q: q.trim() || undefined }) }, [q])
  const editing = params.edit || null
  const close = () => setParams({ edit: '', tab: undefined })
  const stripRef = useRef(null)
  useEffect(() => {
    stripRef.current?.querySelector('.lp-stage.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [stage, countsQ.data.length])

  const counts = Object.fromEntries(countsQ.data.map((r) => [r.stage, r.n]))
  const needle = q.trim().toLowerCase()
  const digits = needle.replace(/\D/g, '')
  const shown = !needle ? rowsQ.data : rowsQ.data.filter((r) =>
    [r.name, r.company, r.email, r.city, r.owner_name, r.job_title].some((v) => v && String(v).toLowerCase().includes(needle)) ||
    (digits.length >= 3 && (r.phone__all || []).some((x) => String(x.value).replace(/\D/g, '').includes(digits))))
  const m = metricsQ.data[0] || {}
  const stageLabel = (s) => s && (SHORT[s.value] || s.label)
  const cur = stages.find((s) => s.value === stage)
  const showOwner = shownMode !== 'mine' && shownMode !== 'id'
  const ownerChoices = [{ value: 'none', label: 'No owner' }, ...ownersQ.data.map((u) => ({ value: u.id, label: u.name }))]

  const columns: Column<any>[] = [
    { key: 'name', label: 'Lead', width: 170, render: (r) => <b>{r.name || '--'}</b> },
    { key: 'company', label: 'Company', width: 150 },
    ...(showOwner ? [{ key: 'owner_name', label: 'Owner', width: 140 }] : []),
    { key: 'place', label: 'City', width: 160, render: (r) => [r.city, r.state].filter(Boolean).join(', ') || null, sortValue: (r) => [r.city, r.state].filter(Boolean).join(', ') || null },
    { key: 'email', label: 'Email', width: 220, format: 'email' },
    { key: 'phone', label: 'Phone', width: 160, format: 'phone' },
    { key: 'created_at', label: 'Create date', width: 120, format: 'date' },
    { key: 'stage_since', label: 'In stage since', width: 130, format: 'date' }
  ]

  const loadingAll = stagesQ.loading && !stages.length
  // The panel runs the full height of the page, beside everything, not only
  // beside the table.
  const panel = editing === 'new' ? (
    <AddLead key={`new-${stage || ''}-${ownersQ.data.length}`} stage={stage} stages={stages} owners={ownersQ.data} me={me?.id}
      onClose={close} onSaved={() => { close(); rowsQ.refresh(); countsQ.refresh(); metricsQ.refresh() }} />
  ) : editing ? (
    <LeadPanel key={editing} id={editing} seed={rowsQ.data.find((r) => r.id === editing)} stages={stages} owners={ownersQ.data} onClose={close}
      onChanged={() => { rowsQ.refresh(); countsQ.refresh(); metricsQ.refresh() }} />
  ) : null
  return (
    <div className="lp-root">
      <style>{CSS}</style>
      <SplitView className="lp-split" panel={panel}>
      <div className="lp-head">
        <div className="lp-title">
          <h1>Prospecting</h1>
          <span className="muted lp-count">{rowsQ.loading && !rowsQ.data.length ? '' : `${shown.length} lead${shown.length === 1 ? '' : 's'}`}</span>
          {cur ? <span className="muted lp-title-desc" title={DESC[cur.value] || cur.label}>{DESC[cur.value] || cur.label}</span> : null}
        </div>
        <Button variant="primary" onClick={() => setParams({ edit: 'new' })} title="Create contact" ariaLabel="Create contact">+<span className="lp-add-label"> Create contact</span></Button>
      </div>

      <div className="lp-band">
        <div className="lp-metrics">
          <MetricBox title="Leads qualified"
            tip={`Leads that reached ${stages.find((s) => s.value === QUALIFIED)?.label || 'the qualified stage'}, counted by the date they first got there.`}
            a={m.qual_year} b={m.qual_last} c={m.qual_this} />
          <MetricBox title="New customers"
            tip={`Leads that reached ${stages.find((s) => s.value === WON)?.label || 'the customer stage'}, counted by the date they first got there.`}
            a={m.won_year} b={m.won_last} c={m.won_this} />
        </div>
        <div className="lp-controls">

          {stagesQ.error ? <ErrorBox error={stagesQ.error} /> : loadingAll ? <Loading /> : (
            <div className="lp-stages" role="group" aria-label="Lifecycle stage" ref={stripRef}>
              {stages.map((s) => (
                <button key={s.value} type="button" className={`lp-stage${s.value === stage ? ' on' : ''}`} title={s.label}
                  onClick={() => setParams({ stage: s.value, edit: '' })}>
                  {stageLabel(s)}<span className="small">{counts[s.value] ?? (countsQ.loading ? '' : 0)}</span>
                </button>
              ))}
            </div>
          )}

          <div className="lp-toolbar">
            <TextInput small type="search" value={q} onChange={setQ} placeholder="Search leads" />
            <div className="lp-seg" role="group" aria-label="Whose leads">
              <button type="button" className={shownMode === 'mine' ? 'on' : ''} onClick={() => setParams({ owner: 'mine', owner_id: undefined })}>My leads</button>
              <button type="button" className={shownMode === 'all' ? 'on' : ''} onClick={() => setParams({ owner: 'all', owner_id: undefined })}>All owners</button>
            </div>
            <Select small value={ownerId} placeholder="Pick an owner" options={ownerChoices} style={{ flex: '0 1 160px', width: 160, minWidth: 0 }}
              onChange={(v) => setParams({ owner_id: v || undefined, owner: v ? undefined : params.owner })} />
            {ownerId ? <Button small onClick={() => setParams({ owner_id: undefined, owner: 'all' })}>Clear</Button> : null}
          </div>
        </div>
      </div>
      {cur ? <div className="muted lp-desc">{DESC[cur.value] || cur.label}</div> : null}

        {rowsQ.error ? <ErrorBox error={rowsQ.error} /> : (
          <Table columns={columns} rows={shown} loading={rowsQ.loading && !rowsQ.data.length}
            onRowClick={(r) => setParams({ edit: r.id }, { push: true })} selected={(r) => r.id === editing}
            defaultSort={{ key: 'created_at', direction: 'desc' }}
            empty={needle ? `No leads match "${q.trim()}".`
              : shownMode === 'mine' ? `You have no leads in ${cur?.label || 'this stage'}. Try All owners.`
              : `No leads in ${cur?.label || 'this stage'}.`} />
        )}
      </SplitView>
    </div>
  )
}
$src$::text as source,
$q${
  "stages": {
    "sql": "select api_value as value, label from property_options where object_type_id = 'pc_0010' and property = 'lifecycle_stage' and record_status = 'active' order by display_order",
    "params": {}
  },
  "owners": {
    "sql": "select pc_0000_id as id, name from users where status = 'active' union select owner, owner__label from contacts where owner is not null order by 2",
    "params": {}
  },
  "my_count": {
    "sql": "select count(*) as n from contacts ct where ct.owner = :me and ct.lifecycle_stage is not null",
    "params": {}
  },
  "counts": {
    "sql": "select ct.lifecycle_stage as stage, count(*) as n from contacts ct where ct.lifecycle_stage is not null and (:mode = 'all' or (:mode = 'mine' and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null) or (:mode = 'auto' and (ct.owner = :me or not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null)))) group by 1",
    "params": {
      "mode": "text",
      "oid": "text"
    }
  },
  "rows": {
    "sql": "with st as (select coalesce(:stage, (select api_value from property_options where object_type_id = 'pc_0010' and property = 'lifecycle_stage' and record_status = 'active' order by display_order limit 1)) as s) select ct.pc_0010_id as id, ct.name, (select min(c.name) from associations a join companies c on c.pc_0011_id = a.other_record_id where a.object = 'contacts' and a.other_object = 'companies' and a.record_id = ct.pc_0010_id) as company, ct.owner, ct.owner__label as owner_name, ct.lifecycle_stage, ct.address_city, ct.address_city as city, ct.address_province as state, ct.email, ct.email__all, ct.phone, ct.phone__all, ct.job_title, ct.created_at, (select max(h.changed_at) from property_history h where h.object = 'contacts' and h.property = 'lifecycle_stage' and h.record_id = ct.pc_0010_id and h.new_text = ct.lifecycle_stage) as stage_since from contacts ct where ct.lifecycle_stage = (select s from st) and (:mode = 'all' or (:mode = 'mine' and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null) or (:mode = 'auto' and (ct.owner = :me or not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null)))) order by ct.created_at desc limit 2000",
    "params": {
      "mode": "text",
      "oid": "text",
      "stage": "text"
    }
  },
  "metrics": {
    "sql": "with e as (select h.record_id, h.new_text as stage, min(timezone(:tz, h.changed_at))::date as d from property_history h join contacts ct on ct.pc_0010_id = h.record_id where h.object = 'contacts' and h.property = 'lifecycle_stage' and h.new_text in (:qual, :won) and (:mode = 'all' or (:mode = 'mine' and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null) or (:mode = 'auto' and (ct.owner = :me or not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null)))) group by 1, 2) select count(*) filter (where stage = :qual and d >= :y0::date and d < :mnext::date) as qual_year, count(*) filter (where stage = :qual and d >= :mlast::date and d < :mthis::date) as qual_last, count(*) filter (where stage = :qual and d >= :mthis::date and d < :mnext::date) as qual_this, count(*) filter (where stage = :won and d >= :y0::date and d < :mnext::date) as won_year, count(*) filter (where stage = :won and d >= :mlast::date and d < :mthis::date) as won_last, count(*) filter (where stage = :won and d >= :mthis::date and d < :mnext::date) as won_this from e",
    "params": {
      "mode": "text",
      "oid": "text",
      "qual": "text",
      "won": "text",
      "tz": "text",
      "y0": "text",
      "mlast": "text",
      "mthis": "text",
      "mnext": "text"
    }
  },
  "record": {
    "sql": "select ct.pc_0010_id as id, ct.name, ct.lifecycle_stage, ct.owner, ct.email__all, ct.phone__all, ct.job_title, ct.address_city, ct.created_at, ct.updated_at, (select min(c.name) from associations a join companies c on c.pc_0011_id = a.other_record_id where a.object = 'contacts' and a.other_object = 'companies' and a.record_id = ct.pc_0010_id) as company from contacts ct where ct.pc_0010_id = :id",
    "params": {
      "id": "text"
    }
  },
  "lead_companies": {
    "sql": "select c.pc_0011_id as id, c.name, c.domain, c.address_city, c.address_province, c.phone, c.owner__label as owner_name, (select count(*) from associations x where x.object = 'companies' and x.other_object = 'contacts' and x.record_id = c.pc_0011_id) as contacts from associations a join companies c on c.pc_0011_id = a.other_record_id where a.object = 'contacts' and a.other_object = 'companies' and a.record_id = :id order by c.name",
    "params": {
      "id": "text"
    }
  }
}$q$::text as queries) v
where not exists (select 1 from crm.pc_0055 where lower(slug) = 'prospecting-lead-stages')
  and (select count(*) from meta.pc_0002 p
       where p.object_type_id = 'pc_0010' and p.record_status = 'active'
         and p.api_name in ('lifecycle_stage', 'owner', 'email', 'phone', 'job_title', 'address_city', 'address_province', 'first_name', 'last_name')) = 9;
