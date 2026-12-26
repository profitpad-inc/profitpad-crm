import { useEffect, useRef, useState } from 'react';
import { Bell, Copy, Mail, PenLine, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, type CrmRecord } from '../lib/api';
import { useApp } from '../lib/app-context';
import { friendlyDate } from '../lib/date-format';
import { openFile } from '../lib/files';
import { attachSignaturePad, type SignaturePad } from '../public/signature-pad';
import { confirmDialog, promptDialog } from './confirm';
import { Loading } from './Loading';
import { Select } from './Select';
import { type Reminders, RemindedNote, RemindModal } from './SigningRemind';
import { Modal } from './ui';
import type { ComposeStart } from './EmailComposer';
import type { Flow } from '../pages/SigningFlowSettings';
import '../editors.css';

// Document signing in the CRM (api/src/signing.ts):
//   SendSignatureModal   pick a flow, the records, the signers and staff answers, then send
//                        (opened from the Signing requests tab on contacts, companies and deals, RecordPage)
//   SigningStatusPill    a request's status, also on its activity entries
//   SigningRequestPanel  a request's own page: answers to review, signers and their evidence, the document
// Links go out from the user's mailbox through the record page's email
// composer (onEmail); without a mailbox the link can be copied.

type SaveTo = 'contacts' | 'companies' | 'deals';
export type EmailStarter = ((to: string[], start: ComposeStart) => void) | null;

const STATUS: Record<string, { label: string; tone: string }> = {
  awaiting_form: { label: 'Waiting for the form', tone: 'pending' },
  awaiting_review: { label: 'Waiting for review', tone: 'warn' },
  changes_requested: { label: 'Changes requested', tone: 'warn' },
  awaiting_signatures: { label: 'Waiting for signatures', tone: 'pending' },
  completed: { label: 'Completed', tone: 'on' },
  declined: { label: 'Declined', tone: 'failed' },
  voided: { label: 'Voided', tone: 'off' },
  expired: { label: 'Expired', tone: 'off' }
};
const SIGNER_STATUS: Record<string, string> = { waiting: 'Waiting for others', ready: 'Ready to sign', signed: 'Signed', declined: 'Declined' };
const when = (iso: string | null | undefined) => (iso ? friendlyDate(iso, true) : '');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function SigningStatusPill({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: 'off' };
  return <span className={`status-pill ${s.tone}`}>{s.label}</span>;
}

// The flow's email, with the signer's link and the request's name filled in,
// as the composer's subject and HTML body.
export function signingEmail(subject: string, body: string, link: string, name: string): ComposeStart {
  const fill = (s: string, html: boolean) => s
    .replace(/\{\{\s*link\s*\}\}/g, html ? `<a href="${esc(link)}">${esc(link)}</a>` : link)
    .replace(/\{\{\s*r\.name\s*\}\}/g, html ? esc(name) : name)
    .replace(/\{\{\s*r\.[a-z0-9_]+(\|[^}]*)?\s*\}\}/g, '');
  // no {{link}} in the wording: the link goes at the end
  const text = /\{\{\s*link\s*\}\}/.test(body) ? body : `${body}\n\n{{link}}`;
  const html = fill(esc(text), true).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
  return { subject: fill(subject, false), html };
}

async function copy(text: string, toast: (m: string) => void) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Link copied');
  } catch {
    toast('Could not copy the link');
  }
}

// ---- sending from contacts, companies and deals (their Signing requests tab) ----------

interface Prepared {
  flow: Flow;
  records: Record<SaveTo, { id: string; name: string | null; email?: string | null; email_hidden?: boolean }[]>;
  prefill: Record<string, unknown>;
  prefill_fields: { name: string; label: string; type: string; options?: { value: string; label: string }[] }[];
}
interface Sent { id: string; signers: { role: string; name: string | null; email: string | null; link: string | null }[] }

export function SendSignatureModal({ object, record, onEmail, onClose, onSent }: { object: SaveTo; record: CrmRecord; onEmail: EmailStarter; onClose: () => void; onSent: () => void }) {
  const { me, toast } = useApp();
  const [flows, setFlows] = useState<Flow[] | null>(null);
  const [flowId, setFlowId] = useState('');
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [picked, setPicked] = useState<Record<SaveTo, string[]>>({ contacts: [], companies: [], deals: [] });
  const [signers, setSigners] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [locked, setLocked] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);

  useEffect(() => {
    api<{ results: Flow[] }>('GET', '/v1/signing/flows?on=1').then((r) => {
      setFlows(r.results);
      if (r.results.length === 1) setFlowId(r.results[0].id);
    }).catch((e: Error) => setError(e.message));
    api<{ results: CrmRecord[] }>('GET', '/v1/objects/users?limit=200&properties=name,status,user_type')
      .then((r) => setUsers(r.results
        .filter((u) => !String(u.properties.status ?? '').includes('deactivated') && !String(u.properties.user_type ?? '').includes('automation'))
        .map((u) => ({ id: u.id, name: String(u.properties.name ?? u.id) }))))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!flowId) { setPrep(null); return; }
    setError(null);
    api<Prepared>('GET', `/v1/signing/flows/${flowId}/prepare?object=${object}&record_id=${record.id}`).then((p) => {
      setPrep(p);
      setPicked({ contacts: p.records.contacts.slice(0, 1).map((c) => c.id), companies: p.records.companies.slice(0, 1).map((c) => c.id), deals: p.records.deals.slice(0, 1).map((c) => c.id) });
      const firstContact = p.records.contacts[0]?.id ?? '';
      setSigners(Object.fromEntries(p.flow.config.roles.map((r) => [r.key, r.kind === 'external' ? firstContact : me.user?.id ?? ''])));
      setValues(Object.fromEntries(Object.entries(p.prefill).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v)])));
      setLocked([]);
      const anchor = String(record.properties.name ?? '').trim();
      setName(`${p.flow.name ?? 'Signing request'}${anchor ? `: ${anchor}` : ''}`);
    }).catch((e: Error) => setError(e.message));
  }, [flowId]);

  async function send() {
    if (!prep) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        flow_id: prep.flow.id, name, ...picked,
        signers: Object.fromEntries(prep.flow.config.roles.map((r) => [r.key, r.kind === 'external' ? { contact_id: signers[r.key] } : { user_id: signers[r.key] }])),
        prefill: { values: Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== '')), locked }
      };
      setSent(await api<Sent>('POST', '/v1/signing/requests', body));
      toast('Signing request created');
      onSent();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (sent && prep) {
    const outside = sent.signers.filter((s) => s.link);
    return (
      <Modal title="Sent for signature" onClose={onClose} footer={<><Link className="btn" to={`/objects/signing_requests/${sent.id}`} onClick={onClose}>Open the request</Link><button className="btn primary" onClick={onClose}>Done</button></>}>
        <p>Each outside signer has their own link. {onEmail ? 'Email it from your mailbox, or copy it.' : 'Copy it and send it to them (connect a mailbox to email it from the CRM).'}</p>
        <ul className="plain-list">
          {outside.map((s) => (
            <li key={s.role} className="signing-link-row">
              <span><strong>{s.name ?? s.role}</strong> <span className="muted small">{s.email}</span></span>
              <span>
                {onEmail && s.email && (
                  <button className="btn small primary" onClick={() => { onEmail([s.email!], signingEmail(prep.flow.config.email_subject, prep.flow.config.email_body, s.link!, name)); onClose(); }}>
                    <Mail size={14} /> Email link
                  </button>
                )}{' '}
                <button className="btn small" onClick={() => void copy(s.link!, toast)}><Copy size={14} /> Copy link</button>
              </span>
            </li>
          ))}
        </ul>
        {outside.length > 1 && <p className="muted small">Signers who come later can be emailed from the request when it is their turn.</p>}
      </Modal>
    );
  }

  const cfg = prep?.flow.config;
  const listed = (k: SaveTo, label: string) => prep && prep.records[k].length > 0 && (
    <fieldset className="signing-pick">
      <legend>{label}</legend>
      {prep.records[k].map((r) => (
        <label key={r.id} className="check">
          <input type="checkbox" role="switch" checked={picked[k].includes(r.id)}
            onChange={(e) => setPicked({ ...picked, [k]: e.target.checked ? [...picked[k], r.id] : picked[k].filter((x) => x !== r.id) })} />
          {r.name ?? r.id}{r.email ? <span className="muted small"> {r.email}</span> : null}
        </label>
      ))}
    </fieldset>
  );
  const missingSigner = cfg?.roles.find((r) => !signers[r.key]);

  return (
    <Modal title="Send for signature" wide onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={send} disabled={busy || !prep || !!missingSigner || !name.trim()}>Create request</button></>}>
      {!flows && !error && <Loading inline />}
      {flows && flows.length === 0 && <p>No signing flows are turned on. A Super Admin sets them up in Settings &gt; Signing flows.</p>}
      {flows && flows.length > 0 && (
        <div className="signing-send">
          <label>Signing flow
            <Select value={flowId} onChange={setFlowId} placeholder="Pick a flow" options={flows.map((f) => ({ value: f.id, label: f.name ?? f.id }))} />
          </label>
          {prep && cfg && (
            <>
              <label>Name
                <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
              </label>
              <div className="signing-picks">
                {listed('deals', 'Deal')}
                {listed('companies', 'Company')}
                {listed('contacts', 'Contacts')}
              </div>
              <h4>Signers</h4>
              {cfg.roles.map((r) => (
                <label key={r.key}>{r.label}{r.fills_form ? ' (fills in the form)' : ''}
                  {r.kind === 'external'
                    ? <Select value={signers[r.key] ?? ''} placeholder="Pick a contact" onChange={(v) => setSigners({ ...signers, [r.key]: v })}
                        options={prep.records.contacts.map((c) => ({ value: c.id, label: `${c.name ?? c.id}${c.email ? ` (${c.email})` : c.email_hidden ? '' : ' (no email)'}`, disabled: !c.email && !c.email_hidden }))} />
                    : <Select value={signers[r.key] ?? ''} placeholder="Pick a user" search onChange={(v) => setSigners({ ...signers, [r.key]: v })}
                        options={users.map((u) => ({ value: u.id, label: u.name }))} />}
                </label>
              ))}
              {prep.records.contacts.length === 0 && cfg.roles.some((r) => r.kind === 'external') && (
                <p className="muted small">No contacts are associated with this record. Associate the signer's contact first, then send from here.</p>
              )}
              {prep.prefill_fields.length > 0 && (
                <>
                  <h4>Filled in by you</h4>
                  {prep.prefill_fields.map((f) => (
                    <div key={f.name} className="field-row">
                      <label>{f.label}
                        {f.options
                          ? <Select value={values[f.name] ?? ''} onChange={(v) => setValues({ ...values, [f.name]: v })} options={[{ value: '', label: 'Left for the customer' }, ...f.options]} />
                          : <input type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={values[f.name] ?? ''}
                              onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />}
                      </label>
                      <label className="check" title="On: the customer sees this answer but cannot change it">
                        <input type="checkbox" role="switch" checked={locked.includes(f.name)} disabled={!values[f.name]}
                          onChange={(e) => setLocked(e.target.checked ? [...locked, f.name] : locked.filter((x) => x !== f.name))} /> Locked
                      </label>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </Modal>
  );
}

// ---- the request's own page -----------------------------------------------------------------

interface Signer {
  id: string; role: string; role_label: string | null; kind: 'external' | 'internal'; order: number; fills_form: boolean;
  name: string | null; email: string | null; status: string; signed_name: string | null; viewed_at: string | null; signed_at: string | null;
  signer_ip: string | null; user_agent: string | null; document_sha256: string | null; decline_reason: string | null; signature: string | null;
  signing_fields: { key: string; label: string; type: 'text' | 'email' | 'date'; required: boolean }[];
  link: string | null; my_turn: boolean;
}
interface Detail {
  id: string; name: string | null; status: string; review_required: boolean; has_form: boolean; review_note: string | null;
  answers: { name: string; label: string; value: string }[]; sent_at: string | null; submitted_at: string | null; fixed_at: string | null;
  completed_at: string | null; expires_at: string | null; final_file_id: string | null; final_sha256: string | null;
  decline_reason: string | null; ended_by: string | null; ended_at: string | null; can_edit: boolean; email_subject: string; email_body: string; consent_text: string;
  signers: Signer[];
}

export function SigningRequestPanel({ record, onEmail }: { record: CrmRecord; onEmail: EmailStarter }) {
  const { toast } = useApp();
  const [d, setD] = useState<Detail | null>(null);
  const [doc, setDoc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState<Signer | null>(null);

  const [reminders, setReminders] = useState<Reminders | null>(null);
  const [reminding, setReminding] = useState<Signer | null>(null);

  const load = () => api<Detail>('GET', `/v1/signing/requests/${record.id}`).then(setD).catch((e: Error) => setError(e.message));
  const loadReminders = () => api<Reminders>('GET', `/v1/signing/requests/${record.id}/reminders`).then(setReminders).catch(() => setReminders(null));
  // whose turn it is changes with the request
  useEffect(() => { if (d) void loadReminders(); }, [d]);
  useEffect(() => { void load(); }, [record.id, String(record.properties.updated_at ?? '')]);
  useEffect(() => {
    if (!d?.fixed_at) { setDoc(null); return; }
    api<{ html: string }>('GET', `/v1/signing/requests/${record.id}/document`).then((r) => setDoc(r.html)).catch(() => setDoc(null));
  }, [d?.fixed_at, d?.signers.filter((s) => s.status === 'signed').length]);

  async function act(path: string, body?: unknown, done?: string) {
    setBusy(true);
    setError(null);
    try {
      const out = await api<Detail | { request: Detail; completed: boolean }>('POST', `/v1/signing/requests/${record.id}/${path}`, body ?? {});
      setD('request' in out ? out.request : out);
      if (done) toast(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!d) return error ? <div className="card error">{error}</div> : <div className="card"><Loading /></div>;
  const open = !['completed', 'declined', 'voided', 'expired'].includes(d.status);
  const allSigned = d.signers.length > 0 && d.signers.every((s) => s.status === 'signed');

  return (
    <div className="signing-request">
      <div className="card">
        <div className="card-head">
          <h3>{d.name ?? 'Signing request'} <SigningStatusPill status={d.status} /></h3>
          {d.can_edit && open && (
            <button className="btn small ghost danger-text" disabled={busy} onClick={async () => {
              const why = await promptDialog('The links stop working and nobody can sign it. This cannot be undone.', { title: 'Void this request?', confirmLabel: 'Void', label: 'Reason' });
              if (why) await act('void', { reason: why }, 'Request voided');
            }}>Void</button>
          )}
        </div>
        <dl className="signing-facts">
          {d.sent_at && <><dt>Sent</dt><dd>{when(d.sent_at)}</dd></>}
          {d.submitted_at && <><dt>Form sent</dt><dd>{when(d.submitted_at)}</dd></>}
          {d.fixed_at && <><dt>Document fixed</dt><dd>{when(d.fixed_at)}</dd></>}
          {d.completed_at && <><dt>Completed</dt><dd>{when(d.completed_at)}</dd></>}
          {open && d.expires_at && <><dt>Links expire</dt><dd>{when(d.expires_at)}</dd></>}
          {d.ended_at && <><dt>{d.status === 'voided' ? 'Voided' : 'Declined'}</dt><dd>{when(d.ended_at)}{d.ended_by ? `, by ${d.ended_by.replace(/^user:/, 'user ')}` : ''}</dd></>}
          {d.decline_reason && <><dt>Reason</dt><dd>{d.decline_reason}</dd></>}
        </dl>
        {d.final_file_id && (
          <div className="signing-final">
            <button className="btn primary" onClick={() => void openFile(d.final_file_id!).catch((e: Error) => toast(e.message))}>Open the signed PDF</button>
            <span className="small muted" title="SHA-256 of the signed PDF">Fingerprint <code>{d.final_sha256?.slice(0, 16)}…</code></span>
          </div>
        )}
        {d.status === 'awaiting_signatures' && allSigned && !d.final_file_id && d.can_edit && (
          <div className="signing-final">
            <span className="small muted">Everyone has signed, but the signed PDF has not been made yet.</span>
            <button className="btn small" disabled={busy} onClick={() => void act('finish', {}, 'Signed PDF saved')}><RefreshCw size={14} /> Make the signed PDF</button>
          </div>
        )}
        {error && <div className="error">{error}</div>}
      </div>

      {d.has_form && (
        <div className="card">
          <div className="card-head"><h3>Answers</h3></div>
          {d.status === 'changes_requested' && d.review_note && <p className="muted small">You asked for changes: {d.review_note}</p>}
          {d.answers.length === 0 ? <p className="muted small">The form has not been filled in yet.</p> : (
            <dl className="signing-answers">
              {d.answers.map((a) => <div key={a.name}><dt>{a.label}</dt><dd>{a.value}</dd></div>)}
            </dl>
          )}
          {d.status === 'awaiting_review' && d.can_edit && (
            <div className="signing-actions">
              <button className="btn primary" disabled={busy} onClick={async () => {
                if (await confirmDialog('The document is made from these answers and sent for signature. The answers cannot be changed after this.', { title: 'Approve the answers?', confirmLabel: 'Approve and send for signature' })) {
                  await act('approve', {}, 'Approved: the document is ready to sign');
                }
              }}>Approve</button>
              <button className="btn" disabled={busy} onClick={async () => {
                const note = await promptDialog('The customer sees your note on their link and can change their answers.', { title: 'Ask for changes', confirmLabel: 'Ask for changes', label: 'What to change' });
                if (note) await act('request-changes', { note }, 'Changes requested');
              }}>Ask for changes</button>
              <button className="btn ghost danger-text" disabled={busy} onClick={async () => {
                const why = await promptDialog('The request ends and nobody can sign it.', { title: 'Decline these answers?', confirmLabel: 'Decline', label: 'Reason' });
                if (why) await act('decline', { reason: why }, 'Declined');
              }}>Decline</button>
            </div>
          )}
        </div>
      )}

      <div className="card">
        <div className="card-head"><h3>Signers</h3></div>
        <div className="access-table">
          <table className="grid">
            <thead><tr><th>Signer</th><th>Status</th><th>Evidence</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {d.signers.map((s) => (
                <tr key={s.id}>
                  <td className="primary-cell wrap">{s.name ?? s.role_label}<span className="sub">{s.role_label}{s.kind === 'internal' ? ' (CRM user)' : ''} &middot; order {s.order}{s.email ? ` · ${s.email}` : ''}</span></td>
                  <td>{SIGNER_STATUS[s.status] ?? s.status}{s.decline_reason ? <span className="sub">{s.decline_reason}</span> : null}</td>
                  <td className="small muted wrap">
                    {s.viewed_at && <div>Opened {when(s.viewed_at)}</div>}
                    {s.signed_at && <div>Signed {when(s.signed_at)} as {s.signed_name}{s.signer_ip ? ` from ${s.signer_ip}` : ''}</div>}
                    {s.signature && <img className="signing-sig" src={s.signature} alt={`Signature of ${s.signed_name ?? s.name ?? 'signer'}`} />}
                    {s.document_sha256 && <div title={s.document_sha256}>Document seen <code>{s.document_sha256.slice(0, 12)}…</code></div>}
                    {s.kind === 'external' && <RemindedNote all={reminders} signerId={s.id} />}
                  </td>
                  <td className="row-actions">
                    <span className="row-actions-inner">
                      {s.my_turn && <button className="btn small primary" onClick={() => setSigning(s)}><PenLine size={14} /> Sign</button>}
                      {s.link && open && s.status !== 'signed' && (
                        <>
                          {d.can_edit && reminders?.can_remind.some((x) => x.signer_id === s.id) && (
                            <button className="btn small ghost" onClick={() => setReminding(s)}><Bell size={14} /> Remind</button>
                          )}
                          {onEmail && s.email && (
                            <button className="btn small ghost" onClick={() => onEmail([s.email!], signingEmail(d.email_subject, d.email_body, s.link!, d.name ?? 'the document'))}>
                              <Mail size={14} /> Email link
                            </button>
                          )}
                          <button className="btn small ghost" onClick={() => void copy(s.link!, toast)}><Copy size={14} /> Copy link</button>
                          {d.can_edit && (
                            <button className="btn small ghost" title="Make a new link; the old one stops working" onClick={async () => {
                              if (!(await confirmDialog('The link sent before stops working. Send the new one to the signer.', { title: 'Make a new link?', confirmLabel: 'Make a new link' }))) return;
                              try {
                                const r = await api<{ link: string }>('POST', `/v1/signing/requests/${d.id}/signers/${s.id}/new-link`);
                                await copy(r.link, toast);
                                await load();
                              } catch (e) {
                                setError((e as Error).message);
                              }
                            }}>New link</button>
                          )}
                        </>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {doc && (
        <div className="card">
          <div className="card-head"><h3>Document</h3><span className="small muted">{d.status === 'completed' ? 'As signed' : 'As it stands, with the signatures so far'}</span></div>
          <DocumentFrame html={doc} title={d.name ?? 'Document'} />
        </div>
      )}
      {reminding && reminders?.can_remind.some((x) => x.signer_id === reminding.id) && (
        <RemindModal requestId={d.id} signer={reminding} problems={reminders.can_remind.find((x) => x.signer_id === reminding.id)!}
          onClose={() => setReminding(null)} onDone={() => void loadReminders()} />
      )}
      {signing && <InternalSignModal requestId={d.id} signer={signing} onClose={() => setSigning(null)} onDone={(x) => { setD(x); setSigning(null); }} />}
    </div>
  );
}

// the document in a sandboxed frame: no scripts, forms or popups. The frame grows to the
// document's full height (kept in step as fonts and images load or the width changes), so it
// never shows a scrollbar of its own
function DocumentFrame({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const watch = useRef<ResizeObserver | null>(null);
  useEffect(() => () => watch.current?.disconnect(), []);
  const fit = () => {
    const frame = ref.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.documentElement) return;
    doc.documentElement.style.overflow = 'hidden';
    const h = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0);
    frame.style.height = `${Math.max(400, h)}px`;
  };
  const loaded = () => {
    fit();
    const doc = ref.current?.contentDocument;
    watch.current?.disconnect();
    if (doc?.body) {
      watch.current = new ResizeObserver(fit);
      watch.current.observe(doc.body);
    }
    void doc?.fonts?.ready.then(fit);
    setTimeout(fit, 300);
  };
  return <iframe ref={ref} className="signing-document" title={title} sandbox="allow-same-origin" scrolling="no" srcDoc={html} onLoad={loaded} />;
}

function InternalSignModal({ requestId, signer, onClose, onDone }: { requestId: string; signer: Signer; onClose: () => void; onDone: (d: Detail) => void }) {
  const { me, toast } = useApp();
  const [name, setName] = useState(me.user?.name ?? '');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [consent, setConsent] = useState(false);
  const [consentText, setConsentText] = useState('');
  const [sha, setSha] = useState<string | null>(null);
  const [empty, setEmpty] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<SignaturePad | null>(null);

  useEffect(() => {
    const pad = attachSignaturePad(canvasRef.current!, setEmpty);
    padRef.current = pad;
    // what is signed is the document as it stands now: its fingerprint goes with the signature
    api<{ sha: string }>('GET', `/v1/signing/requests/${requestId}/document`).then((r) => setSha(r.sha)).catch((e: Error) => setError(e.message));
    api<{ consent_text: string }>('GET', `/v1/signing/requests/${requestId}`).then((r) => setConsentText(r.consent_text)).catch(() => undefined);
    return () => pad.destroy();
  }, []);

  async function submit() {
    setError(null);
    if (!name.trim()) return setError('Enter your name.');
    const missing = signer.signing_fields.find((f) => f.required && !fields[f.key]?.trim());
    if (missing) return setError(`Fill in ${missing.label}.`);
    if (!padRef.current || padRef.current.isEmpty()) return setError('Draw your signature.');
    if (!consent) return setError('Turn on the agreement to sign electronically.');
    setSaving(true);
    try {
      const d = await api<Detail>('POST', `/v1/signing/requests/${requestId}/sign`, {
        name: name.trim(), signature_png: padRef.current.toDataURL(), consent: true, document_sha256: sha,
        fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => v.trim()))
      });
      toast('Signed');
      onDone(d);
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }

  return (
    <Modal title={`Sign as ${signer.role_label ?? 'signer'}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={submit} disabled={saving || !sha}>Sign</button></>}>
      <div className="countersign">
        <p className="small muted">Read the document on this page before signing. Your signature, the time, your IP address and a fingerprint of the document are kept.</p>
        <label><span className="small muted">Your name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
        </label>
        {signer.signing_fields.map((f) => (
          <label key={f.key}><span className="small muted">{f.label}{f.required ? '' : ' (optional)'}</span>
            <input type={f.type} value={fields[f.key] ?? ''} maxLength={2000} onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })} />
          </label>
        ))}
        <div>
          <span className="small muted">Signature</span>
          <canvas ref={canvasRef} className="signature-canvas" aria-label="Signature: draw with your mouse or finger" />
          <div className="countersign-row">
            <span className="small muted">Draw your signature above.</span>
            <button className="btn small" onClick={() => padRef.current?.clear()} disabled={empty}>Clear</button>
          </div>
        </div>
        <label className="check">
          <input type="checkbox" role="switch" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> {consentText}
        </label>
        {error && <div className="error">{error}</div>}
      </div>
    </Modal>
  );
}
