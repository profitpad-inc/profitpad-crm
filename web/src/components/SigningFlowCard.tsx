import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil } from 'lucide-react';
import { api, type CrmRecord } from '../lib/api';
import { friendlyDate } from '../lib/date-format';
import { useLiveStamp } from '../lib/live';
import { AutomationFlow, type FlowNode } from './AutomationFlow';
import { Loading } from './Loading';
import { SigningStatusPill } from './SigningCards';
import { StatusPill } from './settings';
import type { FlowConfig } from '../pages/SigningFlowSettings';

// A signing flow's own page (the Signing flow tab, RecordPage): what happens
// when it is sent, drawn like an automation's flowchart (AutomationFlow), how
// it has been used (requests by status, the latest ones), and its settings in
// words: the form and its fields, the document template, the signers in
// order, where the signed PDF goes and which answers are written back.
// Editing stays in Settings > Signing flows (the Edit button opens it there).

type SaveTo = 'contacts' | 'companies' | 'deals';

interface Overview {
  flow: { id: string; name: string | null; description: string | null; state: string | null; config: FlowConfig; updated_at: string };
  form: { id: string; name: string | null; slug: string | null; fields: { name: string; label: string; type: string; required: boolean }[] } | null;
  template: { id: string; name: string | null; status: string | null } | null;
  mappings: { field: string; object: SaveTo; property: string; field_label: string; property_label: string }[];
  counts: Record<string, number>;
  total: number;
  recent: { id: string; name: string | null; status: string; sent_at: string | null; completed_at: string | null; created_at: string; signers: number; signed: number }[];
  can_edit: boolean;
}

const SAVE_LABEL: Record<SaveTo, { one: string; many: string }> = {
  contacts: { one: 'contact', many: 'contacts' },
  companies: { one: 'company', many: 'companies' },
  deals: { one: 'deal', many: 'deals' }
};
const OPEN = ['awaiting_form', 'awaiting_review', 'changes_requested', 'awaiting_signatures'];
const ENDED = ['declined', 'voided', 'expired'];

// "contact", "contact and company", "contact, company and deal"
function andList(words: string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

// The flowchart: sent from a record, the form, staff review (a decision whose
// No sends the form back), the document fixed, each signing order's signers,
// then the signed PDF saved and answers written back.
function flowOf(o: Overview): { triggers: string[]; nodes: FlowNode[] } {
  const c = o.flow.config;
  const from = andList(c.save_to.map((s) => SAVE_LABEL[s].one));
  const triggers = [`Staff send it from a ${from || 'contact'} (Send for signature)`];
  const nodes: FlowNode[] = [];
  // line 0: no code behind the boxes, so they are not clickable
  const step = (name: string): FlowNode => ({ kind: 'step', name, line: 0 });
  const filler = c.roles.find((r) => r.fills_form);
  if (o.form || c.form_id) {
    nodes.push(step(`${filler?.label ?? 'The customer'} fills in ${o.form?.name ?? 'the form'}`));
    if (c.review_required) {
      nodes.push({ kind: 'branch', name: 'Staff approve the answers?', line: 0, yes: [], no: [step(`${filler?.label ?? 'The customer'} changes the answers`)] });
    }
  }
  nodes.push(step(`Document made from ${o.template?.name ?? 'the template'}`));
  const orders = [...new Set(c.roles.map((r) => r.order))].sort((a, b) => a - b);
  for (const ord of orders) {
    const group = c.roles.filter((r) => r.order === ord);
    const who = andList(group.map((r) => r.label));
    nodes.push(step(group.length > 1 ? `${who} sign together` : `${who} signs${group[0]!.kind === 'internal' ? ' in the CRM' : ' from their link'}`));
  }
  const saved = c.save_to.map((s) => SAVE_LABEL[s].one);
  nodes.push(step(`Signed PDF saved on the ${andList(saved) || 'request'}`));
  if (o.mappings.length) nodes.push(step(`${o.mappings.length} ${o.mappings.length === 1 ? 'answer' : 'answers'} written to properties`));
  return { triggers, nodes };
}

export function SigningFlowCard({ record }: { record: CrmRecord }) {
  const [o, setO] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const liveStamp = useLiveStamp();
  useEffect(() => {
    let live = true;
    api<Overview>('GET', `/v1/signing/flows/${encodeURIComponent(record.id)}/overview`)
      .then((r) => { if (live) { setO(r); setError(null); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [record.id, String(record.properties.updated_at ?? ''), liveStamp]);
  const chart = useMemo(() => (o ? flowOf(o) : null), [o]);

  if (!o) return error ? <div className="card error">{error}</div> : <div className="card"><Loading /></div>;
  const c = o.flow.config;
  const open = OPEN.reduce((n, s) => n + (o.counts[s] ?? 0), 0);
  const ended = ENDED.reduce((n, s) => n + (o.counts[s] ?? 0), 0);
  const orders = [...new Set(c.roles.map((r) => r.order))].sort((a, b) => a - b);

  return (
    <div className="signing-flow">
      <div className="card">
        <div className="card-head">
          <h3>{o.flow.name ?? 'Signing flow'} <StatusPill tone={o.flow.state === 'on' ? 'on' : 'off'}>{o.flow.state === 'on' ? 'On' : 'Off'}</StatusPill></h3>
          {o.can_edit && record.record_status !== 'archived' && (
            <Link className="btn small" to={`/settings/signing-flows?flow=${encodeURIComponent(o.flow.id)}`}><Pencil size={14} /> Edit</Link>
          )}
        </div>
        {o.flow.description && <p className="muted">{o.flow.description}</p>}
        {o.flow.state !== 'on' && <p className="small muted">Off: it cannot be used for new requests. Requests already sent carry on.</p>}
        <div className="signing-flow-stats">
          <div><span className="signing-flow-num">{o.total}</span><span className="small muted">Sent</span></div>
          <div><span className="signing-flow-num">{open}</span><span className="small muted">In progress</span></div>
          <div><span className="signing-flow-num good">{o.counts.completed ?? 0}</span><span className="small muted">Completed</span></div>
          <div><span className="signing-flow-num">{ended}</span><span className="small muted">Declined, voided or expired</span></div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3>How it works</h3></div>
        {chart && <AutomationFlow triggers={chart.triggers} nodes={chart.nodes} />}
      </div>

      <div className="signing-flow-grid">
        <div className="card">
          <div className="card-head"><h3>Form</h3></div>
          {!o.form && !c.form_id && <p className="muted small">No form: the document goes straight out for signature.</p>}
          {!o.form && c.form_id && <p className="error small">The form was not found. It may have been archived.</p>}
          {o.form && (
            <>
              <p><Link to={`/objects/forms/${o.form.id}`}>{o.form.name ?? 'Form'}</Link>{c.review_required ? <span className="small muted">, answers reviewed by staff first</span> : null}</p>
              <ul className="signing-flow-fields">
                {o.form.fields.map((f) => (
                  <li key={f.name}>
                    <span>{f.label}</span>
                    <span className="small muted">{f.required ? 'Required' : 'Optional'}{c.prefill_fields.includes(f.name) ? ', filled in by staff' : ''}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        <div className="card">
          <div className="card-head"><h3>Document</h3></div>
          {o.template
            ? <p><Link to={`/objects/document_templates/${o.template.id}`}>{o.template.name ?? 'Document template'}</Link>{o.template.status !== 'published' ? <span className="small muted">, not published</span> : null}</p>
            : <p className="error small">No document template. Pick one in Settings &gt; Signing flows.</p>}
          <dl className="signing-facts">
            <dt>Links expire</dt><dd>{c.link_expiry_days} {c.link_expiry_days === 1 ? 'day' : 'days'} after sending</dd>
            <dt>Signed PDF</dt><dd>Saved on the {andList(c.save_to.map((s) => SAVE_LABEL[s].one)) || 'request only'}</dd>
          </dl>
        </div>

        <div className="card">
          <div className="card-head"><h3>Signers</h3></div>
          <ol className="signing-flow-signers">
            {orders.map((ord) => (
              <li key={ord}>
                {c.roles.filter((r) => r.order === ord).map((r) => (
                  <div key={r.key}>
                    <strong>{r.label}</strong>{' '}
                    <span className="small muted">
                      {r.kind === 'internal' ? 'CRM user, signs in the CRM' : 'outside signer, signs from their link'}
                      {r.fills_form ? ', fills in the form' : ''}
                      {r.signing_fields.length ? `, also fills in ${andList(r.signing_fields.map((f) => f.label))}` : ''}
                    </span>
                  </div>
                ))}
              </li>
            ))}
          </ol>
          {orders.length > 1 && <p className="small muted">Each step waits for the one before it. Signers in the same step sign at the same time.</p>}
        </div>

        <div className="card">
          <div className="card-head"><h3>Answers saved to properties</h3></div>
          {o.mappings.length === 0
            ? <p className="muted small">None. The answers stay on each signing request.</p>
            : (
              <ul className="signing-flow-fields">
                {o.mappings.map((m) => (
                  <li key={`${m.field}-${m.object}-${m.property}`}>
                    <span>{m.field_label}</span>
                    <span className="small muted">{SAVE_LABEL[m.object].one}: {m.property_label}</span>
                  </li>
                ))}
              </ul>
            )}
          {o.mappings.length > 0 && <p className="small muted">Written when everyone has signed.</p>}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3>Email to signers</h3></div>
        <dl className="signing-facts">
          <dt>Subject</dt><dd>{c.email_subject}</dd>
          <dt>Body</dt><dd className="signing-flow-pre">{c.email_body}</dd>
          <dt>Consent</dt><dd>{c.consent_text}</dd>
        </dl>
      </div>

      <div className="card">
        <div className="card-head"><h3>Reminders</h3></div>
        {!c.reminders.email && !c.reminders.text ? <p className="muted small">Off. Signers are only reminded by hand, from the request's page.</p> : (
          <dl className="signing-facts">
            <dt>Sent by</dt><dd>{andList([...(c.reminders.email ? ['email'] : []), ...(c.reminders.text ? ['text message, to contacts who agreed to texts'] : [])])}</dd>
            <dt>When</dt><dd>{andList([
              ...c.reminders.after_days.filter((n): n is number => n !== null).map((n) => `${n} ${n === 1 ? 'day' : 'days'} after it is their turn`),
              ...(c.reminders.before_expiry_days ? [`${c.reminders.before_expiry_days} ${c.reminders.before_expiry_days === 1 ? 'day' : 'days'} before the link expires`] : [])
            ])}</dd>
          </dl>
        )}
      </div>

      <div className="card">
        <div className="card-head"><h3>Latest requests</h3></div>
        {o.recent.length === 0
          ? <p className="muted small">Nothing sent with this flow yet. Send one from a {andList(c.save_to.map((s) => SAVE_LABEL[s].one)) || 'contact'}: its Signing requests tab has Send for signature.</p>
          : (
            <ul className="signing-flow-recent">
              {o.recent.map((r) => (
                <li key={r.id}>
                  <Link to={`/objects/signing_requests/${r.id}`}>{r.name ?? 'Signing request'}</Link>
                  <SigningStatusPill status={r.status} />
                  <span className="small muted push-right">{r.signed} of {r.signers} signed, {r.sent_at ? `sent ${friendlyDate(r.sent_at, true)}` : `made ${friendlyDate(r.created_at, true)}`}</span>
                </li>
              ))}
            </ul>
          )}
        {o.total > o.recent.length && <p className="small muted">The latest {o.recent.length} of {o.total}.</p>}
      </div>
    </div>
  );
}
