// BOM reader (defense package). Called from the Operations view with
// runAutomation('defense-bom-reader', { product_name, document }): Claude reads
// a bill of materials (a PDF as base64, or CSV or other text) and answers
// { ok, bom } with its parts, quantities, costs and total COGS, or
// { ok: false, error }. The Anthropic API is called through the "anthropic"
// connection, not ai(), because ai() takes text only and this sends PDFs.
import { step, connection } from '@pcrm/automation';

const MODEL = 'claude-sonnet-5-5';

const SYSTEM = 'You read a bill of materials (BOM) and extract its parts and costs. Use only what the document says. '
  + 'Answer with ONLY a JSON object, no markdown fences: '
  + '{"currency": "USD", "items": [{"part": "name or part number", "description": "short", "quantity": number, "unit_cost": number or null, "extended_cost": number or null}], '
  + '"total_cogs": number (the BOM total; if the document states one use it, else the sum of extended costs), "notes": "anything uncertain, such as missing prices"}.';

export default async function run(ctx) {
  const d = ctx.input || {};
  const doc = d.document || {};
  if (!doc.base64 && !doc.text) return { ok: false, error: 'Choose a BOM file (PDF or CSV) first.' };

  const content = [];
  if (doc.base64 && doc.mime_type === 'application/pdf') {
    content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: doc.base64 }, title: doc.name || 'BOM' });
  } else {
    content.push({ type: 'text', text: 'BOM file ' + (doc.name || '') + ':\n' + String(doc.text || '').slice(0, 150000) });
  }
  content.push({ type: 'text', text: 'Product: ' + String(d.product_name || '') + '. Extract the BOM now. JSON only.' });

  const res = await step('Ask Claude', () => connection('anthropic').fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'anthropic-version': '2023-06-01' },
    json: { model: MODEL, max_tokens: 4000, system: SYSTEM, messages: [{ role: 'user', content }] }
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
    return { ok: false, error: 'Could not read the BOM', raw: raw.slice(0, 2000) };
  }
  const n = (v) => (v === null || v === undefined || v === '' || !isFinite(Number(v)) ? null : Number(v));
  const items = Array.isArray(out.items) ? out.items.slice(0, 500).map((i) => {
    const qty = n(i.quantity);
    const unit = n(i.unit_cost);
    const ext = n(i.extended_cost);
    return {
      part: String(i.part || ''),
      description: String(i.description || ''),
      quantity: qty,
      unit_cost: unit,
      extended_cost: ext !== null ? ext : (qty !== null && unit !== null ? Math.round(qty * unit * 100) / 100 : null)
    };
  }) : [];
  const summed = Math.round(items.reduce((s, i) => s + (i.extended_cost || 0), 0) * 100) / 100;
  const total = n(out.total_cogs);
  return {
    ok: true,
    bom: { currency: String(out.currency || 'USD'), items, total_cogs: total !== null ? total : summed, notes: String(out.notes || '') }
  };
}
