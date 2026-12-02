// Follow-up email drafter (defense package). Called from the Pipeline view's
// deal panel with runAutomation('defense-follow-up', { deal, contact, notes,
// purpose }): Claude drafts a follow-up email to the deal's point of contact
// from the deal's stage, next step, outcomes and recent notes. Answers
// { ok, email: { subject, body } } (body as plain paragraphs) or
// { ok: false, error }. Nothing is sent: the view opens the CRM's email
// composer with the draft, and the rep sends it.
import { step, ai } from '@pcrm/automation';

const SYSTEM = 'You draft short, professional follow-up emails for a business development rep at a company selling products to defense, public safety and federal customers. '
  + 'Use only the facts given (deal, contact, notes, outcome); never invent meetings, prices, dates, commitments or names. '
  + 'Address the contact by rank or title and last name when a rank is given, else by first name. '
  + 'Keep it under 180 words: a one-line reason for writing, what happened or was agreed, one clear next step with a date when one is given, and a sign-off without a name (the signature is added later). '
  + 'Plain text paragraphs separated by blank lines, no markdown, no placeholders in brackets.';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['subject', 'body'],
  properties: { subject: { type: 'string' }, body: { type: 'string' } }
};

const clip = (v, n) => String(v === null || v === undefined ? '' : v).slice(0, n);

export default async function run(ctx) {
  const d = ctx.input || {};
  const deal = d.deal || {};
  if (!deal.name) return { ok: false, error: 'Open a deal first.' };
  const notes = Array.isArray(d.notes) ? d.notes.slice(0, 10).map((n) => clip(n, 3000)) : [];
  const prompt = 'Today: ' + new Date().toISOString().slice(0, 10)
    + '\n\nDeal (JSON): ' + clip(JSON.stringify(deal), 20000)
    + '\n\nPoint of contact (JSON): ' + clip(JSON.stringify(d.contact || null), 2000)
    + (d.purpose ? '\n\nWhat the rep wants from this email: ' + clip(d.purpose, 2000) : '')
    + (notes.length ? '\n\nRecent notes, newest first:\n- ' + notes.join('\n- ') : '\n\nNo notes on the deal.')
    + '\n\nDraft the follow-up email now.';

  const res = await step('Ask Claude', () => ai(prompt, {
    system: SYSTEM,
    schema: SCHEMA,
    model: 'claude-sonnet-5-5',
    effort: 'low',
    max_tokens: 1500
  }), { keep: (r) => ({ model: r.model, cost: r.cost_usd }) });

  const out = (res && res.data) || null;
  if (!out || !out.body) return { ok: false, error: 'Claude gave no draft' };
  return { ok: true, email: { subject: clip(out.subject, 200), body: clip(out.body, 6000) }, model: String(res.model || '') };
}
