// Lead extraction from email (defense package). Called from Opportunity
// discovery's "Ingest from email" with runAutomation('defense-lead-extract',
// { text, subject, from }): Claude reads a pasted or logged email (a bid
// alert, a forwarded notice, a customer's request) and answers
// { ok, lead } with the fields of a lead, or { ok: false, error }. Nothing is
// saved: the view shows the fields for the rep to check, then creates the lead.
import { step, ai } from '@pcrm/automation';

const SYSTEM = 'You read an email received by a business development team selling to defense, public safety and federal customers, and pull out the opportunity it describes. '
  + 'Use only what the email says; leave a field empty when it is not given. Dates as YYYY-MM-DD. '
  + 'is_opportunity is false for newsletters, marketing, meeting logistics and anything that is not a solicitation, tender, RFI, RFQ, RFP, bid alert or customer request.';

const str = { type: 'string' };
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_opportunity', 'name', 'agency', 'solicitation_number', 'due_date', 'summary', 'url', 'contact_name', 'contact_email'],
  properties: {
    is_opportunity: { type: 'boolean' },
    name: { ...str, description: 'a short title for the opportunity' },
    agency: { ...str, description: 'the agency, command or buyer' },
    solicitation_number: str,
    due_date: { ...str, description: 'response due date, YYYY-MM-DD or empty' },
    summary: { ...str, description: 'two to four sentences: what is wanted, quantities, place, set-asides' },
    url: { ...str, description: 'link to the notice, or empty' },
    contact_name: str,
    contact_email: str
  }
};

const clip = (v, n) => String(v === null || v === undefined ? '' : v).slice(0, n);

export default async function run(ctx) {
  const d = ctx.input || {};
  const text = clip(d.text, 60000).trim();
  if (text.length < 20) return { ok: false, error: 'Paste the email (or pick a logged one) first.' };
  const prompt = (d.subject ? 'Subject: ' + clip(d.subject, 500) + '\n' : '')
    + (d.from ? 'From: ' + clip(d.from, 300) + '\n' : '')
    + 'Today: ' + new Date().toISOString().slice(0, 10)
    + '\n\nEmail:\n' + text;

  const res = await step('Ask Claude', () => ai(prompt, {
    system: SYSTEM,
    schema: SCHEMA,
    model: 'claude-sonnet-5-5',
    effort: 'low',
    max_tokens: 1500
  }), { keep: (r) => ({ model: r.model, cost: r.cost_usd }) });

  const out = (res && res.data) || null;
  if (!out) return { ok: false, error: 'Claude gave no answer' };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(out.due_date || '')) ? out.due_date : '';
  return {
    ok: true,
    lead: {
      is_opportunity: out.is_opportunity === true,
      name: clip(out.name, 200),
      agency: clip(out.agency, 200),
      solicitation_number: clip(out.solicitation_number, 100),
      due_date: date,
      summary: clip(out.summary, 3000),
      url: /^https?:\/\//i.test(String(out.url || '')) ? clip(out.url, 1000) : '',
      contact_name: clip(out.contact_name, 200),
      contact_email: clip(out.contact_email, 200)
    }
  };
}
