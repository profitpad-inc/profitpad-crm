import { useState, useEffect, useCallback } from 'react'
import {
  Page, Grid, Stack, Row, Card, Stat, Table, Tabs, Badge, Button, Select, TextInput, TextArea, DateInput, Loading, ErrorBox, Empty, FileInput, FileImage,
  useQuery, useParams, setParams, useMe, createRecord, updateRecord, associateRecords, openRecord,
  runAutomation, composeEmail, printDocument, downloadFile, toCsv, escapeHtml, copyText, getFileBlob, getFiles,
  formatMoney, formatDate, formatDateTime, formatNumber, type BadgeTone
} from '@pcrm/view'

// Travel: trips with their itinerary, budget against what was spent, and
// approval; expenses with a photo of the receipt. Amounts are USD, as on the
// trip and expense records. Clicking a trip (or New trip) opens it in a panel
// beside the list, with its approval buttons and budget; clicking an expense
// opens it the same way (full screen on phones; Escape closes).
// Address params: tab (trips | expenses), trip (a trip id, or "new"; on the
// expenses tab it filters the list), expense (an expense id), when (upcoming | past | all).
export const frame = 'fill'

const STATUS_TONE: Record<string, BadgeTone> = { planning: 'muted', pending_approval: 'warning', approved: 'money', rejected: 'danger', completed: 'primary', cancelled: 'muted' }
const usd = (v) => (v == null ? '--' : formatMoney(v, 'USD'))
// Runs a package automation and gives back what it returned; throws the
// run's error when the run did not succeed, or the automation's own error.
async function runAi(key: string, input: unknown): Promise<any> {
  const r = await runAutomation(key, input)
  if (r.status !== 'succeeded') throw new Error(r.error || `The ${key} automation did not finish (${r.status}).`)
  const out: any = r.output
  if (out && out.ok === false) throw new Error(out.error || 'The automation could not finish.')
  return out
}

// Plain text from Claude as email HTML: blank lines make paragraphs, single newlines <br>
const textToHtml = (text) => String(text ?? '').trim().split(/\n\s*\n/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('')

// A receipt file as base64 for the reader: photos shrunk to at most 1600px
// and sent as JPEG; PDFs (and images the browser cannot draw, like HEIC) as they are.
const MAX_SIDE = 1600
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = () => reject(new Error('Could not read the file.'))
    r.readAsDataURL(blob)
  })
}
async function shrinkPhoto(blob: Blob): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(blob)
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bmp.width * scale))
    canvas.height = Math.max(1, Math.round(bmp.height * scale))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    bmp.close?.()
    return await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.85))
  } catch {
    return null
  }
}
async function receiptPayload(blob: Blob, name: string, type: string) {
  const mime = (type || blob.type || '').toLowerCase()
  if (mime.startsWith('image/')) {
    const small = await shrinkPhoto(blob)
    if (small) return { name: name.replace(/\.[^.]+$/, '') + '.jpg', mime_type: 'image/jpeg', base64: await blobToBase64(small) }
  }
  return { name, mime_type: mime, base64: await blobToBase64(blob) }
}
async function readReceipt(source: { blob: Blob; name: string; type: string }, catOptions) {
  const file = await receiptPayload(source.blob, source.name || 'receipt', source.type)
  const out = await runAi('defense-receipt-reader', { file, categories: catOptions.map((c) => ({ value: c.value, label: c.label })) })
  return out.receipt || {}
}
// An uploaded receipt by id: its bytes, name and type
async function receiptById(id: string) {
  const [blob, info] = await Promise.all([getFileBlob(id), getFiles([id]).then((l) => l[0]).catch(() => null)])
  return { blob, name: info?.name || 'receipt', type: info?.mime_type || blob.type || '' }
}
const currencyNote = (c) => (c && c !== 'USD' ? `The receipt is in ${c}. Amounts are stored in USD, so convert the amount before saving.` : null)

const fileDate = () => new Date().toISOString().slice(0, 10)

// The side panel layout, as in OEM Integrations: the list on the left, the
// open record in a full-height panel on the right.
const CSS = `
.sp-root { height: 100vh; }
.sp-layout { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.sp-layout.open { grid-template-columns: minmax(0, 1fr) min(520px, 46%); }
.sp-main { min-height: 0; overflow-y: auto; padding: 2px; margin: -2px; }
.sp-panel { min-height: 0; display: flex; flex-direction: column; background: var(--page-background); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow-card); overflow: hidden; }
.sp-head { padding: 14px 18px 12px; border-bottom: 1px solid var(--border); display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; }
.sp-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 18px 24px; }
.sp-foot { display: flex; gap: 8px; align-items: center; padding: 10px 18px; border-top: 1px solid var(--border); flex-wrap: wrap; }
.sp-foot .grow { flex: 1; min-width: 0; }
.sp-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.sp-field { min-width: 0; }
.sp-field.wide { grid-column: 1 / -1; }
.sp-field .v-input { width: 100%; box-sizing: border-box; }
.sp-field .v-date { display: block; }
.sp-label { font-size: 12px; font-weight: 600; margin-bottom: 4px; }
.sp-section { grid-column: 1 / -1; font-weight: 700; margin-top: 8px; padding-top: 12px; border-top: 1px solid var(--border); }
@media (max-width: 900px) {
  .sp-layout.open { grid-template-columns: minmax(0, 1fr); }
  .sp-panel { position: fixed; inset: 0; z-index: 40; border: 0; border-radius: 0; }
}
@media (max-width: 520px) { .sp-fields { grid-template-columns: minmax(0, 1fr); } }
`

const pad = (n) => String(n).padStart(2, '0')
// dates arrive as 'YYYY-MM-DD' (or a Date); the form keeps 'YYYY-MM-DD'
const dateStr = (v) => (v == null || v === '' ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10))
// timestamps arrive as Date objects; the picker with time takes local 'YYYY-MM-DDTHH:MM'
const dtStr = (v) => {
  if (v == null || v === '') return ''
  const d = v instanceof Date ? v : new Date(v)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const str = (v) => (v == null ? '' : String(v))
// a form's values as one comparable string (strings trimmed), for "has anything changed"
const norm = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])))

function useEscape(onClose) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.flatpickr-calendar.open')) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
}

function Field({ label, children, wide = false }) {
  return (
    <div className={wide ? 'sp-field wide' : 'sp-field'}>
      <div className="sp-label">{label}</div>
      {children}
    </div>
  )
}

function PanelHead({ title, badge, sub, object, id, onClose }) {
  return (
    <header className="sp-head">
      <div style={{ minWidth: 0 }}>
        <Row gap={8} align="center">
          <h2 style={{ fontSize: 18, overflowWrap: 'anywhere' }}>{title}</h2>
          {badge}
        </Row>
        {sub && <div className="small muted" style={{ marginTop: 2 }}>{sub}</div>}
      </div>
      <Row gap={6} wrap={false}>
        {id && <Button small onClick={() => openRecord(object, id)}>Open record</Button>}
        <Button small onClick={onClose} aria-label="Close panel">✕</Button>
      </Row>
    </header>
  )
}

const TEXT = ['name', 'destination', 'purpose', 'status', 'travel_poc', 'approver', 'ooo_email', 'outbound_from', 'outbound_to', 'outbound_flight', 'return_from', 'return_to', 'return_flight', 'hotel_name', 'hotel_address']
const DATES = ['start_date', 'end_date', 'check_in', 'check_out']
const TIMES = ['outbound_at', 'return_at']
const MONEY = ['est_airfare', 'est_hotel', 'est_meals', 'est_other']

function tripForm(t) {
  const f = {}
  for (const k of TEXT) f[k] = t ? str(t[k]) : ''
  for (const k of DATES) f[k] = t ? dateStr(t[k]) : ''
  for (const k of TIMES) f[k] = t ? dtStr(t[k]) : ''
  for (const k of MONEY) f[k] = t ? str(t[k]) : ''
  if (!t) f.status = 'planning'
  return f
}

// The approval request for a saved trip, as HTML for printDocument or the
// email composer (email: tables get their own lines, since mail has no print style).
function approvalHtml(trip, { approver, expenses, email = false }) {
  const e = escapeHtml
  const tb = email ? ' border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse"' : ''
  const num = email ? ' class="num" align="right"' : ' class="num"'
  const dates = trip.start_date ? `${formatDate(trip.start_date)}${trip.end_date && dateStr(trip.end_date) !== dateStr(trip.start_date) ? ` to ${formatDate(trip.end_date)}` : ''}` : 'Not set'
  const row = (k, v) => `<tr><th align="left">${e(k)}</th><td>${e(v || '--')}</td></tr>`
  const lines = [['Airfare', trip.est_airfare], ['Hotel', trip.est_hotel], ['Meals', trip.est_meals], ['Other', trip.est_other]]
  const estTotal = trip.est_total != null ? Number(trip.est_total) : lines.reduce((s, [, v]) => s + (Number(v) || 0), 0)
  const spent = expenses.reduce((s, x) => s + (Number(x.amount) || 0), 0)
  const leg = (from, to, at, flight) => [[from, to].filter(Boolean).join(' to '), at ? formatDateTime(at) : null, flight].filter(Boolean).join(', ')
  const out = []
  out.push(`<h1>Travel approval request</h1>`)
  out.push(`<p class="muted">${e(trip.name || 'Trip')} · prepared ${e(formatDate(new Date().toISOString().slice(0, 10)))}</p>`)
  out.push(`<table${tb}><tbody>`
    + row('Traveller', trip.traveller)
    + row('Approver', approver?.name || trip.approver_name)
    + row('Dates', dates)
    + row('Destination', trip.destination)
    + row('Status', trip.status_label)
    + (trip.poc ? row('Point of contact while away', trip.poc) : '')
    + (trip.event ? row('Event', trip.event) : '')
    + `</tbody></table>`)
  out.push(`<h2>Purpose</h2><p>${trip.purpose ? e(trip.purpose).replace(/\n/g, '<br>') : '<span class="muted">Not given</span>'}</p>`)
  const outbound = leg(trip.outbound_from, trip.outbound_to, trip.outbound_at, trip.outbound_flight)
  const ret = leg(trip.return_from, trip.return_to, trip.return_at, trip.return_flight)
  const hotel = [trip.hotel_name, trip.hotel_address].filter(Boolean).join(', ')
  const stay = trip.check_in || trip.check_out ? `${trip.check_in ? formatDate(trip.check_in) : '?'} to ${trip.check_out ? formatDate(trip.check_out) : '?'}` : ''
  out.push(`<h2>Itinerary</h2><table${tb}><tbody>`
    + row('Outbound', outbound)
    + row('Return', ret)
    + row('Hotel', hotel)
    + (stay ? row('Stay', stay) : '')
    + `</tbody></table>`)
  out.push(`<h2>Estimated costs (USD)</h2><table${tb}><thead><tr><th align="left">Item</th><th${num}>Amount</th></tr></thead><tbody>`
    + lines.map(([k, v]) => `<tr><td>${e(k)}</td><td${num}>${e(usd(v))}</td></tr>`).join('')
    + `<tr><td><b>Estimated total</b></td><td${num}><b>${e(usd(estTotal))}</b></td></tr></tbody></table>`)
  out.push(`<h2>Expenses so far</h2>`)
  if (expenses.length) {
    out.push(`<table${tb}><thead><tr><th align="left">Date</th><th align="left">Expense</th><th align="left">Category</th><th${num}>Amount</th></tr></thead><tbody>`
      + expenses.map((x) => `<tr><td>${e(x.expense_date ? formatDate(x.expense_date) : '--')}</td><td>${e([x.name, x.vendor].filter(Boolean).join(', ') || '--')}</td><td>${e(x.category_label || '--')}</td><td${num}>${e(usd(x.amount))}</td></tr>`).join('')
      + `</tbody></table>`)
  } else {
    out.push(`<p class="muted">No expenses associated with the trip yet.</p>`)
  }
  out.push(`<table${tb}><tbody>`
    + `<tr><td>Spent</td><td${num}>${e(usd(spent))}</td></tr>`
    + `<tr><td>Budget (estimated total)</td><td${num}>${e(usd(estTotal))}</td></tr>`
    + `<tr><td><b>${spent > estTotal ? 'Over budget by' : 'Left in budget'}</b></td><td${num}><b>${e(usd(Math.abs(estTotal - spent)))}</b></td></tr>`
    + `</tbody></table>`)
  if (trip.approval_notes) out.push(`<h2>Notes</h2><p>${e(trip.approval_notes).replace(/\n/g, '<br>')}</p>`)
  return out.join('\n')
}

function TripPanel({ trip, me, expenses, users, statusOptions, onClose, onSaved, onCreated }) {
  const [f, setF] = useState(() => tripForm(trip))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }))
  // Save stays greyed out until something changed
  const [start, setStart] = useState(f)
  const dirty = norm(f) !== norm(start)
  useEscape(onClose)
  const [share, setShare] = useState(false)
  const [writing, setWriting] = useState(false)
  const [copied, setCopied] = useState(false)
  const [approval, setApproval] = useState(false)
  const userOptions = users.filter((u) => u.status === 'active' || u.id === f.travel_poc || u.id === f.approver).map((u) => ({ value: u.id, label: u.name || u.email || u.id }))
  const canAssign = me.is_admin || (!trip && !!me.id)
  const approverOptions = !trip && !me.is_admin ? userOptions.filter((u) => u.value !== me.id) : userOptions
  // the approver decides with the buttons above; a Super Admin may set any status (past trips)
  const editableStatuses = statusOptions.filter(({ value }) => me.is_admin || value === trip?.status ||
    (value !== 'approved' && value !== 'rejected' && (value !== 'completed' || trip?.status === 'approved')))
  async function writeOoo() {
    setError(null)
    if (!f.start_date || !f.end_date) return setError('Set the start and end dates first, so the reply can say when you are back.')
    const poc = users.find((u) => u.id === f.travel_poc)
    setWriting(true)
    try {
      const out = await runAi('defense-ooo-email', {
        trip: { start_date: f.start_date, end_date: f.end_date, destination: f.destination.trim(), purpose: f.purpose.trim() },
        traveller: trip?.traveller || me.name || '',
        poc: poc ? { name: poc.name, email: poc.email || '', phone: '' } : null,
        share_destination: share
      })
      const body = String(out.email?.body || '').trim()
      if (!body) throw new Error('Claude gave no reply text.')
      setF((x) => ({ ...x, ooo_email: body }))
    } catch (e) {
      setError(e.message)
    } finally {
      setWriting(false)
    }
  }
  async function copyOoo() {
    await copyText(f.ooo_email)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  const approverUser = trip ? users.find((u) => u.id === trip.approver) : null
  const docTitle = trip ? `Approval request ${trip.name || 'trip'}` : ''
  async function printApproval() {
    setError(null)
    try {
      await printDocument(approvalHtml(trip, { approver: approverUser, expenses: spentRows }), { title: docTitle })
    } catch (e) {
      setError(e.message)
    }
  }
  async function emailApproval() {
    setError(null)
    try {
      await composeEmail('trips', trip.id, {
        to: approverUser?.email ? [approverUser.email] : [],
        subject: `Travel approval request: ${trip.name || 'trip'}`,
        html: approvalHtml(trip, { approver: approverUser, expenses: spentRows, email: true })
      })
    } catch (e) {
      setError(e.message)
    }
  }
  async function save() {
    if (!f.name.trim()) return setError('A trip needs a name.')
    const props = {}
    for (const k of [...TEXT, ...DATES]) props[k] = f[k].trim() === '' ? null : f[k].trim()
    if (!canAssign || (trip && f.approver === start.approver)) delete props.approver
    if (trip && f.status === start.status) delete props.status
    for (const k of TIMES) props[k] = f[k] ? new Date(f[k]).toISOString() : null
    for (const k of MONEY) {
      if (f[k].trim() === '') { props[k] = null; continue }
      const n = Number(f[k])
      if (Number.isNaN(n) || n < 0) return setError('Estimates must be numbers of 0 or more.')
      props[k] = n
    }
    setBusy(true)
    setError(null)
    try {
      if (trip) {
        await updateRecord('trips', trip.id, props)
        setStart(f)
        onSaved()
      } else {
        const made = await createRecord('trips', { ...props, ...(me.id ? { owner: me.id } : {}) })
        onCreated(made.id)
      }
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  async function setStatus(status) {
    setError(null)
    try {
      await updateRecord('trips', trip.id, { status, ...(status === 'approved' ? { approved_date: new Date().toISOString().slice(0, 10) } : {}) })
      setF((prev) => ({ ...prev, status }))
      setStart((prev) => ({ ...prev, status }))
      onSaved()
    } catch (e) {
      setError(e.message)
    }
  }
  const spentRows = trip ? expenses.filter((x) => x.trip_id === trip.id) : []
  const over = trip && trip.est_total != null && trip.spent != null && Number(trip.spent) > Number(trip.est_total)
  const statusLabel = statusOptions.find((o) => o.value === f.status)?.label
  const canDecide = trip && trip.status === 'pending_approval' && (me.is_admin || (!!me.id && trip.approver === me.id))
  return (
    <section className="sp-panel" role="region" aria-label={trip ? `Trip: ${f.name || 'untitled'}` : 'New trip'}>
      <PanelHead title={f.name.trim() || (trip ? 'Untitled trip' : 'New trip')}
        badge={statusLabel && <Badge tone={STATUS_TONE[f.status]}>{statusLabel}</Badge>}
        sub={trip ? [trip.traveller, trip.event].filter(Boolean).join(' · ') : null}
        object="trips" id={trip?.id} onClose={onClose} />
      <div className="sp-body">
        <Stack gap={16}>
          {trip && (
            <Stack gap={8}>
              <div className="small muted">{trip.approver_name ? `Approver ${trip.approver_name}${trip.approved_date ? `, approved ${formatDate(trip.approved_date)}` : ''}` : 'No approver set'}{trip.poc ? ` · Point of contact while away: ${trip.poc}` : ''}</div>
              <Row gap={6}>
                {trip.status === 'planning' && <Button small variant="primary" onClick={() => setStatus('pending_approval')}>Ask for approval</Button>}
                {canDecide && <Button small variant="primary" onClick={() => setStatus('approved')}>Approve</Button>}
                {canDecide && <Button small variant="danger" onClick={() => setStatus('rejected')}>Reject</Button>}
                {trip.status === 'approved' && <Button small onClick={() => setStatus('completed')}>Mark completed</Button>}
                <Button small variant={approval ? 'primary' : undefined} onClick={() => setApproval((a) => !a)}>Approval request</Button>
              </Row>
              {approval && (
                <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 10 }}>
                  <Stack gap={8}>
                    <div className="small muted">
                      {dirty ? 'Save your changes first; the request is built from the saved trip.' : `Traveller, approver, dates, destination, purpose, itinerary, estimated costs and the ${spentRows.length} ${spentRows.length === 1 ? 'expense' : 'expenses'} so far against the budget.`}
                      {!dirty && (approverUser?.email ? ` Email goes to ${approverUser.name || approverUser.email}.` : ' No approver with an email is set, so add the address in the email.')}
                    </div>
                    <Row gap={6}>
                      <Button small disabled={dirty} onClick={printApproval}>Print or PDF</Button>
                      <Button small disabled={dirty} onClick={emailApproval}>Email</Button>
                    </Row>
                  </Stack>
                </div>
              )}
            </Stack>
          )}
          <div className="sp-fields">
            <Field label="Trip name *" wide><TextInput value={f.name} onChange={set('name')} /></Field>
            <Field label="Destination"><TextInput value={f.destination} onChange={set('destination')} /></Field>
            <Field label="Status"><Select value={f.status} onChange={set('status')} options={editableStatuses} /></Field>
            <Field label="Start date"><TextInput type="date" value={f.start_date} onChange={set('start_date')} /></Field>
            <Field label="End date"><TextInput type="date" value={f.end_date} onChange={set('end_date')} /></Field>
            <Field label="Purpose" wide><TextArea value={f.purpose} onChange={set('purpose')} rows={3} /></Field>
            {canAssign && <Field label="Approver"><Select value={f.approver} onChange={set('approver')} placeholder="Not set" options={approverOptions} /></Field>}
            <Field label="Point of contact while away"><Select value={f.travel_poc} onChange={set('travel_poc')} placeholder="Not set" options={userOptions} /></Field>
            <div className="sp-section">Out-of-office email</div>
            <Field label="Reply text" wide>
              <Stack gap={6}>
                <TextArea value={f.ooo_email} onChange={set('ooo_email')} rows={5} placeholder="Write it yourself, or with AI from the dates and the point of contact" />
                <Row gap={8}>
                  <Button small disabled={writing} onClick={writeOoo}>{writing ? 'Writing…' : 'Write with AI'}</Button>
                  <Button small disabled={!f.ooo_email.trim()} onClick={copyOoo}>{copied ? 'Copied' : 'Copy'}</Button>
                  <label className="small" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
                    Mention the destination
                  </label>
                </Row>
                <div className="small muted">Save keeps the text on the trip. Nothing is set in your mailbox.</div>
              </Stack>
            </Field>
            <div className="sp-section">Budget estimate (USD)</div>
            <Field label="Airfare"><TextInput type="number" value={f.est_airfare} onChange={set('est_airfare')} /></Field>
            <Field label="Hotel"><TextInput type="number" value={f.est_hotel} onChange={set('est_hotel')} /></Field>
            <Field label="Meals"><TextInput type="number" value={f.est_meals} onChange={set('est_meals')} /></Field>
            <Field label="Other"><TextInput type="number" value={f.est_other} onChange={set('est_other')} /></Field>
            <div className="sp-section">Outbound</div>
            <Field label="From"><TextInput value={f.outbound_from} onChange={set('outbound_from')} /></Field>
            <Field label="To"><TextInput value={f.outbound_to} onChange={set('outbound_to')} /></Field>
            <Field label="Departs"><DateInput withTime value={f.outbound_at} onChange={set('outbound_at')} /></Field>
            <Field label="Flight"><TextInput value={f.outbound_flight} onChange={set('outbound_flight')} /></Field>
            <div className="sp-section">Return</div>
            <Field label="From"><TextInput value={f.return_from} onChange={set('return_from')} /></Field>
            <Field label="To"><TextInput value={f.return_to} onChange={set('return_to')} /></Field>
            <Field label="Departs"><DateInput withTime value={f.return_at} onChange={set('return_at')} /></Field>
            <Field label="Flight"><TextInput value={f.return_flight} onChange={set('return_flight')} /></Field>
            <div className="sp-section">Hotel</div>
            <Field label="Hotel name" wide><TextInput value={f.hotel_name} onChange={set('hotel_name')} /></Field>
            <Field label="Address" wide><TextArea value={f.hotel_address} onChange={set('hotel_address')} rows={2} /></Field>
            <Field label="Check in"><TextInput type="date" value={f.check_in} onChange={set('check_in')} /></Field>
            <Field label="Check out"><TextInput type="date" value={f.check_out} onChange={set('check_out')} /></Field>
          </div>
          {trip && (
            <Stack gap={6}>
              <div style={{ fontWeight: 700 }}>Budget</div>
              <div className="small muted">Estimated against expenses associated with the trip</div>
              <Table rows={[
                { id: 'air', item: 'Airfare', amount: trip.est_airfare },
                { id: 'hotel', item: 'Hotel', amount: trip.est_hotel },
                { id: 'meals', item: 'Meals', amount: trip.est_meals },
                { id: 'other', item: 'Other', amount: trip.est_other },
                { id: 'total', item: 'Estimated total', amount: trip.est_total },
                { id: 'spent', item: `Spent (${spentRows.length} ${spentRows.length === 1 ? 'expense' : 'expenses'})`, amount: trip.spent }
              ]} sortable={false} stickyHeader={false} columns={[
                { key: 'item', label: 'Item', render: (r) => (r.id === 'total' || r.id === 'spent' ? <strong>{r.item}</strong> : r.item) },
                { key: 'amount', label: 'Amount', align: 'right', render: (r) => <span style={r.id === 'spent' && over ? { color: 'var(--danger)' } : undefined}>{usd(r.amount)}</span> }
              ]} />
              <Row gap={6}><Button small onClick={() => setParams({ tab: 'expenses', expense: '' })}>See its expenses</Button></Row>
            </Stack>
          )}
        </Stack>
      </div>
      <footer className="sp-foot">
        <div className="grow">{error ? <ErrorBox error={error} /> : !f.name.trim() ? <span className="small muted">Add a trip name to save.</span> : null}</div>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !dirty || !f.name.trim()} onClick={save}>{busy ? 'Saving…' : trip ? 'Save changes' : 'Create trip'}</Button>
      </footer>
    </section>
  )
}

function Trips({ params, me, expenses, trips, users, statusOptions }) {
  const today = new Date().toISOString().slice(0, 10)
  const when = params.when || 'upcoming'
  const shown = trips.data.filter((t) => when === 'all' || (when === 'upcoming' ? (dateStr(t.end_date) || dateStr(t.start_date) || today) >= today : (dateStr(t.end_date) || dateStr(t.start_date) || today) < today))
  const editing = params.trip === 'new' ? 'new' : trips.data.find((t) => t.id === params.trip) || null
  const close = useCallback(() => setParams({ trip: '' }), [])
  const [exportError, setExportError] = useState(null)
  async function exportTrips() {
    setExportError(null)
    try {
      await downloadFile(toCsv(shown, [
        { header: 'Trip', value: (t) => t.name },
        { header: 'Traveller', value: (t) => t.traveller },
        { header: 'Destination', value: (t) => t.destination },
        { header: 'Purpose', value: (t) => t.purpose },
        { header: 'Status', value: (t) => t.status_label },
        { header: 'Start date', value: (t) => dateStr(t.start_date) },
        { header: 'End date', value: (t) => dateStr(t.end_date) },
        { header: 'Event', value: (t) => t.event },
        { header: 'Estimated airfare (USD)', value: (t) => t.est_airfare },
        { header: 'Estimated hotel (USD)', value: (t) => t.est_hotel },
        { header: 'Estimated meals (USD)', value: (t) => t.est_meals },
        { header: 'Estimated other (USD)', value: (t) => t.est_other },
        { header: 'Estimated total (USD)', value: (t) => t.est_total },
        { header: 'Spent (USD)', value: (t) => t.spent },
        { header: 'Approver', value: (t) => t.approver_name },
        { header: 'Approved date', value: (t) => dateStr(t.approved_date) },
        { header: 'Point of contact while away', value: (t) => t.poc },
        { header: 'Outbound', value: (t) => [t.outbound_from, t.outbound_to].filter(Boolean).join(' to ') },
        { header: 'Outbound departs', value: (t) => (t.outbound_at ? formatDateTime(t.outbound_at) : '') },
        { header: 'Outbound flight', value: (t) => t.outbound_flight },
        { header: 'Return', value: (t) => [t.return_from, t.return_to].filter(Boolean).join(' to ') },
        { header: 'Return departs', value: (t) => (t.return_at ? formatDateTime(t.return_at) : '') },
        { header: 'Return flight', value: (t) => t.return_flight },
        { header: 'Hotel', value: (t) => t.hotel_name },
        { header: 'Hotel address', value: (t) => t.hotel_address },
        { header: 'Check-in', value: (t) => dateStr(t.check_in) },
        { header: 'Check-out', value: (t) => dateStr(t.check_out) }
      ]), `trips-${when}-${fileDate()}.csv`, 'text/csv')
    } catch (e) {
      setExportError(e.message)
    }
  }
  if (trips.error) return <ErrorBox error={trips.error} />
  if (trips.loading) return <Loading />
  return (
    <div className={editing ? 'sp-layout open' : 'sp-layout'}>
      <div className="sp-main">
        <Stack gap={12}>
          <Grid columns={4}>
            <Stat label="Trips" value={formatNumber(trips.data.length)} />
            <Stat label="Upcoming" value={formatNumber(trips.data.filter((t) => dateStr(t.start_date) >= today).length)} />
            <Stat label="Waiting for approval" value={formatNumber(trips.data.filter((t) => t.status === 'pending_approval').length)} tone="danger" />
            <Stat label="Estimated, upcoming" value={usd(trips.data.filter((t) => dateStr(t.start_date) >= today).reduce((s, t) => s + (Number(t.est_total) || 0), 0))} tone="money" />
          </Grid>
          <Row gap={6}>
            {[['upcoming', 'Upcoming'], ['past', 'Past'], ['all', 'All']].map(([k, l]) => (
              <Button key={k} small variant={when === k ? 'primary' : undefined} onClick={() => setParams({ when: k === 'upcoming' ? '' : k })}>{l}</Button>
            ))}
          </Row>
          {exportError && <ErrorBox error={exportError} />}
          <Card title={`${formatNumber(shown.length)} trips`} actions={<Button small disabled={!shown.length} onClick={exportTrips}>Export CSV</Button>}>
            <Table rows={shown} onRowClick={(r) => setParams({ trip: r.id })} selected={(r) => r.id === params.trip}
              empty={when === 'upcoming' ? 'No upcoming trips. Plan one with New trip.' : 'No trips here.'}
              columns={[
                { key: 'name', label: 'Trip', render: (r) => <div><div style={{ fontWeight: 600 }}>{r.name}</div><div className="small muted">{[r.destination, r.traveller].filter(Boolean).join(' · ')}</div></div> },
                { key: 'start_date', label: 'Dates', render: (r) => (r.start_date ? `${formatDate(r.start_date)}${r.end_date && dateStr(r.end_date) !== dateStr(r.start_date) ? ` to ${formatDate(r.end_date)}` : ''}` : '--') },
                { key: 'status', label: 'Status', render: (r) => <Badge tone={STATUS_TONE[r.status]}>{r.status_label || 'Planning'}</Badge>, hideOnMobile: true },
                { key: 'est_total', label: 'Estimate', align: 'right', render: (r) => usd(r.est_total), hideOnMobile: true }
              ]} />
          </Card>
        </Stack>
      </div>
      {editing && (
        <TripPanel
          key={editing === 'new' ? 'new' : editing.id}
          trip={editing === 'new' ? null : editing}
          me={me}
          expenses={expenses.data}
          users={users}
          statusOptions={statusOptions}
          onClose={close}
          onSaved={() => trips.refresh()}
          onCreated={(id) => { trips.refresh(); setParams({ trip: id, when: 'all' }) }}
        />
      )}
    </div>
  )
}

function ExpensePanel({ expense, trips, catOptions, onClose, onSaved }) {
  const [f, setF] = useState(() => ({ name: str(expense.name), amount: str(expense.amount), expense_date: dateStr(expense.expense_date), category: str(expense.category), vendor: str(expense.vendor), notes: str(expense.notes) }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }))
  const [start] = useState(() => norm(f))
  const dirty = norm(f) !== start
  useEscape(onClose)
  const [reading, setReading] = useState(null)
  const [readNote, setReadNote] = useState(null)
  async function readFrom(id) {
    setError(null)
    setReadNote(null)
    setReading(id)
    try {
      const r = await readReceipt(await receiptById(id), catOptions)
      setF((x) => ({
        ...x,
        amount: r.amount != null ? String(r.amount) : x.amount,
        expense_date: r.expense_date || x.expense_date,
        vendor: r.vendor || x.vendor,
        category: r.category || x.category,
        notes: r.notes ? (x.notes.trim() ? `${x.notes.trim()}\n${r.notes}` : r.notes) : x.notes
      }))
      setReadNote([currencyNote(r.currency), 'Filled from the receipt. Check the fields, then Save changes.'].filter(Boolean).join(' '))
    } catch (e) {
      setError(e.message)
    } finally {
      setReading(null)
    }
  }
  async function save() {
    const amount = Number(f.amount)
    if (!f.name.trim() || f.amount.trim() === '' || Number.isNaN(amount)) return setError('An expense needs a description and an amount.')
    setBusy(true)
    setError(null)
    try {
      await updateRecord('expenses', expense.id, {
        name: f.name.trim(), amount, expense_date: f.expense_date || null, category: f.category || null,
        vendor: f.vendor.trim() || null, notes: f.notes.trim() || null
      })
      onSaved()
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }
  const tripName = expense.trip_id ? trips.find((t) => t.id === expense.trip_id)?.name ?? 'A trip' : null
  const receipts = Array.isArray(expense.receipt) ? expense.receipt : []
  return (
    <section className="sp-panel" role="region" aria-label={`Expense: ${f.name || 'untitled'}`}>
      <PanelHead title={f.name.trim() || 'Untitled expense'} badge={f.amount.trim() !== '' && !Number.isNaN(Number(f.amount)) ? <Badge tone="money">{usd(Number(f.amount))}</Badge> : null}
        sub={[expense.spent_by, tripName ? `Trip: ${tripName}` : null].filter(Boolean).join(' · ')}
        object="expenses" id={expense.id} onClose={onClose} />
      <div className="sp-body">
        <Stack gap={16}>
          <div className="sp-fields">
            <Field label="Description *" wide><TextInput value={f.name} onChange={set('name')} /></Field>
            <Field label="Amount (USD) *"><TextInput type="number" value={f.amount} onChange={set('amount')} /></Field>
            <Field label="Date"><TextInput type="date" value={f.expense_date} onChange={set('expense_date')} /></Field>
            <Field label="Category"><Select value={f.category} onChange={set('category')} placeholder="Select" options={catOptions} /></Field>
            <Field label="Vendor"><TextInput value={f.vendor} onChange={set('vendor')} /></Field>
            <Field label="Notes" wide><TextArea value={f.notes} onChange={set('notes')} rows={3} /></Field>
          </div>
          <Stack gap={6}>
            <div style={{ fontWeight: 700 }}>Receipt</div>
            {receipts.length ? (
              <Row gap={12} align="flex-start">{receipts.map((id, i) => (
                <Stack key={id} gap={6}>
                  <FileImage id={id} width={140} height={140} />
                  <Button small disabled={!!reading} onClick={() => readFrom(id)}>{reading === id ? 'Reading…' : receipts.length > 1 ? `Read receipt ${i + 1}` : 'Read receipt'}</Button>
                </Stack>
              ))}</Row>
            ) : <div className="small muted">No receipt. Add one on the record (Open record).</div>}
            {readNote && <div className="small" style={{ color: readNote.startsWith('The receipt is in') ? 'var(--danger)' : undefined }}>{readNote}</div>}
          </Stack>
        </Stack>
      </div>
      <footer className="sp-foot">
        <div className="grow">{error ? <ErrorBox error={error} /> : null}</div>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !dirty || !f.name.trim()} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</Button>
      </footer>
    </section>
  )
}

function Expenses({ params, me, expenses, trips, catOptions }) {
  const [form, setForm] = useState({ name: '', amount: '', date: new Date().toISOString().slice(0, 10), category: 'other', vendor: '', notes: '', trip: params.trip && params.trip !== 'new' ? params.trip : '' })
  const [receipt, setReceipt] = useState(null)
  const [receiptFile, setReceiptFile] = useState(null)
  const [reading, setReading] = useState(false)
  const [readNote, setReadNote] = useState(null)
  async function readNew() {
    setError(null)
    setReadNote(null)
    setReading(true)
    try {
      const source = receiptFile ? { blob: receiptFile, name: receiptFile.name, type: receiptFile.type } : await receiptById(receipt.id)
      const r = await readReceipt(source, catOptions)
      setForm((x) => ({
        ...x,
        name: x.name.trim() || (r.vendor ? r.vendor : x.name),
        amount: r.amount != null ? String(r.amount) : x.amount,
        date: r.expense_date || x.date,
        vendor: r.vendor || x.vendor,
        category: r.category || x.category,
        notes: r.notes || x.notes
      }))
      setReadNote([currencyNote(r.currency), 'Filled from the receipt. Check the fields, then Save expense.'].filter(Boolean).join(' '))
    } catch (e) {
      setError(e.message)
    } finally {
      setReading(false)
    }
  }
  async function exportExpenses() {
    setError(null)
    try {
      const tripName = (id) => trips.data.find((t) => t.id === id)?.name ?? ''
      await downloadFile(toCsv(shown, [
        { header: 'Expense', value: (x) => x.name },
        { header: 'Date', value: (x) => dateStr(x.expense_date) },
        { header: 'Amount (USD)', value: (x) => x.amount },
        { header: 'Category', value: (x) => x.category_label },
        { header: 'Vendor', value: (x) => x.vendor },
        { header: 'Spent by', value: (x) => x.spent_by },
        { header: 'Trip', value: (x) => (x.trip_id ? tripName(x.trip_id) : '') },
        { header: 'Receipts', value: (x) => (Array.isArray(x.receipt) ? x.receipt.length : 0) },
        { header: 'Notes', value: (x) => x.notes }
      ]), `expenses-${filterTrip ? 'trip-' : ''}${fileDate()}.csv`, 'text/csv')
    } catch (e) {
      setError(e.message)
    }
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const filterTrip = params.trip && params.trip !== 'new' ? params.trip : ''
  const shown = filterTrip ? expenses.data.filter((x) => x.trip_id === filterTrip) : expenses.data
  const total = shown.reduce((s, x) => s + (Number(x.amount) || 0), 0)
  const editing = expenses.data.find((x) => x.id === params.expense) || null
  const close = useCallback(() => setParams({ expense: '' }), [])
  async function save() {
    setBusy(true)
    setError(null)
    try {
      const amount = Number(form.amount)
      if (!form.name.trim() || form.amount.trim() === '' || Number.isNaN(amount)) throw new Error('An expense needs a description and an amount.')
      const made = await createRecord('expenses', {
        name: form.name.trim(), amount, expense_date: form.date || null, category: form.category || null, vendor: form.vendor.trim() || null,
        notes: form.notes.trim() || null,
        ...(receipt ? { receipt: [receipt.id] } : {}), ...(me.id ? { owner: me.id } : {})
      })
      if (form.trip) await associateRecords('expenses', made.id, 'trips', form.trip)
      setForm((f) => ({ ...f, name: '', amount: '', vendor: '', notes: '' }))
      setReceipt(null)
      setReceiptFile(null)
      setReadNote(null)
      expenses.refresh()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={editing ? 'sp-layout open' : 'sp-layout'}>
      <div className="sp-main">
        <Stack gap={12}>
          <Card title="Add an expense">
            <Stack gap={8}>
              <Row gap={6}>
                <TextInput small value={form.name} onChange={set('name')} placeholder="Description" style={{ minWidth: 'min(220px, 100%)' }} />
                <TextInput small type="number" value={form.amount} onChange={set('amount')} placeholder="Amount (USD)" style={{ width: 130 }} />
                <TextInput small type="date" value={form.date} onChange={set('date')} />
                <Select small value={form.category} options={catOptions} onChange={set('category')} />
                <TextInput small value={form.vendor} onChange={set('vendor')} placeholder="Vendor" />
                <Select small value={form.trip} placeholder="No trip" style={{ minWidth: 'min(180px, 100%)' }} options={[...trips.data.map((t) => ({ value: t.id, label: t.name }))]} onChange={set('trip')} />
                <TextInput small value={form.notes} onChange={set('notes')} placeholder="Notes" style={{ minWidth: 'min(220px, 100%)' }} />
              </Row>
              <Row gap={12} align="flex-start">
                {receipt ? (
                  <Row gap={8}>
                    <FileImage id={receipt.id} width={72} height={72} />
                    <Button small disabled={reading} onClick={readNew}>{reading ? 'Reading…' : 'Read receipt'}</Button>
                    <Button small onClick={() => { setReceipt(null); setReceiptFile(null); setReadNote(null) }}>Remove receipt</Button>
                  </Row>
                ) : (
                  <FileInput compact small accept="image/*,.pdf" capture="environment" label="Add receipt"
                    onFiles={(files) => setReceiptFile(files[0] ?? null)} onUpload={(files) => setReceipt(files[0] ?? null)} />
                )}
                <Button small variant="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save expense'}</Button>
              </Row>
              {readNote && <div className="small" style={{ color: readNote.startsWith('The receipt is in') ? 'var(--danger)' : undefined }}>{readNote}</div>}
              {error && <ErrorBox error={error} />}
            </Stack>
          </Card>
          <Card title={`${formatNumber(shown.length)} expenses · ${usd(total)}`} subtitle={filterTrip ? `For ${trips.data.find((t) => t.id === filterTrip)?.name ?? 'one trip'}` : 'All trips, newest first'}
            actions={<Row gap={6}>
              {filterTrip && <Button small onClick={() => setParams({ trip: '' })}>All trips</Button>}
              <Button small disabled={!shown.length} onClick={exportExpenses}>Export CSV</Button>
            </Row>}>
            <Table rows={shown} loading={expenses.loading} error={expenses.error} empty="No expenses yet."
              onRowClick={(r) => setParams({ expense: r.id })} selected={(r) => r.id === params.expense}
              columns={[
                { key: 'name', label: 'Expense', render: (r) => <div><div style={{ fontWeight: 600 }}>{r.name || '--'}</div><div className="small muted">{[r.vendor, r.spent_by].filter(Boolean).join(' · ')}</div></div> },
                { key: 'expense_date', label: 'Date', render: (r) => (r.expense_date ? formatDate(r.expense_date) : '--') },
                { key: 'category_label', label: 'Category', hideOnMobile: true },
                { key: 'trip_id', label: 'Trip', render: (r) => (r.trip_id ? <a className="v-link" href="#" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setParams({ tab: '', expense: '', when: 'all', trip: r.trip_id }) }}>{trips.data.find((t) => t.id === r.trip_id)?.name ?? 'Trip'}</a> : '--'), hideOnMobile: true },
                { key: 'receipt', label: 'Receipt', render: (r) => (r.receipt?.[0] ? <FileImage id={r.receipt[0]} width={36} height={36} /> : '--'), sortable: false, hideOnMobile: true },
                { key: 'amount', label: 'Amount', align: 'right', render: (r) => usd(r.amount) }
              ]} />
          </Card>
        </Stack>
      </div>
      {editing && (
        <ExpensePanel
          key={editing.id}
          expense={editing}
          trips={trips.data}
          catOptions={catOptions}
          onClose={close}
          onSaved={() => { setParams({ expense: '' }); expenses.refresh() }}
        />
      )}
    </div>
  )
}

export default function TravelOps() {
  const params = useParams()
  const me = useMe()
  const expenses = useQuery('expenses')
  const trips = useQuery('trips')
  const tripStatuses = useQuery('trip_statuses')
  const cats = useQuery('categories')
  const users = useQuery('users')
  const statusOptions = tripStatuses.data.map((o) => ({ value: o.api_value, label: o.label }))
  const catOptions = cats.data.map((c) => ({ value: c.api_value, label: c.label }))
  const tab = params.tab === 'expenses' ? 'expenses' : 'trips'
  return (
    <Page className="sp-root" title="Travel ops" subtitle="Trips, itineraries, budgets and expenses"
      actions={<Button small variant="primary" onClick={() => setParams({ tab: '', trip: 'new', expense: '' })}>New trip</Button>}>
      <style>{CSS}</style>
      <Tabs tabs={[{ key: 'trips', label: 'Trips' }, { key: 'expenses', label: 'Expenses' }]} value={tab}
        onChange={(k) => setParams({ tab: k === 'trips' ? '' : k, expense: '', ...(params.trip === 'new' ? { trip: '' } : {}) })} />
      {tab === 'trips'
        ? <Trips params={params} me={me} expenses={expenses} trips={trips} users={users.data} statusOptions={statusOptions} />
        : <Expenses params={params} me={me} expenses={expenses} trips={trips} catOptions={catOptions} />}
    </Page>
  )
}
