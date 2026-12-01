// RFP generator (defense package). Called from the RFP Generator view with
// runAutomation('defense-rfp-generator', { proposal, context, template }):
// Claude drafts a proposal response in Markdown from the proposal's details,
// the user's notes and an optional previous proposal to follow (a PDF as
// base64, or text). Answers { ok, content, truncated, model } or
// { ok: false, error }. The Anthropic API is called through the "anthropic"
// connection, not ai(), because ai() takes text only and this sends PDFs.
import { step, connection } from '@pcrm/automation';

const MODEL = 'claude-sonnet-5-5';

const SYSTEM = 'You write proposal responses (RFP, RFQ, RFI and sources sought) for a company that sells defense, public safety and federal products. '
  + 'Write the draft in Markdown: a title block (solicitation number, customer, opportunity title, date, prepared by), a short proprietary notice, then numbered sections: '
  + 'Executive Summary, Understanding of the Requirement, Technical Approach, Management Approach, Past Performance, Pricing Approach, Compliance and Certifications, Conclusion. '
  + 'For an RFI or sources sought, write a capability statement with the same title block instead (company overview, relevant capabilities, past performance, recommended approach). '
  + 'Use only facts given in the notes and template. Never invent past contracts, certifications, prices, people or numbers: where a fact is missing, write a bracketed placeholder such as [Company Name], [Contract Number] or [Unit Price]. '
  + 'When a previous proposal is given, follow its structure, tone and reusable wording, but replace its customer and solicitation details with this one. '
  + 'Be concise: about 1,100 to 1,500 words in all, with few and short tables, and always finish every section through the Conclusion. Answer with the Markdown only, no preamble and no code fences.';

export default async function run(ctx) {
  const d = ctx.input || {};
  const p = d.proposal || {};
  const context = String(d.context || '').slice(0, 20000);
  const t = d.template || null;
  if (!String(p.title || '').trim()) return { ok: false, error: 'Add a proposal title first.' };

  const facts = [
    'Proposal title: ' + (p.title || ''),
    'Solicitation number: ' + (p.solicitation_number || 'not given'),
    'Customer organization: ' + (p.customer_organization || 'not given'),
    'Contract type: ' + (p.contract_type || 'RFP'),
    'Due date: ' + (p.due_date || 'not given'),
    'Estimated value (USD): ' + (p.estimated_value || 'not given')
  ].join('\n');

  const content = [];
  if (t && t.base64 && t.mime_type === 'application/pdf') {
    content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: t.base64 }, title: t.name || 'Previous proposal' });
    content.push({ type: 'text', text: 'The document above is a previous proposal to follow.' });
  } else if (t && t.text) {
    content.push({ type: 'text', text: 'A previous proposal to follow (' + (t.name || 'template') + '):\n' + String(t.text).slice(0, 120000) });
  }
  content.push({ type: 'text', text: 'This opportunity:\n' + facts + (context.trim() ? '\n\nNotes from the user (scope, capabilities, differentiators):\n' + context : '\n\nNo notes were given.') + '\n\nWrite the proposal draft now.' });

  const res = await step('Ask Claude', () => connection('anthropic').fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
    json: {
      model: MODEL,
      max_tokens: 6000,
      output_config: { effort: 'low' },
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{ role: 'user', content }]
    }
  }), { keep: (r) => ({ status: r.status, model: r.body && r.body.model, usage: r.body && r.body.usage, stop_reason: r.body && r.body.stop_reason }) });

  if (res && res.dry_run) return { ok: false, error: 'Dry run: Claude was not called.' };
  const body = (res && res.body) || {};
  if (!res.ok || body.type === 'error' || body.error) {
    return { ok: false, error: (body.error && body.error.message) || 'Claude returned an error (HTTP ' + res.status + ')' };
  }
  if (body.stop_reason === 'refusal') {
    const why = body.stop_details && body.stop_details.category ? ' (' + body.stop_details.category + ')' : '';
    return { ok: false, error: 'Claude declined to draft this proposal' + why + '. Reword the notes and try again.' };
  }
  let text = (body.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
  text = text.replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '').trim();
  if (!text) return { ok: false, error: 'Claude gave no draft' };
  return { ok: true, content: text, truncated: body.stop_reason === 'max_tokens', model: body.model || '' };
}
