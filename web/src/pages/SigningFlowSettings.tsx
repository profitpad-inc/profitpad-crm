import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Signature, Trash2 } from 'lucide-react';
import { api, getSchema, type CrmRecord, type Property } from '../lib/api';
import { useApp } from '../lib/app-context';
import { useDirty } from '../lib/use-dirty';
import { Select } from '../components/Select';
import { SaveHint } from '../components/SaveHint';
import { EditPanel, EmptyState, SettingsPage, StatusPill, TableSkeleton } from '../components/settings';
import { friendlyDate } from '../lib/date-format';
import '../settings-access.css';

// Settings > Signing flows (api/src/signing.ts): recipes for sending a
// document for signature. A flow names the document template, an optional
// form the customer fills in first (with an optional review of the answers),
// the signers in order (outside signers through their own link, CRM users
// inside the CRM), which form fields staff fill in before sending, which
// answers are saved to contact, company or deal properties, and where the
// signed PDF is kept. Sending happens from a contact, company or deal.

type SaveTo = 'contacts' | 'companies' | 'deals';
const SAVE_TO: { key: SaveTo; label: string }[] = [
  { key: 'contacts', label: 'Contacts' }, { key: 'companies', label: 'Companies' }, { key: 'deals', label: 'Deals' }
];

interface SigningField { key: string; label: string; type: 'text' | 'email' | 'date'; required: boolean }
interface Role { key: string; label: string; kind: 'external' | 'internal'; order: number; fills_form: boolean; signing_fields: SigningField[] }
interface Mapping { field: string; object: SaveTo; property: string }
export interface ReminderConfig {
  email: boolean; text: boolean;
  // null: a day not filled in (left out by the API)
  after_days: (number | null)[];
  before_expiry_days: number | null;
  email_subject: string; email_body: string; text_body: string;
}
export interface FlowConfig {
  form_id: string | null;
  template_id: string | null;
  review_required: boolean;
  link_expiry_days: number;
  save_to: SaveTo[];
  roles: Role[];
  prefill_fields: string[];
  mappings: Mapping[];
  email_subject: string;
  email_body: string;
  consent_text: string;
  reminders: ReminderConfig;
}
export interface Flow { id: string; name: string | null; description: string | null; state: 'on' | 'off' | null; config: FlowConfig; updated_at: string }

interface Draft { id: string | null; name: string; description: string; on: boolean; config: FlowConfig }
interface FormField { name: string; label: string; type: string; hidden?: boolean }

const dayOf = (v: string): number | null => (v.trim() ? Math.max(1, Math.min(180, Math.round(Number(v)) || 1)) : null);
const keyFrom = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'r_$1').slice(0, 40) || 'signer';

const newConfig = (): FlowConfig => ({
  form_id: null, template_id: null, review_required: false, link_expiry_days: 30, save_to: ['contacts'],
  roles: [{ key: 'customer', label: 'Customer', kind: 'external', order: 1, fills_form: false, signing_fields: [] }],
  prefill_fields: [], mappings: [],
  email_subject: 'Please review and sign: {{r.name}}',
  email_body: 'Hi,\n\nPlease use this link to fill in and sign the document:\n\n{{link}}\n\nThank you.',
  consent_text: 'I agree to sign this document electronically, and I agree that my electronic signature is as valid as my handwritten signature.',
  // on for flows made here; the words are the API's (api/src/signing-reminder-rules.ts)
  reminders: {
    email: true, text: false, after_days: [3, 7], before_expiry_days: 2,
    email_subject: 'Reminder: please review and sign {{r.name}}',
    email_body: 'Hi,\n\nThis is a reminder that a document is waiting for you. Please use this link to review and sign it:\n\n{{link}}\n\nThank you.',
    text_body: 'A reminder to review and sign "{{r.name}}": {{link}}'
  }
});

// what a property can take from a form answer (as api/src/signing.ts checkFlowRefs)
const writable = (p: Property) => p.record_status === 'active' && !p.read_only && (!p.is_base || p.api_name === 'name')
  && !['calculation', 'file', 'id', 'id_list', 'actor'].includes(p.type) && p.options.auto_append_users !== true;

export function SigningFlowSettings() {
  const { me, toast } = useApp();
  const [list, setList] = useState<Flow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<{ id: string; name: string | null; status: string }[]>([]);
  const [forms, setForms] = useState<{ id: string; name: string }[]>([]);
  const [fields, setFields] = useState<FormField[]>([]);
  const [props, setProps] = useState<Record<SaveTo, Property[]>>({ contacts: [], companies: [], deals: [] });
  const canEdit = me.is_admin;

  // ?flow=<id> (the Edit button on a signing flow's own page) opens that flow once the list has loaded
  const [params, setParams] = useSearchParams();
  const openFlow = params.get('flow');
  const load = () => api<{ results: Flow[] }>('GET', '/v1/signing/flows')
    .then((r) => {
      setList(r.results);
      setError(null);
      const f = openFlow && canEdit ? r.results.find((x) => x.id === openFlow) : undefined;
      if (f) setDraft({ id: f.id, name: f.name ?? '', description: f.description ?? '', on: f.state === 'on', config: f.config });
      if (openFlow) setParams((q) => { q.delete('flow'); return q; }, { replace: true });
    })
    .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    api<{ results: { id: string; name: string | null; status: string }[] }>('GET', '/v1/document-templates?object=signing_requests')
      .then((r) => setTemplates(r.results)).catch(() => undefined);
    api<{ results: CrmRecord[] }>('GET', '/v1/objects/forms?limit=200&properties=name')
      .then((r) => setForms(r.results.map((f) => ({ id: f.id, name: String(f.properties.name ?? f.id) })))).catch(() => undefined);
    void Promise.all(SAVE_TO.map((s) => getSchema(s.key).then((d) => [s.key, d.properties.filter(writable)] as const).catch(() => [s.key, []] as const)))
      .then((pairs) => setProps(Object.fromEntries(pairs) as Record<SaveTo, Property[]>));
  }, []);

  // the form's fields, for prefill and mappings
  const formId = draft?.config.form_id ?? null;
  useEffect(() => {
    if (!formId) { setFields([]); return; }
    api<CrmRecord>('GET', `/v1/objects/forms/${formId}?properties=definition`)
      .then((r) => {
        try {
          const def = JSON.parse(String(r.properties.definition ?? '{}')) as { fields?: FormField[] };
          setFields((def.fields ?? []).filter((f) => !f.hidden));
        } catch {
          setFields([]);
        }
      })
      .catch(() => setFields([]));
  }, [formId]);

  const { dirty } = useDirty(draft, draft ? draft.id ?? 'new' : null);

  async function save(d: Draft) {
    setBusy(true);
    setError(null);
    try {
      const body = { name: d.name, description: d.description, state: d.on ? 'on' : 'off', config: d.config };
      if (d.id) await api('PUT', `/v1/signing/flows/${d.id}`, body);
      else await api('POST', '/v1/signing/flows', body);
      setDraft(null);
      toast(d.id ? 'Signing flow saved' : 'Signing flow created');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const d = draft;
  const set = (c: Partial<FlowConfig>) => d && setDraft({ ...d, config: { ...d.config, ...c } });
  const rem = d?.config.reminders ?? newConfig().reminders;
  const setRem = (r: Partial<ReminderConfig>) => set({ reminders: { ...rem, ...r } });
  const setRole = (i: number, r: Partial<Role>) => d && set({ roles: d.config.roles.map((x, j) => (j === i ? { ...x, ...r } : x)) });

  function pickForm(id: string) {
    if (!d) return;
    const form_id = id || null;
    // a form needs one outside signer to fill it in; without one, nobody does
    const roles = d.config.roles.map((r, i) => ({ ...r, fills_form: !!form_id && (r.fills_form || (i === d.config.roles.findIndex((x) => x.kind === 'external') && !d.config.roles.some((x) => x.fills_form))) }));
    set({ form_id, roles, review_required: form_id ? d.config.review_required : false, prefill_fields: form_id ? d.config.prefill_fields : [], mappings: form_id ? d.config.mappings : [] });
  }

  function mapField(field: string, value: string) {
    if (!d) return;
    const rest = d.config.mappings.filter((m) => m.field !== field);
    if (!value) return set({ mappings: rest });
    const [object, property] = value.split('.') as [SaveTo, string];
    set({ mappings: [...rest.filter((m) => !(m.object === object && m.property === property)), { field, object, property }] });
  }

  const mapOptions = [{ value: '', label: 'Not saved to a property' }, ...SAVE_TO.flatMap((s) =>
    props[s.key].map((p) => ({ value: `${s.key}.${p.api_name}`, label: `${s.label.slice(0, -1).replace(/ie$/, 'y')}: ${p.label}` })))];

  const missing = d ? [
    !d.name.trim() && 'a name',
    d.on && !d.config.template_id && 'a document template',
    d.config.roles.some((r) => !r.label.trim()) && 'a name for every signer'
  ] : [];

  return (
    <SettingsPage
      className="wide"
      title="Signing flows"
      description={<>
        How documents are sent for signature: the document template, an optional form the customer fills in first, an optional review of
        their answers, and who signs in which order. Send one from a contact, company or deal with <strong>Send for signature</strong>.
      </>}
      actions={!d && canEdit && <button className="btn primary" onClick={() => setDraft({ id: null, name: '', description: '', on: true, config: newConfig() })}><Plus size={14} /> Create signing flow</button>}
    >
      {error && <div className="error">{error}</div>}
      {d && (
        <EditPanel
          title={d.id ? `Edit ${d.name || 'signing flow'}` : 'New signing flow'}
          onSubmit={() => save(d)}
          footer={<>
            <SaveHint missing={missing} />
            <button className="btn" type="button" onClick={() => setDraft(null)}>Cancel</button>
            <button className="btn primary" type="submit" disabled={busy || missing.some(Boolean) || (!!d.id && !dirty)}>{d.id ? 'Save' : 'Create signing flow'}</button>
          </>}
        >
          <div className="field-row">
            <label>Name
              <input value={d.name} maxLength={200} placeholder="Credit application" onChange={(e) => setDraft({ ...d, name: e.target.value })} />
            </label>
            <label className="check" title="Off: it cannot be used for new requests">
              <input type="checkbox" role="switch" checked={d.on} onChange={(e) => setDraft({ ...d, on: e.target.checked })} /> On
            </label>
          </div>
          <label>Description <span className="muted small">(for the team)</span>
            <input value={d.description} maxLength={2000} onChange={(e) => setDraft({ ...d, description: e.target.value })} />
          </label>

          <h3>Document and form</h3>
          <div className="field-row">
            <label>Document template
              <Select value={d.config.template_id ?? ''} onChange={(v) => set({ template_id: v || null })} placeholder="Pick a template"
                options={templates.map((t) => ({ value: t.id, label: `${t.name ?? t.id}${t.status !== 'published' ? ' (draft)' : ''}` }))} />
              {templates.length === 0 && <span className="muted small">No templates for signing requests yet. Make one with the AI (create_document_template, object signing_requests).</span>}
            </label>
            <label>Form the customer fills in first
              <Select value={d.config.form_id ?? ''} onChange={pickForm} options={[{ value: '', label: 'No form: just sign' }, ...forms.map((f) => ({ value: f.id, label: f.name }))]} />
            </label>
            <label>Links last (days)
              <input type="number" min={1} max={365} value={d.config.link_expiry_days} onChange={(e) => set({ link_expiry_days: Math.max(1, Math.min(365, Number(e.target.value) || 30)) })} />
            </label>
          </div>
          {d.config.form_id && (
            <label className="check">
              <input type="checkbox" role="switch" checked={d.config.review_required} onChange={(e) => set({ review_required: e.target.checked })} />
              Review the answers before the document is sent for signature
            </label>
          )}

          <h3>Signers</h3>
          <p className="muted small">Signers with the same order number sign at the same time; higher numbers wait for them. A CRM user signer is a countersignature from your side.</p>
          {d.config.roles.map((r, i) => (
            <div key={i} className="field-row">
              <label>Name
                <input value={r.label} maxLength={100} placeholder="Customer"
                  onChange={(e) => setRole(i, { label: e.target.value, ...(d.id && r.key ? {} : { key: keyFrom(e.target.value) }) })} />
              </label>
              <label>Who
                <Select value={r.kind} onChange={(v) => setRole(i, { kind: v as Role['kind'], fills_form: v === 'external' ? r.fills_form : false })}
                  options={[{ value: 'external', label: 'Outside signer (gets a link)' }, { value: 'internal', label: 'CRM user (signs in the CRM)' }]} />
              </label>
              <label>Order
                <input type="number" min={1} max={10} value={r.order} onChange={(e) => setRole(i, { order: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })} />
              </label>
              {d.config.form_id && r.kind === 'external' && (
                <label className="check">
                  <input type="checkbox" role="switch" checked={r.fills_form}
                    onChange={(e) => set({ roles: d.config.roles.map((x, j) => ({ ...x, fills_form: j === i ? e.target.checked : e.target.checked ? false : x.fills_form })) })} />
                  Fills in the form
                </label>
              )}
              <span className="muted small" title="Used in the template as signers.<key>"><code>{r.key}</code></span>
              {d.config.roles.length > 1 && (
                <button type="button" className="btn small ghost danger-text" aria-label={`Remove ${r.label || 'signer'}`}
                  onClick={() => set({ roles: d.config.roles.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
              )}
            </div>
          ))}
          {d.config.roles.length < 10 && (
            <div>
              <button type="button" className="btn small" onClick={() => {
                const taken = new Set(d.config.roles.map((r) => r.key));
                let key = 'signer';
                for (let n = 2; taken.has(key); n++) key = `signer_${n}`;
                set({ roles: [...d.config.roles, { key, label: '', kind: 'internal', order: Math.max(...d.config.roles.map((r) => r.order)) + 1, fills_form: false, signing_fields: [] }] });
              }}><Plus size={14} /> Add signer</button>
            </div>
          )}

          {d.config.form_id && fields.length > 0 && (
            <>
              <h3>Form fields</h3>
              <p className="muted small">
                Filled in by staff: asked in the send dialog, read from the property it is saved to when there is one; staff can lock it so the customer sees but cannot change it.
                Saved to: written to the contact who fills in the form, the company or the deal once everyone has signed.
              </p>
              <div className="access-table">
                <table className="grid">
                  <thead><tr><th>Field</th><th>Filled in by staff</th><th>Saved to</th></tr></thead>
                  <tbody>
                    {fields.map((f) => {
                      const m = d.config.mappings.find((x) => x.field === f.name);
                      return (
                        <tr key={f.name}>
                          <td className="primary-cell">{f.label}<span className="sub"><code>{f.name}</code></span></td>
                          <td>
                            <input type="checkbox" role="switch" aria-label={`${f.label} filled in by staff`} checked={d.config.prefill_fields.includes(f.name)}
                              onChange={(e) => set({ prefill_fields: e.target.checked ? [...d.config.prefill_fields, f.name] : d.config.prefill_fields.filter((x) => x !== f.name) })} />
                          </td>
                          <td style={{ minWidth: 240 }}>
                            <Select value={m ? `${m.object}.${m.property}` : ''} onChange={(v) => mapField(f.name, v)} options={mapOptions} search aria-label={`Save ${f.label} to`} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <h3>Signed PDF</h3>
          <div className="field-row">
            <span className="muted small">Save the signed PDF on the request's</span>
            {SAVE_TO.map((s) => (
              <label key={s.key} className="check">
                <input type="checkbox" role="switch" checked={d.config.save_to.includes(s.key)}
                  onChange={(e) => set({ save_to: e.target.checked ? [...d.config.save_to, s.key] : d.config.save_to.filter((x) => x !== s.key) })} /> {s.label}
              </label>
            ))}
          </div>

          <h3>Email and consent</h3>
          <label>Email subject
            <input value={d.config.email_subject} maxLength={300} onChange={(e) => set({ email_subject: e.target.value })} />
          </label>
          <label>Email text
            <textarea rows={5} value={d.config.email_body} maxLength={10000} onChange={(e) => set({ email_body: e.target.value })} />
            <span className="muted small"><code>{'{{link}}'}</code> is the signer's own link; <code>{'{{r.name}}'}</code> is the request's name. The email goes out from your mailbox, and you can change it before sending.</span>
          </label>
          <label>Consent the signer agrees to
            <textarea rows={2} value={d.config.consent_text} maxLength={2000} onChange={(e) => set({ consent_text: e.target.value })} />
            <span className="muted small">Kept word for word with each signature. Have your lawyer check this wording for where you do business.</span>
          </label>

          <h3>Reminders</h3>
          <p className="muted small">For outside signers who have not signed yet, or not filled in the form. They stop when the signer is done or the request ends, and go out between 9:00 and 18:00. Requests already sent keep the settings they were sent with.</p>
          <div className="field-row">
            <label className="check">
              <input type="checkbox" role="switch" checked={rem.email} onChange={(e) => setRem({ email: e.target.checked })} /> Email, from the mailbox of the request's owner
            </label>
            <label className="check">
              <input type="checkbox" role="switch" checked={rem.text} onChange={(e) => setRem({ text: e.target.checked })} /> Text message, only to contacts who agreed to texts
            </label>
          </div>
          {(rem.email || rem.text) && (
            <>
              <div className="field-row">
                {['First', 'Second', 'Third'].map((n, i) => (
                  <label key={n}>{n} reminder (days after)
                    <input type="number" min={1} max={180} placeholder="None" value={rem.after_days[i] ?? ''}
                      onChange={(e) => setRem({ after_days: [0, 1, 2].map((j) => (j === i ? dayOf(e.target.value) : rem.after_days[j] ?? null)) })} />
                  </label>
                ))}
                <label>Before the link expires (days)
                  <input type="number" min={1} max={180} placeholder="None" value={rem.before_expiry_days ?? ''} onChange={(e) => setRem({ before_expiry_days: dayOf(e.target.value) })} />
                </label>
              </div>
              <p className="muted small">Days are counted from when it became the signer's turn. At most one email and one text go out a day.</p>
            </>
          )}
          {rem.email && (
            <>
              <label>Reminder email subject
                <input value={rem.email_subject} maxLength={300} onChange={(e) => setRem({ email_subject: e.target.value })} />
              </label>
              <label>Reminder email text
                <textarea rows={5} value={rem.email_body} maxLength={10000} onChange={(e) => setRem({ email_body: e.target.value })} />
              </label>
            </>
          )}
          {rem.text && (
            <label>Reminder text message
              <textarea rows={2} value={rem.text_body} maxLength={1000} onChange={(e) => setRem({ text_body: e.target.value })} />
              <span className="muted small">Your business name goes in front and "Reply STOP to opt out." at the end. Texts have a link, so your Twilio registration must allow links.</span>
            </label>
          )}
        </EditPanel>
      )}
      {!list && !error && <TableSkeleton rows={3} />}
      {list && list.length === 0 && !d && (
        <EmptyState icon={<Signature size={18} />} title="No signing flows yet"
          action={canEdit ? <button className="btn primary" onClick={() => setDraft({ id: null, name: '', description: '', on: true, config: newConfig() })}>Create signing flow</button> : undefined}>
          A flow is a reusable way to get a document signed: for example a credit application the customer fills in, you review, and they sign.
        </EmptyState>
      )}
      {list && list.length > 0 && (
        <div className="access-table pin-ends">
          <table className="grid">
            <thead><tr><th>Name</th><th>Form</th><th>Review</th><th>Signers</th><th>Updated</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {list.map((f) => (
                <tr key={f.id}>
                  <td className="primary-cell wrap">{f.name}{f.state !== 'on' && <> <StatusPill tone="off">Off</StatusPill></>}{f.description && <span className="sub">{f.description}</span>}</td>
                  <td className="muted">{f.config.form_id ? forms.find((x) => x.id === f.config.form_id)?.name ?? 'A form' : 'None'}</td>
                  <td className="muted">{f.config.review_required ? 'Yes' : 'No'}</td>
                  <td className="muted">{f.config.roles.map((r) => r.label).join(', ')}</td>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>{friendlyDate(f.updated_at, true)}</td>
                  <td className="row-actions">
                    {canEdit && (
                      <span className="row-actions-inner">
                        <button className="btn small ghost" onClick={() => setDraft({ id: f.id, name: f.name ?? '', description: f.description ?? '', on: f.state === 'on', config: f.config })}>Edit</button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SettingsPage>
  );
}
