// Out-of-office email writer (defense package). Called from Travel ops' trip
// panel with runAutomation('defense-ooo-email', { trip, traveller, poc }):
// Claude writes the traveller's out-of-office reply from the trip's dates,
// destination and the point of contact while away. Answers
// { ok, email: { subject, body } } or { ok: false, error }. The view saves the
// text in the trip's Out-of-office email field; nothing is set in a mailbox.
import { step, ai } from '@pcrm/automation';

const SYSTEM = 'You write short out-of-office auto replies for people at a company that sells to defense, public safety and federal customers. '
  + 'Use only the facts given. Give the dates away and the date back, who to contact meanwhile (name, email, phone when given), and whether email will be read. '
  + 'Do not name the destination or purpose unless told it may be shared (trip details can be sensitive). Under 90 words, plain text, no placeholders in brackets, no signature name.';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['subject', 'body'],
  properties: { subject: { type: 'string' }, body: { type: 'string' } }
};

const clip = (v, n) => String(v === null || v === undefined ? '' : v).slice(0, n);

export default async function run(ctx) {
  const d = ctx.input || {};
  const trip = d.trip || {};
  if (!trip.start_date || !trip.end_date) return { ok: false, error: 'Set the trip\'s start and end dates first.' };
  const prompt = 'Trip (JSON): ' + clip(JSON.stringify({ start_date: trip.start_date, end_date: trip.end_date, destination: trip.destination, purpose: trip.purpose }), 3000)
    + '\nTraveller: ' + clip(d.traveller, 200)
    + '\nPoint of contact while away (JSON): ' + clip(JSON.stringify(d.poc || null), 1000)
    + '\nMay the destination be shared: ' + (d.share_destination ? 'yes' : 'no')
    + (d.notes ? '\nNotes from the traveller: ' + clip(d.notes, 1000) : '')
    + '\n\nWrite the out-of-office reply now.';

  const res = await step('Ask Claude', () => ai(prompt, {
    system: SYSTEM,
    schema: SCHEMA,
    model: 'claude-haiku-5-5',
    max_tokens: 800
  }), { keep: (r) => ({ model: r.model, cost: r.cost_usd }) });

  const out = (res && res.data) || null;
  if (!out || !out.body) return { ok: false, error: 'Claude gave no reply text' };
  return { ok: true, email: { subject: clip(out.subject, 200), body: clip(out.body, 3000) } };
}
