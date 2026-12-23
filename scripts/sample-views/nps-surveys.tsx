import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Table, Select, TextInput, Tabs, SidePanel, RecordTabs, Loading, Empty, ErrorBox,
  useQuery, useParams, setParams, useDebounced, openRecord, formatDate, formatNumber, formatPhone, chartColors, type Column
} from '@pcrm/view'
import { ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts'

// NPS surveys: the score, its trend, where it comes from and who was asked.
// A send is an outbound email holding a link to an NPS survey form, which is
// what campaigns and email templates put in it ({{ survey.<form>.buttons }}).
// An answer is a form submission with survey type NPS. The survey filter lists
// whatever NPS survey forms the CRM has.
// The page scrolls inside the frame (fill), so the list's search and column
// headers can freeze without a second scrollbar.
export const frame = 'fill'

const DAY = 864e5
const PHONE = window.matchMedia('(max-width: 640px)').matches
const RANGES = [
  PHONE ? { key: '30d', label: 'Last 14 days', days: 14 } : { key: '30d', label: 'Last 30 days', days: 30 },
  { key: '3m', label: 'Last 3 months', days: 84 },
  { key: 'all', label: 'All time', days: 0 }
]
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const TODAY = new Date().toLocaleDateString('en-CA')
const ALL_TIME = '2000-01-01'

const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10)
const shortDay = (day) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const shortMonth = (month) => new Date(month + '-01T00:00:00Z').toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })
const band = (score) => (score >= 9 ? 'pro' : score >= 7 ? 'pas' : 'det')
const BAND = { pro: 'Promoter', pas: 'Passive', det: 'Detractor' }
// "Online store NPS" shows as "Online store"
const surveyLabel = (name) => (name || '').replace(/\s*NPS( survey)?$/i, '') || name
const time = (v) => (v ? new Date(v).getTime() : null)
const score1 = (v) => (v == null ? '--' : (Math.round(v * 10) / 10).toFixed(1).replace(/^-0\.0$/, '0.0'))

// NPS = % promoters (9, 10) less % detractors (0 to 6).
function tally(rows) {
  const t = { n: rows.length, pro: 0, pas: 0, det: 0, nps: null }
  for (const r of rows) t[band(r.score)]++
  if (t.n) t.nps = ((t.pro - t.det) / t.n) * 100
  return t
}

const PASSIVE = 'color-mix(in srgb, var(--muted-text) 35%, var(--surface))'
const CSS = `
.np { padding: 20px 24px 40px; max-width: 1500px; margin: 0 auto; }
.np h1 { margin: 0; font-size: 24px; font-weight: 700; }
.np h2 { margin: 0; font-size: 16px; font-weight: 600; }
.np-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 12px 0 14px; }
.np-seg { display: inline-flex; padding: 2px; border-radius: var(--radius); background: var(--surface); max-width: 100%; }
.np-seg button { height: 28px; padding: 0 10px; border: 0; border-radius: var(--radius-sm); background: none; color: var(--muted-text); font: inherit; font-size: 13px; white-space: nowrap; cursor: pointer; }
.np-seg button[aria-pressed='true'] { background: var(--page-background); color: var(--text); font-weight: 500; box-shadow: 0 1px 2px rgba(24, 32, 43, 0.14); }
.np-card { border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--page-background); box-shadow: var(--shadow-card); }
.np-top { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; padding: 14px 16px 0; }
.np-body { display: grid; grid-template-columns: 250px minmax(0, 1fr); gap: 24px; padding: 14px 16px 12px; }
.np-side { display: flex; flex-direction: column; justify-content: center; gap: 8px; }
.np-big { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
.np-big b { font-size: 48px; line-height: 1.22; font-weight: 600; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.np-delta { font-weight: 600; } .np-delta.up { color: var(--money); } .np-delta.down { color: var(--danger); }
.np-gauge { margin-top: 10px; }
.np-gauge-l { display: flex; justify-content: space-between; font-size: 11px; color: var(--muted-text); margin-bottom: 5px; }
.np-gauge-b { position: relative; height: 8px; border-radius: 4px; background: linear-gradient(90deg, var(--danger), var(--warning) 50%, var(--money)); }
.np-gauge-b i { position: absolute; top: -4px; width: 4px; height: 16px; margin-left: -2px; border-radius: 2px; background: var(--text); box-shadow: 0 0 0 2px var(--page-background); }
.np-chart { min-width: 0; height: 250px; }
.np-view { min-width: 0; }
/* the chart's legend or note: beside the tabs, in line with the chart; where the chart is under the score, right above it */
.np-top > .np-key { flex: 1; min-width: 0; }
.np-top > h2 { width: 250px; margin-right: 16px; }
.np-view > .np-key { display: none; padding-bottom: 12px; }
.np-note { margin: 0; }
.np-legend { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 12px; color: var(--muted-text); }
.np-legend span { display: inline-flex; align-items: center; gap: 6px; }
.np-legend i { width: 10px; height: 10px; border-radius: 3px; }
.np-stats { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); margin: 0; border-top: 1px solid var(--border); }
.np-stats div { padding: 10px 16px; }
.np-stats dt { font-size: 12px; color: var(--muted-text); } .np-stats dd { margin: 2px 0 0; font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
.np-pro { color: var(--money); } .np-det { color: var(--danger); }
.np-chip { display: inline-grid; place-items: center; min-width: 28px; height: 22px; padding: 0 6px; border-radius: 11px; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
.np-chip.pro { color: var(--money); background: color-mix(in srgb, var(--money) 14%, transparent); }
.np-chip.pas { color: var(--warning); background: color-mix(in srgb, var(--warning) 14%, transparent); }
.np-chip.det { color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, transparent); }
.np-tip { padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--raised); box-shadow: var(--shadow-pop); font-size: 12px; }
.np-tip b { display: block; margin-bottom: 4px; } .np-tip div { display: flex; justify-content: space-between; gap: 18px; }
.np-chart:has(.np-places) { height: auto; min-height: 250px; }
.np-place { display: grid; grid-template-columns: 92px minmax(0, 1fr) 52px 84px; gap: 10px; align-items: center; min-height: 27px; font-size: 13px; }
.np-place > span:nth-child(3) { text-align: right; font-weight: 600; font-variant-numeric: tabular-nums; }
.np-track { display: flex; height: 12px; border-radius: 3px; overflow: hidden; background: var(--surface); }
.np-track i.pro { background: var(--money); } .np-track i.pas { background: ${PASSIVE}; } .np-track i.det { background: var(--danger); }
/* the search, the heading and the column headers stay on screen while the page scrolls */
.np-freeze { position: sticky; top: 0; z-index: 6; margin-top: 16px; padding: 8px 0; background: var(--page-background); display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.np-freeze h2 { margin-right: auto; }
.np-list .v-table-wrap { overflow: visible; }
.np-list .v-table { table-layout: fixed; }
.np-list .v-table th { top: var(--np-freeze, 50px); overflow: hidden; text-overflow: ellipsis; }
.np-list .v-table th:first-child { border-top-left-radius: var(--radius-lg); } .np-list .v-table th:last-child { border-top-right-radius: var(--radius-lg); }
.np-cards-bar { display: contents; }
.np-panel { position: fixed; top: 0; right: 0; bottom: 0; z-index: 40; width: min(520px, 100%); display: flex; }
.np-panel .v-panel { flex: 1; min-width: 0; border-radius: 0; border-width: 0 0 0 1px; box-shadow: var(--shadow-pop); }
.np-ans { padding: 12px 0; border-bottom: 1px solid var(--border); display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 10px; align-items: center; }
.np-ans p { grid-column: 2; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 900px) { .np-top > .np-key { display: none; } .np-top > h2 { width: auto; margin: 0; } .np-view > .np-key { display: block; } .np-body { grid-template-columns: minmax(0, 1fr); gap: 14px; } }
@media (max-width: 720px) {
  .np { padding: 16px 16px 32px; } .np h1 { font-size: 20px; }
  .np-seg button { height: 26px; padding: 0 8px; font-size: 12px; }
  .np-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); } .np-stats div { padding: 8px 12px; }
  .np-chart { height: 210px; } .np-chart:has(.np-places) { min-height: 210px; } .np-place { grid-template-columns: 72px minmax(0, 1fr) 46px; } .np-place > span:nth-child(4) { display: none; }
  .np-top { flex-wrap: nowrap; }
  .np-freeze h2 { flex: 1 0 100%; } .np-freeze .v-search { flex: 1 1 0; min-width: 0; width: auto; }
}
@media (max-width: 380px) { .np-top > h2 { font-size: 15px; white-space: nowrap; } .np-top .np-seg button { padding: 0 6px; } }
`

function Seg({ label, options, value, onChange }) {
  return (
    <div className="np-seg" role="group" aria-label={label}>
      {options.map((o) => <button key={o.key} type="button" aria-pressed={o.key === value} onClick={() => onChange(o.key)}>{o.label}</button>)}
    </div>
  )
}

const Chip = ({ score }) => <span className={`np-chip ${band(score)}`} title={BAND[band(score)]}>{score}</span>

function TrendTip({ active, payload }) {
  const p = active && payload?.[0]?.payload
  if (!p) return null
  return (
    <div className="np-tip">
      <b>{p.head}</b>
      <div><span>NPS</span><span>{score1(p.nps)}</span></div>
      <div><span>Promoters</span><span>{p.t.pro}</span></div>
      <div><span>Passives</span><span>{p.t.pas}</span></div>
      <div><span>Detractors</span><span>{p.t.det}</span></div>
      <div><span>Answers</span><span>{p.t.n}</span></div>
    </div>
  )
}

function SendsTip({ active, payload }) {
  const p = active && payload?.[0]?.payload
  if (!p) return null
  return (
    <div className="np-tip">
      <b>{p.head}</b>
      <div><span>Surveys sent</span><span>{formatNumber(p.sent)}</span></div>
      <div><span>Answers</span><span>{formatNumber(p.answers)}</span></div>
    </div>
  )
}

function Places({ rows }) {
  const groups = {}
  for (const r of rows) (groups[r.place || 'No address'] ??= []).push(r)
  const list = Object.entries(groups).map(([place, rs]) => ({ place, t: tally(rs) })).sort((a, b) => b.t.n - a.t.n || a.place.localeCompare(b.place))
  return (
    <div className="np-places">
      {list.map(({ place, t }) => (
        <div className="np-place" key={place} title={`${t.pro} promoters, ${t.pas} passives, ${t.det} detractors`}>
          <span>{place}</span>
          <span className="np-track">{['pro', 'pas', 'det'].map((k) => <i key={k} className={k} style={{ width: `${(t[k] / t.n) * 100}%` }} />)}</span>
          <span>{score1(t.nps)}</span>
          <span className="muted">{t.n} {t.n === 1 ? 'answer' : 'answers'}</span>
        </div>
      ))}
    </div>
  )
}

function PersonPanel({ id }) {
  const { tab = 'answers' } = useParams()
  const person = useQuery('person', { id })
  const history = useQuery('history', { id })
  const [counts, setCounts] = useState({})
  const p = person.data[0]
  return (
    <SidePanel title={p?.name || (person.loading ? 'Loading' : 'Contact not found')}
      subtitle={p ? [p.job_title, p.email, formatPhone(p.phone)].filter((v) => v && v !== '--').join(' · ') : null}
      error={person.error?.message} onClose={() => setParams({ id: '', tab: '' })} onOpenRecord={p ? () => openRecord('contacts', id) : undefined}>
      <Tabs look="record" value={tab} onChange={(t) => setParams({ tab: t === 'answers' ? '' : t })}
        tabs={[{ key: 'answers', label: 'NPS answers', count: history.data.length }, { key: 'emails', label: 'Emails', count: counts.emails }]} />
      {tab === 'answers' && (history.error ? <ErrorBox error={history.error} /> : history.loading && !history.data.length ? <Loading />
        : !history.data.length ? <Empty>No answer yet. The survey emails are under Emails.</Empty>
        : history.data.map((h) => (
          <div className="np-ans" key={h.id}>
            <Chip score={h.score} /><span className="muted small">{surveyLabel(h.survey)} · {formatDate(h.submitted_at)}</span>
            {h.comment && <p>{h.comment}</p>}
          </div>
        )))}
      {p && <RecordTabs object="contacts" id={id} tabs="emails" hidden={tab !== 'emails'} onCounts={setCounts} />}
    </SidePanel>
  )
}

export default function NpsSurveys() {
  const params = useParams()
  const range = RANGES.find((r) => r.key === params.range) || RANGES[0]
  const view = ['places', 'sends'].includes(params.view) ? params.view : 'trend'
  const answeredOnly = params.answered === '1'
  const [search, setSearch] = useState(params.s || '')
  const s = useDebounced(search.trim(), 300)
  useEffect(() => { setParams({ s: s || undefined }) }, [s])

  const surveys = useQuery('surveys')
  const form = surveys.data.some((f) => f.id === params.survey) ? params.survey : ''
  const since = range.days ? addDays(TODAY, 1 - range.days) : ALL_TIME
  const sends = useQuery('sends', { tz: TZ })
  const answers = useQuery('answers', { tz: TZ })
  const people = useQuery('people', { tz: TZ, since, form: form || null })

  const inForm = (r) => !form || r.form_id === form
  const allAnswers = useMemo(() => answers.data.filter(inForm), [answers.data, form])
  const allSends = useMemo(() => sends.data.filter(inForm), [sends.data, form])
  const between = (rows, from, to) => rows.filter((r) => r.day >= from && r.day <= to)
  const sentIn = (from, to) => between(allSends, from, to).reduce((n, r) => n + r.n, 0)
  const first = [allSends[0]?.day, allAnswers[allAnswers.length - 1]?.day].filter(Boolean).sort()[0] || TODAY
  const start = range.days ? since : first

  const shown = between(allAnswers, start, TODAY)
  const now = tally(shown)
  const sent = sentIn(start, TODAY)
  // against the same number of days just before, when surveys were already going out
  const beforeFrom = range.days ? addDays(since, -range.days) : ''
  const before = range.days && beforeFrom >= first ? tally(between(allAnswers, beforeFrom, addDays(since, -1))) : null
  const delta = now.n && before?.n ? Math.round((now.nps - before.nps) * 10) / 10 : null

  // All time: a point per month. Shorter: a point per day or week, each the
  // score over the 30 days ending then, since one day has only a few answers.
  const points = useMemo(() => {
    const out = []
    if (!range.days) {
      for (let m = first.slice(0, 7); m <= TODAY.slice(0, 7);) {
        const next = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 1)).toISOString().slice(0, 10)
        const from = m + '-01', to = addDays(next, -1)
        const t = tally(between(allAnswers, from, to))
        out.push({ x: shortMonth(m), head: shortMonth(m), nps: t.nps, t, sent: sentIn(from, to), answers: t.n })
        m = next.slice(0, 7)
      }
      return out
    }
    const step = range.days > 31 ? 7 : 1
    for (let end = addDays(TODAY, -(Math.floor(range.days / step) - 1) * step); end <= TODAY; end = addDays(end, step)) {
      const from = addDays(end, 1 - step)
      const t = tally(between(allAnswers, addDays(end, -29), end))
      out.push({
        x: shortDay(end), nps: t.nps, t, sent: sentIn(from, end), answers: between(allAnswers, from, end).length,
        head: view === 'sends' ? (step === 1 ? shortDay(end) : `${shortDay(from)} to ${shortDay(end)}`) : `${shortDay(addDays(end, -29))} to ${shortDay(end)}`
      })
    }
    return out
  }, [allAnswers, allSends, range.key, view, first])
  const low = Math.min(0, ...points.map((p) => p.nps ?? 0))
  const min = low >= 0 ? 0 : low >= -50 ? -50 : -100

  const rows = useMemo(() => {
    const words = s.toLowerCase().split(/\s+/).filter(Boolean)
    return people.data.filter((r) => {
      if (answeredOnly && r.score == null) return false
      const hay = [r.name, r.email, r.company, r.comment, r.owner_name].join(' ').toLowerCase()
      const digits = String(r.phone || '').replace(/\D/g, '')
      return words.every((w) => hay.includes(w) || (w.replace(/\D/g, '').length >= 3 && digits.includes(w.replace(/\D/g, ''))))
    })
  }, [people.data, s, answeredOnly])

  // the column headers freeze right under the frozen search row
  const freeze = useRef(null)
  const [freezeH, setFreezeH] = useState(50)
  const [cardsBar, setCardsBar] = useState(null)
  const [width, setWidth] = useState(window.innerWidth)
  useEffect(() => {
    const measure = () => { setWidth(window.innerWidth); if (freeze.current) setFreezeH(freeze.current.offsetHeight) }
    measure()
    const ro = new ResizeObserver(measure)
    if (freeze.current) ro.observe(freeze.current)
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  const columns: Column<any>[] = [
    { key: 'name', label: 'Name', width: '14%', render: (r) => <b>{r.name || '--'}</b>, sortValue: (r) => r.name },
    { key: 'score', label: 'NPS', width: 82, render: (r) => (r.score == null ? null : <Chip score={r.score} />) },
    { key: 'comment', label: 'Comment', sortable: false, render: (r) => (r.comment ? <span title={r.comment}>{r.comment}</span> : null) },
    { key: 'email', label: 'Email', format: 'email', width: '16%' },
    { key: 'survey', label: 'Survey', width: 150, render: (r) => surveyLabel(r.survey) },
    { key: 'sent_at', label: 'Last sent', format: 'date', width: 126, sortValue: (r) => time(r.sent_at) },
    ...(width >= 1000 || width <= 720 ? [
      { key: 'sends', label: 'Sends', format: 'number', width: 98, card: false },
      { key: 'answered_at', label: 'Answered', format: 'date', width: 126, card: false, sortValue: (r) => time(r.answered_at) }
    ] : []),
    ...(width >= 1440 ? [{ key: 'company', label: 'Company', width: 170 }] : [])
  ] as Column<any>[]

  const error = surveys.error || sends.error || answers.error
  const loading = [surveys, sends, answers].some((q) => q.loading && !q.data.length)
  const axis = { fontSize: 12, tickLine: false, axisLine: false }

  let chart
  if (view === 'places') chart = shown.length ? <Places rows={shown} /> : <Empty>No answers in this range.</Empty>
  else if (view === 'sends') chart = (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={points} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="x" {...axis} /><YAxis allowDecimals={false} {...axis} />
        <Tooltip content={<SendsTip />} />
        <Bar dataKey="sent" fill={chartColors[0]} radius={[3, 3, 0, 0]} maxBarSize={24} isAnimationActive={false} />
        <Bar dataKey="answers" fill={chartColors[1]} radius={[3, 3, 0, 0]} maxBarSize={24} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  )
  else chart = points.some((p) => p.nps != null) ? (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={points} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="x" {...axis} />
        <YAxis domain={[min, 100]} ticks={min === 0 ? [0, 50, 100] : min === -50 ? [-50, 0, 50, 100] : [-100, -50, 0, 50, 100]} {...axis} />
        <Tooltip content={<TrendTip />} />
        <Line dataKey="nps" stroke={chartColors[0]} strokeWidth={2} dot={points.length <= 16} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  ) : <Empty>No answers in this range.</Empty>

  const legend = view === 'places' ? [['Promoters', 'var(--money)'], ['Passives', PASSIVE], ['Detractors', 'var(--danger)']]
    : view === 'sends' ? [['Surveys sent', chartColors[0]], ['Answers', chartColors[1]]] : null
  const note = !range.days ? 'Each point is the NPS for that month, by when customers answered.'
    : 'Each point shows the rolling 30-day average NPS up to that date.'

  // drawn in two places, one of them hidden by the screen's width (CSS)
  const chartKey = (
    <div className="np-key">
      {legend
        ? <div className="np-legend">{legend.map(([label, color]) => <span key={label}><i style={{ background: color }} />{label}</span>)}</div>
        : <p className="np-note muted small">{note}</p>}
    </div>
  )
  return (
    <div className="np" style={{ '--np-freeze': `${freezeH}px` } as any}>
      <style>{CSS}</style>
      <h1>NPS surveys</h1>
      <div className="np-bar">
        {surveys.data.length > 1 && (surveys.data.length <= 3
          ? <Seg label="Survey" value={form} onChange={(v) => setParams({ survey: v })} options={[{ key: '', label: 'All' }, ...surveys.data.map((f) => ({ key: f.id, label: surveyLabel(f.name) }))]} />
          : <Select value={form} onChange={(v) => setParams({ survey: v })} options={[{ value: '', label: 'All surveys' }, ...surveys.data.map((f) => ({ value: f.id, label: surveyLabel(f.name) }))]} />)}
        <Seg label="Range" value={range.key} onChange={(v) => setParams({ range: v === '30d' ? '' : v })} options={RANGES} />
      </div>

      {error ? <ErrorBox error={error} /> : loading ? <Loading /> : !surveys.data.length ? (
        <Empty>No NPS survey yet. Make one in Forms with the type NPS survey, then put it in an email campaign.</Empty>
      ) : (
        <section className="np-card">
          <div className="np-top">
            <h2>{view === 'sends' ? 'Survey sends' : 'NPS score'}</h2>
            {chartKey}
            <Seg label="View" value={view} onChange={(v) => setParams({ view: v === 'trend' ? '' : v })}
              options={[{ key: 'trend', label: 'Trend' }, { key: 'places', label: 'Places' }, { key: 'sends', label: 'Survey sends' }]} />
          </div>
          <div className="np-body">
            <div className="np-side">
              <div className="np-big">
                <b>{view === 'sends' ? formatNumber(sent) : score1(now.nps)}</b>
                {view !== 'sends' && delta != null && (
                  <span className="small muted"><span className={`np-delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}`}>{delta > 0 ? '+' : ''}{delta.toFixed(1)}</span> vs. the {range.days} days before</span>
                )}
                {view === 'sends' && <span className="small muted">surveys sent</span>}
              </div>
              <span className="muted small">{formatDate(start)} to {formatDate(TODAY)}</span>
              {view !== 'sends' && (
                <div className="np-gauge" aria-hidden="true">
                  <div className="np-gauge-l"><span>-100</span><span>0</span><span>100</span></div>
                  <div className="np-gauge-b">{now.n > 0 && <i style={{ left: `${(now.nps + 100) / 2}%` }} />}</div>
                </div>
              )}
            </div>
            <div className="np-view">
              {chartKey}
              <div className="np-chart">{chart}</div>
            </div>
          </div>
          <dl className="np-stats">
            <div><dt>Surveys sent</dt><dd>{formatNumber(sent)}</dd></div>
            <div><dt>Responses</dt><dd>{formatNumber(now.n)}</dd></div>
            <div><dt>Response rate</dt><dd>{sent ? `${((now.n / sent) * 100).toFixed(1)}%` : '--'}</dd></div>
            <div><dt>Promoters</dt><dd className="np-pro">{formatNumber(now.pro)}</dd></div>
            <div><dt>Passives</dt><dd>{formatNumber(now.pas)}</dd></div>
            <div><dt>Detractors</dt><dd className="np-det">{formatNumber(now.det)}</dd></div>
          </dl>
        </section>
      )}

      <div className="np-freeze" ref={freeze}>
        <h2>Contacts surveyed ({formatNumber(rows.length)})</h2>
        <TextInput type="search" value={search} onChange={setSearch} placeholder="Search contacts" />
        <Seg label="Contacts shown" value={answeredOnly ? '1' : ''} onChange={(v) => setParams({ answered: v })} options={[{ key: '', label: 'All' }, { key: '1', label: 'Answered' }]} />
        <div className="np-cards-bar" ref={setCardsBar} />
      </div>
      <div className="np-list">
        <Table columns={columns} rows={rows} loading={people.loading && !people.data.length} error={people.error} cardsBarIn={cardsBar}
          defaultSort={{ key: 'sent_at', direction: 'desc' }} freezeFirst={false}
          onRowClick={(r) => setParams({ id: r.id, tab: '' }, { push: true })} selected={(r) => r.id === params.id}
          empty={s ? `No contacts match "${s}".` : answeredOnly ? 'No one surveyed in this range has answered.' : 'No surveys were sent in this range.'} />
      </div>
      {params.id && <div className="np-panel"><PersonPanel key={params.id} id={params.id} /></div>}
    </div>
  )
}
