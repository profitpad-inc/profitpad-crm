import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts'
import {
  Page, Grid, Stack, Card, Stat, Table, Button, Loading, ErrorBox, Empty,
  SplitView, SidePanel, PropertyList, PropertyField, Badge, RecordLink, updateRecord,
  useQuery, useParams, setParams, useView, openRecord, formatNumber, formatPercent, chartColors
} from '@pcrm/view'

// Open deals by stage: how many, what they are worth, and the biggest ones.
// Open means the stage is not marked closed. Totals are in the base currency.
// A deal opens in a panel beside the report (full screen on phones), its fields edited in place.
// Address params: stage (a stage's value; picks whose biggest deals show), deal (the open deal's id).
const TOP = 5

// fills the screen, so the report and the open deal each scroll by themselves
export const frame = 'fill'

function DealPanel({ id, onChanged }) {
  const deal = useQuery('deal', { id })
  const options = useQuery('options')
  const close = () => setParams({ deal: '' })
  const r = deal.data[0]
  if (deal.loading && !r) return <SidePanel title="Deal" onClose={close}><Loading /></SidePanel>
  if (!r) return <SidePanel title="Deal" onClose={close} error={deal.error ? deal.error.message : 'This deal was not found.'} />

  const choices = (property) => options.data.filter((o) => o.property === property).map((o) => ({ value: o.value, label: o.label }))
  const save = (key) => async (value) => {
    await updateRecord('deals', id, { [key]: value })
    deal.refresh()
    onChanged()
  }
  return (
    <SidePanel title={r.name || 'Unnamed deal'} badge={<Badge>{r.stage_label}</Badge>}
      subtitle={r.company ? <RecordLink object="companies" id={r.company_id}>{r.company}</RecordLink> : null}
      onClose={close} onOpenRecord={() => openRecord('deals', id)}>
      <PropertyList>
        <PropertyField label="Name" value={r.name} onSave={save('name')} />
        <PropertyField label={r.amount_currency ? `Amount (${r.amount_currency})` : 'Amount'} type="number" value={r.amount} onSave={save('amount')} />
        <PropertyField label="Stage" type="dropdown" value={r.stage} options={choices('stage')} onSave={save('stage')} />
        <PropertyField label="Close date" type="date" value={r.close_date} onSave={save('close_date')} />
        <PropertyField label="Owner" type="dropdown" value={r.owner} options={choices('owner')} onSave={save('owner')} />
      </PropertyList>
    </SidePanel>
  )
}

export default function DealsReport() {
  const params = useParams()
  const title = useView()?.name || 'Open deals by stage'
  const stages = useQuery('stages')
  const currency = useQuery('base')
  const biggest = useQuery('biggest', { stage: params.stage || null, top: TOP })

  const base = currency.data[0]?.code ?? 'USD'
  // short amounts, so they fit on a phone: $430,834, and $1.43M from a million (the subtitle names the currency)
  const money = (v, compact) => new Intl.NumberFormat(undefined, {
    style: 'currency', currency: base, currencyDisplay: 'narrowSymbol',
    ...(compact ? { notation: 'compact', maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })
  }).format(Number(v) || 0)
  const whole = (v) => money(v, false)
  const tile = (v) => money(v, Math.abs(Number(v) || 0) >= 1e6)
  const tick = (v) => money(v, true)
  const rows = stages.data.map((s) => ({ ...s, id: s.stage || 'none', deals: Number(s.deals) || 0, total: Number(s.total) || 0, total_currency: base }))
  const deals = rows.reduce((n, s) => n + s.deals, 0)
  const total = rows.reduce((n, s) => n + s.total, 0)
  const unconverted = rows.reduce((n, s) => n + (Number(s.unconverted) || 0), 0)
  const picked = params.stage ? rows.find((s) => s.stage === params.stage) : null

  const error = stages.error || currency.error
  if (error) return <Page title={title}><ErrorBox error={error} /></Page>
  if ((stages.loading && !stages.data.length) || currency.loading) return <Page title={title}><Loading /></Page>

  return (
    <Page title={title} subtitle={`Open deals by stage, as of now, in ${base}`} style={{ height: '100vh' }}>
      <SplitView panel={params.deal ? <DealPanel key={params.deal} id={params.deal} onChanged={() => { stages.refresh(); biggest.refresh() }} /> : null}>
      <Stack gap={12}>
        <Grid columns={3}>
          <Stat label="Open value" value={tile(total)} hint={unconverted ? `${formatNumber(unconverted)} left out: no exchange rate` : undefined} tone="money" />
          <Stat label="Open deals" value={formatNumber(deals)} />
          <Stat label="Average deal" value={deals ? tile(total / deals) : '--'} />
        </Grid>
        {!deals ? <Card title="Value by stage"><Empty>No open deals yet.</Empty></Card> : (
          <Grid columns={params.deal ? 1 : 2}>
            <Card title="Value by stage">
              <ResponsiveContainer width="100%" height={Math.max(160, rows.length * 48)}>
                <BarChart data={rows} layout="vertical" margin={{ left: 0, right: 12 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" fontSize={12} tickFormatter={tick} tickCount={4} />
                  <YAxis type="category" dataKey="label" fontSize={12} width={110} />
                  <Tooltip formatter={whole} />
                  <Bar dataKey="total" name="Total value" fill={chartColors[0]} radius={[0, 4, 4, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </Card>
            <Card title="Stages" subtitle="Pick a stage to see its biggest deals">
              <Table rows={rows} stickyHeader={false} cards={false} selected={(r) => !!params.stage && r.stage === params.stage}
                onRowClick={(r) => { if (r.stage) setParams({ stage: r.stage === params.stage ? '' : r.stage }) }}
                columns={[
                  { key: 'label', label: 'Stage', wrap: true },
                  { key: 'deals', label: 'Deals', align: 'right', format: 'number' },
                  { key: 'total', label: 'Value', align: 'right', render: (r) => whole(r.total) },
                  { key: 'share', label: 'Share', align: 'right', hideOnMobile: true, sortValue: (r) => r.total, render: (r) => (total ? formatPercent(r.total / total) : '--') }
                ]} />
            </Card>
          </Grid>
        )}
        <Card title={picked ? `${TOP} biggest deals in ${picked.label}` : `${TOP} biggest open deals`}
          actions={picked ? <Button small onClick={() => setParams({ stage: '' })}>All stages</Button> : undefined}>
          <Table rows={biggest.data} loading={biggest.loading} error={biggest.error} stickyHeader={false} sortable={false} empty="No open deals here."
            selected={(r) => r.id === params.deal} onRowClick={(r) => setParams({ deal: r.id })}
            columns={[
              { key: 'name', label: 'Deal' },
              { key: 'amount', label: 'Amount', align: 'right', format: 'money' },
              { key: 'stage_label', label: 'Stage' },
              { key: 'company', label: 'Company' },
              { key: 'owner_name', label: 'Owner' },
              { key: 'close_date', label: 'Close date', format: 'date' }
            ]} />
        </Card>
      </Stack>
      </SplitView>
    </Page>
  )
}
