import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Code, Eye, Globe, ListPlus, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { API_BASE, api, getSchema, type CrmRecord, type ObjectDef, type Property } from '../lib/api';
import { useApp } from '../lib/app-context';
import { norm } from '../lib/use-dirty';
import { OPERATORS, type Condition, type FieldType } from '../public/conditions';
import { formHtml, injectFormCss, renderForm } from '../public/form-renderer';
import { parseQueryParams } from '../public/public-api';
import { TRACKING_PARAMS } from '../lib/form-tracking';
import { EmptyState, StatusPill } from './settings';
import { Select } from './Select';
import '../editors.css';
import './form-builder.css';
import { confirmDialog } from './confirm';
import { GROUP_ORDER, groupLabel, useAddressGroups, type AddressGroup } from './AddressInput';
import type { AddressBlock } from '../public/public-api';

// Form builder on a form's record page. Edits the form's definition (see
// api/src/forms.ts for the format and the rules the API enforces on save):
// questions of its own, contact properties (contacts are upserted by email)
// and ticket properties (each submission creates a ticket), with show-when
// conditions, field formats, and hidden fields (filled from the page URL, or a
// fixed value). The form's HTML property, when set, replaces the generated
// markup; the API checks it still fits the fields on every save.
//
// CSAT and NPS surveys (the form's type, picked when it was made) start with
// their score question, which stays first and cannot be removed, and keep
// the contact Email (asked only when the survey is opened without a personal
// link). The Survey section sets the scale's look and the re-survey window.

type FormObject = 'contacts' | 'tickets';
type Format = 'email' | 'phone' | 'url' | 'regex';
type Visibility = 'asked' | 'url' | 'fixed';

interface Field {
  name: string;
  label: string;
  type: FieldType;
  required: boolean;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
  format?: Format;
  pattern?: string;
  pattern_message?: string;
  property?: { object: FormObject; name: string };
  hidden?: boolean;
  value?: unknown;
  from_url?: boolean;
  conditions?: Condition[];
  // set by the API for email and phone properties: the visitor may label them
  can_label?: boolean;
  // a survey's score question
  scale?: { min: number; max: number };
  style?: 'numbers' | 'stars' | 'faces';
  low_label?: string;
  high_label?: string;
}

type SurveyType = 'csat' | 'nps';
interface Definition {
  fields: Field[];
  submit_label: string;
  success_message: string;
  survey?: { type: SurveyType; resurvey_days: number };
  // territory routing (Settings > Territories): the map that gives the contact
  // its owner, and whether the lead's booking page is shown after sending
  routing?: { map_id: string; track?: string; booking: 'always' | 'never' | { field: string; values: string[] } };
  // the street box suggests addresses from Google Maps (Settings > Google Maps)
  address_lookup?: boolean;
  // the consent boxes a visitor must tick (api/src/sms/consent.ts)
  require_consent?: ConsentKind[];
}
type ConsentKind = 'sms' | 'terms';
interface ConsentBoxes { sms: Field; sms_required: Field; terms: Field | null }
const asksPhone = (f: Field) => f.format === 'phone' && !f.hidden && !f.from_url;
interface MapOption { id: string; name: string; tracks: { key: string; label: string }[] }

const SURVEY_LABEL: Record<SurveyType, string> = { csat: 'CSAT survey', nps: 'NPS survey' };
// the score that splits low from the rest: a condition's starting value
const LOW_SCORE: Record<SurveyType, number> = { nps: 6, csat: 2 };

const TYPE_LABELS: Partial<Record<FieldType, string>> = {
  text: 'Short text', textarea: 'Long text', number: 'Number', select: 'Dropdown', multiselect: 'Checkboxes (pick several)',
  checkbox: 'On/off switch', date: 'Date', datetime: 'Date and time'
};
const QUESTION_TYPES = Object.keys(TYPE_LABELS) as FieldType[];
const FORMATS: { value: Format | ''; label: string }[] = [
  { value: '', label: 'Any text' }, { value: 'email', label: 'Email address' }, { value: 'phone', label: 'Phone number' },
  { value: 'url', label: 'Web address (http/https)' }, { value: 'regex', label: 'Custom (regular expression)' }
];
const OBJECT_LABEL: Record<FormObject, string> = { contacts: 'Contact', tickets: 'Ticket' };

const textOf = (v: unknown) => (typeof v === 'string' ? v : '');

function parse(raw: unknown): Definition {
  try {
    const d = typeof raw === 'string' ? JSON.parse(raw) : null;
    if (d && Array.isArray(d.fields)) {
      return {
        // a property field saved without its key (written straight to the
        // record, not through the builder or MCP) gets the key the API gives
        // it anyway (readDefinition in api/src/forms.ts), so it is not shown
        // as a broken row
        fields: (d.fields as Field[]).map((f) =>
          f && typeof f === 'object' && !f.name && f.property?.name && (f.property.object === 'contacts' || f.property.object === 'tickets')
            ? { ...f, name: `${f.property.object === 'contacts' ? 'contact' : 'ticket'}_${f.property.name}` }
            : f),
        submit_label: d.submit_label ?? 'Submit',
        success_message: d.success_message ?? 'Thanks, your answers were sent.',
        ...(d.survey && (d.survey.type === 'csat' || d.survey.type === 'nps') ? { survey: { type: d.survey.type, resurvey_days: Number(d.survey.resurvey_days ?? 0) || 0 } } : {}),
        ...(d.routing && typeof d.routing === 'object' && d.routing.map_id ? { routing: d.routing as Definition['routing'] } : {}),
        ...(d.address_lookup === true ? { address_lookup: true } : {}),
        ...(Array.isArray(d.require_consent) && d.require_consent.length ? { require_consent: d.require_consent as ConsentKind[] } : {})
      };
    }
  } catch {
    // fall through to an empty form
  }
  return { fields: [], submit_label: 'Submit', success_message: 'Thanks, your answers were sent.' };
}

// Same rule as formProperty in api/src/forms.ts.
function formProperties(schema: ObjectDef | undefined): Property[] {
  return (schema?.properties ?? []).filter((p) =>
    p.record_status === 'active' && !p.read_only && (!p.is_base || p.api_name === 'name') &&
    ['text', 'number', 'dropdown', 'date', 'datetime', 'email', 'phone'].includes(p.type) && p.options.auto_append_users !== true);
}

// A field that fills a property, named contact_<property> or ticket_<property>.
function makeField(object: FormObject, prop: Property, required = false): Field {
  const type = typeFor(prop);
  const format: Format | undefined = type === 'text' || type === 'textarea'
    ? prop.type === 'email' || prop.type === 'phone' ? prop.type : /email/.test(prop.api_name) ? 'email' : /phone/.test(prop.api_name) ? 'phone' : undefined
    : undefined;
  return {
    name: `${object === 'contacts' ? 'contact' : 'ticket'}_${prop.api_name}`,
    label: prop.label,
    type,
    required,
    property: { object, name: prop.api_name },
    ...(format ? { format } : {}),
    ...(prop.type === 'dropdown' ? { options: optionsOf(prop) } : {})
  };
}

// ---- addresses (Settings > Google Maps address groups) ----
// An address is added as one "Address" choice and shown as a block with a
// switch per part, so a form can ask for the whole address or only some
// parts (just the zip, or city and state). Each part is still its own field.

type FormGroup = { object: FormObject; group: AddressGroup; parts: Property[] };
// parts a new Address starts with: everything but county
const DEFAULT_OFF = new Set(['county']);
const partKey = (g: AddressGroup, name: string) => GROUP_ORDER.find((k) => g[k] === name);

// Runs of fields in a row that are parts of one group (a run of one shows
// its block too, so the other parts can be switched back on).
function fieldRuns(fields: Field[], groups: FormGroup[]): Map<number, { g: FormGroup; names: string[] }> {
  const out = new Map<number, { g: FormGroup; names: string[] }>();
  let start = -1;
  let cur: FormGroup | undefined;
  fields.forEach((f, i) => {
    const g = f.property ? groups.find((x) => x.object === f.property!.object && x.parts.some((p) => p.api_name === f.property!.name)) : undefined;
    if (g && g === cur) {
      out.get(start)!.names.push(f.name);
      return;
    }
    cur = g;
    start = i;
    if (g) out.set(i, { g, names: [f.name] });
  });
  return out;
}

// What the form page draws as one Address block (as api/src/forms.ts
// addressBlocksOf does): two or more asked parts of one group in a row.
function blocksOf(fields: Field[], groups: FormGroup[]): AddressBlock[] {
  const asked = fields.filter((f) => !f.hidden && !f.from_url);
  return [...fieldRuns(asked, groups).values()].filter((r) => r.names.length >= 2).map((r) => ({ label: groupLabel(r.g.group), fields: r.names }));
}

function typeFor(p: Property): FieldType {
  if (p.type === 'number') return 'number';
  if (p.type === 'date') return 'date';
  if (p.type === 'datetime') return 'datetime';
  if (p.type === 'dropdown') return p.options.single_value === true ? 'select' : 'multiselect';
  // email and phone lists are asked as one address or number
  if (p.type === 'email' || p.type === 'phone') return 'text';
  return p.options.single_line === true ? 'text' : 'textarea';
}

const optionsOf = (p: Property) =>
  (p.dropdown_options ?? []).filter((o) => o.record_status === 'active').sort((a, b) => a.display_order - b.display_order).map((o) => ({ value: o.api_value, label: o.label }));

function slug(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'q_$1').slice(0, 50) || 'question';
}

// A field the builder cannot read: saved without a key or a type (old or
// hand-made data), or with a type this builder does not know. It is shown as
// a row to remove, never as a blank row or "undefined".
const isBroken = (f: Field) => !f.name || !f.type || !(f.type in TYPE_LABELS || f.type === 'rating');
const isScore = (f: Field) => f.type === 'rating';

// The first condition on a field: the source's first operator, with a starting value.
function firstCondition(s: Field): Condition {
  const op = OPERATORS[s.type]![0].op;
  if (s.type === 'rating') return { field: s.name, operator: op, value: String(s.scale?.max === 10 ? LOW_SCORE.nps : LOW_SCORE.csat) };
  return { field: s.name, operator: op, ...(s.options ? { value: [] } : {}) };
}

const visibilityOf = (f: Field): Visibility => (f.hidden ? 'fixed' : f.from_url ? 'url' : 'asked');
const isContactEmail = (f: Field) => f.property?.object === 'contacts' && f.property.name === 'email';

export function FormBuilder({ record, onSaved }: { record: CrmRecord; onSaved: (r: CrmRecord) => void }) {
  const { theme, toast } = useApp();
  const [schemas, setSchemas] = useState<Partial<Record<FormObject, ObjectDef>>>({});
  const [def, setDef] = useState<Definition>(() => parse(record.properties.definition));
  const [open, setOpen] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  // touched: edited here, so edits made elsewhere no longer replace what is on screen
  const [touched, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const html = typeof record.properties.html === 'string' && record.properties.html.trim() ? record.properties.html : null;
  // the public name and description show above the form on its page; saved with the form
  const savedPublicName = textOf(record.properties.public_name);
  const savedDescription = textOf(record.properties.description);
  const [publicName, setPublicName] = useState(savedPublicName);
  const [description, setDescription] = useState(savedDescription);
  const pageDirty = publicName !== savedPublicName || description !== savedDescription;
  // Save is on only while the form differs from the saved one (changing back counts as no change)
  const savedDef = useMemo(() => norm(parse(record.properties.definition)), [record.properties.definition]);
  const dirty = pageDirty || norm(def) !== savedDef;

  useEffect(() => {
    Promise.all([getSchema('contacts'), getSchema('tickets')])
      .then(([contacts, tickets]) => setSchemas({ contacts, tickets }))
      .catch((err) => setError((err as Error).message));
  }, []);

  // address groups whose parts a form can fill (two or more of them)
  const contactGroups = useAddressGroups('contacts');
  const ticketGroups = useAddressGroups('tickets');
  const formGroups = useMemo((): FormGroup[] => (['contacts', 'tickets'] as FormObject[]).flatMap((o) => {
    const eligible = formProperties(schemas[o]);
    return (o === 'contacts' ? contactGroups : ticketGroups).map((group) => ({
      object: o, group,
      parts: GROUP_ORDER.map((k) => eligible.find((p) => p.api_name === group[k])).filter((p): p is Property => !!p)
    })).filter((g) => g.parts.length >= 2);
  }), [schemas, contactGroups, ticketGroups]);
  const groupKey = (g: FormGroup) => `address:${g.object}:${g.group.street_1}`;
  const inGroup = (o: FormObject, name: string) => formGroups.some((g) => g.object === o && g.parts.some((p) => p.api_name === name));
  // the form asks for a street address (the first part of an address group)
  const hasStreet = def.address_lookup === true || def.fields.some((f) => !f.hidden && f.property && /street_1$/.test(f.property.name));
  // routing needs to know where the lead is: an asked contact field that is the
  // city, state/province or zip/postal part of a contact address group (its
  // tie to the group, not its label)
  const placeProps = useMemo(() => new Set(contactGroups.flatMap((g) => [g.city, g.province, g.postal_code]).filter((n): n is string => !!n)), [contactGroups]);
  const hasPlace = def.fields.some((f) => !f.hidden && f.property?.object === 'contacts' && placeProps.has(f.property.name));
  // the consent boxes the live form gets when it asks for a phone number
  const [consent, setConsent] = useState<ConsentBoxes | null>(null);
  useEffect(() => {
    api<ConsentBoxes>('GET', '/v1/ui/sms-consent').then(setConsent).catch(() => {});
  }, []);
  const hasPhone = def.fields.some(asksPhone);
  const requireConsent = (kind: ConsentKind, on: boolean) => {
    const { require_consent: was = [], ...rest } = def;
    const next = on ? [...was.filter((k) => k !== kind), kind] : was.filter((k) => k !== kind);
    change(next.length ? { ...rest, require_consent: next } : rest);
  };
  const [maps, setMaps] = useState<MapOption[]>([]);
  useEffect(() => {
    api<{ results: MapOption[] }>('GET', '/v1/territory-maps/options').then((r) => setMaps(r.results)).catch(() => setMaps([]));
  }, []);

  useEffect(() => {
    if (!touched) setDef(parse(record.properties.definition));
  }, [record.properties.definition, touched]);
  // edits made elsewhere (the properties on the left) come in when there is nothing unsaved here
  useEffect(() => {
    if (!touched) { setPublicName(savedPublicName); setDescription(savedDescription); }
  }, [savedPublicName, savedDescription, touched]);

  function changePage(next: { publicName?: string; description?: string }) {
    if (next.publicName !== undefined) setPublicName(next.publicName);
    if (next.description !== undefined) setDescription(next.description);
    setDirty(true);
    setSaved(null);
  }

  const propOf = (f: Field) => (f.property ? schemas[f.property.object]?.properties.find((p) => p.api_name === f.property!.name) : undefined);
  // dropdown property options come from the property itself
  const resolved = (f: Field): Field => {
    const p = propOf(f);
    const out = p?.type === 'dropdown' ? { ...f, options: optionsOf(p) } : f;
    // marked labelable as the live form will be (custom HTML may carry its own label control)
    return p?.type === 'email' || p?.type === 'phone' ? { ...out, can_label: true } : out;
  };

  function change(next: Definition) {
    // no phone number question, no consent boxes to require
    if (next.require_consent && !next.fields.some(asksPhone)) {
      const { require_consent: _r, ...rest } = next;
      next = rest;
    }
    setDef(next);
    setDirty(true);
    setSaved(null);
  }
  const updateField = (name: string, patch: Partial<Field>) =>
    change({ ...def, fields: def.fields.map((f) => (f.name === name ? { ...f, ...patch } : f)) });

  // contacts are matched by email, so a form with contact fields asks for it
  function withEmail(fields: Field[], object: FormObject, apiName?: string): Field[] {
    if (object !== 'contacts' || apiName === 'email' || fields.some(isContactEmail)) return fields;
    const email = schemas.contacts?.properties.find((x) => x.api_name === 'email');
    return email ? [...fields, makeField('contacts', email, true)] : fields;
  }

  function addProperty(object: FormObject, apiName: string) {
    const g = formGroups.find((x) => groupKey(x) === apiName);
    if (g) {
      // an Address: its parts not on the form yet, county left for the creator to switch on
      const fields = withEmail([...def.fields], object);
      const added = g.parts.filter((p) => !used.has(`${object}.${p.api_name}`) && !DEFAULT_OFF.has(partKey(g.group, p.api_name) ?? ''))
        .map((p) => makeField(object, p));
      if (!added.length) return;
      change({ ...def, fields: [...fields, ...added] });
      setOpen(null);
      return;
    }
    const p = schemas[object]?.properties.find((x) => x.api_name === apiName);
    if (!p) return;
    const fields = withEmail([...def.fields], object, apiName);
    const field = makeField(object, p, object === 'contacts' && apiName === 'email');
    fields.push(field);
    change({ ...def, fields });
    setOpen(field.name);
  }

  // A part switched on goes into its address's block, in address order; off removes its field.
  async function togglePart(g: FormGroup, names: string[], part: Property, on: boolean) {
    if (!on) {
      const f = def.fields.find((x) => x.property?.object === g.object && x.property.name === part.api_name);
      if (f) await remove(f);
      return;
    }
    const order = (name: string) => GROUP_ORDER.indexOf(partKey(g.group, name)!);
    const runFields = def.fields.filter((f) => names.includes(f.name));
    const before = runFields.filter((f) => order(f.property!.name) < order(part.api_name)).pop();
    const at = before ? def.fields.indexOf(before) + 1 : def.fields.indexOf(runFields[0]);
    const fields = [...def.fields];
    fields.splice(at, 0, makeField(g.object, part));
    change({ ...def, fields });
  }

  function addQuestion(choice: string) {
    const used = new Set(def.fields.map((f) => f.name));
    const hiddenField = choice === 'from_url';
    const base = hiddenField ? 'hidden' : 'question';
    let n = def.fields.filter((f) => !f.property).length + 1;
    while (used.has(`${base}_${n}`)) n++;
    const type = (hiddenField ? 'text' : choice) as FieldType;
    const field: Field = {
      name: `${base}_${n}`,
      label: hiddenField ? `Hidden ${n}` : `Question ${n}`,
      type,
      required: false,
      ...(hiddenField ? { from_url: true } : {}),
      ...(type === 'select' || type === 'multiselect' ? { options: [{ value: 'Option 1', label: 'Option 1' }, { value: 'Option 2', label: 'Option 2' }] } : {})
    };
    change({ ...def, fields: [...def.fields, field] });
    setOpen(field.name);
  }

  async function remove(f: Field) {
    if (isScore(f)) return;
    if (def.survey && isContactEmail(f)) {
      setError('A survey keeps the contact Email: it is asked only when the survey is opened without a personal link.');
      return;
    }
    if (isContactEmail(f) && def.fields.some((x) => x !== f && x.property?.object === 'contacts')) {
      setError('Remove the other contact fields first: contacts are matched by email.');
      return;
    }
    const dependents = def.fields.filter((x) => x.conditions?.some((c) => c.field === f.name));
    if (dependents.length && !(await confirmDialog(`Conditions on ${dependents.map((d) => `"${d.label}"`).join(', ')} use this field and will be removed too.`, { title: 'Remove this field?', confirmLabel: 'Remove', danger: true }))) return;
    change({
      ...def,
      fields: def.fields.filter((x) => x !== f).map((x) => (x.conditions ? { ...x, conditions: x.conditions.filter((c) => c.field !== f.name) } : x))
    });
  }

  function move(i: number, by: -1 | 1) {
    const fields = [...def.fields];
    const [f] = fields.splice(i, 1);
    fields.splice(i + by, 0, f);
    change({ ...def, fields });
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      let base = record;
      if (pageDirty) {
        base = await api<CrmRecord>('PATCH', `/v1/objects/forms/${record.id}`, {
          properties: { public_name: publicName.trim() || null, description: description.trim() || null }
        });
      }
      const out = await api<Definition>('PUT', `/v1/objects/forms/${record.id}/definition`, def);
      setDef(parse(JSON.stringify(out)));
      setDirty(false);
      setSaved(live ? 'Saved. The live form uses it right away.' : 'Saved. Publish the form to make it live.');
      onSaved({ ...base, properties: { ...base.properties, definition: JSON.stringify(out) } });
      toast('Saved');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  // Writes the HTML property (null removes it); the API checks it fits the fields.
  async function setHtml(next: string | null) {
    setError(null);
    try {
      onSaved(await api<CrmRecord>('PATCH', `/v1/objects/forms/${record.id}`, { properties: { html: next } }));
      toast('Saved');
      setSaved(next ? 'Custom HTML saved. Edit it in the HTML property on the left.' : 'Custom HTML removed; the form is generated from its fields again.');
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function generateHtml() {
    if (dirty) {
      setError('Save the form first, so the HTML matches the saved fields.');
      return;
    }
    if (html && !(await confirmDialog('Your edits to it are lost.', { title: 'Replace the custom HTML with markup generated from the fields?', confirmLabel: 'Replace', danger: true }))) return;
    void setHtml(formHtml({ ...def, fields: def.fields.map(resolved) }, blocksOf(def.fields, formGroups)));
  }

  const used = new Set(def.fields.filter((f) => f.property).map((f) => `${f.property!.object}.${f.property!.name}`));
  const runs = fieldRuns(def.fields, formGroups);
  const status = Array.isArray(record.properties.status) ? record.properties.status[0] : record.properties.status;
  // live: published and reachable by its page address (a form's only key, migration 0204)
  const hasKey = typeof record.properties.slug === 'string' && !!record.properties.slug;
  const live = status === 'published' && hasKey;

  return (
    <div className="ed-sheet form-builder">
      <header className="ed-head">
        <div className="ed-head-text">
          <h2>Form</h2>
          <div className="ed-head-meta">
            {live ? <StatusPill tone="on">Live</StatusPill> : status === 'published' ? <StatusPill tone="warn">Published, no link yet</StatusPill> : <StatusPill tone="warn">Not live</StatusPill>}
            <span>{def.fields.length === 1 ? '1 field' : `${def.fields.length} fields`}</span>
          </div>
        </div>
        <div className="ed-head-actions">
          <div className="ed-segment" role="group" aria-label="Edit or preview the form">
            <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}><Pencil size={13} /> Edit</button>
            <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}><Eye size={13} /> Preview</button>
          </div>
          <button className="btn primary" onClick={save} disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save form'}</button>
        </div>
      </header>

      {(!live || error || (saved && !dirty) || (live && dirty)) && (
        <div className="ed-notices">
          {status !== 'published' && <p className="ed-note">The form is not live until it is published (Publish in the Public form card).</p>}
          {status === 'published' && !hasKey && <p className="ed-note">The form is published but has no page address yet. Make one in the Public form card to host or embed it.</p>}
          {live && dirty && <p className="ed-note">This form is live: saving changes the public form at once.</p>}
          {error && <div className="error">{error}</div>}
          {saved && !dirty && <p className="ed-note">{saved}</p>}
        </div>
      )}

      <div className={`ed-strip${html ? ' custom' : ''}`}>
        <Code size={15} aria-hidden="true" />
        {html ? (
          <>
            <span className="ed-strip-text">This form uses <strong>custom HTML</strong> (the HTML property on the left). Fields added here must be added to the HTML too, or saving fails.</span>
            <span className="ed-strip-actions">
              <button className="btn small ghost" onClick={generateHtml}>Regenerate</button>
              <button className="btn small ghost danger-text" onClick={async () => { if (await confirmDialog('The form is generated from its fields again.', { title: 'Remove the custom HTML?', confirmLabel: 'Remove', danger: true })) void setHtml(null); }}>Remove</button>
            </span>
          </>
        ) : (
          <>
            <span className="ed-strip-text">The form's markup is generated from these fields.</span>
            <span className="ed-strip-actions">
              <button className="btn small ghost" onClick={generateHtml} disabled={def.fields.length === 0}>Customize HTML</button>
            </span>
          </>
        )}
      </div>

      {preview ? (
        <Preview
          def={{ ...def, fields: def.fields.filter((f) => !f.hidden && !isBroken(f)).map(resolved) }}
          blocks={blocksOf(def.fields.filter((f) => !isBroken(f)), formGroups)}
          consent={consent}
          html={dirty ? null : html}
          name={publicName.trim() || textOf(record.properties.name)}
          description={description.trim() || null}
          primary={theme.primary}
        />
      ) : (
        <>
          <section className="ed-section">
            <div className="ed-section-head">
              <h3>Page</h3>
              <p>Shown above the form on its page. Embedded forms show the fields only.</p>
            </div>
            <div className="ed-rows">
              <div className="ed-row">
                <label className="ed-row-label" htmlFor="fb-public-name">Public name</label>
                <div className="ed-row-control">
                  <input id="fb-public-name" value={publicName} placeholder={textOf(record.properties.name)} onChange={(e) => changePage({ publicName: e.target.value })} />
                </div>
              </div>
              <div className="ed-row">
                <label className="ed-row-label" htmlFor="fb-description">Description</label>
                <div className="ed-row-control">
                  <textarea id="fb-description" rows={3} value={description} onChange={(e) => changePage({ description: e.target.value })} />
                </div>
              </div>
            </div>
          </section>

          {def.survey && (
            <SurveySettings
              survey={def.survey}
              score={def.fields.find(isScore)}
              onChange={(survey) => change({ ...def, survey })}
              onScore={(patch) => {
                const score = def.fields.find(isScore);
                if (score) updateField(score.name, patch);
              }}
            />
          )}

          <section className="ed-section">
            <div className="ed-section-head">
              <h3>Fields</h3>
              <p>
                {def.survey
                  ? <>The score question comes first. Add a comment box or other questions after it; a condition on the score can ask more only for low scores. People who open the survey from a personal link are not asked for their email.</>
                  : <>Contact properties update the contact with the same email, or create one. Ticket properties create a new ticket for each submission, associated with the contact.</>}{' '}
                Any field can be prefilled from the page URL with <code>?key=value</code>.
              </p>
            </div>
            <div className="ed-add-bar">
              {(def.survey ? ['contacts'] as FormObject[] : ['contacts', 'tickets'] as FormObject[]).map((o) => (
                <span key={o} className="ed-add">
                  <Plus size={14} aria-hidden="true" />
                  <Select value="" onChange={(v) => v && addProperty(o, v)} aria-label={`Add ${OBJECT_LABEL[o].toLowerCase()} property`}>
                    <option value="">{OBJECT_LABEL[o]} property</option>
                    {formGroups.filter((g) => g.object === o && g.parts.some((p) => !used.has(`${o}.${p.api_name}`))).map((g) => (
                      <option key={groupKey(g)} value={groupKey(g)}>{groupLabel(g.group)}</option>
                    ))}
                    {formProperties(schemas[o]).filter((p) => !used.has(`${o}.${p.api_name}`) && !inGroup(o, p.api_name)).map((p) => (
                      <option key={p.api_name} value={p.api_name}>{p.label}</option>
                    ))}
                  </Select>
                </span>
              ))}
              <span className="ed-add">
                <Plus size={14} aria-hidden="true" />
                <Select value="" onChange={(v) => v && addQuestion(v)} aria-label="Add a question">
                  <option value="">Question</option>
                  {QUESTION_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                  <option value="from_url">Hidden field (from the URL)</option>
                </Select>
              </span>
            </div>

            {def.fields.length === 0 ? (
              <EmptyState icon={<ListPlus size={18} />} title="No fields yet">
                {def.survey ? 'Add contact properties' : 'Add contact or ticket properties'}, or questions of your own, with the pickers above.
              </EmptyState>
            ) : (
              <ol className="ed-items">
                {def.fields.map((f, i) => [runs.get(i) && (
                  <AddressBlockHead key={`address-${i}`} run={runs.get(i)!} used={used} onToggle={(part, on) => void togglePart(runs.get(i)!.g, runs.get(i)!.names, part, on)} />
                ), isBroken(f) ? (
                  <li key={`broken-${i}`} className="ed-item has-error broken">
                    <div className="ed-item-head">
                      <span className="ed-item-num" aria-hidden="true">{i + 1}</span>
                      <span className="ed-item-title">
                        <span className="ed-item-text">
                          <span className="ed-item-label">{f.label || 'Untitled field'}</span>
                          <span className="ed-item-kind">Cannot be shown on the form</span>
                        </span>
                      </span>
                      <span className="ed-item-actions">
                        <button className="icon-btn danger" onClick={() => remove(f)} aria-label="Remove field"><Trash2 size={14} /></button>
                      </span>
                    </div>
                    <div className="error ed-item-error">This field's property no longer exists, so visitors never see it. Remove the field.</div>
                  </li>
                ) : (
                  <FieldRow
                    key={f.name}
                    field={resolved(f)}
                    property={propOf(f)}
                    index={i}
                    count={def.fields.length}
                    survey={!!def.survey}
                    earlier={def.fields.slice(0, i).map(resolved)}
                    all={def.fields}
                    open={open === f.name}
                    onToggle={() => setOpen(open === f.name ? null : f.name)}
                    onChange={(patch) => updateField(f.name, patch)}
                    onRename={(name) => {
                      if (def.fields.some((x) => x.name === name)) return;
                      change({
                        ...def,
                        fields: def.fields.map((x) => x.name === f.name ? { ...x, name } : x.conditions ? { ...x, conditions: x.conditions.map((c) => (c.field === f.name ? { ...c, field: name } : c)) } : x)
                      });
                      setOpen(name);
                    }}
                    onMove={(by) => move(i, by)}
                    onRemove={() => remove(f)}
                  />
                )])}
              </ol>
            )}
            <p className="ed-note ed-tracking">
              <span>Every form also keeps these from the page URL, with no field needed, and saves them on the submission:</span>{' '}
              {TRACKING_PARAMS.map((p) => <code key={p}>{p}</code>)}
            </p>
          </section>

          <section className="ed-section">
            <div className="ed-section-head">
              <h3>Sending</h3>
            </div>
            <div className="ed-rows">
              <div className="ed-row">
                <label className="ed-row-label" htmlFor="fb-submit-label">Submit button</label>
                <div className="ed-row-control">
                  <input id="fb-submit-label" value={def.submit_label} onChange={(e) => change({ ...def, submit_label: e.target.value })} />
                </div>
              </div>
              <div className="ed-row">
                <label className="ed-row-label" htmlFor="fb-success">Message after sending</label>
                <div className="ed-row-control">
                  <textarea id="fb-success" rows={2} value={def.success_message} onChange={(e) => change({ ...def, success_message: e.target.value })} />
                </div>
              </div>
            </div>
          </section>

          {hasPhone && (
            <section className="ed-section">
              <div className="ed-section-head">
                <h3>Consent</h3>
                <p>This form asks for a phone number, so visitors also see these boxes, off to begin with. The business name and links are in Settings &gt; Text messages.</p>
              </div>
              <div className="ed-rows">
                <div className="ed-row">
                  <span className="ed-row-label">Require agreeing to texts</span>
                  <div className="ed-row-control">
                    <label>
                      <input type="checkbox" role="switch" checked={!!def.require_consent?.includes('sms')} onChange={(e) => requireConsent('sms', e.target.checked)} />
                      {' '}{def.require_consent?.includes('sms') ? 'On' : 'Off'}
                    </label>
                    <p className="muted small">On: the form cannot be sent without it. Twilio may refuse a US registration for a form that requires it.</p>
                  </div>
                </div>
                <div className="ed-row">
                  <span className="ed-row-label">Require agreeing to the terms</span>
                  <div className="ed-row-control">
                    <label>
                      <input type="checkbox" role="switch" checked={!!def.require_consent?.includes('terms')} onChange={(e) => requireConsent('terms', e.target.checked)} />
                      {' '}{def.require_consent?.includes('terms') ? 'On' : 'Off'}
                    </label>
                    {consent && !consent.terms && <p className="muted small">This box shows once a terms or privacy policy link is set in Settings &gt; Text messages.</p>}
                  </div>
                </div>
              </div>
            </section>
          )}

          {hasStreet && (
            <section className="ed-section">
              <div className="ed-section-head">
                <h3>Addresses</h3>
              </div>
              <div className="ed-rows">
                <div className="ed-row">
                  <span className="ed-row-label">Suggest addresses</span>
                  <div className="ed-row-control">
                    <label>
                      <input type="checkbox" role="switch" checked={def.address_lookup === true}
                        onChange={(e) => { const { address_lookup: _a, ...rest } = def; change(e.target.checked ? { ...rest, address_lookup: true } : rest); }} />
                      {' '}{def.address_lookup ? 'On' : 'Off'}
                    </label>
                    <p className="muted small">The Street 1 box suggests addresses from Google Maps as the visitor types, and a picked address fills the city, state, zip, county and country questions on this form. It works once a Google Maps key is saved in Settings &gt; Google Maps, and each search is billed to that Google account. A territory map that routes by address places leads more reliably with it on.</p>
                  </div>
                </div>
              </div>
            </section>
          )}

          {(maps.length > 0 || def.routing) && <RoutingSection def={def} maps={maps} ready={hasPlace} onChange={change} />}
        </>
      )}
    </div>
  );
}

// Territory routing: the map that picks the contact's owner from the zip on
// the form, and when the lead's booking page is shown after sending.
function RoutingSection({ def, maps, ready, onChange }: { def: Definition; maps: MapOption[]; ready: boolean; onChange: (next: Definition) => void }) {
  const r = def.routing;
  const map = maps.find((m) => m.id === r?.map_id);
  const dropdowns = def.fields.filter((f) => (f.type === 'select' || f.type === 'multiselect') && !f.hidden && (f.options?.length ?? 0) > 0);
  const when = !r ? 'always' : typeof r.booking === 'string' ? r.booking : 'answer';
  const answer = r && typeof r.booking === 'object' ? r.booking : null;
  const answerField = dropdowns.find((f) => f.name === answer?.field);
  const set = (next: Definition['routing']) => {
    const { routing: _old, ...rest } = def;
    onChange(next ? { ...rest, routing: next } : rest);
  };
  return (
    <section className="ed-section">
      <div className="ed-section-head">
        <h3>Routing</h3>
      </div>
      <p className="muted small">A territory map gives the contact an owner from the zip on this form, and can show the lead's booking page under the message after sending. Maps are kept in Settings &gt; Territories. The form needs the contact field the map reads the zip from.</p>
      {!ready && (
        <p className="ed-note">
          {r ? 'Routing does not work until the form asks for' : 'Routing works once the form asks for'} a contact address: add its city, state/province or zip/postal code from the Contact property picker.
        </p>
      )}
      <div className="ed-rows">
        <div className="ed-row">
          <span className="ed-row-label">Territory map</span>
          <div className="ed-row-control">
            <Select value={r?.map_id ?? ''} aria-label="Territory map" disabled={!ready && !r} onChange={(v) => set(v ? { map_id: v, booking: 'always' } : undefined)}>
              <option value="">None</option>
              {r && !map && <option value={r.map_id}>A map that was archived</option>}
              {maps.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </div>
        </div>
        {r && map && map.tracks.length > 1 && (
          <div className="ed-row">
            <span className="ed-row-label">Track</span>
            <div className="ed-row-control">
              <Select value={r.track ?? ''} aria-label="Track" onChange={(v) => { const { track: _t, ...rest } = r; set(v ? { ...rest, track: v } : rest); }}>
                <option value="">Decided by the map</option>
                {map.tracks.map((t) => <option key={t.key} value={t.key}>Always {t.label}</option>)}
              </Select>
            </div>
          </div>
        )}
        {r && (
          <div className="ed-row">
            <span className="ed-row-label">Booking page after sending</span>
            <div className="ed-row-control">
              <Select value={when} aria-label="Booking page after sending" onChange={(v) => {
                if (v === 'always' || v === 'never') set({ ...r, booking: v });
                else if (dropdowns[0]) set({ ...r, booking: { field: dropdowns[0].name, values: [] } });
              }}>
                <option value="always">Always, when the territory has one</option>
                <option value="never">Never: only set the owner</option>
                {(dropdowns.length > 0 || when === 'answer') && <option value="answer">Only for some answers</option>}
              </Select>
            </div>
          </div>
        )}
        {r && answer && (
          <>
            <div className="ed-row">
              <span className="ed-row-label">Question</span>
              <div className="ed-row-control">
                <Select value={answer.field} aria-label="Question" onChange={(v) => set({ ...r, booking: { field: v, values: [] } })}>
                  {!answerField && <option value={answer.field}>A question that was removed</option>}
                  {dropdowns.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
                </Select>
              </div>
            </div>
            <div className="ed-row">
              <span className="ed-row-label">Show it when the answer is</span>
              <div className="ed-row-control">
                {(answerField?.options ?? []).map((o) => (
                  <label key={o.value} className="check">
                    <input type="checkbox" checked={answer.values.includes(o.value)}
                      onChange={(e) => set({ ...r, booking: { field: answer.field, values: e.target.checked ? [...answer.values, o.value] : answer.values.filter((x) => x !== o.value) } })} />
                    {o.label}
                  </label>
                ))}
                {answer.values.length === 0 && <span className="muted small">Pick at least one answer.</span>}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

// The head of an address's fields: its name and a switch per part, so the
// form asks for all of it or only some parts (just the zip, or city and state).
function AddressBlockHead({ run, used, onToggle }: {
  run: { g: FormGroup; names: string[] }; used: Set<string>; onToggle: (part: Property, on: boolean) => void;
}) {
  const { g } = run;
  const on = (p: Property) => used.has(`${g.object}.${p.api_name}`);
  return (
    <li className="ed-address-block">
      <div className="ed-address-head">
        <span className="ed-item-label">{groupLabel(g.group)}</span>
        <span className="ed-item-kind">{OBJECT_LABEL[g.object]} address. Pick the parts to ask for; each one below can be renamed or made required.</span>
      </div>
      <div className="ed-address-parts" role="group" aria-label={`Parts of ${groupLabel(g.group).toLowerCase()} to ask for`}>
        {g.parts.map((p) => (
          <label key={p.api_name}>
            <input type="checkbox" role="switch" checked={on(p)} onChange={(e) => onToggle(p, e.target.checked)}
              disabled={on(p) && g.parts.filter(on).length === 1} />
            {' '}{p.label}
          </label>
        ))}
      </div>
    </li>
  );
}

function FieldRow({ field: f, property, index, count, survey, earlier, all, open, onToggle, onChange, onRename, onMove, onRemove }: {
  field: Field; property: Property | undefined; index: number; count: number; survey: boolean; earlier: Field[]; all: Field[]; open: boolean;
  onToggle: () => void; onChange: (patch: Partial<Field>) => void; onRename: (name: string) => void; onMove: (by: -1 | 1) => void; onRemove: () => void;
}) {
  const contactEmail = isContactEmail(f);
  const score = isScore(f);
  // a survey's score question stays first, and nothing moves above it
  const firstSlot = survey ? 1 : 0;
  const visibility = visibilityOf(f);
  const missing = f.property && !property;
  const sources = earlier.filter((e) => !e.hidden && OPERATORS[e.type]);
  const badConditions = (f.conditions ?? []).filter((c) => !earlier.some((e) => e.name === c.field));
  const isText = f.type === 'text' || f.type === 'textarea';
  const [key, setKey] = useState(f.name);
  useEffect(() => setKey(f.name), [f.name]);

  const tags = [
    f.required && visibility === 'asked' ? 'Required' : null,
    visibility === 'fixed' ? 'Fixed value' : visibility === 'url' ? 'Hidden, from URL' : null,
    f.conditions?.length ? 'Conditional' : null,
    f.format && visibility !== 'fixed' ? FORMATS.find((x) => x.value === f.format)?.label.split(' (')[0] : null
  ].filter(Boolean);

  function setVisibility(v: Visibility) {
    if (v === 'asked') onChange({ hidden: undefined, value: undefined, from_url: undefined });
    if (v === 'url') onChange({ hidden: undefined, value: undefined, from_url: true, required: false, conditions: undefined, placeholder: undefined, help: undefined });
    if (v === 'fixed') onChange({ hidden: true, from_url: undefined, required: false, conditions: undefined, placeholder: undefined, help: undefined });
  }

  const source = score
    ? `Score, ${f.scale?.min ?? 0} to ${f.scale?.max ?? 10}`
    : f.property ? `${OBJECT_LABEL[f.property.object]} property: ${property?.label ?? f.property.name}${survey && contactEmail ? ' (only without a personal link)' : ''}` : TYPE_LABELS[f.type] ?? f.type;

  return (
    <li className={`ed-item${open ? ' open' : ''}${missing || badConditions.length ? ' has-error' : ''}`}>
      <div className="ed-item-head">
        <span className="ed-item-num" aria-hidden="true">{index + 1}</span>
        <button className="ed-item-title" onClick={onToggle} aria-expanded={open}>
          <span className="ed-item-text">
            <span className="ed-item-label">{visibility === 'fixed' ? (property?.label ?? f.label) : f.label || f.name}</span>
            <span className="ed-item-kind">{source}</span>
          </span>
          {tags.length > 0 && <span className="ed-tags">{tags.map((t) => <span key={t} className="ed-tag">{t}</span>)}</span>}
          <ChevronDown size={15} className="ed-chevron" aria-hidden="true" />
        </button>
        <span className="ed-item-actions">
          <button className="icon-btn" onClick={() => onMove(-1)} disabled={score || index <= firstSlot} aria-label="Move up"><ArrowUp size={14} /></button>
          <button className="icon-btn" onClick={() => onMove(1)} disabled={score || index === count - 1} aria-label="Move down"><ArrowDown size={14} /></button>
          <button className="icon-btn danger" onClick={onRemove} disabled={score || (survey && contactEmail)} aria-label="Remove field"><Trash2 size={14} /></button>
        </span>
      </div>
      {missing && <div className="error ed-item-error">This property was archived or can no longer be filled by a form. Remove the field.</div>}
      {badConditions.length > 0 && <div className="error ed-item-error">A condition points at a field that is not above this one. Move the field or remove the condition.</div>}

      {open && (
        <div className="ed-item-body">
          {!contactEmail && !score && (
            <label className="field">
              <span>Shown on the form</span>
              <Select value={visibility} onChange={(v) => setVisibility(v as Visibility)}>
                <option value="asked">Yes, ask it</option>
                <option value="url">No, hidden: filled from the page URL</option>
                {f.property && property && <option value="fixed">No, hidden: always set to a fixed value</option>}
              </Select>
            </label>
          )}

          {visibility === 'fixed' && property && (
            <div className="ed-group">
              <span className="ed-group-title">Every submission sets {property.label} to</span>
              <HiddenValue field={f} property={property} onChange={(value) => onChange({ value })} />
            </div>
          )}

          {visibility !== 'fixed' && (
            <label className="field">
              <span>{visibility === 'url' ? 'Name in submissions' : 'Label'}</span>
              <input value={f.label} onChange={(e) => onChange({ label: e.target.value })} />
            </label>
          )}
          {visibility === 'asked' && (
            <label className="field">
              <span>Help text</span>
              <input value={f.help ?? ''} placeholder="Shown under the label" onChange={(e) => onChange({ help: e.target.value || undefined })} />
            </label>
          )}

          <div className="ed-pair">
            {!f.property && !score && (
              <label className="field">
                <span>Type</span>
                <Select value={f.type} onChange={(v) => {
                  const type = v as FieldType;
                  const needsOptions = type === 'select' || type === 'multiselect';
                  const text = type === 'text' || type === 'textarea';
                  onChange({
                    type,
                    options: needsOptions ? (f.options?.length ? f.options : [{ value: 'Option 1', label: 'Option 1' }]) : undefined,
                    ...(text ? {} : { format: undefined, pattern: undefined, pattern_message: undefined })
                  });
                }}>
                  {QUESTION_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                </Select>
              </label>
            )}
            {visibility !== 'fixed' && (
              <label className="field">
                <span>Key (URL parameter)</span>
                {f.property || score ? (
                  <input className="mono" value={f.name} readOnly />
                ) : (
                  <input
                    className="mono"
                    value={key}
                    onChange={(e) => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
                    onBlur={() => {
                      const next = slug(key);
                      if (next !== f.name && !/^(contact|ticket)_/.test(next) && !all.some((x) => x.name === next)) onRename(next);
                      else setKey(f.name);
                    }}
                  />
                )}
              </label>
            )}
          </div>
          {visibility === 'url' && <p className="ed-hint">Filled only from <code>?{f.name}=…</code> in the page URL; left empty when the URL does not have it.</p>}
          {visibility === 'asked' && <p className="ed-hint">Prefilled when the page URL has <code>?{f.name}=…</code>.</p>}

          {f.property && property?.type === 'text' && property.options.single_line !== true && visibility !== 'fixed' && (
            <label className="field">
              <span>Answer box</span>
              <Select value={f.type} onChange={(v) => onChange({ type: v as FieldType })}>
                <option value="text">Single line</option>
                <option value="textarea">Multiple lines</option>
              </Select>
            </label>
          )}

          {isText && visibility !== 'fixed' && (
            <FormatEditor field={f} locked={contactEmail} onChange={onChange} />
          )}

          {visibility === 'asked' && ['text', 'textarea', 'number'].includes(f.type) && (
            <label className="field">
              <span>Placeholder</span>
              <input value={f.placeholder ?? ''} onChange={(e) => onChange({ placeholder: e.target.value || undefined })} />
            </label>
          )}

          {!f.property && (f.type === 'select' || f.type === 'multiselect') && (
            <label className="field">
              <span>Options, one per line</span>
              <textarea
                rows={Math.min(8, (f.options?.length ?? 1) + 1)}
                value={(f.options ?? []).map((o) => o.label).join('\n')}
                onChange={(e) => onChange({ options: e.target.value.split('\n').map((s) => ({ value: s, label: s })) })}
                onBlur={(e) => onChange({ options: [...new Set(e.target.value.split('\n').map((s) => s.trim()).filter(Boolean))].map((s) => ({ value: s, label: s })) })}
              />
            </label>
          )}
          {f.property && (f.type === 'select' || f.type === 'multiselect') && visibility !== 'fixed' && (
            <p className="ed-hint">Options come from the {property?.label ?? 'property'} property: {(f.options ?? []).map((o) => `${o.label} (${o.value})`).join(', ') || 'none'}. URL parameters use the value in brackets.</p>
          )}

          {score && <p className="ed-hint">The look of the scale and the words at its ends are set in the Survey section above.</p>}

          {visibility === 'asked' && !score && (
            <label className="ed-check">
              <input type="checkbox" checked={f.required} disabled={contactEmail} onChange={(e) => onChange({ required: e.target.checked })} />
              <span>Required{contactEmail ? ' (contacts are matched by email)' : f.conditions?.length ? ' when shown' : ''}</span>
            </label>
          )}

          {visibility === 'asked' && !contactEmail && !score && (
            <div className="ed-group ed-conditions">
              <span className="ed-group-title">Show this field <span className="ed-group-rest">{f.conditions?.length ? 'only when all of these are true:' : 'always.'}</span></span>
              {(f.conditions ?? []).map((c, ci) => (
                <ConditionRow
                  key={ci}
                  condition={c}
                  sources={sources}
                  onChange={(next) => onChange({ conditions: f.conditions!.map((x, xi) => (xi === ci ? next : x)) })}
                  onRemove={() => {
                    const rest = f.conditions!.filter((_, xi) => xi !== ci);
                    onChange({ conditions: rest.length ? rest : undefined });
                  }}
                />
              ))}
              {sources.length > 0 ? (
                <button className="btn small ghost ed-group-add" onClick={() => {
                  const s = sources[sources.length - 1];
                  onChange({ conditions: [...(f.conditions ?? []), firstCondition(s)] });
                }}>
                  <Plus size={13} /> Add condition
                </button>
              ) : (
                <p className="ed-hint">Conditions use dropdown, on/off switch, date or score fields placed above this one.</p>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

// "Validate field format": built-in formats or a custom regular expression,
// with a box to try a value against it.
function FormatEditor({ field: f, locked, onChange }: { field: Field; locked: boolean; onChange: (patch: Partial<Field>) => void }) {
  const [sample, setSample] = useState('');
  let regexError: string | null = null;
  let matches: boolean | null = null;
  if (f.format === 'regex' && f.pattern) {
    try {
      const re = new RegExp(`^(?:${f.pattern})$`);
      matches = sample ? re.test(sample) : null;
    } catch (err) {
      regexError = (err as Error).message;
    }
  }
  return (
    <div className="ed-format">
      <label className="field">
        <span>Validate field format</span>
        <Select value={f.format ?? ''} disabled={locked} onChange={(v) => {
          const format = (v || undefined) as Format | undefined;
          onChange({ format, ...(format === 'regex' ? {} : { pattern: undefined, pattern_message: undefined }) });
        }}>
          {FORMATS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </Select>
      </label>
      {locked && <p className="ed-hint">The contact email is always checked as an email address.</p>}
      {f.format === 'regex' && (
        <>
          <div className="ed-pair">
            <label className="field">
              <span>Regular expression (must match the whole answer)</span>
              <input className="mono" value={f.pattern ?? ''} placeholder="[A-Z]{2}-\d{4}" onChange={(e) => onChange({ pattern: e.target.value || undefined })} />
            </label>
            <label className="field">
              <span>Message when it does not match</span>
              <input value={f.pattern_message ?? ''} placeholder="Use the format AB-1234" onChange={(e) => onChange({ pattern_message: e.target.value || undefined })} />
            </label>
          </div>
          {regexError && <div className="error">Not a valid regular expression: {regexError}</div>}
          <label className="ed-try">
            <span>Try it</span>
            <input value={sample} onChange={(e) => setSample(e.target.value)} placeholder="Type a sample answer" />
            {matches !== null && <StatusPill tone={matches ? 'on' : 'failed'}>{matches ? 'Matches' : 'Does not match'}</StatusPill>}
          </label>
        </>
      )}
    </div>
  );
}

function HiddenValue({ field: f, property, onChange }: { field: Field; property: Property; onChange: (v: unknown) => void }) {
  if (f.type === 'select') {
    return (
      <Select value={typeof f.value === 'string' ? f.value : ''} onChange={(v) => onChange(v || undefined)} aria-label="Fixed value">
        <option value="">Choose a value…</option>
        {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    );
  }
  if (f.type === 'multiselect') {
    const current = Array.isArray(f.value) ? (f.value as string[]) : [];
    return (
      <div className="ed-options">
        {(f.options ?? []).map((o) => (
          <label key={o.value} className="ed-check">
            <input type="checkbox" checked={current.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...current, o.value] : current.filter((x) => x !== o.value))} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    );
  }
  const inputType = f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : 'text';
  return (
    <input
      type={inputType}
      aria-label={`Fixed ${property.label}`}
      value={f.value === undefined || f.value === null ? '' : f.type === 'datetime' ? String(f.value).slice(0, 16) : String(f.value)}
      onChange={(e) => onChange(e.target.value === '' ? undefined : f.type === 'number' ? Number(e.target.value) : e.target.value)}
    />
  );
}

function ConditionRow({ condition: c, sources, onChange, onRemove }: {
  condition: Condition; sources: Field[]; onChange: (c: Condition) => void; onRemove: () => void;
}) {
  const source = sources.find((s) => s.name === c.field);
  const ops = source ? OPERATORS[source.type] ?? [] : [];
  const needsOptions = c.operator === 'is_any_of' || c.operator === 'is_none_of';
  const needsDate = c.operator === 'is_before' || c.operator === 'is_after' || c.operator === 'is_on';
  const needsScore = c.operator === 'is_at_most' || c.operator === 'is_at_least';
  const chosen = Array.isArray(c.value) ? c.value : [];
  const scale = source?.scale;
  return (
    <div className="ed-condition">
      <div className="ed-condition-line">
        <Select value={c.field} onChange={(v) => {
          onChange(firstCondition(sources.find((x) => x.name === v)!));
        }} aria-label="Field">
          {!source && <option value={c.field}>(missing field)</option>}
          {sources.map((s) => <option key={s.name} value={s.name}>{s.label}{s.from_url ? ' (from URL)' : ''}</option>)}
        </Select>
        <Select value={c.operator} onChange={(v) => {
          const op = v as Condition['operator'];
          const list = op === 'is_any_of' || op === 'is_none_of';
          const date = op === 'is_before' || op === 'is_after' || op === 'is_on';
          const num = op === 'is_at_most' || op === 'is_at_least';
          onChange({ field: c.field, operator: op, ...(list ? { value: chosen } : date || num ? { value: typeof c.value === 'string' ? c.value : '' } : {}) });
        }} aria-label="Operator">
          {ops.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
        </Select>
        {needsDate && <input type="date" value={typeof c.value === 'string' ? c.value : ''} onChange={(e) => onChange({ ...c, value: e.target.value })} aria-label="Date" />}
        {needsScore && scale && (
          <Select value={typeof c.value === 'string' ? c.value : ''} onChange={(v) => onChange({ ...c, value: v })} aria-label="Score">
            {Array.from({ length: scale.max - scale.min + 1 }, (_, i) => String(scale.min + i)).map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        )}
        <button className="icon-btn ed-condition-remove" onClick={onRemove} aria-label="Remove condition"><X size={14} /></button>
      </div>
      {needsOptions && source?.options && (
        <div className="ed-options">
          {source.options.map((o) => (
            <label key={o.value} className="ed-check">
              <input type="checkbox" checked={chosen.includes(o.value)} onChange={(e) => onChange({ ...c, value: e.target.checked ? [...chosen, o.value] : chosen.filter((x) => x !== o.value) })} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// A survey's own settings: the scale's look and words, and how often the
// same contact may be asked.
function SurveySettings({ survey, score, onChange, onScore }: {
  survey: NonNullable<Definition['survey']>; score: Field | undefined;
  onChange: (s: NonNullable<Definition['survey']>) => void; onScore: (patch: Partial<Field>) => void;
}) {
  const [days, setDays] = useState(String(survey.resurvey_days));
  useEffect(() => setDays(String(survey.resurvey_days)), [survey.resurvey_days]);
  return (
    <section className="ed-section">
      <div className="ed-section-head">
        <h3>{SURVEY_LABEL[survey.type]}</h3>
        <p>
          {survey.type === 'nps'
            ? 'Scores 0 to 10: 9 and 10 are promoters, 7 and 8 passives, 0 to 6 detractors. The NPS is the share of promoters minus the share of detractors.'
            : 'Scores 1 to 5: 4 and 5 are satisfied, 3 neutral, 1 and 2 dissatisfied. The CSAT is the share of satisfied answers.'}
          {' '}Send it by email with a personal link (the Results card says how). The type cannot change.
        </p>
      </div>
      <div className="ed-rows">
        {survey.type === 'csat' && score && (
          <div className="ed-row">
            <span className="ed-row-label">Scale looks like</span>
            <div className="ed-row-control">
              <Select value={score.style ?? 'numbers'} onChange={(v) => onScore({ style: v as Field['style'] })} aria-label="Scale looks like">
                <option value="numbers">Numbers, 1 to 5</option>
                <option value="stars">Stars</option>
                <option value="faces">Faces</option>
              </Select>
            </div>
          </div>
        )}
        {score && (survey.type === 'nps' || (score.style ?? 'numbers') === 'numbers') && (
          <div className="ed-row">
            <span className="ed-row-label">Words at the ends</span>
            <div className="ed-row-control ed-pair">
              <input aria-label="Under the lowest score" value={score.low_label ?? ''} placeholder={survey.type === 'nps' ? 'Not at all likely' : 'Very dissatisfied'} onChange={(e) => onScore({ low_label: e.target.value || undefined })} />
              <input aria-label="Under the highest score" value={score.high_label ?? ''} placeholder={survey.type === 'nps' ? 'Extremely likely' : 'Very satisfied'} onChange={(e) => onScore({ high_label: e.target.value || undefined })} />
            </div>
          </div>
        )}
        <div className="ed-row">
          <label className="ed-row-label" htmlFor="fb-resurvey">Ask the same person again after</label>
          <div className="ed-row-control">
            <input
              id="fb-resurvey" type="number" min={0} max={3650} step={1} value={days}
              onChange={(e) => {
                setDays(e.target.value);
                const n = Number(e.target.value);
                if (e.target.value !== '' && Number.isInteger(n) && n >= 0 && n <= 3650) onChange({ ...survey, resurvey_days: n });
              }}
              onBlur={() => setDays(String(survey.resurvey_days))}
            />
            <p className="ed-hint">
              Days. Inside this window, a personal link only thanks the contact, and links made for automations say it is not due, for any {survey.type.toUpperCase()} survey they answered. 0 asks every time.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

// Same rule as api/src/sms/consent.ts withConsent.
function withConsent(def: Definition, boxes: ConsentBoxes | null): Definition {
  const phones = def.fields.filter(asksPhone);
  if (!boxes || !phones.length) return def;
  const required = def.require_consent ?? [];
  const consent = required.includes('sms') ? boxes.sms_required : boxes.sms;
  const terms = boxes.terms ? [{ ...boxes.terms, required: required.includes('terms') }] : [];
  const at = def.fields.indexOf(phones[phones.length - 1]) + 1;
  const box = phones.length === 1 && phones[0].conditions ? { ...consent, conditions: phones[0].conditions } : consent;
  return { ...def, fields: [...def.fields.slice(0, at), box, ...def.fields.slice(at), ...terms] };
}

// The real renderer, fed the unsaved definition (and the saved custom HTML,
// when the definition has no unsaved changes); nothing is sent.
function Preview({ def, consent, html, name, description, primary, blocks }: { def: Definition; consent: ConsentBoxes | null; html: string | null; name: string; description: string | null; primary: string; blocks: AddressBlock[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [run, setRun] = useState(0);
  const blockKey = JSON.stringify(blocks);
  const shown = useMemo(() => withConsent(def, consent), [def, consent]);
  const form = useMemo(() => ({ name, description: null, html, definition: shown, theme: { primary }, address_blocks: blocks }), [shown, html, name, primary, blockKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!ref.current) return;
    injectFormCss();
    renderForm(ref.current, {
      apiBase: API_BASE, key: 'preview', form, preview: true, params: parseQueryParams(query),
      // the preview has no public key in use; check phones with the signed-in API
      checkPhone: (number) => api<{ valid: boolean; display: string | null; reason: string | null }>('POST', '/v1/phone/validate', { number })
    });
  }, [form, run, query]);
  return (
    <div className="ed-preview">
      <div className="ed-browser">
        <div className="ed-browser-bar">
          <label className="ed-address">
            <Globe size={13} aria-hidden="true" />
            <span className="ed-address-base">Page URL</span>
            <input aria-label="Page URL query" spellCheck={false} value={query} placeholder="?topic=Sales&utm_source=newsletter" onChange={(e) => setQuery(e.target.value)} />
          </label>
          <button className="btn small ghost" onClick={() => setRun((n) => n + 1)}><RotateCcw size={13} /> Reset</button>
        </div>
        <div className="ed-browser-page">
          <div className="ed-browser-form">
            <h3 className="ed-preview-title">{name}</h3>
            {description && <p className="ed-preview-intro">{description}</p>}
            <div ref={ref} />
          </div>
        </div>
      </div>
      <p className="ed-hint">
        Preview{html ? ' with the custom HTML' : ''}. Conditions work; sending only checks the answers. Fixed hidden values are not shown.
        Type a query in the address bar to try URL prefills.
      </p>
    </div>
  );
}
