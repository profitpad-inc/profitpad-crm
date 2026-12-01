import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type CrmRecord, type ObjectDef } from '../lib/api';
import { useApp } from '../lib/app-context';
import { PropertyInput, fromInput, isEditable } from './ui';
import { confirmDialog } from './confirm';
import { useLockPageScroll } from '../lib/pin-editor';
import { useIsMobile } from '../lib/use-mobile';
import { enterToNext, shiftEnterUp, submitShortcut, SUBMIT_KEYS } from '../lib/field-keys';
import { Select } from './Select';
import { loadTemplateChoices, templateOptions, TEMPLATE_OBJECTS, type TemplateChoice } from '../lib/templates';
import '../lists.css';
import '../create-panel.css';

// New quotes expire this many days from today unless the user picks a date.
const QUOTE_EXPIRY_DAYS = 30;

function daysFromToday(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}


// Create form: the fields, their order and starting values come from the API
// (create_form in the object's schema, api/src/native-ui.ts), which also
// describes this form to AI view builders.
// It opens as a card on the right that pushes the page over (the table stays
// usable). Its fields look like the record page's properties: grey label over
// a borderless value, a light tint on hover and the editing frame around the
// field being typed in (styles in create-panel.css). Enter moves to the next
// field, Cmd/Ctrl+Enter creates.

// associations: records the new one is associated with (a quote made from a deal).
// copyLines: offers to copy that record's line items onto the new one.
// copyAssociations: offers to associate the new record with that record's companies and
// contacts too (one switch per object, on by default).
// startWith: values the new record takes without asking (a deal's amount and
// currency); dropdown values this object does not offer are left out.
// prefill: values the form opens with, still shown and changeable (a list's
// object when another page asked for a contact list).
export function CreateRecordPanel({ object, onClose, onCreated, associations, copyLines, copyAssociations, startWith, prefill }: {
  object: ObjectDef;
  onClose: () => void;
  onCreated: (r: CrmRecord) => void;
  associations?: { object: string; id: string }[];
  copyLines?: { object: string; id: string; count: number; label: string };
  copyAssociations?: { label: string; groups: { object: string; singular: string; plural: string; records: { id: string; name: string }[] }[] };
  startWith?: Record<string, unknown>;
  prefill?: Record<string, string>;
}) {
  const { me, objects } = useApp();
  // a list's object is picked from the objects a list can hold: the main CRM
  // objects first, then the rest A to Z
  const LIST_FIRST = ['contacts', 'companies', 'deals', 'tickets'];
  const rank = (o: { api_name: string }) => { const i = LIST_FIRST.indexOf(o.api_name); return i < 0 ? LIST_FIRST.length : i; };
  const listObjects = objects.filter((o) => o.kind !== 'system' && o.api_name !== 'lists')
    .sort((x, y) => rank(x) - rank(y) || x.label_plural.localeCompare(y.label_plural))
    .map((o) => ({ value: o.api_name, label: o.label_plural }));
  const editable = object.properties.filter((p) => isEditable(p) && p.api_name !== 'created_at');
  const form = object.create_form;
  const fields = form.fields.map((n) => editable.find((p) => p.api_name === n)).filter((p): p is NonNullable<typeof p> => !!p);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const defaults: Record<string, string> = {};
    for (const p of editable) {
      if (!form.starts_as_me.includes(p.api_name) || !me.user) continue;
      if (p.dropdown_options?.some((o) => o.api_value === me.user!.id && o.record_status === 'active')) defaults[p.api_name] = me.user.id;
    }
    if (object.api_name === 'quotes' && fields.some((p) => p.api_name === 'expiration_date')) defaults.expiration_date = daysFromToday(QUOTE_EXPIRY_DAYS);
    if (object.api_name === 'lists') defaults.list_type = 'dynamic';
    for (const [k, v] of Object.entries(prefill ?? {})) if (editable.some((p) => p.api_name === k)) defaults[k] = v;
    return defaults;
  });
  // property: shown under that field when the API says which one failed
  const [error, setError] = useState<{ message: string; property?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState(true);
  // the copyAssociations objects switched off
  const [skipAssociations, setSkipAssociations] = useState<Set<string>>(() => new Set());
  const [created, setCreated] = useState<CrmRecord | null>(null);
  // properties a picked address filled (Settings → Address autocomplete),
  // saved even when the form doesn't show them
  const [filled, setFilled] = useState<Set<string>>(() => new Set());
  // published document templates for this object; '' = the default, so later
  // default changes still apply
  const [templates, setTemplates] = useState<TemplateChoice[]>([]);
  const [template, setTemplate] = useState('');
  // lists: a name and an object before Create; a static list has no refresh schedule
  const isList = object.api_name === 'lists';
  const required = isList ? ['name', 'list_object'] : [];
  const has = (name: string) => {
    const p = fields.find((x) => x.api_name === name);
    const v = values[name] ?? '';
    return p ? fromInput(p, v) !== null : v.trim() !== '';
  };
  // contacts need at least one of these (the ones the form shows)
  // at least one of these (api/src/native-ui.ts REQUIRED_ONE_OF, contacts' names, email and phone)
  const oneOf = (form.required_one_of ?? []).filter((n) => fields.some((p) => p.api_name === n));
  const missing = required.some((n) => !has(n)) || (oneOf.length > 0 && !oneOf.some(has));
  const hint = isList ? 'Give the list a name and pick its object.' : oneOf.length ? form.hint : undefined;
  const listStatic = isList && values.list_type === 'static';

  // what the form opened with, so closing only asks when something was typed
  const [initial] = useState(values);
  const dirty = template !== '' || Object.keys({ ...initial, ...values }).some((k) => (initial[k] ?? '') !== (values[k] ?? ''));
  const closing = useRef(false);
  async function close() {
    if (busy || closing.current) return;
    if (dirty && !created) {
      closing.current = true;
      const ok = await confirmDialog(`The ${object.label_singular.toLowerCase()} you started is not created yet.`, { title: 'Discard it?', confirmLabel: 'Discard', danger: true });
      closing.current = false;
      if (!ok) return;
    }
    onClose();
  }
  const closeRef = useRef(close);
  closeRef.current = close;
  // Cmd+Enter (Mac) or Ctrl+Enter creates, from any box or open menu
  const submitRef = useRef<() => void>(() => undefined);
  submitRef.current = () => { if (!busy && !missing) void save(); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (submitShortcut(e, () => submitRef.current())) return;
      // Escape closes an open menu, picker or dialog first
      if (e.key === 'Escape' && !document.querySelector('.select-menu, .menu, .modal, .flatpickr-calendar.open')) void closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const panelRef = useRef<HTMLElement>(null);
  const createRef = useRef<HTMLButtonElement>(null);
  // on a phone the page behind holds still
  useLockPageScroll(useIsMobile());

  useEffect(() => {
    if (!TEMPLATE_OBJECTS.includes(object.api_name)) return;
    let cancelled = false;
    loadTemplateChoices(object.api_name).then((list) => {
      if (!cancelled) setTemplates(list);
    }).catch(() => { /* no access to templates: the picker stays hidden */ });
    return () => { cancelled = true; };
  }, [object.api_name]);

  async function save() {
    setBusy(true);
    setError(null);
    const properties: Record<string, unknown> = { ...form.starts_with };
    for (const [k, v] of Object.entries(startWith ?? {})) {
      const p = object.properties.find((x) => x.api_name === k && isEditable(x));
      if (!p || v === null || v === undefined || v === '') continue;
      if (p.type === 'dropdown' && !p.dropdown_options?.some((o) => o.record_status === 'active' && o.api_value === v)) continue;
      properties[k] = v;
    }
    for (const p of editable.filter((x) => fields.includes(x) || filled.has(x.api_name))) {
      const v = values[p.api_name];
      if (v !== undefined && v !== '') properties[p.api_name] = fromInput(p, v);
    }
    // a calculated name (contacts by default) fills itself
    if (!properties.name && (properties.first_name || properties.last_name) && editable.some((p) => p.api_name === 'name') && object.properties.some((p) => p.api_name === 'first_name')) {
      properties.name = [properties.first_name, properties.last_name].filter(Boolean).join(' ');
    }
    let record = created;
    try {
      // a retry after a failed copy does not create the record twice
      if (!record) {
        const associationList = [
          ...(associations ?? []),
          ...(copyAssociations?.groups ?? []).filter((g) => !skipAssociations.has(g.object)).flatMap((g) => g.records.map((r) => ({ object: g.object, id: r.id }))),
          ...(template ? [{ object: 'document_templates', id: template }] : [])
        ];
        record = await api<CrmRecord>('POST', `/v1/objects/${object.api_name}`, { properties, associations: associationList });
        setCreated(record);
      }
      if (copyLines && copy && copyLines.count > 0) {
        await api('POST', `/v1/objects/${object.api_name}/${record.id}/lines/copy`, { from_object: copyLines.object, from_id: copyLines.id });
      }
      onCreated(record);
    } catch (err) {
      if (record) {
        setError({ message: `The ${object.label_singular.toLowerCase()} was created, but its line items were not copied: ${(err as Error).message}` });
        setBusy(false);
        return;
      }
      const property = err instanceof ApiError ? err.details?.property : undefined;
      setError({ message: (err as Error).message, property: fields.some((p) => p.api_name === property) ? property : undefined });
      setBusy(false);
    }
  }

  const noun = object.label_singular.toLowerCase();
  const title = `Create ${noun}`;
  const shown = fields.filter((p) => !(listStatic && p.api_name === 'refresh_schedule'));
  const hasExtras = (copyLines && copyLines.count > 0) || (copyAssociations && copyAssociations.groups.length > 0);
  return (
    <aside className="create-panel" role="dialog" aria-label={title} ref={panelRef}
      onKeyDown={(e) => enterToNext(e, panelRef.current, createRef.current)}
      onKeyDownCapture={(e) => shiftEnterUp(e, panelRef.current, createRef.current)}>
      <header className="create-panel-head">
        <div className="create-panel-title">
          <h2>{title}</h2>
          {hint && <p>{hint}</p>}
        </div>
        <button className="btn" onClick={() => void close()}>Close</button>
      </header>
      <div className="create-panel-body">
        <div className="create-panel-fields">
          {shown.map((p, i) => (
            <label key={p.api_name} className={`prop-row${error?.property === p.api_name ? ' has-error' : ''}`}>
              <span className="prop-label" title={p.description || undefined}>
                <span>{p.label}{required.includes(p.api_name) && <span className="required-mark" aria-label="required"> *</span>}</span>
              </span>
              <div className="prop-edit">
                {object.api_name === 'lists' && p.api_name === 'list_object' ? (
                  <Select value={String(values[p.api_name] ?? '')} aria-label={p.label} search
                    onChange={(v) => setValues((s) => ({ ...s, [p.api_name]: v }))}
                    options={[{ value: '', label: 'Pick an object' }, ...listObjects]} />
                ) : (
                  <PropertyInput compact property={p} object={object.api_name} value={values[p.api_name] ?? ''} autoFocus={i === 0} onChange={(v) => setValues((s) => ({ ...s, [p.api_name]: v }))}
                    onFill={(v) => { setValues((s) => ({ ...s, ...v })); setFilled((f) => new Set([...f, ...Object.keys(v)])); }}
                  />
                )}
              </div>
              {isList && p.api_name === 'list_type' && <ListTypeHelp type={listStatic ? 'static' : 'dynamic'} />}
              {error?.property === p.api_name && <div className="error prop-error" role="alert">{error.message}</div>}
            </label>
          ))}
          {templates.length > 0 && (
            <label className="prop-row">
              <span className="prop-label"><span>Template</span></span>
              <div className="prop-edit"><Select value={template} onChange={setTemplate} options={templateOptions(templates)} /></div>
            </label>
          )}
        </div>
        {hasExtras && (
          <section className="create-panel-also">
            <h3>Also</h3>
            <div className="checks">
              {copyLines && copyLines.count > 0 && (
                <label><input type="checkbox" checked={copy} disabled={!!created} onChange={(e) => setCopy(e.target.checked)} /> Copy the {copyLines.label}'s {copyLines.count} line {copyLines.count === 1 ? 'item' : 'items'}</label>
              )}
              {copyAssociations?.groups.map((g) => (
                <label key={g.object}>
                  <input type="checkbox" checked={!skipAssociations.has(g.object)} disabled={!!created}
                    onChange={(e) => setSkipAssociations((s) => { const n = new Set(s); if (e.target.checked) n.delete(g.object); else n.add(g.object); return n; })} />
                  {' '}Associate the {copyAssociations.label}'s {g.records.length === 1 ? `${g.singular}: ${g.records[0].name}` : `${g.records.length} ${g.plural}: ${g.records.map((r) => r.name).join(', ')}`}
                </label>
              ))}
            </div>
          </section>
        )}
        {error && !error.property && <div className="error">{error.message}</div>}
      </div>
      <footer className="create-panel-foot">
        <span className="create-panel-keys" aria-hidden>{SUBMIT_KEYS} to create</span>
        <button className="btn" onClick={() => void close()} disabled={busy}>Cancel</button>
        <button className="btn primary" ref={createRef} onClick={() => void save()} disabled={busy || missing} title={missing ? hint : undefined}>
          {busy ? 'Creating…' : created ? 'Try copying again' : 'Create'}
        </button>
      </footer>
    </aside>
  );
}

// What the two kinds of list are, under the Type menu: the picked one first.
function ListTypeHelp({ type }: { type: 'static' | 'dynamic' }) {
  const dynamic = <p key="d" className={`list-type-help${type === 'dynamic' ? ' picked' : ''}`}><strong>Dynamic:</strong> the records that match the filters you set on the list, worked out again on a schedule (every 15 minutes to daily), so records join and leave by themselves. For groups that change, like contacts in Toronto or deals closing this month. A list can switch type later.</p>;
  const fixed = <p key="s" className={`list-type-help${type === 'static' ? ' picked' : ''}`}><strong>Static:</strong> the records you add, by hand, with Add to list from a table, or once from filters. Nothing joins or leaves unless someone changes it. For a fixed group, like the guests of one event.</p>;
  return <div className="list-type-helps">{type === 'dynamic' ? [dynamic, fixed] : [fixed, dynamic]}</div>;
}
