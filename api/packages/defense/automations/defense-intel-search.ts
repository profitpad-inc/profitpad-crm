// Intel feed search (defense package). Called from My dashboard's Intel feed
// and the Opportunity discovery view with runAutomation('defense-intel-search',
// { topic: { name, topic_type, query } }): Claude searches the web for recent
// news on one followed topic, competitor, tender or company and answers
// { ok, findings: { summary, items: [{ title, url, source, date, why }] } } or
// { ok: false, error }. The view saves the findings on the intel topic record.
import { step, ai } from '@pcrm/automation';

const SYSTEM = 'You are a research assistant for a business development team that sells sensors, UAS, counter-UAS and contract manufacturing to defense, public safety and federal customers. '
  + 'Search the web for what is new on the topic given (last 90 days first). Report only what the sources say, each item with its real URL; never invent articles, dates or contract numbers. '
  + 'For a tender, look for the notice, amendments and deadlines. For a competitor or company, look for contracts, products, partnerships and leadership news. '
  + 'Give at most 8 items, newest first, and a two or three sentence summary of what matters for the team. If nothing new is found, say so in the summary and return no items.';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'items'],
  properties: {
    summary: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'url', 'source', 'date', 'why'],
        properties: {
          title: { type: 'string' },
          url: { type: 'string' },
          source: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD, or empty when unknown' },
          why: { type: 'string', description: 'one sentence on why it matters to the team' }
        }
      }
    }
  }
};

const clip = (v, n) => String(v === null || v === undefined ? '' : v).slice(0, n);

export default async function run(ctx) {
  const t = (ctx.input || {}).topic || {};
  const query = clip(t.query || t.name, 300).trim();
  if (!query) return { ok: false, error: 'The topic needs a name or search words.' };
  const prompt = 'Today: ' + new Date().toISOString().slice(0, 10)
    + '\nKind: ' + clip(t.topic_type || 'topic', 40)
    + '\nName: ' + clip(t.name, 200)
    + '\nSearch for: ' + query
    + '\n\nSearch now and report the findings.';

  const res = await step('Search the web', () => ai(prompt, {
    system: SYSTEM,
    schema: SCHEMA,
    model: 'claude-sonnet-5-5',
    effort: 'low',
    max_tokens: 3000,
    web_search: { max_uses: 5 }
  }), { keep: (r) => ({ model: r.model, cost: r.cost_usd, searches: r.usage && r.usage.web_searches }) });

  const out = (res && res.data) || null;
  if (!out) return { ok: false, error: 'Claude gave no findings' };
  const items = (Array.isArray(out.items) ? out.items : [])
    .filter((i) => i && /^https?:\/\//i.test(String(i.url || '')))
    .slice(0, 8)
    .map((i) => ({ title: clip(i.title, 300), url: clip(i.url, 1000), source: clip(i.source, 120), date: /^\d{4}-\d{2}-\d{2}$/.test(String(i.date || '')) ? i.date : '', why: clip(i.why, 500) }));
  return { ok: true, findings: { summary: clip(out.summary, 2000), items, searched_at: new Date().toISOString() } };
}
