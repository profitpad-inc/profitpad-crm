import { useState, useEffect, useRef } from 'react'
import {
  Row, Badge, Button, Table, Select, TextInput, MultiValueInput, PropertyList, PropertyField, Loading, ErrorBox, SplitView, SidePanel, FieldGrid, Field,
  useQuery, useParams, setParams, useDirty, useDebounced, createRecord, updateRecord, openRecord, bulkEdit, bulkDelete, formatPhone, type Column
} from '@pcrm/view'

// Object table (template): the CRM's own list page (/objects/<object>) rebuilt
// as a view, for contacts. A title with the record count, the CRM's search box
// kept in the address (?s=), a sortable table in a bordered frame with a frozen
// header and first column, row checkboxes, "Load more", and one side panel
// beside the table (the kit's SplitView and SidePanel: full screen on phones,
// Escape closes) that creates a record (?edit=new) or, when a row is clicked,
// shows that record's fields like its record page's About card, each edited in
// place (PropertyList, PropertyField; ?edit=<id>), with a button to the full record page.
//
// To adapt it:
// - Another object: change OBJECT, LABEL, LABEL_PLURAL, COLUMNS, FIELDS, and the
//   "rows", "total" and "record" queries (table, id column, searched columns).
//   get_object_list_config gives the native table's columns, labels and widths;
//   get_object_create_form gives the native Create form's fields.
// - Add a column: add it to "rows" and to COLUMNS (in order of importance: on
//   phones the table becomes cards showing the first five with a value). format shows dates, phones,
//   emails, money and numbers the CRM's way; render draws anything else (badges, links).
//   For email and phone columns also select <name>__all so the cell shows "+2" for more.
// - Phones: keep the top short, as the CRM's list does: actions stay on the title
//   row (Create becomes +); one toolbar row holds the search (an icon that opens the box) and Table's Select and Sort (cardsBarIn). See CSS.
// - Add a filter: a param in "rows" and "total" (and :p is null or ... in the where),
//   a Select or TextInput in the toolbar that calls setParams.
// - Bulk actions: picked holds the selected ids; Edit all and Delete all open the
//   CRM's own dialogs (bulkEdit, bulkDelete). Add more buttons beside them.
export const frame = 'fill'

const OBJECT = 'contacts'
const LABEL = 'contact'
const LABEL_PLURAL = 'Contacts'
const PAGE = 100

const COLUMNS: Column<any>[] = [
  { key: 'name', label: 'Name', width: 200, render: (r) => <b>{r.name || '--'}</b> },
  { key: 'email', label: 'Email', width: 240, format: 'email' },
  { key: 'phone', label: 'Phone', width: 170, format: 'phone' },
  { key: 'job_title', label: 'Job title', width: 180 },
  { key: 'lifecycle_stage_label', label: 'Lifecycle stage', width: 150, render: (r) => r.lifecycle_stage_label ? <Badge>{r.lifecycle_stage_label}</Badge> : null },
  { key: 'owner_name', label: 'Owner', width: 160 },
  { key: 'created_at', label: 'Created at', width: 190, format: 'datetime' }
]

// The side panel's fields, for creating and editing.
// type: text | email | phone (the whole list, with labels and a primary: MultiValueInput,
// reading <key>__all) | dropdown (choices from "options", property = key) | owner (users).
const FIELDS = [
  { key: 'first_name', label: 'First name', type: 'text' },
  { key: 'last_name', label: 'Last name', type: 'text' },
  { key: 'email', label: 'Email', type: 'email', wide: true },
  { key: 'phone', label: 'Phone', type: 'phone', wide: true },
  { key: 'job_title', label: 'Job title', type: 'text' },
  { key: 'lifecycle_stage', label: 'Lifecycle stage', type: 'dropdown' },
  { key: 'owner', label: 'Owner', type: 'owner' }
]
const isList = (f) => f.type === 'email' || f.type === 'phone'
// get_object_create_form's required_one_of for contacts: a name, an email or a phone
const isReady = (f) => !!(f.first_name?.trim() || f.last_name?.trim() || f.email?.length || f.phone?.length)

const CSS = `
.ot-root { height: 100vh; display: flex; flex-direction: column; padding: 20px 24px 0; box-sizing: border-box; gap: 14px; }
.ot-title { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.ot-title h1 { margin: 0; font-size: 24px; font-weight: 700; }
.ot-toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.ot-split { padding-bottom: 20px; }
/* phones, like the CRM's list: the title row keeps its actions (Create shortened to +, the count
   gives way first) and the search shares a row with the selection buttons */
.ot-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.ot-head .ot-title { flex-wrap: nowrap; min-width: 0; overflow: hidden; }
.ot-head .ot-title .muted { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.ot-head .v-btn { flex: none; }
.ot-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.ot-search-btn { display: none; width: 28px; height: 28px; padding: 0; justify-content: center; color: var(--muted-text); }
.ot-search-btn svg { width: 14px; height: 14px; flex: none; }
.ot-toolbar > .v-search { flex: 1 1 220px; min-width: 0; max-width: 360px; }
.ot-cards-bar { display: contents; }
/* the table scrolls inside its own frame, as in the CRM's list, so its header row sticks to the frame's top
   (in a fill view the kit's header follows the page, which does not scroll); the next page loads near the
   frame's bottom, so no Load more button */
.ot-split .v-split-main { overflow: hidden; display: flex; flex-direction: column; }
.ot-split .v-split-main > .v-table-wrap { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.ot-split .v-table.v-follow-head th { position: sticky; top: 0; }
/* the kit's own header tracking measures the page's scroll and, once more rows load, shifts the header
   by how far this frame is scrolled, pushing it out of sight: switch it off, sticky does the work */
.ot-split .v-table.v-follow-head th { transform: none !important; }
.ot-more { display: none !important; }
@media (max-width: 720px) {
  .ot-root { padding: 16px 16px 0; gap: 10px; }
  .ot-title h1 { font-size: 20px; }
  .ot-create-label { display: none; }
  .ot-toolbar > .v-search { max-width: none; }
  /* one row, as in the CRM's list: the search (an icon until tapped, open while it holds text) on the
     left, Table's Select and Sort on the right (drawn into .ot-cards-bar with cardsBarIn) */
  .ot-toolbar { flex-wrap: nowrap; }
  .ot-toolbar.has-picked { flex-wrap: wrap; }
  .ot-toolbar > .v-search { flex: 1 1 0; }
  /* the cards scroll inside their own frame, so its rounded top edge stays put, as in the CRM's list */
  .ot-split .v-split-main { overflow: hidden; display: flex; flex-direction: column; }
  .ot-split .v-cards-outer { flex: 1; min-height: 0; }
  .ot-split .v-cards-wrap { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
  .ot-search-btn { display: inline-flex; }
  /* kept in the page (not display: none) so the icon's tap can focus it straight away: iOS only opens
     the keyboard for a focus made inside the tap itself */
  .ot-toolbar:not(.search-open) > .v-search { position: absolute; left: 0; top: 0; width: 1px; height: 1px; padding: 0; border: 0; opacity: 0; overflow: hidden; pointer-events: none; }
}
`

// ?edit=new: the Create form. ?edit=<id>: the record's fields as on its record
// page's About card, each one edited in place and saved on its own.
function RecordPanel({ id, options, owners, onClose, onSaved, onChanged }) {
  const isNew = id === 'new'
  const record = useQuery('record', { id }, { enabled: !isNew })
  const r = record.data[0]
  if (isNew) return <RecordForm id={id} r={null} options={options} owners={owners} onClose={onClose} onSaved={onSaved} />
  if (record.loading && !r) return <SidePanel title={LABEL_PLURAL} onClose={onClose}><Loading /></SidePanel>
  if (!r) return <SidePanel title={LABEL_PLURAL} onClose={onClose} error={record.error || `This ${LABEL} was not found.`} />

  const choices = (f) => f.type === 'owner' ? owners.map((u) => ({ value: u.id, label: u.name }))
    : options.filter((o) => o.property === f.key).map((o) => ({ value: o.value, label: o.label }))
  async function saveField(key, value) {
    await updateRecord(OBJECT, id, { [key]: value })
    record.refresh()
    onChanged()
  }
  return (
    <SidePanel
      title={r.name || `Unnamed ${LABEL}`}
      subtitle={[r.job_title, formatPhone(r.phone)].filter(Boolean).join(' · ') || null}
      onClose={onClose}
      onOpenRecord={() => openRecord(OBJECT, id)}
    >
      <PropertyList>
        {FIELDS.map((f) => (
          <PropertyField key={f.key} label={f.label}
            type={f.type === 'owner' ? 'dropdown' : f.type}
            value={isList(f) ? r[f.key + '__all'] : r[f.key]}
            options={f.type === 'dropdown' || f.type === 'owner' ? choices(f) : undefined}
            onSave={(v) => saveField(f.key, v)} />
        ))}
      </PropertyList>
    </SidePanel>
  )
}

function RecordForm({ id, r, options, owners, onClose, onSaved }) {
  const isNew = !r
  // email and phone hold their whole list (<key>__all), the rest one value
  const [form, setForm] = useState(() => Object.fromEntries(FIELDS.map((f) => [f.key, isList(f) ? r?.[f.key + '__all'] ?? [] : r?.[f.key] ?? ''])))
  const { dirty } = useDirty(form, id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  async function save() {
    setBusy(true)
    setError(null)
    try {
      const props = {}
      for (const f of FIELDS) {
        const v = typeof form[f.key] === 'string' ? form[f.key].trim() : form[f.key]
        if (isList(f)) {
          if (isNew ? v.length : JSON.stringify(v) !== JSON.stringify(r[f.key + '__all'] ?? [])) props[f.key] = v.length ? v : null
          continue
        }
        if (isNew) { if (v !== '') props[f.key] = v; continue }
        if (v === (r[f.key] ?? '')) continue
        props[f.key] = v === '' ? null : v
      }
      await (isNew ? createRecord(OBJECT, props) : updateRecord(OBJECT, id, props))
      onSaved()
    } catch (e) {
      setError(e.message || String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SidePanel
      title={isNew ? `Create ${LABEL}` : r.name || `Unnamed ${LABEL}`}
      subtitle={isNew ? 'Give a name, an email or a phone.' : [r.job_title, formatPhone(r.phone)].filter(Boolean).join(' · ') || null}
      onClose={onClose}
      onOpenRecord={isNew ? undefined : () => openRecord(OBJECT, id)}
      error={error}
      onSubmit={save}
      submitDisabled={busy || !dirty || !isReady(form)}
      submitWord={isNew ? 'create' : 'save'}
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !dirty || !isReady(form)} onClick={save}>{busy ? 'Saving…' : isNew ? 'Create' : 'Save'}</Button>
      </>}
    >
      <FieldGrid>
        {FIELDS.map((f) => (
          <Field key={f.key} label={f.label} wide={f.wide}>
            {f.type === 'dropdown' ? (
              <Select value={form[f.key]} onChange={set(f.key)} placeholder="--"
                options={options.filter((o) => o.property === f.key).map((o) => ({ value: o.value, label: o.label }))} />
            ) : f.type === 'owner' ? (
              <Select value={form[f.key]} onChange={set(f.key)} placeholder="No owner" options={owners.map((u) => ({ value: u.id, label: u.name }))} />
            ) : isList(f) ? (
              <MultiValueInput type={f.type} value={form[f.key]} onChange={set(f.key)} />
            ) : (
              <TextInput value={form[f.key]} onChange={set(f.key)} />
            )}
          </Field>
        ))}
      </FieldGrid>
    </SidePanel>
  )
}

export default function ObjectTable() {
  const params = useParams()
  const [search, setSearch] = useState(params.s || '')
  const s = useDebounced(search.trim(), 300)
  const [limit, setLimit] = useState(PAGE)
  const [picked, setPicked] = useState([])
  const editing = params.edit || null
  // phones: search is an icon until tapped (always open on wider screens, where the icon is hidden)
  const [searchOpen, setSearchOpen] = useState(false)
  const searchShown = searchOpen || !!search
  const toolbarRef = useRef(null)
  const [cardsBar, setCardsBar] = useState(null)
  function openSearch() {
    // focus first, inside the tap, so phones open the keyboard
    toolbarRef.current?.querySelector('input')?.focus()
    setSearchOpen(true)
  }

  useEffect(() => { setParams({ s: s || undefined }); setLimit(PAGE) }, [s])

  const rows = useQuery('rows', { s: s || null, limit })
  const total = useQuery('total', { s: s || null })
  const options = useQuery('options')
  const owners = useQuery('owners')
  const count = total.data[0]?.n
  const hasMore = !!(rows.truncated || (count != null && rows.data.length < count && rows.data.length >= limit))
  // phones: the cards scroll inside their own frame; nearing its bottom loads the next page, as in the CRM's list
  const moreRef = useRef({ hasMore, loading: rows.loading })
  moreRef.current = { hasMore, loading: rows.loading }
  useEffect(() => {
    // the cards' frame on phones, the table's on wider screens
    const wrap = document.querySelector('.ot-split .v-cards-wrap, .ot-split .v-split-main > .v-table-wrap')
    if (!wrap) return
    const onScroll = () => {
      const { hasMore, loading } = moreRef.current
      if (hasMore && !loading && wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 300) setLimit((l) => l + PAGE)
    }
    wrap.addEventListener('scroll', onScroll, { passive: true })
    return () => wrap.removeEventListener('scroll', onScroll)
  }, [rows.data.length > 0])
  const close = () => setParams({ edit: '' })

  async function editAll() {
    const { updated } = await bulkEdit(OBJECT, picked)
    if (updated) rows.refresh()
  }
  async function deleteAll() {
    const { deleted } = await bulkDelete(OBJECT, picked)
    if (deleted) { setPicked([]); rows.refresh(); total.refresh() }
  }

  return (
    <div className="ot-root">
      <style>{CSS}</style>
      <div className="ot-head">
        <div className="ot-title">
          <h1>{LABEL_PLURAL}</h1>
          <span className="muted">{count == null ? '' : `${count} record${count === 1 ? '' : 's'}`}</span>
        </div>
        <div className="ot-actions">
          <Button variant="primary" onClick={() => setParams({ edit: 'new' })}>+<span className="ot-create-label"> Create {LABEL}</span></Button>
        </div>
      </div>

      <div className={`ot-toolbar${searchShown ? ' search-open' : ''}${picked.length > 0 ? ' has-picked' : ''}`} ref={toolbarRef}
        onBlur={(e) => { if (!search && !e.currentTarget.contains(e.relatedTarget)) setSearchOpen(false) }}>
        {!searchShown && (
          <button type="button" className="v-btn small ot-search-btn" aria-label={`Search ${LABEL_PLURAL.toLowerCase()}`} title={`Search ${LABEL_PLURAL.toLowerCase()}`} onClick={openSearch}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
          </button>
        )}
        <TextInput type="search" value={search} onChange={setSearch} placeholder={`Search ${LABEL_PLURAL.toLowerCase()}`} />
        {/* phones: the cards' Select and Sort, beside the search */}
        <div className="ot-cards-bar" ref={setCardsBar} />
        {picked.length > 0 && (
          <Row gap={8}>
            <span className="small">{picked.length} selected</span>
            <Button small onClick={editAll}>Edit all</Button>
            <Button small variant="danger" onClick={deleteAll}>Delete all</Button>
            <Button small onClick={() => setPicked([])}>Clear</Button>
          </Row>
        )}
      </div>

      <SplitView className="ot-split" panel={editing ? (
        <RecordPanel key={editing} id={editing} options={options.data} owners={owners.data} onClose={close}
          onSaved={() => { close(); rows.refresh(); total.refresh() }}
          onChanged={() => rows.refresh()} />
      ) : null}>
        {rows.error ? <ErrorBox error={rows.error} /> : (
          <Table columns={COLUMNS} rows={rows.data} loading={rows.loading && !rows.data.length}
            picked={picked} onPickedChange={setPicked} cardsBarIn={cardsBar}
            onRowClick={(r) => setParams({ edit: r.id })} selected={(r) => r.id === editing}
            defaultSort={{ key: 'created_at', direction: 'desc' }}
            empty={s ? `No ${LABEL_PLURAL.toLowerCase()} match "${s}".` : `No ${LABEL_PLURAL.toLowerCase()} yet.`} />
        )}
        {hasMore ? (
          <Row className="ot-more" style={{ justifyContent: 'center', padding: 12 }}>
            <Button small disabled={rows.loading} onClick={() => setLimit((l) => l + PAGE)}>{rows.loading ? <Loading label="Loading" /> : 'Load more'}</Button>
          </Row>
        ) : null}
      </SplitView>
    </div>
  )
}
