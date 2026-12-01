// AI report (defense package). Called from the Reports view with
// runAutomation('defense-ai-report', { report_type, filters, notes, data }):
// Claude writes one of six business development reports from the pipeline
// data the view gathered. Answers { ok, report } (title, summary,
// highlights, sections, recommendations) or { ok: false, error }. Text only,
// so it uses ai() with a JSON schema (the CRM's default AI connection).
import { step, ai } from '@pcrm/automation';

const BRIEFS = {
  sales_projection: 'Sales Projection: a 12-month forecast of awards from the open pipeline (by month or quarter, using close dates, amounts and PWIN), best, expected and worst case, and what drives the forecast.',
  pipeline_summary: 'Pipeline Summary: a stage-by-stage breakdown with counts, total and PWIN-weighted values, where deals are stuck, and the biggest opportunities.',
  win_loss: 'Win / Loss Analysis: awarded versus lost opportunities, patterns by customer type, product category and loss reason, strengths and weaknesses, and what to change.',
  customer_segment: 'Customer Segment: the pipeline by customer type (Defense, OEM, Public Safety, Federal civilian, State or local) with values, win rates and growth insights.',
  trade_show: 'Trade Show Report: the events, contacts met, their priority and follow-up status, opportunities identified, and an ROI summary.',
  bd_activity: 'BD Activity Summary: business development activity and progress (new opportunities, quotes, tasks, calls, notes, emails, partnerships) over the period, and what to focus on next.'
};

const SYSTEM = 'You write concise business development reports for a defense products company from CRM data. '
  + 'Use only the data given; never invent opportunities, names or numbers. When data is thin, say so plainly. Money is in USD unless the data says otherwise. '
  + 'Use 3 to 6 highlights and 3 to 6 sections. A section table is optional: use null when a section has none, and an empty body or bullets list when it has none.';

const str = { type: 'string' };
const strings = { type: 'array', items: str };
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'summary', 'highlights', 'sections', 'recommendations'],
  properties: {
    title: str,
    summary: str,
    highlights: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['label', 'value'], properties: { label: str, value: str } }
    },
    sections: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['heading', 'body', 'bullets', 'table'],
        properties: {
          heading: str,
          body: str,
          bullets: strings,
          table: {
            anyOf: [
              { type: 'null' },
              {
                type: 'object',
                additionalProperties: false,
                required: ['columns', 'rows'],
                properties: { columns: strings, rows: { type: 'array', items: strings } }
              }
            ]
          }
        }
      }
    },
    recommendations: strings
  }
};

export default async function run(ctx) {
  const d = ctx.input || {};
  const type = BRIEFS[d.report_type] ? d.report_type : 'pipeline_summary';
  const prompt = 'Report to write: ' + BRIEFS[type]
    + '\n\nFilters the user chose: ' + JSON.stringify(d.filters || {})
    + (d.notes ? '\n\nUser notes: ' + String(d.notes).slice(0, 4000) : '')
    + '\n\nToday: ' + new Date().toISOString().slice(0, 10)
    + '\n\nCRM data (JSON):\n' + JSON.stringify(d.data || {}).slice(0, 150000);

  const res = await step('Ask Claude', () => ai(prompt, {
    system: SYSTEM,
    schema: SCHEMA,
    model: 'claude-sonnet-5-5',
    effort: 'low',
    max_tokens: 6000
  }), { keep: (r) => ({ model: r.model, cost: r.cost_usd }) });

  const out = (res && res.data) || null;
  if (!out) return { ok: false, error: 'Claude gave no report' };
  const s = (v) => (v === null || v === undefined ? '' : String(v));
  const list = (v) => (Array.isArray(v) ? v.map(s).slice(0, 30) : []);
  return {
    ok: true,
    report: {
      title: s(out.title),
      summary: s(out.summary),
      highlights: (out.highlights || []).slice(0, 8).map((h) => ({ label: s(h.label), value: s(h.value) })),
      sections: (out.sections || []).slice(0, 10).map((x) => ({
        heading: s(x.heading),
        body: s(x.body),
        bullets: list(x.bullets),
        table: x.table && Array.isArray(x.table.columns) && Array.isArray(x.table.rows)
          ? { columns: x.table.columns.map(s).slice(0, 8), rows: x.table.rows.slice(0, 40).map((r) => (Array.isArray(r) ? r.map(s).slice(0, 8) : [])) }
          : null
      })),
      recommendations: list(out.recommendations),
      model: s(res.model)
    }
  };
}
