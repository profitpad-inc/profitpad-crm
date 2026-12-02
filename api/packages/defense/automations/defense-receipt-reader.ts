// Receipt reader (defense package). Called from Travel ops' expense panel with
// runAutomation('defense-receipt-reader', { file: { name, mime_type, base64 },
// categories }): Claude reads a receipt photo (JPEG, PNG, WebP, GIF) or PDF and
// answers { ok, receipt: { amount, currency, expense_date, vendor, category,
// notes } } or { ok: false, error }. The Anthropic API is called through the
// "anthropic" connection, not ai(), because ai() takes text only. Nothing is
// saved: the view fills the expense form for the person to check.
import { step, connection } from '@pcrm/automation';

const MODEL = 'claude-haiku-5-5';
const IMAGES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export default async function run(ctx) {
  const d = ctx.input || {};
  const f = d.file || {};
  if (!f.base64) return { ok: false, error: 'Add a receipt photo or PDF first.' };
  const type = String(f.mime_type || '').toLowerCase();
  if (!IMAGES.includes(type) && type !== 'application/pdf') return { ok: false, error: 'Claude can read a JPEG, PNG, WebP or GIF photo, or a PDF. For a HEIC photo, take it again with the camera button or save it as JPEG.' };
  const categories = Array.isArray(d.categories) ? d.categories.filter((c) => c && typeof c.value === 'string').slice(0, 30) : [];
  const system = 'You read a receipt and pull out what was paid. Use only what the receipt shows. '
    + 'Answer with ONLY a JSON object, no markdown fences: {"amount": number (the total paid, tip included), "currency": "ISO code", "expense_date": "YYYY-MM-DD or empty", '
    + '"vendor": "business name", "category": one of ' + JSON.stringify(categories.map((c) => c.value)) + ' (' + categories.map((c) => c.value + ' = ' + c.label).join(', ') + '), '
    + '"notes": "anything unclear, such as a faded total, else empty"}. If it is not a receipt, answer {"error": "why"}.';
  const block = type === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.base64 } }
    : { type: 'image', source: { type: 'base64', media_type: type, data: f.base64 } };

  const res = await step('Ask Claude', () => connection('anthropic').fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'anthropic-version': '2023-06-01' },
    json: { model: MODEL, max_tokens: 800, system, messages: [{ role: 'user', content: [block, { type: 'text', text: 'Read this receipt. JSON only.' }] }] }
  }), { keep: (r) => ({ status: r.status, model: r.body && r.body.model, usage: r.body && r.body.usage }) });

  if (res && res.dry_run) return { ok: false, error: 'Dry run: Claude was not called.' };
  const body = (res && res.body) || {};
  if (!res.ok || body.type === 'error' || body.error) {
    return { ok: false, error: (body.error && body.error.message) || 'Claude returned an error (HTTP ' + res.status + ')' };
  }
  const raw = (body.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
  let out = null;
  try {
    out = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
  } catch (e) {
    return { ok: false, error: 'Could not read the receipt' };
  }
  if (out.error) return { ok: false, error: 'Not a receipt: ' + String(out.error).slice(0, 300) };
  const amount = out.amount === null || out.amount === '' || !isFinite(Number(out.amount)) ? null : Math.round(Number(out.amount) * 100) / 100;
  const category = categories.some((c) => c.value === out.category) ? out.category : '';
  return {
    ok: true,
    receipt: {
      amount,
      currency: String(out.currency || '').toUpperCase().slice(0, 3),
      expense_date: /^\d{4}-\d{2}-\d{2}$/.test(String(out.expense_date || '')) ? out.expense_date : '',
      vendor: String(out.vendor || '').slice(0, 200),
      category,
      notes: String(out.notes || '').slice(0, 500)
    }
  };
}
