import { useState, useEffect, useCallback } from 'react'
import {
  Page, Stack, Row, Card, Table, Tabs, Badge, Button, Select, TextInput, TextArea, Loading, ErrorBox, Empty, RecordLink, ExternalLink,
  useQuery, useParams, setParams, useMe, createRecord, updateRecord, associateRecords, openRecord, navigate, runAutomation,
  formatDate, formatDateTime, formatNumber, type BadgeTone
} from '@pcrm/view'

// Where opportunities come from: a directory of solicitation and research
// sites, the lead inbox (possible opportunities waiting for review, pushed to
// the pipeline when they are worth it), and the intel topics to follow.
// Clicking a source card, a lead or a topic opens it in a panel beside the
// list (full screen on phones; Escape closes), as in OEM Integrations; the
// New button of each tab opens a blank one.
// Lead inbox: "Ingest from email" opens a panel where the rep pastes an email
// or picks one logged in the CRM; Claude reads it ("defense-lead-extract"),
// the rep checks the fields and creates the lead (source email, associated
// with the logged email when one was picked).
// Intel topics: each topic shows its last findings; Search now and Search all
// ask Claude to search the web ("defense-intel-search") and save the findings
// (JSON) and last_searched on the topic. My dashboard's Intel feed does the same.
// Address params: tab (sources | leads | topics), cat, status, lead (a lead id
// or "new"), ingest (1 opens Ingest from email), edit (a source or topic id,
// by tab, or "new").
export const frame = 'fill'

// Runs a package automation: throws the run's error when it failed, else
// returns what the automation answered ({ ok: true, ... } or { ok: false, error }).
async function runAi(key: string, input: unknown): Promise<any> {
  const r = await runAutomation(key, input)
  if (r.status !== 'succeeded') throw new Error(r.error || `The ${key} automation did not finish (${r.status}).`)
  return r.output
}
// an automation error as the viewer should read it
function aiError(e, name) {
  return /not found|not published/i.test(e?.message || '') ? `The ${name} automation is not set up yet. An admin publishes it in Automations.` : e?.message || String(e)
}

const STATUS_TONE: Record<string, BadgeTone> = { new: 'primary', reviewed: 'warning', pushed_to_pipeline: 'money', pushed_to_evaluator: 'money', dismissed: 'muted' }

// The side panel layout, as in OEM Integrations: the list on the left, the
// open record in a full-height panel on the right.
const CSS = `
.sp-root { height: 100vh; }
.sp-layout { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.sp-layout.open { grid-template-columns: minmax(0, 1fr) min(520px, 46%); }
.sp-main { min-height: 0; overflow-y: auto; padding: 2px; margin: -2px; }
.sp-cards { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); }
.sp-on { outline: 2px solid var(--primary); outline-offset: -1px; }
.sp-click { display: flex; flex-direction: column; cursor: pointer; border-radius: var(--radius-lg); }
.sp-click > .v-card { flex: 1; transition: border-color 0.12s; }
.sp-click:hover > .v-card { border-color: color-mix(in srgb, var(--primary) 45%, var(--border)); }
.sp-panel { min-height: 0; display: flex; flex-direction: column; background: var(--page-background); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow-card); overflow: hidden; }
.sp-head { padding: 14px 18px 12px; border-bottom: 1px solid var(--border); display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; }
.sp-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 18px 24px; }
.sp-foot { display: flex; gap: 8px; align-items: center; padding: 10px 18px; border-top: 1px solid var(--border); flex-wrap: wrap; }
.sp-foot .grow { flex: 1; min-width: 0; }
.sp-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.sp-field { min-width: 0; }
.sp-field.wide { grid-column: 1 / -1; }
.sp-field .v-input { width: 100%; box-sizing: border-box; }
.sp-label { font-size: 12px; font-weight: 600; margin-bottom: 4px; }
.sp-section { border-top: 1px solid var(--border); margin-top: 16px; padding-top: 14px; }
@media (max-width: 900px) {
  .sp-layout.open { grid-template-columns: minmax(0, 1fr); }
  .sp-panel { position: fixed; inset: 0; z-index: 40; border: 0; border-radius: 0; }
}
@media (max-width: 520px) { .sp-fields { grid-template-columns: minmax(0, 1fr); } }
`

const str = (v) => (v == null ? '' : String(v))
// a form's values as one comparable string (strings trimmed), for "has anything changed"
const norm = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])))
// form values as record properties: trimmed, blank becomes null
const toProps = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'string' && v.trim() === '' ? null : typeof v === 'string' ? v.trim() : v]))
const opts = (q) => q.data.map((o) => ({ value: o.api_value, label: o.label }))

function useEscape(onClose) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.flatpickr-calendar.open')) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
}

// A record's form: values from the row (or blank), whether anything changed,
// and save (create or update, then onSaved with the record id).
function useForm(blank, row, object, onSaved, check = (f) => null) {
  const [f, setF] = useState(() => (row ? Object.fromEntries(Object.keys(blank).map((k) => [k, str(row[k])])) : { ...blank }))
  const [start] = useState(() => norm(f))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }))
  async function save(extra = {}) {
    const problem = check(f)
    if (problem) return setError(problem)
    setBusy(true)
    setError(null)
    try {
      const props = { ...toProps(f), ...extra }
      if (row) {
        await updateRecord(object, row.id, props)
        onSaved(row.id)
      } else {
        const made = await createRecord(object, props)
        onSaved(made.id)
      }
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }
  return { f, set, dirty: norm(f) !== start, busy, setBusy, error, setError, save }
}

// The whole card opens the panel; its own buttons and links keep their job
// (the Edit button stays the keyboard route).
function ClickCard({ onOpen, children }) {
  return (
    <div className="sp-click" onClick={(e) => { if (!(e.target as HTMLElement).closest('button, a, input, textarea, select, label')) onOpen() }}>
      {children}
    </div>
  )
}

function Field({ label, children, wide = false }) {
  return (
    <div className={wide ? 'sp-field wide' : 'sp-field'}>
      <div className="sp-label">{label}</div>
      {children}
    </div>
  )
}

// The panel frame: header (title, badge, a line under it, Open record and
// close), the body, and the footer (error or hint, Cancel, Save).
function Panel({ label, title, badge = null, sub = '', object, id, onClose, form, saveLabel, hint = '', children }) {
  useEscape(onClose)
  return (
    <section className="sp-panel" role="region" aria-label={label}>
      <header className="sp-head">
        <div style={{ minWidth: 0 }}>
          <Row gap={8} align="center">
            <h2 style={{ fontSize: 18, overflowWrap: 'anywhere' }}>{title}</h2>
            {badge}
          </Row>
          {sub && <div className="small muted" style={{ marginTop: 2, overflowWrap: 'anywhere' }}>{sub}</div>}
        </div>
        <Row gap={6} wrap={false}>
          {id && <Button small onClick={() => openRecord(object, id)}>Open record</Button>}
          <Button small onClick={onClose} aria-label="Close panel">✕</Button>
        </Row>
      </header>
      <div className="sp-body">{children}</div>
      <footer className="sp-foot">
        <div className="grow">{form.error ? <ErrorBox error={form.error} /> : hint ? <span className="small muted">{hint}</span> : null}</div>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={form.busy || !form.dirty || !!hint} onClick={() => form.save()}>{form.busy ? 'Saving…' : saveLabel}</Button>
      </footer>
    </section>
  )
}

const SOURCE_BLANK = { name: '', url: '', category: '', description: '' }

function SourcePanel({ row, cats, onClose, onSaved }) {
  const form = useForm(SOURCE_BLANK, row, 'opportunity_sources', onSaved,
    (f) => (f.url.trim() && !/^https?:\/\//.test(f.url.trim()) ? 'The address must start with https:// or http://' : null))
  const { f, set } = form
  return (
    <Panel label={row ? `Source: ${f.name || 'untitled'}` : 'New source'} title={f.name.trim() || (row ? 'Untitled source' : 'New source')}
      badge={row?.category_label ? <Badge>{row.category_label}</Badge> : null} sub={f.url.trim()}
      object="opportunity_sources" id={row?.id} onClose={onClose} form={form} saveLabel={row ? 'Save changes' : 'Create source'}
      hint={!f.name.trim() ? 'Add a name to save.' : ''}>
      <div className="sp-fields">
        <Field label="Name *" wide><TextInput value={f.name} onChange={set('name')} /></Field>
        <Field label="Address" wide><TextInput value={f.url} onChange={set('url')} placeholder="https://" /></Field>
        <Field label="Category"><Select value={f.category} onChange={set('category')} placeholder="Select" options={opts(cats)} /></Field>
        <Field label="Description" wide><TextArea value={f.description} onChange={set('description')} rows={4} /></Field>
      </div>
      {row?.url && <div className="small" style={{ marginTop: 12 }}><ExternalLink href={row.url}>Visit the site</ExternalLink></div>}
    </Panel>
  )
}

function Sources({ params }) {
  const sources = useQuery('sources')
  const cats = useQuery('source_categories')
  const shown = params.cat ? sources.data.filter((s) => s.category === params.cat) : sources.data
  const editing = params.edit === 'new' ? 'new' : sources.data.find((s) => s.id === params.edit) || null
  const close = useCallback(() => setParams({ edit: '' }), [])
  if (sources.error || cats.error) return <ErrorBox error={sources.error || cats.error} />
  if (sources.loading || cats.loading) return <Loading />
  return (
    <div className={editing ? 'sp-layout open' : 'sp-layout'}>
      <div className="sp-main">
        <Stack gap={12}>
          <Row gap={6}>
            <Button small variant={!params.cat ? 'primary' : undefined} onClick={() => setParams({ cat: '' })}>All</Button>
            {cats.data.map((c) => <Button key={c.api_value} small variant={params.cat === c.api_value ? 'primary' : undefined} onClick={() => setParams({ cat: c.api_value })}>{c.label}</Button>)}
          </Row>
          {!shown.length ? <Empty>No sources here yet. Add one with New source.</Empty> : (
            <div className="sp-cards">
              {shown.map((s) => (
                <ClickCard key={s.id} onOpen={() => setParams({ edit: s.id })}>
                  <Card className={editing !== 'new' && editing?.id === s.id ? 'sp-on' : undefined}
                    title={s.url ? <ExternalLink href={s.url}>{s.name}</ExternalLink> : s.name} subtitle={s.category_label || undefined}
                    actions={<Button small onClick={() => setParams({ edit: s.id })}>Edit</Button>}>
                    <div className="small muted" style={{ overflowWrap: 'anywhere' }}>{s.description || (s.url ? s.url : 'No address yet: add it with Edit.')}</div>
                  </Card>
                </ClickCard>
              ))}
            </div>
          )}
        </Stack>
      </div>
      {editing && (
        <SourcePanel key={editing === 'new' ? 'new' : editing.id} row={editing === 'new' ? null : editing} cats={cats}
          onClose={close} onSaved={() => { setParams({ edit: '' }); sources.refresh() }} />
      )}
    </div>
  )
}

const LEAD_BLANK = { name: '', agency: '', solicitation_number: '', due_date: '', summary: '', raw_text: '' }

function LeadPanel({ lead, me, firstStage, onClose, onChanged, onCreated }) {
  const form = useForm(LEAD_BLANK, lead, 'leads', (id) => (lead ? onChanged() : onCreated(id)))
  const { f, set, busy, setBusy, setError } = form
  async function run(fn) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      onChanged()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const setStatus = (status) => run(() => updateRecord('leads', lead.id, { status }))
  const push = () => run(async () => {
    const deal = await createRecord('deals', {
      name: lead.name, pipeline: 'defense', ...(firstStage ? { stage: firstStage } : {}),
      solicitation_number: lead.solicitation_number || null, description: lead.summary || null,
      ...(lead.due_date ? { next_step: 'Respond to the solicitation', next_step_date: lead.due_date } : {})
    })
    await associateRecords('leads', lead.id, 'deals', deal.id)
    await updateRecord('leads', lead.id, { status: 'pushed_to_pipeline' })
    navigate(`/view/#defense-pipeline?mode=workspace&deal=${deal.id}`)
  })
  // a new lead is entered by hand: source manual, owned by whoever adds it
  const newForm = lead ? form : { ...form, save: () => form.save({ source: 'manual', ...(me.id ? { owner: me.id } : {}) }) }
  return (
    <Panel label={lead ? `Lead: ${f.name || 'untitled'}` : 'New lead'} title={f.name.trim() || (lead ? 'Untitled lead' : 'New lead')}
      badge={lead ? <Badge tone={STATUS_TONE[lead.status]}>{lead.status_label || 'New'}</Badge> : null}
      sub={lead ? [lead.source ? `From ${lead.source}` : null, lead.owner_name].filter(Boolean).join(' · ') : 'Paste the tender email or notice; push it to the pipeline once reviewed'}
      object="leads" id={lead?.id} onClose={onClose} form={newForm} saveLabel={lead ? 'Save changes' : 'Create lead'}
      hint={!f.name.trim() ? 'Add a title to save.' : ''}>
      {lead && (
        <Stack gap={8} style={{ marginBottom: 16 }}>
          {lead.deal_id ? (
            <Row gap={6}><span className="small">In the pipeline:</span><a className="v-link" href="#" onClick={(e) => { e.preventDefault(); navigate(`/view/#defense-pipeline?mode=workspace&deal=${lead.deal_id}`) }}>open the opportunity</a></Row>
          ) : (
            <Row gap={6}>
              <Button small variant="primary" disabled={busy || form.dirty} onClick={push} title={form.dirty ? 'Save your changes first' : undefined}>Push to pipeline</Button>
              {lead.status !== 'reviewed' && <Button small disabled={busy} onClick={() => setStatus('reviewed')}>Mark reviewed</Button>}
              {lead.status !== 'dismissed' && <Button small disabled={busy} onClick={() => setStatus('dismissed')}>Dismiss</Button>}
            </Row>
          )}
        </Stack>
      )}
      <div className="sp-fields">
        <Field label="Title *" wide><TextInput value={f.name} onChange={set('name')} /></Field>
        <Field label="Agency"><TextInput value={f.agency} onChange={set('agency')} /></Field>
        <Field label="Solicitation number"><TextInput value={f.solicitation_number} onChange={set('solicitation_number')} /></Field>
        <Field label="Response due"><TextInput type="date" value={f.due_date} onChange={set('due_date')} /></Field>
        <Field label="Summary" wide><TextArea value={f.summary} onChange={set('summary')} rows={5} /></Field>
        <Field label="Notice text" wide><TextArea value={f.raw_text} onChange={set('raw_text')} rows={8} placeholder="The notice text" /></Field>
      </div>
    </Panel>
  )
}

// A logged email's body as plain text: the query strips the tags, this
// decodes the common entities and tidies the blank lines.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
// the logged email's HTML as text: style and script blocks dropped, line-ending tags as new lines, other tags removed
function stripHtml(v) {
  return str(v)
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/(style|script)>/gi, ' ')
    .replace(/<br[^>]*>|<\/p>|<\/div>|<\/tr>|<\/li>|<\/h[1-6]>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .slice(0, 60000)
}

function emailText(v) {
  return str(v)
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
      }
      return ENTITIES[e.toLowerCase()] ?? m
    })
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const EXTRACT_BLANK = { name: '', agency: '', solicitation_number: '', due_date: '', summary: '', url: '', contact_name: '', contact_email: '' }

// Ingest from email: paste the email or pick a logged one, Claude reads it
// into the fields of a lead, the rep checks them and creates the lead.
function IngestPanel({ me, onClose, onCreated }) {
  useEscape(onClose)
  const [mode, setMode] = useState('paste')
  const [mail, setMail] = useState({ subject: '', from: '', body: '' })
  const [emailId, setEmailId] = useState('')
  const emails = useQuery('recent_emails', {}, { enabled: mode === 'logged' })
  const [lead, setLead] = useState(null)
  const [notOpportunity, setNotOpportunity] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState(null)
  const setM = (k) => (v) => setMail((m) => ({ ...m, [k]: v }))
  const setL = (k) => (v) => setLead((l) => ({ ...l, [k]: v }))
  const tooShort = mail.body.trim().length < 20
  // the logged email the lead will be associated with (only while picking from the CRM)
  const linked = mode === 'logged' ? emailId : ''

  function pick(r) {
    setEmailId(r.id)
    setMail({ subject: str(r.subject), from: str(r.from_address), body: emailText(stripHtml(r.body_html)) })
  }

  async function read() {
    setBusy('read')
    setError(null)
    try {
      const data = await runAi('defense-lead-extract', {
        text: mail.body.trim(), subject: mail.subject.trim() || undefined, from: mail.from.trim() || undefined
      })
      if (!data || data.ok !== true || !data.lead) throw new Error(data?.error || 'Claude gave no answer. Try again.')
      setLead(Object.fromEntries(Object.keys(EXTRACT_BLANK).map((k) => [k, str(data.lead[k])])))
      setNotOpportunity(data.lead.is_opportunity === false)
    } catch (e) {
      setError(aiError(e, 'Defense: Lead from email'))
    } finally {
      setBusy('')
    }
  }

  async function create() {
    const t = (k) => lead[k].trim()
    const contact = [t('contact_name'), t('contact_email') ? `<${t('contact_email')}>` : ''].filter(Boolean).join(', ')
    const extra = [t('url') ? `- **Notice:** <${t('url')}>` : '', contact ? `- **Contact:** ${contact}` : ''].filter(Boolean).join('\n')
    const summary = [t('summary'), extra].filter(Boolean).join('\n\n')
    const head = [mail.subject.trim() ? `Subject: ${mail.subject.trim()}` : '', mail.from.trim() ? `From: ${mail.from.trim()}` : ''].filter(Boolean).join('\n')
    setBusy('create')
    setError(null)
    try {
      const made = await createRecord('leads', {
        name: t('name'), agency: t('agency') || null, solicitation_number: t('solicitation_number') || null,
        due_date: /^\d{4}-\d{2}-\d{2}$/.test(t('due_date')) ? t('due_date') : null,
        summary: summary || null, raw_text: [head, mail.body.trim()].filter(Boolean).join('\n\n'),
        source: 'email', status: 'new', ...(me.id ? { owner: me.id } : {})
      })
      let note = ''
      if (linked) {
        try {
          await associateRecords('leads', made.id, 'emails', linked)
        } catch (e) {
          note = `The lead was created, but it could not be associated with the email: ${e.message}`
        }
      }
      onCreated(made.id, note)
    } catch (e) {
      setError(e.message)
      setBusy('')
    }
  }

  return (
    <section className="sp-panel" role="region" aria-label="Ingest from email">
      <header className="sp-head">
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: 18 }}>Ingest from email</h2>
          <div className="small muted" style={{ marginTop: 2 }}>Paste a bid alert or notice, or pick an email logged in the CRM. Claude reads it into a lead for you to check.</div>
        </div>
        <Button small onClick={onClose} aria-label="Close panel">✕</Button>
      </header>
      <div className="sp-body">
        <Stack gap={12}>
          <Row gap={6}>
            <Button small variant={mode === 'paste' ? 'primary' : undefined} onClick={() => setMode('paste')}>Paste the email</Button>
            <Button small variant={mode === 'logged' ? 'primary' : undefined} onClick={() => setMode('logged')}>Pick a logged email</Button>
          </Row>
          {mode === 'logged' && (
            <Table rows={emails.data} loading={emails.loading} error={emails.error} maxHeight={260} cards={false}
              onRowClick={pick} selected={(r) => r.id === emailId} empty="No logged emails you can read."
              columns={[
                { key: 'subject', label: 'Email', render: (r) => <div><div style={{ fontWeight: 600 }}>{r.subject || '(no subject)'}</div><div className="small muted">{r.from_address || ''}</div></div> },
                { key: 'sent_at', label: 'Date', render: (r) => formatDate(r.sent_at || r.created_at) }
              ]} />
          )}
          {(mode === 'paste' || emailId) && (
            <div className="sp-fields">
              <Field label="Subject"><TextInput value={mail.subject} onChange={setM('subject')} /></Field>
              <Field label="From"><TextInput value={mail.from} onChange={setM('from')} /></Field>
              <Field label="Email text *" wide><TextArea value={mail.body} onChange={setM('body')} rows={10} snippets={false} placeholder="The body of the email" /></Field>
            </div>
          )}
          {mode === 'logged' && !emailId && !emails.loading && emails.data.length > 0 && <div className="small muted">Pick an email above to read it.</div>}
          <Row gap={8}>
            <Button variant={lead ? undefined : 'primary'} disabled={!!busy || tooShort} onClick={read}>{busy === 'read' ? 'Reading…' : lead ? 'Read again' : 'Read with AI'}</Button>
            {tooShort && <span className="small muted">Add the email text first.</span>}
          </Row>
        </Stack>
        {lead && (
          <div className="sp-section">
            <div className="sp-label" style={{ fontSize: 14 }}>The lead</div>
            {notOpportunity && (
              <Row gap={6} style={{ marginBottom: 10 }}>
                <Badge tone="warning">Maybe not an opportunity</Badge>
                <span className="small muted">Claude does not read this email as a solicitation or bid. You can still create the lead.</span>
              </Row>
            )}
            <div className="sp-fields">
              <Field label="Title *" wide><TextInput value={lead.name} onChange={setL('name')} /></Field>
              <Field label="Agency"><TextInput value={lead.agency} onChange={setL('agency')} /></Field>
              <Field label="Solicitation number"><TextInput value={lead.solicitation_number} onChange={setL('solicitation_number')} /></Field>
              <Field label="Response due"><TextInput type="date" value={lead.due_date} onChange={setL('due_date')} /></Field>
              <Field label="Notice address"><TextInput value={lead.url} onChange={setL('url')} placeholder="https://" /></Field>
              <Field label="Summary" wide><TextArea value={lead.summary} onChange={setL('summary')} rows={5} /></Field>
              <Field label="Contact name"><TextInput value={lead.contact_name} onChange={setL('contact_name')} /></Field>
              <Field label="Contact email"><TextInput value={lead.contact_email} onChange={setL('contact_email')} /></Field>
            </div>
            <div className="small muted" style={{ marginTop: 8 }}>The notice address and contact are added to the summary. The email text is kept as the lead's original text.</div>
          </div>
        )}
      </div>
      <footer className="sp-foot">
        <div className="grow">{error ? <ErrorBox error={error} /> : lead && !lead.name.trim() ? <span className="small muted">Add a title to create the lead.</span> : !lead ? <span className="small muted">Read the email first.</span> : null}</div>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!lead || !lead.name.trim() || !!busy} onClick={create}>{busy === 'create' ? 'Creating…' : 'Create lead'}</Button>
      </footer>
    </section>
  )
}

function Leads({ params, me }) {
  const leads = useQuery('leads')
  const statuses = useQuery('lead_statuses')
  const first = useQuery('first_stage')
  const shown = params.status ? leads.data.filter((l) => l.status === params.status) : leads.data.filter((l) => l.status !== 'dismissed')
  const ingesting = params.ingest === '1'
  const selected = ingesting ? null : params.lead === 'new' ? 'new' : leads.data.find((l) => l.id === params.lead) || null
  const close = useCallback(() => setParams({ lead: '' }), [])
  const closeIngest = useCallback(() => setParams({ ingest: '' }), [])
  const [notice, setNotice] = useState('')
  return (
    <div className={selected || ingesting ? 'sp-layout open' : 'sp-layout'}>
      <div className="sp-main">
        <Stack gap={12}>
          <Row gap={6}>
            <Select small value={params.status || ''} placeholder="Open leads" options={[...opts(statuses)]} onChange={(v) => setParams({ status: v })} />
            <Button small onClick={() => { setNotice(''); setParams({ ingest: '1', lead: '' }) }}>Ingest from email</Button>
          </Row>
          {notice && <ErrorBox error={notice} />}
          <Card title={`${formatNumber(shown.length)} leads`} subtitle="Newest first">
            <Table rows={shown} loading={leads.loading} error={leads.error} onRowClick={(r) => setParams({ lead: r.id, ingest: '' })} selected={(r) => r.id === params.lead}
              empty={params.status ? 'No leads with this status.' : 'No open leads. Add one, or have tender emails create them.'}
              columns={[
                { key: 'name', label: 'Lead', render: (r) => <div><div style={{ fontWeight: 600 }}>{r.name}</div><div className="small muted">{r.agency || ''}</div></div> },
                { key: 'due_date', label: 'Due', render: (r) => (r.due_date ? formatDate(r.due_date) : '--'), hideOnMobile: true },
                { key: 'status', label: 'Status', render: (r) => <Badge tone={STATUS_TONE[r.status]}>{r.status_label || 'New'}</Badge> }
              ]} />
          </Card>
        </Stack>
      </div>
      {selected && (
        <LeadPanel key={selected === 'new' ? 'new' : selected.id} lead={selected === 'new' ? null : selected} me={me}
          firstStage={first.data[0]?.api_value} onClose={close}
          onChanged={() => leads.refresh()} onCreated={(id) => { leads.refresh(); setParams({ lead: id }) }} />
      )}
      {ingesting && (
        <IngestPanel me={me} onClose={closeIngest}
          onCreated={(id, note) => { setNotice(note); leads.refresh(); setParams({ ingest: '', lead: id }) }} />
      )}
    </div>
  )
}

// A topic's saved findings (JSON text) read safely: null when never searched
// or unreadable; items without an http(s) address are left out.
function parseFindings(v) {
  if (!v) return null
  try {
    const f = typeof v === 'string' ? JSON.parse(v) : v
    if (!f || typeof f !== 'object') return null
    const items = (Array.isArray(f.items) ? f.items : [])
      .filter((i) => i && typeof i === 'object' && typeof i.url === 'string' && /^https?:\/\//i.test(i.url))
      .map((i) => ({ title: str(i.title) || i.url, url: i.url, source: str(i.source), date: str(i.date), why: str(i.why) }))
    return { summary: str(f.summary), items, searched_at: str(f.searched_at) }
  } catch {
    return null
  }
}

// Search now and Search all: asks Claude to search the web for each topic, one
// after another, and saves the findings and last_searched on the topic.
// busy is { id, name, done, total } while running; errors by topic id.
function useIntelSearch(onSaved) {
  const [busy, setBusy] = useState(null)
  const [errors, setErrors] = useState({})
  async function run(list) {
    if (busy || !list.length) return
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([id]) => !list.some((t) => t.id === id))))
    for (let i = 0; i < list.length; i++) {
      const t = list[i]
      setBusy({ id: t.id, name: t.name, done: i, total: list.length })
      try {
        const data = await runAi('defense-intel-search', { topic: { name: str(t.name), topic_type: str(t.topic_type), query: str(t.query) } })
        if (!data || data.ok !== true || !data.findings) throw new Error(data?.error || 'Claude gave no findings. Try again.')
        await updateRecord('intel_topics', t.id, { findings: JSON.stringify(data.findings), last_searched: new Date().toISOString() })
      } catch (e) {
        const msg = aiError(e, 'Defense: Intel search')
        setErrors((x) => ({ ...x, [t.id]: msg }))
        // the automation is missing or the viewer refused the change: the rest would fail the same way
        if (/not set up yet|did not allow/i.test(msg)) break
      }
      onSaved()
    }
    setBusy(null)
  }
  return { busy, errors, searchOne: (t) => run([t]), searchAll: run }
}

function Findings({ topic }) {
  const f = parseFindings(topic.findings)
  if (!f) return <div className="small muted">{topic.findings ? 'The saved findings could not be read. Search again.' : 'Not searched yet.'}</div>
  return (
    <Stack gap={10}>
      {f.summary && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{f.summary}</div>}
      {!f.items.length ? <div className="small muted">No sourced items in the last search.</div> : f.items.map((i, n) => (
        <div key={n} style={{ minWidth: 0 }}>
          <ExternalLink href={i.url} style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{i.title}</ExternalLink>
          <div className="small muted">{[i.source, i.date ? formatDate(i.date) : ''].filter(Boolean).join(' · ')}</div>
          {i.why && <div className="small">{i.why}</div>}
        </div>
      ))}
    </Stack>
  )
}

const TOPIC_BLANK = { name: '', topic_type: 'topic', query: '' }

function TopicPanel({ row, types, onClose, onSaved }) {
  const form = useForm(TOPIC_BLANK, row, 'intel_topics', onSaved)
  const { f, set } = form
  return (
    <Panel label={row ? `Intel topic: ${f.name || 'untitled'}` : 'New intel topic'} title={f.name.trim() || (row ? 'Untitled topic' : 'New topic')}
      badge={row?.topic_type_label ? <Badge>{row.topic_type_label}</Badge> : null}
      object="intel_topics" id={row?.id} onClose={onClose} form={form} saveLabel={row ? 'Save changes' : 'Create topic'}
      hint={!f.name.trim() ? 'Add a name to save.' : ''}>
      <div className="sp-fields">
        <Field label="Topic *" wide><TextInput value={f.name} onChange={set('name')} /></Field>
        <Field label="Type"><Select value={f.topic_type} onChange={set('topic_type')} options={opts(types)} /></Field>
        <Field label="Search for" wide><TextInput value={f.query} onChange={set('query')} placeholder="Words to search the news for" /></Field>
      </div>
    </Panel>
  )
}

function Topics({ params }) {
  const topics = useQuery('topics')
  const types = useQuery('topic_types')
  const search = useIntelSearch(() => topics.refresh())
  const editing = params.edit === 'new' ? 'new' : topics.data.find((t) => t.id === params.edit) || null
  const close = useCallback(() => setParams({ edit: '' }), [])
  const { busy } = search
  return (
    <div className={editing ? 'sp-layout open' : 'sp-layout'}>
      <div className="sp-main">
        <Stack gap={12}>
          <Row gap={8}>
            <Button small variant="primary" disabled={!!busy || !topics.data.length} onClick={() => search.searchAll(topics.data)}>Search all</Button>
            <span className="small muted">
              {busy ? `Searching ${busy.done + 1} of ${busy.total}: ${busy.name}` : 'Search now asks Claude to search the web for the topic and saves what it finds on the topic.'}
            </span>
          </Row>
          {topics.error ? <ErrorBox error={topics.error} /> : topics.loading ? <Loading /> : !topics.data.length ? <Empty>No topics yet. Add one with New topic.</Empty> : topics.data.map((t) => (
            <ClickCard key={t.id} onOpen={() => setParams({ edit: t.id })}>
              <Card className={editing !== 'new' && editing?.id === t.id ? 'sp-on' : undefined} title={t.name}
                subtitle={[t.topic_type_label, t.query ? `Search for: ${t.query}` : '', t.last_searched ? `Last searched ${formatDateTime(t.last_searched)}` : 'Never searched'].filter(Boolean).join(' · ')}
                actions={<Row gap={6} wrap={false}>
                  <Button small disabled={!!busy} onClick={() => search.searchOne(t)}>{busy?.id === t.id ? 'Searching…' : 'Search now'}</Button>
                  <Button small onClick={() => setParams({ edit: t.id })}>Edit</Button>
                </Row>}>
                <Stack gap={8}>
                  {search.errors[t.id] && <ErrorBox error={search.errors[t.id]} />}
                  <Findings topic={t} />
                </Stack>
              </Card>
            </ClickCard>
          ))}
        </Stack>
      </div>
      {editing && (
        <TopicPanel key={editing === 'new' ? 'new' : editing.id} row={editing === 'new' ? null : editing} types={types}
          onClose={close} onSaved={() => { setParams({ edit: '' }); topics.refresh() }} />
      )}
    </div>
  )
}

export default function OpportunityDiscovery() {
  const params = useParams()
  const me = useMe()
  // ingest=1 (My dashboard's Ingest from email) opens the lead inbox with the panel
  const tab = params.ingest === '1' ? 'leads' : ['leads', 'topics'].includes(params.tab) ? params.tab : 'sources'
  const add = tab === 'leads' ? () => setParams({ lead: 'new', ingest: '' }) : () => setParams({ edit: 'new' })
  return (
    <Page className="sp-root" title="Opportunity discovery" subtitle="Where to find solicitations, and the leads waiting for review"
      actions={<Button small variant="primary" onClick={add}>{tab === 'sources' ? 'New source' : tab === 'leads' ? 'Add a lead' : 'New topic'}</Button>}>
      <style>{CSS}</style>
      <Tabs tabs={[{ key: 'sources', label: 'Sources' }, { key: 'leads', label: 'Lead inbox' }, { key: 'topics', label: 'Intel topics' }]} value={tab}
        onChange={(k) => setParams({ tab: k === 'sources' ? '' : k, lead: '', ingest: '', status: '', cat: '', edit: '' })} />
      {tab === 'sources' ? <Sources params={params} /> : tab === 'leads' ? <Leads params={params} me={me} /> : <Topics params={params} />}
    </Page>
  )
}
