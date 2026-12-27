import { useState } from 'react'
import { Page, Loading, ErrorBox, useQuery, openRecord, formatDateTime, formatPhone } from '@pcrm/view'

// A copy of the CRM's table to change freely: TableCopy and TABLE_CSS. Use it only
// when <Table>'s own props cannot do what was asked (the look of the sort arrow, two
// header rows, grouped rows). Columns, widths, formats, custom cells, sorting, row
// clicks and row checkboxes are all props of <Table>, which also brings cards on
// phones, cell copying and later improvements; a copy gets none of those.
// Paste both parts into the view, then change them there.

// ---- the component -----------------------------------------------------------------

// The page scrolls and the header freezes at the top of the screen: th is sticky, and the
// box is no scroll area (overflow: clip), or th would stick to the box. Below 900px, where
// the columns may not fit, the box does scroll, both ways, with the header held in it.
const TABLE_CSS = `
.tc-box { overflow: clip; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--page-background); }
.tc { width: 100%; border-collapse: separate; border-spacing: 0; }
.tc th { position: sticky; top: 0; z-index: 2; background: var(--surface); color: var(--muted-text); font-size: 14px; font-weight: 600; text-align: left; white-space: nowrap; padding: 0; border-bottom: 1px solid var(--border); }
.tc th button { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; width: 100%; padding: 8px 14px; cursor: pointer; }
.tc th button:hover, .tc th.sorted button { color: var(--text); }
.tc th button:focus-visible { outline: 2px solid var(--primary); outline-offset: -2px; }
.tc td { padding: 8px 14px; border-bottom: 1px solid var(--border); background: var(--page-background); white-space: nowrap; max-width: 320px; overflow: hidden; text-overflow: ellipsis; }
.tc tr:last-child td { border-bottom: 0; }
.tc .first { position: sticky; left: 0; z-index: 1; box-shadow: inset -1px 0 0 var(--border); }
.tc th.first { z-index: 3; }
.tc tbody tr { cursor: pointer; }
.tc tbody tr:hover td { background: var(--surface); }
.tc .right { text-align: right; font-variant-numeric: tabular-nums; }
.tc .right button { justify-content: flex-end; }
@media (max-width: 899px) { .tc-box { overflow: auto; max-height: 90vh; } }
.tc-arrow { width: 10px; font-size: 10px; color: var(--primary); }
`

// empty values last, numbers as numbers, the rest as text
function compare(a, b) {
  const blank = (v) => v === null || v === undefined || v === ''
  if (blank(a) || blank(b)) return blank(a) === blank(b) ? 0 : blank(a) ? 1 : -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}

// The sort mark. Change it here.
function SortArrow({ direction }) {
  return <span className="tc-arrow" aria-hidden="true">{direction === 'asc' ? '▲' : direction === 'desc' ? '▼' : ''}</span>
}

// columns: [{ key, label, align?: 'right', render?: (row) => node }]
function TableCopy({ columns, rows, onRowClick, empty = 'Nothing here yet.', style }) {
  const [sort, setSort] = useState(null)
  // ascending, descending, then back to the query's order
  const sortBy = (key) => setSort(sort?.key !== key ? { key, direction: 'asc' } : sort.direction === 'asc' ? { key, direction: 'desc' } : null)
  const isBlank = (v) => v === null || v === undefined || v === ''
  const shown = !sort ? rows : [...rows].sort((a, b) => {
    const x = a[sort.key], y = b[sort.key]
    return compare(x, y) * (sort.direction === 'desc' && !isBlank(x) && !isBlank(y) ? -1 : 1)
  })
  const cell = (c, r) => {
    const v = c.render ? c.render(r) : r[c.key]
    return isBlank(v) ? <span className="muted">--</span> : v
  }
  const cls = (c, i) => [i === 0 && 'first', c.align === 'right' && 'right'].filter(Boolean).join(' ')
  return (
    <div className="tc-box" style={style}>
      <style>{TABLE_CSS}</style>
      <table className="tc">
        <thead>
          <tr>
            {columns.map((c, i) => {
              const direction = sort?.key === c.key ? sort.direction : null
              return (
                <th key={c.key} className={`${cls(c, i)}${direction ? ' sorted' : ''}`} aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined}>
                  <button type="button" onClick={() => sortBy(c.key)}>{c.label}<SortArrow direction={direction} /></button>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {!shown.length && <tr><td colSpan={columns.length} className="muted">{empty}</td></tr>}
          {shown.map((r) => (
            <tr key={r.id} onClick={() => onRowClick?.(r)}>
              {columns.map((c, i) => <td key={c.key} className={cls(c, i)}>{cell(c, r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ---- a page that uses it -----------------------------------------------------------

const COLUMNS = [
  { key: 'name', label: 'Name', render: (r) => <b>{r.name || '--'}</b> },
  { key: 'job_title', label: 'Job title' },
  { key: 'email', label: 'Email' },
  { key: 'phone', label: 'Phone', render: (r) => r.phone && formatPhone(r.phone) },
  { key: 'created_at', label: 'Create date', render: (r) => formatDateTime(r.created_at) }
]

export default function ContactsWithOwnTable() {
  const rows = useQuery('rows')
  return (
    <Page title="Contacts" subtitle="The 200 newest">
      {rows.error ? <ErrorBox error={rows.error} /> : rows.loading && !rows.data.length ? <Loading />
        : <TableCopy columns={COLUMNS} rows={rows.data} onRowClick={(r) => openRecord('contacts', r.id)} empty="No contacts yet." />}
    </Page>
  )
}
