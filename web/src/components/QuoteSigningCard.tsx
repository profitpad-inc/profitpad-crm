import { useEffect, useRef, useState } from 'react';
import { PenLine, Plus, Trash2 } from 'lucide-react';
import { api, type CrmRecord } from '../lib/api';
import { useApp } from '../lib/app-context';
import { friendlyDate } from '../lib/date-format';
import { attachSignaturePad, type SignaturePad } from '../public/signature-pad';
import { Select } from './Select';
import { Modal } from './ui';
import '../editors.css';

// Record page card for quotes: the fields the customer fills in before
// signing, the signatures and signing evidence once given (read only, it is a
// record of what the customer did), and the staff countersignature when the
// quote waits for one.
//
// The fields are stored as a JSON array (checked by the API, readSigningFields
// in api/src/routes/public.ts). Staff edit them as rows: a label, a type and a
// Required switch. Each row's key (used in the link's ?key=value prefill and
// in the signed answers) is made from its label when the row is first saved,
// and kept after that, so renaming a label never breaks a link already sent.
// The raw JSON stays behind "Advanced" for anyone who wants it.

const EXAMPLE = `[
  { "key": "po_number", "label": "PO number", "type": "text", "required": true }
]`;

type FieldType = 'text' | 'email' | 'date';
// key: null until saved once, then fixed (see above)
interface Row { id: number; key: string | null; label: string; type: FieldType; required: boolean }

const TYPES = [
  { value: 'text', label: 'Text' },
  { value: 'email', label: 'Email' },
  { value: 'date', label: 'Date' },
];
// the API's limit (readSigningFields)
const MAX_FIELDS = 20;

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const when = (iso: string | null) => (iso ? friendlyDate(iso, true) : '');

let nextRowId = 1;

// The saved JSON as rows; null when it is not a list of fields this editor
// can show (then Advanced opens, with the text as it is).
function toRows(raw: unknown): Row[] | null {
  const s = str(raw);
  if (!s) return [];
  try {
    const parsed: unknown = JSON.parse(s);
    if (!Array.isArray(parsed)) return null;
    return parsed.map((f: Record<string, unknown>) => {
      if (!f || typeof f !== 'object' || Array.isArray(f)) throw new Error('not a field');
      const type: FieldType = f.type === 'email' || f.type === 'date' ? f.type : 'text';
      return {
        id: nextRowId++,
        key: typeof f.key === 'string' && f.key ? f.key : null,
        label: typeof f.label === 'string' ? f.label : '',
        type,
        required: f.required === true,
      };
    });
  } catch {
    return null;
  }
}

// "PO number" -> "po_number": lowercase letters, digits and underscores, as
// the API asks; a number is added when another row already has that key.
function keyFrom(label: string, taken: Set<string>): string {
  const base = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 56) || 'field';
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  taken.add(key);
  return key;
}

// The rows as the JSON the API stores (pretty, like the saved text is shown),
// or null for no fields.
function toJson(rows: Row[]): string | null {
  if (!rows.length) return null;
  const taken = new Set(rows.map((r) => r.key).filter((k): k is string => !!k));
  const out = rows.map((r) => ({ key: r.key ?? keyFrom(r.label, taken), label: r.label.trim(), type: r.type, required: r.required }));
  return JSON.stringify(out, null, 2);
}

function canonical(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text.trim();
  }
}

function pretty(raw: unknown): string {
  const s = str(raw);
  if (!s) return '';
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}

// The API's messages about this property are written for developers; say
// what is wrong in plain words where we know the message.
function plainError(message: string): string {
  if (/valid JSON|JSON array|must be an object/.test(message)) return 'That is not a valid field list. Check the brackets and quotes.';
  if (/at most 20/.test(message)) return `A quote can ask for at most ${MAX_FIELDS} fields.`;
  if (/is used twice/.test(message)) return 'Two fields have the same key. Give each field its own key.';
  if (/key must be/.test(message)) return 'A key may only use lowercase letters, digits and underscores, up to 64 of them.';
  if (/label must be/.test(message)) return 'Give every field a label of up to 200 characters.';
  if (/type must be/.test(message)) return 'A field\'s type must be text, email or date.';
  if (/required must be/.test(message)) return 'A field\'s required must be true or false.';
  return message;
}

export function QuoteSigningCard({ record, onChanged }: { record: CrmRecord; onChanged: (r: CrmRecord) => void }) {
  const { toast } = useApp();
  const p = record.properties;
  const status = Array.isArray(p.status) ? p.status[0] : p.status;
  const saved = pretty(p.signing_fields);
  const [rows, setRows] = useState<Row[]>(() => toRows(p.signing_fields) ?? []);
  // Advanced (raw JSON) is open from the start when the saved text is not a
  // field list the rows can show
  const [advanced, setAdvanced] = useState(() => toRows(p.signing_fields) === null);
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [countersigning, setCountersigning] = useState(false);
  // the row just added, focused once its label box exists
  const focusRow = useRef<number | null>(null);
  useEffect(() => {
    const parsed = toRows(saved || null);
    setRows(parsed ?? []);
    setDraft(saved);
    if (parsed === null) setAdvanced(true);
  }, [saved]);

  // what Save would store, from whichever editor is showing; Save stays
  // disabled until it differs from what was saved (compared as JSON, so
  // spacing typed under Advanced does not count as a change)
  const value = advanced ? (draft.trim() || null) : toJson(rows);
  const dirty = canonical(value ?? '') !== canonical(saved);

  let signedFields: Record<string, string> = {};
  try {
    signedFields = str(p.signed_fields) ? JSON.parse(p.signed_fields as string) : {};
  } catch {
    // shown as nothing; the API only stores valid JSON
  }
  let labels: Record<string, string> = {};
  try {
    labels = Object.fromEntries((JSON.parse(str(p.signing_fields) ?? '[]') as { key: string; label: string }[]).map((f) => [f.key, f.label]));
  } catch {
    // keys are shown instead of labels
  }

  const update = (id: number, change: Partial<Row>) => setRows((cur) => cur.map((r) => (r.id === id ? { ...r, ...change } : r)));
  function addRow() {
    const id = nextRowId++;
    focusRow.current = id;
    setRows((cur) => [...cur, { id, key: null, label: '', type: 'text', required: false }]);
  }

  // Switching editors carries the fields across; text that is not a field
  // list keeps Advanced open with the reason.
  function toggleAdvanced() {
    setError(null);
    if (!advanced) {
      setDraft(toJson(rows) ?? '');
      setAdvanced(true);
      return;
    }
    const parsed = toRows(draft.trim() || null);
    if (parsed === null) return setError('That is not a valid field list. Check the brackets and quotes, or fix it here.');
    setRows(parsed);
    setAdvanced(false);
  }

  async function save() {
    setError(null);
    if (!advanced && rows.some((r) => !r.label.trim())) return setError('Give every field a label, or remove the empty row.');
    setSaving(true);
    try {
      onChanged(await api<CrmRecord>('PATCH', `/v1/objects/quotes/${record.id}`, { properties: { signing_fields: value } }));
      toast('Saved');
    } catch (err) {
      setError(plainError((err as Error).message));
    } finally {
      setSaving(false);
    }
  }

  // who signed, from where and when: a record of what happened, so shown
  // here as plain text with no way to change it
  const evidence = ([
    ['Name', str(p.responder_name)],
    ['Email', str(p.responder_email)],
    ['Signed at', when(str(p.customer_signed_at))],
    ['IP address', str(p.customer_ip)],
  ] as [string, string | null][]).filter((e): e is [string, string] => !!e[1]);

  return (
    <div className="card signing-card">
      <div className="card-head">
        <span className="card-icon"><PenLine size={15} strokeWidth={1.75} /></span>
        <h3>Signing</h3>
      </div>

      {status === 'pending_countersign' && (
        <div className="signing-pending callout warn">
          <div className="small">The customer signed. This quote is accepted once it is countersigned.</div>
          <button className="btn small primary" onClick={() => setCountersigning(true)}>Countersign</button>
        </div>
      )}

      <Signature title="Customer signature" png={str(p.customer_signature)} who={str(p.responder_name)} at={str(p.customer_signed_at)} />
      {str(p.customer_signature) && evidence.length > 0 && (
        <dl className="signing-fields signing-evidence" aria-label="Signing evidence">
          {evidence.map(([k, v]) => (
            <div key={k}><dt className="muted">{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      )}
      {Object.keys(signedFields).length > 0 && (
        <dl className="signing-fields">
          {Object.entries(signedFields).map(([k, v]) => (
            <div key={k}><dt className="muted">{labels[k] ?? k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      )}
      <Signature title="Countersignature" png={str(p.countersigner_signature)} who={str(p.countersigner_name)} at={str(p.countersigned_at)} />

      <div className="signing-label" id={`signing-fields-head-${record.id}`}>Fields the customer fills in before signing</div>
      {!advanced && (
        <>
          {rows.length === 0 && <div className="small muted">No fields yet, so the customer only signs. Add a field to ask for a PO number, a date or anything else first.</div>}
          {rows.length > 0 && (
            <div className="sf-rows" role="list" aria-labelledby={`signing-fields-head-${record.id}`}>
              {rows.map((r, i) => (
                <div className="sf-row" role="listitem" key={r.id}>
                  <input
                    className="sf-label"
                    aria-label={`Label of field ${i + 1}`}
                    placeholder="Label, e.g. PO number"
                    maxLength={200}
                    value={r.label}
                    ref={(el) => { if (el && focusRow.current === r.id) { focusRow.current = null; el.focus(); } }}
                    onChange={(e) => update(r.id, { label: e.target.value })}
                  />
                  <Select className="sf-type" aria-label={`Type of field ${i + 1}`} value={r.type} options={TYPES} onChange={(v) => update(r.id, { type: v as FieldType })} />
                  <label className="sf-required">
                    <input type="checkbox" checked={r.required} onChange={(e) => update(r.id, { required: e.target.checked })} />
                    <span className="small">Required</span>
                  </label>
                  <button type="button" className="icon-btn" aria-label={`Remove field ${r.label.trim() || i + 1}`} title="Remove this field" onClick={() => setRows((cur) => cur.filter((x) => x.id !== r.id))}>
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div>
            <button type="button" className="btn small" onClick={addRow} disabled={rows.length >= MAX_FIELDS}><Plus size={14} /> Add field</button>
          </div>
        </>
      )}
      {advanced && (
        <>
          <textarea
            id={`signing-fields-${record.id}`}
            className="signing-json"
            aria-labelledby={`signing-fields-head-${record.id}`}
            rows={5}
            spellCheck={false}
            placeholder={EXAMPLE}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="small muted">Each field: key (a-z, 0-9, _), label, type (text, email or date), required (true or false). The link can prefill a field with ?key=value.</div>
        </>
      )}
      {error && <div className="error">{error}</div>}
      <div className="public-link-actions">
        <button className="btn small" onClick={save} disabled={saving || !dirty}>Save fields</button>
        <button type="button" className="btn small push-right" aria-expanded={advanced} onClick={toggleAdvanced}>{advanced ? 'Hide advanced' : 'Advanced'}</button>
      </div>

      {countersigning && <CountersignModal quoteId={record.id} onClose={() => setCountersigning(false)} onDone={onChanged} />}
    </div>
  );
}

function Signature({ title, png, who, at }: { title: string; png: string | null; who: string | null; at: string | null }) {
  if (!png) return null;
  return (
    <div className="signing-signature">
      <div className="signing-label">{title}</div>
      <div className="signing-sheet"><img src={png} alt={`${title}${who ? ` of ${who}` : ''}`} /></div>
      <div className="small muted">{[who, when(at)].filter(Boolean).join(', ')}</div>
    </div>
  );
}

function CountersignModal({ quoteId, onClose, onDone }: { quoteId: string; onClose: () => void; onDone: (r: CrmRecord) => void }) {
  const { me, toast } = useApp();
  const [name, setName] = useState(me.user?.name ?? '');
  const [empty, setEmpty] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<SignaturePad | null>(null);

  useEffect(() => {
    const pad = attachSignaturePad(canvasRef.current!, setEmpty);
    padRef.current = pad;
    return () => pad.destroy();
  }, []);

  async function submit() {
    setError(null);
    if (!name.trim()) return setError('Enter your name.');
    if (!padRef.current || padRef.current.isEmpty()) return setError('Draw your signature.');
    setSaving(true);
    try {
      await api('POST', `/v1/objects/quotes/${quoteId}/countersign`, { name: name.trim(), signature_png: padRef.current.toDataURL() });
      onDone(await api<CrmRecord>('GET', `/v1/objects/quotes/${quoteId}`));
      toast('Countersigned');
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Countersign quote"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={submit} disabled={saving}>Sign and accept</button>
        </>
      }
    >
      <div className="countersign">
        <label>
          <span className="small muted">Your name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
        </label>
        <div>
          <span className="small muted">Signature</span>
          <canvas ref={canvasRef} className="signature-canvas" aria-label="Signature: draw with your mouse or finger" />
          <div className="countersign-row">
            <span className="small muted">Draw your signature above.</span>
            <button className="btn small" onClick={() => padRef.current?.clear()} disabled={empty}>Clear</button>
          </div>
        </div>
        {error && <div className="error">{error}</div>}
      </div>
    </Modal>
  );
}
