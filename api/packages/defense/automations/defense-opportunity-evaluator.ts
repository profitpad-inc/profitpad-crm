// Opportunity evaluator (defense package). Called from the Opp. Evaluator and
// RFP Generator views with runAutomation('defense-opportunity-evaluator', input):
// one catalog product against an RFP or requirements (a PDF as base64 and/or
// pasted text). Claude scores the fit; the answer is { ok, evaluation } or
// { ok: false, error }. The Anthropic API is called through the "anthropic"
// connection, not ai(), because ai() takes text only and this sends PDFs.
import { step, connection } from '@pcrm/automation';

const MODEL = 'claude-sonnet-5-5';

const SYSTEM = 'You evaluate how well one of our defense products fits a customer opportunity (an RFP, RFQ, solicitation or requirements document). '
  + 'Compare the product against every requirement you can find. Be specific and cite requirement numbers or sections when the document has them. '
  + 'Answer with ONLY a JSON object, no markdown fences, in exactly this shape: '
  + '{"fit_score": 0-100 integer, "risk": "low" | "medium" | "high", "summary": "2 to 4 sentences", '
  + '"strengths": ["requirement the product meets, with why"], "gaps": ["requirement the product misses or only partly meets"], '
  + '"risks": ["delivery, compliance, competitive or technical risk"], '
  + '"compliance": [{"standard": "name", "status": "met" | "partial" | "not_met" | "unknown", "note": "short"}], '
  + '"recommendation": "bid" | "bid_with_partner" | "no_bid", "next_steps": ["concrete action"]}. '
  + 'If the requirements are thin, say so in the summary and lower your confidence by keeping the score moderate.';

export default async function run(ctx) {
  const d = ctx.input || {};
  const p = d.product || {};
  const doc = d.document || null;
  const text = String(d.requirements_text || '').slice(0, 60000);
  if (!p.name) return { ok: false, error: 'Pick a product.' };

  const productBlock = [
    'Product: ' + (p.name || ''),
    'Category: ' + (p.category || ''),
    'Description: ' + (p.description || ''),
    'Specifications: ' + (p.specifications || ''),
    'Key features: ' + (p.key_features || ''),
    'Compliance standards: ' + (p.compliance_standards || '')
  ].join('\n');

  const content = [];
  if (doc && doc.base64 && doc.mime_type === 'application/pdf') {
    content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: doc.base64 }, title: doc.name || 'Requirements' });
  } else if (doc && doc.text) {
    content.push({ type: 'text', text: 'Requirements document (' + (doc.name || 'upload') + '):\n' + String(doc.text).slice(0, 120000) });
  }
  if (text.trim()) content.push({ type: 'text', text: 'Requirements and notes from the user:\n' + text });
  if (!content.length) return { ok: false, error: 'Upload the RFP or requirements, or paste them.' };
  content.push({ type: 'text', text: 'Our product:\n' + productBlock + '\n\nEvaluate the fit now. JSON only.' });

  const res = await step('Ask Claude', () => connection('anthropic').fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'anthropic-version': '2023-06-01' },
    json: { model: MODEL, max_tokens: 2500, system: SYSTEM, messages: [{ role: 'user', content }] }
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
    return { ok: false, error: 'Could not read the evaluation', raw: raw.slice(0, 2000) };
  }
  const list = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).slice(0, 20) : []);
  const score = Math.max(0, Math.min(100, Math.round(Number(out.fit_score) || 0)));
  const risk = ['low', 'medium', 'high'].includes(out.risk) ? out.risk : (score >= 75 ? 'low' : score >= 50 ? 'medium' : 'high');
  return {
    ok: true,
    evaluation: {
      fit_score: score,
      risk,
      summary: String(out.summary || ''),
      strengths: list(out.strengths),
      gaps: list(out.gaps),
      risks: list(out.risks),
      compliance: Array.isArray(out.compliance)
        ? out.compliance.slice(0, 30).map((c) => ({ standard: String(c.standard || ''), status: String(c.status || 'unknown'), note: String(c.note || '') }))
        : [],
      recommendation: ['bid', 'bid_with_partner', 'no_bid'].includes(out.recommendation) ? out.recommendation : 'bid_with_partner',
      next_steps: list(out.next_steps),
      model: body.model || ''
    }
  };
}
