import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, MoreHorizontal, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { api, can, clearSchemaCache, getSchema, type DropdownOption, type OptionList, type Property, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { nameProperties, recordName } from '../lib/display';
import { Menu, Modal } from '../components/ui';
import { SaveHint } from '../components/SaveHint';
import { useDirty } from '../lib/use-dirty';
import { EmptyState, SettingsPage, TableSkeleton } from '../components/settings';
import { ColorPicker } from '../components/ColorPicker';
import { Select } from '../components/Select';
import { useUrlSearch } from '../lib/use-url-search';
import { AccessTab, UsageTab, accessBody, accessDraftOf, type AccessDraft, type PropertyAccess } from '../components/PropertyAccessUsage';

// Admin page for an object's properties. Every change goes through the
// /v1/schema endpoints, so the database (meta.* functions) enforces the
// naming and option rules; its messages are shown as they come back.

type PropType = 'text' | 'number' | 'dropdown' | 'date' | 'datetime' | 'file' | 'calculation' | 'email' | 'phone';
type Options = Record<string, unknown>;

const TYPE_LABELS: Record<string, string> = {
  text: 'Text',
  number: 'Number',
  dropdown: 'Dropdown',
  date: 'Date',
  datetime: 'Date and time',
  calculation: 'Calculation',
  file: 'File',
  email: 'Email addresses',
  phone: 'Phone numbers',
  id: 'Record ID',
  id_list: 'Record IDs',
  actor: 'User or process'
};

const NEW_TYPES: PropType[] = ['text', 'number', 'dropdown', 'date', 'datetime', 'email', 'phone', 'file', 'calculation'];

const TEXT_DISPLAYS = [
  { value: 'plain', label: 'Plain text' },
  { value: 'url', label: 'Web address' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'json', label: 'JSON' },
  { value: 'html', label: 'HTML' },
  { value: 'code', label: 'Code' },
  { value: 'button', label: 'Button (opens the link)' }
];

const NUMBER_FORMATS = [
  { value: 'formatted', label: 'Formatted (1,234.5)' },
  { value: 'unformatted', label: 'Unformatted (1234.5)' },
  { value: 'currency', label: 'Currency' },
  { value: 'percentage', label: 'Percentage' }
];

// api_name / api_value from a label: letters, digits, dots, underscores
function slug(label: string): string {
  const s = label.trim().toLowerCase().replace(/[^a-z0-9.]+/g, '_').replace(/^[_.]+|[_.]+$/g, '').slice(0, 63);
  return /^[0-9]/.test(s) ? `p_${s}`.slice(0, 63) : s;
}

function typeLabel(p: Property): string {
  if (p.type === 'calculation') return `Calculation (${TYPE_LABELS[p.calc_output_type ?? 'text'] ?? p.calc_output_type})`;
  if (p.type === 'text' && p.options.display && p.options.display !== 'plain') {
    return `Text, ${TEXT_DISPLAYS.find((d) => d.value === p.options.display)?.label.toLowerCase() ?? p.options.display}`;
  }
  if (p.type === 'dropdown') return p.options.single_value ? 'Dropdown, one choice' : 'Dropdown, many choices';
  return TYPE_LABELS[p.type] ?? p.type;
}

function source(p: Property): string {
  if (p.is_base) return 'System';
  return p.is_native ? 'Built in' : 'Custom';
}

// drops blank values so the API only receives options that were set
function cleanOptions(o: Options): Options {
  const out: Options = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === '' || v === undefined || v === null || v === false) continue;
    out[k] = v;
  }
  return out;
}

// compares option objects regardless of key order
function sameKeys(o: Options): string {
  return JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
}

export function PropertySettings() {
  const { me, objects, toast } = useApp();
  // the object lives in the URL (?object=<api_name>), so a refresh, a copied
  // link or the Objects page's links open on it; switching replaces it there
  const [params, setParams] = useSearchParams();
  const asked = params.get('object');
  const object = (asked && objects.some((o) => o.api_name === asked) ? asked : null)
    ?? objects.find((o) => o.api_name === 'contacts')?.api_name ?? objects[0]?.api_name ?? '';
  const setObject = (v: string) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    next.set('object', v);
    return next;
  }, { replace: true });
  const [props, setProps] = useState<Property[] | null>(null);
  const [query, setQuery] = useUrlSearch();
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [typeFilter, setTypeFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [editing, setEditing] = useState<Property | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Property | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!object) return;
    const res = await api<{ results: Property[] }>('GET', `/v1/schema/${object}/properties?include_archived=true`);
    setProps(res.results);
  }, [object]);

  useEffect(() => {
    setProps(null);
    setError(null);
    load().catch((e) => setError((e as Error).message));
  }, [load]);

  async function changed(message: string) {
    clearSchemaCache();
    toast(message);
    await load();
  }

  async function run(fn: () => Promise<unknown>, message: string) {
    setError(null);
    try {
      await fn();
      await changed(message);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const sorted = useMemo(() => [...objects].sort((a, b) => a.label_plural.localeCompare(b.label_plural)), [objects]);
  const q = query.trim().toLowerCase();
  const shown = (props ?? [])
    .filter((p) => p.record_status === status)
    .filter((p) => !q || p.label.toLowerCase().includes(q) || p.api_name.toLowerCase().includes(q))
    .filter((p) => !typeFilter || p.type === typeFilter)
    .filter((p) => !sourceFilter || source(p) === sourceFilter)
    .sort((a, b) => a.label.localeCompare(b.label));
  // types on this object, plus the chosen one so the select never goes blank after switching objects
  const types = [...new Set([...(props ?? []).map((p) => p.type), ...(typeFilter ? [typeFilter] : [])])]
    .sort((a, b) => (TYPE_LABELS[a] ?? a).localeCompare(TYPE_LABELS[b] ?? b));
  const filtered = !!(q || typeFilter || sourceFilter);
  const archivedCount = (props ?? []).filter((p) => p.record_status === 'archived').length;
  const base = `/v1/schema/${object}/properties`;

  return (
    <SettingsPage
      className="wide"
      title="Properties"
      description={<>
        Properties are the fields stored on each record. Archiving hides a property everywhere and keeps its values; unarchive it to bring it back.
        Deleting an archived property removes it and all its values for good.
      </>}
      actions={<>
        <Select value={object} onChange={(v) => setObject(v)} aria-label="Object">
          {sorted.map((o) => <option key={o.api_name} value={o.api_name}>{o.label_plural}</option>)}
        </Select>
        <button className="btn primary" onClick={() => setEditing('new')} disabled={!object}><Plus size={14} /> Create property</button>
      </>}
    >
      {error && <div className="error">{error}</div>}
      <div className="settings-toolbar">
        <input type="search" placeholder="Search properties" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search properties" />
        <Select value={status} onChange={(v) => setStatus(v as 'active' | 'archived')} aria-label="Which properties">
          <option value="active">Active</option>
          <option value="archived">Archived ({archivedCount})</option>
        </Select>
        <Select value={typeFilter} onChange={(v) => setTypeFilter(v)} aria-label="Type">
          <option value="">All types</option>
          {types.map((t) => <option key={t} value={t}>{TYPE_LABELS[t] ?? t}</option>)}
        </Select>
        <Select value={sourceFilter} onChange={(v) => setSourceFilter(v)} aria-label="Source">
          <option value="">All sources</option>
          {['Built in', 'Custom', 'System'].map((v) => <option key={v} value={v}>{v}</option>)}
        </Select>
        {props && <span className="muted small">{shown.length} {shown.length === 1 ? 'property' : 'properties'}</span>}
      </div>
      {!props && !error && <TableSkeleton rows={6} />}
      {props && shown.length === 0 && (
        <EmptyState icon={<SlidersHorizontal size={18} />} title={filtered ? 'No matching properties' : `No ${status} properties`}>
          {filtered ? 'Try a different search or filter.' : status === 'archived' ? 'Archived properties show up here.' : 'Create a property to store a new field on these records.'}
        </EmptyState>
      )}
      {props && shown.length > 0 && (
        <div className="access-table">
          <table className="grid">
            <thead>
              <tr><th>Label</th><th>Internal name</th><th>Type</th><th>Source</th><th /></tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id}>
                  <td className="primary-cell">
                    <button className="link-btn" onClick={() => setEditing(p)} title={p.description || undefined}>{p.label}</button>
                  </td>
                  <td><code className="muted">{p.api_name}</code></td>
                  <td>{typeLabel(p)}</td>
                  <td>{source(p)}</td>
                  <td className="row-actions">
                    <Menu align="right" trigger={(open) => <button className="icon-btn" onClick={open} aria-label={`Actions for ${p.label}`}><MoreHorizontal size={16} /></button>}>
                      {(close) => (
                        <>
                          <button onClick={() => { close(); setEditing(p); }}>Edit</button>
                          {!p.is_base && p.record_status === 'active' && (
                            <button onClick={() => { close(); run(() => api('POST', `${base}/${encodeURIComponent(p.api_name)}/archive`), `${p.label} archived`); }}>Archive</button>
                          )}
                          {p.record_status === 'archived' && (
                            <>
                              <button onClick={() => { close(); run(() => api('POST', `${base}/${encodeURIComponent(p.api_name)}/unarchive`), `${p.label} restored`); }}>Unarchive</button>
                              {/* wiping a property's data stays with Super Admins */}
                              {me.is_admin && <button className="danger" onClick={() => { close(); setDeleting(p); }}>Delete permanently</button>}
                            </>
                          )}
                        </>
                      )}
                    </Menu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <PropertyEditor
          object={object}
          property={editing === 'new' ? null : editing}
          siblings={props ?? []}
          onClose={() => setEditing(null)}
          onSaved={async (message) => { setEditing(null); await changed(message); }}
        />
      )}
      {deleting && (
        <DeleteProperty
          property={deleting}
          onClose={() => setDeleting(null)}
          onDelete={() => api('DELETE', `${base}/${encodeURIComponent(deleting.api_name)}`, { confirm: deleting.api_name })}
          onDeleted={async () => { const label = deleting.label; setDeleting(null); await changed(`${label} deleted`); }}
        />
      )}
    </SettingsPage>
  );
}

function DeleteProperty({ property, onClose, onDelete, onDeleted }: {
  property: Property; onClose: () => void; onDelete: () => Promise<unknown>; onDeleted: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
      await onDeleted();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`Delete ${property.label}?`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn danger" onClick={submit} disabled={busy || confirm !== property.api_name}>Delete permanently</button>
        </>
      }
    >
      <p>This removes the property and every value stored in it, on all records. It cannot be undone.</p>
      <label className="field">
        <span>Type <code>{property.api_name}</code> to confirm</span>
        <input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoFocus />
      </label>
      {error && <div className="error">{error}</div>}
    </Modal>
  );
}

interface Choice {
  api_value: string;
  label: string;
  record_status: string;
  // set for choices that already exist on the property
  existing?: DropdownOption;
  // api_value follows the label until edited (new choices only)
  auto?: boolean;
  // stage details: which parent values it belongs to (none = all), closed,
  // won, chance of winning in percent ('' = not set)
  parent_values: string[];
  is_closed: boolean;
  is_won: boolean;
  percent: string;
  // #rrggbb or null for no colour
  color: string | null;
}

// closed stages have a fixed chance of winning: won 100%, lost 0%
const choiceDetails = (c: Choice) => ({
  parent_values: c.parent_values,
  is_closed: c.is_closed || c.is_won,
  is_won: c.is_won,
  probability: c.is_won ? 1 : c.is_closed ? 0 : c.percent.trim() === '' ? null : Number(c.percent) / 100
});

type Outcome = 'open' | 'won' | 'lost';
const outcomeOf = (c: Choice): Outcome => (c.is_won ? 'won' : c.is_closed ? 'lost' : 'open');

const hasDetails = (o: DropdownOption) => !!(o.parent_values?.length || o.is_closed || o.is_won || (o.probability ?? null) !== null);

function sameDetails(c: Choice, o: DropdownOption): boolean {
  const d = choiceDetails(c);
  return [...d.parent_values].sort().join() === [...(o.parent_values ?? [])].sort().join()
    && d.is_closed === !!o.is_closed && d.is_won === !!o.is_won && d.probability === (o.probability ?? null);
}

function PropertyEditor({ object, property, siblings, onClose, onSaved }: {
  object: string; property: Property | null; siblings: Property[]; onClose: () => void; onSaved: (message: string) => Promise<void>;
}) {
  const isNew = property === null;
  const { me, objects } = useApp();
  const objectLabel = objects.find((o) => o.api_name === object)?.label_plural ?? object;
  // tabs for an existing property: Details, Access (who sees and edits it), Usage
  const [tab, setTab] = useState<'details' | 'access' | 'usage'>('details');
  const seeAccess = !isNew && (can(me, 'roles') || can(me, 'users'));
  const editAccess = can(me, 'roles');
  const [access, setAccess] = useState<PropertyAccess | null>(null);
  const [accessDraft, setAccessDraft] = useState<AccessDraft | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  useEffect(() => {
    if (!seeAccess || !property) return;
    api<PropertyAccess>('GET', `/v1/schema/${object}/properties/${encodeURIComponent(property.api_name)}/access`)
      .then((a) => { setAccess(a); setAccessDraft(accessDraftOf(a)); })
      .catch((e) => setAccessError((e as Error).message));
  }, [seeAccess, object, property]);
  const { dirty: accessDirty } = useDirty(accessDraft, access);
  const [label, setLabel] = useState(property?.label ?? '');
  const [apiName, setApiName] = useState(property?.api_name ?? '');
  const [autoName, setAutoName] = useState(isNew);
  const [description, setDescription] = useState(property?.description ?? '');
  const [type, setType] = useState<PropType>((property?.type as PropType) ?? 'text');
  const [options, setOptions] = useState<Options>(property?.options ?? {});
  const [calcSql, setCalcSql] = useState(property?.calc_sql ?? '');
  // name is the one system property whose type can change: text or a text calculation
  const nameProp = !!property?.is_base && property.api_name === 'name';
  const [calcType, setCalcType] = useState(property?.calc_output_type ?? (nameProp ? 'text' : 'number'));
  const [choices, setChoices] = useState<Choice[]>(
    [...(property?.dropdown_options ?? [])]
      .sort((a, b) => a.display_order - b.display_order)
      .map((o) => ({
        api_value: o.api_value, label: o.label, record_status: o.record_status, existing: o,
        parent_values: o.parent_values ?? [], is_closed: !!o.is_closed, is_won: !!o.is_won,
        percent: o.probability === null || o.probability === undefined ? '' : String(Math.round(o.probability * 1000) / 10),
        color: o.color ?? null
      }))
  );
  // stage details on choices: shown when asked for or already in use
  const [stages, setStages] = useState(() => !!property?.dropdown_options?.some(hasDetails));
  // dropdowns this one can depend on: other active single-choice dropdowns
  const parents = siblings.filter((s) => s.type === 'dropdown' && s.record_status === 'active' && s.options.single_value && s.api_name !== property?.api_name);
  const parent = parents.find((s) => s.api_name === options.parent_property);
  const parentChoices = (parent?.dropdown_options ?? []).filter((o) => o.record_status === 'active').sort((a, b) => a.display_order - b.display_order);
  // shared option list (Settings, Option lists): '' = only this dropdown
  const [listId, setListId] = useState(property?.option_list?.id ?? '');
  const [lists, setLists] = useState<OptionList[] | null>(null);
  useEffect(() => {
    if (type !== 'dropdown' || lists) return;
    api<{ option_lists: OptionList[] }>('GET', '/v1/option-lists').then((r) => setLists(r.option_lists)).catch(() => setLists([]));
  }, [type, lists]);
  // user pickers and money properties' currency dropdowns fill themselves
  const isCurrency = !!property && siblings.some((s) => s.options.currency_property === property.api_name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // once something is edited, closing asks first so the work isn't lost by accident;
  // until then Escape, clicking outside, X and Cancel just close
  const { dirty: detailsDirty } = useDirty({ label, apiName, description, type, options, calcSql, calcType, choices, stages, listId });
  const dirty = detailsDirty || (editAccess && accessDirty);
  const [confirmClose, setConfirmClose] = useState(false);
  const requestClose = () => (dirty ? setConfirmClose(true) : onClose());
  // choices get a colour swatch once the dropdown shows colours
  const colored = options.color_display === 'dot' || options.color_display === 'pill';

  const locked = property?.is_base ?? false;
  const set = (k: string, v: unknown) => setOptions((o) => ({ ...o, [k]: v }));
  const str = (k: string) => (options[k] === undefined || options[k] === null ? '' : String(options[k]));
  const bool = (k: string) => options[k] === true;
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v));

  function onLabel(v: string) {
    setLabel(v);
    if (autoName) setApiName(slug(v));
  }

  function updateChoice(i: number, patch: Partial<Choice>) {
    setChoices((cs) => cs.map((c, j) => {
      if (j !== i) return c;
      const next = { ...c, ...patch };
      if (patch.label !== undefined && c.auto) next.api_value = slug(patch.label);
      if (patch.api_value !== undefined) next.auto = false;
      return next;
    }));
  }

  function moveChoice(i: number, d: number) {
    setChoices((cs) => {
      const j = i + d;
      if (j < 0 || j >= cs.length) return cs;
      const next = [...cs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  // the options the chosen type accepts, so switching types never sends stale keys
  function optionsFor(t: PropType): Options {
    const keep: Record<PropType, string[]> = {
      text: ['single_line', 'display', 'button_label', 'regex', 'regex_scope', 'json_only', 'unique', 'case_insensitive'],
      number: ['format', 'prefix', 'suffix', 'decimals', 'min', 'max', 'currency_code', 'currency_property'],
      dropdown: ['single_value', 'allow_form_add', 'allow_user_add', 'auto_append_users', 'default_value', 'parent_property', 'color_display'],
      date: [],
      datetime: ['timezone'],
      file: ['max_files'],
      email: ['unique'],
      phone: ['unique'],
      calculation: ['display', 'button_label', 'format', 'prefix', 'suffix', 'decimals', 'timezone']
    };
    const out: Options = {};
    // PHI (migration 0177) goes with every type
    for (const k of [...keep[t], 'phi']) if (k in options) out[k] = options[k];
    if (!out.unique) delete out.case_insensitive;
    if (!out.regex) delete out.regex_scope;
    if (out.format !== 'currency') delete out.currency_code;
    if (!out.single_value) delete out.parent_property;
    // a button display only for text and text calculations; its label only with it
    if (t === 'calculation' && calcType !== 'text' && out.display === 'button') delete out.display;
    if (out.display !== 'button') delete out.button_label;
    // unset means no colour; a dot is for single-choice dropdowns only
    if (out.color_display === 'none') delete out.color_display;
    if (out.color_display === 'dot' && !out.single_value) out.color_display = 'pill';
    return cleanOptions(out);
  }

  // what to send for a choice's details: its own while stage details are on,
  // cleared when they were turned off
  const detailsFor = (c: Choice) => (stages ? choiceDetails(c) : { parent_values: [], is_closed: false, is_won: false, probability: null });
  const detailsChanged = (c: Choice) => !sameDetails({ ...c, ...(stages ? {} : { parent_values: [], is_closed: false, is_won: false, percent: '' }) }, c.existing!);

  async function save() {
    setBusy(true);
    setError(null);
    const base = `/v1/schema/${object}/properties`;
    const bad = stages ? choices.find((c) => !c.is_closed && c.percent.trim() !== '' && !(Number(c.percent) >= 0 && Number(c.percent) <= 100)) : undefined;
    if (bad) {
      setError(`The chance of winning for ${bad.label || 'a choice'} must be a number from 0 to 100.`);
      setBusy(false);
      return;
    }
    try {
      if (!property) {
        const body: Record<string, unknown> = {
          api_name: apiName.trim(), label: label.trim(), type, description: description.trim() || undefined, options: optionsFor(type)
        };
        if (type === 'dropdown') {
          body.dropdown_options = choices.map((c, i) => ({ api_value: c.api_value.trim(), label: c.label.trim(), display_order: i }));
        }
        if (type === 'calculation') {
          body.calc_sql = calcSql;
          body.calc_output_type = calcType;
        }
        await api('POST', base, body);
        // choices start without details or colours; add them one by one
        if (type === 'dropdown') {
          for (const c of choices) {
            const d = stages ? choiceDetails(c) : null;
            const change: Record<string, unknown> = d && (d.parent_values.length || d.is_closed || d.probability !== null) ? { ...d } : {};
            if (c.color) change.color = c.color;
            if (Object.keys(change).length) {
              await api('PATCH', `${base}/${encodeURIComponent(apiName.trim())}/options/${encodeURIComponent(c.api_value.trim())}`, change);
            }
          }
          if (listId) await api('POST', `/v1/option-lists/${listId}/dropdowns`, { object, property: apiName.trim() });
        }
        await onSaved(`${label.trim()} created`);
        return;
      }

      const url = `${base}/${encodeURIComponent(property.api_name)}`;
      const patch: Record<string, unknown> = {};
      if (label.trim() !== property.label) patch.label = label.trim();
      if (description.trim() !== (property.description ?? '')) patch.description = description.trim();
      if (!locked) {
        const next = optionsFor(type);
        if (sameKeys(next) !== sameKeys(cleanOptions(property.options))) patch.options = next;
      }
      if (nameProp && type !== property.type) {
        patch.type = type;
        if (type === 'calculation') patch.calc_sql = calcSql;
      } else if (type === 'calculation' && (calcSql !== (property.calc_sql ?? '') || calcType !== property.calc_output_type)) {
        patch.calc_sql = calcSql;
        patch.calc_output_type = calcType;
      }
      if (Object.keys(patch).length) await api('PATCH', url, patch);

      // unlink before changing choices, so the changes stay on this dropdown
      const listBefore = property.option_list?.id ?? '';
      if (type === 'dropdown' && listBefore && listBefore !== listId) {
        await api('DELETE', `/v1/option-lists/${listBefore}/dropdowns/${encodeURIComponent(object)}/${encodeURIComponent(property.api_name)}`);
      }
      if (type === 'dropdown') {
        const kept = new Set(choices.filter((c) => c.existing).map((c) => c.existing!.api_value));
        for (const o of property.dropdown_options ?? []) {
          if (!kept.has(o.api_value)) await api('DELETE', `${url}/options/${encodeURIComponent(o.api_value)}`);
        }
        for (const [i, c] of choices.entries()) {
          if (!c.existing) {
            await api('POST', `${url}/options`, {
              api_value: c.api_value.trim(), label: c.label.trim(), display_order: i, ...(stages ? choiceDetails(c) : {}), ...(c.color ? { color: c.color } : {})
            });
            continue;
          }
          const o = c.existing;
          const change: Record<string, unknown> = {};
          if (c.label.trim() !== o.label) change.label = c.label.trim();
          if (o.display_order !== i) change.display_order = i;
          if (c.record_status !== o.record_status) change.record_status = c.record_status;
          if (detailsChanged(c)) Object.assign(change, detailsFor(c));
          if (c.color !== (o.color ?? null)) change.color = c.color;
          if (Object.keys(change).length) await api('PATCH', `${url}/options/${encodeURIComponent(o.api_value)}`, change);
        }
        // link after: the choices merge with the list's
        if (listId && listId !== listBefore) await api('POST', `/v1/option-lists/${listId}/dropdowns`, { object, property: property.api_name });
      }
      if (editAccess && accessDirty && accessDraft) await api('PUT', `${url}/access`, accessBody(accessDraft));
      await onSaved(`${label.trim()} saved`);
    } catch (e) {
      // a failed step may have saved earlier ones, so reload on the next open
      clearSchemaCache();
      setError((e as Error).message);
      setBusy(false);
    }
  }

  // display "button": the value is a link and records show a button opening it
  const buttonOptions = str('display') === 'button' && (
    <>
      <label className="field">
        <span>Button text (optional, the property's label when empty)</span>
        <input value={str('button_label')} maxLength={63} onChange={(e) => set('button_label', e.target.value)} placeholder={label || 'Open'} />
      </label>
      <p className="muted small">Values must be links (https://, http://, mailto: or tel:). Other values show as plain text.</p>
    </>
  );

  const numberOptions = (
    <>
      <div className="field-row">
        <label className="field">
          <span>Format</span>
          <Select value={str('format')} onChange={(v) => set('format', v)}>
            <option value="">Default</option>
            {NUMBER_FORMATS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </Select>
        </label>
        {str('format') === 'currency' && type === 'number' && (
          <label className="field">
            <span>Currency code</span>
            <input value={str('currency_code')} maxLength={3} placeholder="USD" onChange={(e) => set('currency_code', e.target.value.toUpperCase())} className="input-xs" />
          </label>
        )}
        <label className="field">
          <span>Decimals</span>
          <input type="number" min={0} max={10} value={str('decimals')} onChange={(e) => set('decimals', num(e.target.value))} className="input-xs" />
        </label>
        <label className="field">
          <span>Prefix</span>
          <input value={str('prefix')} maxLength={63} onChange={(e) => set('prefix', e.target.value)} className="input-xs" />
        </label>
        <label className="field">
          <span>Suffix</span>
          <input value={str('suffix')} maxLength={63} onChange={(e) => set('suffix', e.target.value)} className="input-xs" />
        </label>
      </div>
      {type === 'number' && (
        <div className="field-row">
          <label className="field">
            <span>Minimum</span>
            <input type="number" value={str('min')} onChange={(e) => set('min', num(e.target.value))} className="input-sm" />
          </label>
          <label className="field">
            <span>Maximum</span>
            <input type="number" value={str('max')} onChange={(e) => set('max', num(e.target.value))} className="input-sm" />
          </label>
        </div>
      )}
    </>
  );

  return (
    <>
    <Modal
      wide
      locked={dirty}
      title={property ?`Edit ${property.label}` : 'Create property'}
      onClose={requestClose}
      footer={
        <>
          <SaveHint missing={[!label.trim() && 'a label', !apiName.trim() && 'an internal name']} />
          <button className="btn" onClick={requestClose}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={busy || (!isNew && !dirty) || !label.trim() || !apiName.trim()}>{isNew ? 'Create' : 'Save'}</button>
        </>
      }
    >
      {!isNew && (
        <div className="tabs" role="tablist" aria-label="Property">
          {([['details', 'Details'], ...(seeAccess ? [['access', 'Access']] : []), ['usage', 'Usage']] as [typeof tab, string][]).map(([k, l]) => (
            <div key={k} className={`tab${tab === k ? ' active' : ''}`}>
              <button role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>
            </div>
          ))}
        </div>
      )}
      {tab === 'access' && (accessError
        ? <div className="error">{accessError}</div>
        : <AccessTab access={access} draft={accessDraft} setDraft={setAccessDraft} objectLabel={objectLabel} canEdit={editAccess} />)}
      {tab === 'usage' && property && <UsageTab object={object} property={property.api_name} label={property.label} objectLabel={objectLabel} />}
      {/* stays mounted on the other tabs, so nothing typed is lost */}
      <div className="prop-editor" hidden={tab !== 'details'}>
        <div className="field-row">
          <label className="field grow">
            <span>Label</span>
            <input value={label} maxLength={63} onChange={(e) => onLabel(e.target.value)} autoFocus />
          </label>
          <label className="field grow">
            <span>Internal name</span>
            <input
              value={apiName}
              maxLength={63}
              disabled={!isNew}
              onChange={(e) => { setAutoName(false); setApiName(e.target.value); }}
            />
          </label>
        </div>
        {isNew && <p className="muted small">The internal name is used by the API, imports and reports. It cannot be changed later.</p>}
        <label className="field">
          <span>Description (shown when people hover over the property)</span>
          <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this property holds and when to fill it in" />
        </label>
        <label className="field">
          <span>Type</span>
          {property && !nameProp ? (
            <input value={typeLabel(property)} disabled />
          ) : (
            <Select value={type} onChange={(v) => setType(v as PropType)}>
              {(nameProp ? (['text', 'calculation'] as PropType[]) : NEW_TYPES).map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
            </Select>
          )}
        </label>
        {!locked && !nameProp && (
          <label className="check">
            <input type="checkbox" checked={bool('phi')} onChange={(e) => set('phi', e.target.checked)} />
            Health information (PHI): on a computer, values stay hidden until someone points at them
          </label>
        )}
        {locked && !nameProp && <p className="muted small">This is a system property: only its label and description can be changed.</p>}
        {nameProp && <p className="muted small">The record name is text people type, or a calculation of other properties (shown as text, not editable on records).</p>}
        {nameProp && type !== property!.type && (
          <p className="muted small">
            {type === 'calculation'
              ? 'Saving replaces every record\'s name with the calculated value.'
              : 'Saving keeps every record\'s last calculated name, and names become editable again.'}
          </p>
        )}

        {!locked && type === 'text' && (
          <>
            <label className="field">
              <span>Shown as</span>
              <Select value={str('display')} onChange={(v) => set('display', v)}>
                <option value="">Plain text</option>
                {TEXT_DISPLAYS.filter((d) => d.value !== 'plain').map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
              </Select>
            </label>
            {buttonOptions}
            <div className="checks">
              <label><input type="checkbox" checked={bool('single_line')} onChange={(e) => set('single_line', e.target.checked)} /> Single line (no line breaks)</label>
              <label><input type="checkbox" checked={bool('unique')} onChange={(e) => set('unique', e.target.checked)} /> Unique: no two records may share a value</label>
              {bool('unique') && (
                <label className="child"><input type="checkbox" checked={bool('case_insensitive')} onChange={(e) => set('case_insensitive', e.target.checked)} /> Ignore upper and lower case when comparing</label>
              )}
              <label><input type="checkbox" checked={bool('json_only')} onChange={(e) => set('json_only', e.target.checked)} /> Must be valid JSON</label>
            </div>
            <div className="field-row">
              <label className="field grow">
                <span>Pattern (regular expression, optional)</span>
                <input className="mono" value={str('regex')} onChange={(e) => set('regex', e.target.value)} placeholder="^[A-Z]{2}[0-9]{4}$" />
              </label>
              {str('regex') && (
                <label className="field">
                  <span>Checked</span>
                  <Select value={str('regex_scope') || 'all'} onChange={(v) => set('regex_scope', v === 'all' ? undefined : v)}>
                    <option value="all">Everywhere</option>
                    <option value="ui">In the app only</option>
                  </Select>
                </label>
              )}
            </div>
          </>
        )}

        {!locked && type === 'number' && numberOptions}

        {!locked && (type === 'email' || type === 'phone') && (
          <>
            <p className="muted small">
              Each record can have several {type === 'email' ? 'addresses' : 'numbers'}, each with an optional label
              ({type === 'email' ? 'Work, Personal' : 'Cell, Landline, Work'} or your own). The first is the primary.
            </p>
            <div className="checks">
              <label><input type="checkbox" checked={bool('unique')} onChange={(e) => set('unique', e.target.checked)} /> Unique: no two records may share {type === 'email' ? 'an address' : 'a number'}</label>
            </div>
          </>
        )}

        {!locked && type === 'file' && (
          <label className="field">
            <span>Most files per record (empty for no limit)</span>
            <input type="number" min={1} step={1} value={str('max_files')} onChange={(e) => set('max_files', num(e.target.value))} className="input-sm" />
          </label>
        )}

        {!locked && type === 'datetime' && (
          <label className="field">
            <span>Time zone (optional, e.g. America/Toronto)</span>
            <input value={str('timezone')} onChange={(e) => set('timezone', e.target.value)} />
          </label>
        )}

        {(!locked || nameProp) && type === 'calculation' && (
          <>
            {!nameProp && (
              <label className="field">
                <span>Result type</span>
                <Select value={calcType} onChange={(v) => setCalcType(v as typeof calcType)}>
                  {(['number', 'text', 'date', 'datetime'] as const).map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                </Select>
              </label>
            )}
            <label className="field">
              <span>SQL expression (the current record is <code>r</code>)</span>
              <textarea className="mono" rows={6} value={calcSql} onChange={(e) => setCalcSql(e.target.value)} placeholder="coalesce(r.quantity, 0) * coalesce(r.unit_price, 0)" />
            </label>
            {property?.calc_last_error && <div className="error">Last run failed: {property.calc_last_error}</div>}
            <CalcTester object={object} sql={calcSql} outputType={calcType} />
            {calcType === 'text' && !nameProp && (
              <>
                <label className="field">
                  <span>Shown as</span>
                  <Select value={str('display') === 'button' ? 'button' : ''} onChange={(v) => set('display', v || undefined)}>
                    <option value="">Text</option>
                    <option value="button">Button (opens the link)</option>
                  </Select>
                </label>
                {buttonOptions}
              </>
            )}
            {calcType === 'number' && numberOptions}
            {calcType === 'datetime' && (
              <label className="field">
                <span>Time zone (optional)</span>
                <input value={str('timezone')} onChange={(e) => set('timezone', e.target.value)} />
              </label>
            )}
          </>
        )}

        {!locked && type === 'dropdown' && (
          <>
            <div className="checks">
              <label><input type="checkbox" checked={bool('single_value')} onChange={(e) => {
                set('single_value', e.target.checked);
                // multi-choice dropdowns can't show a dot
                if (!e.target.checked && str('color_display') === 'dot') set('color_display', 'pill');
              }} /> One choice per record</label>
              <label><input type="checkbox" checked={bool('allow_user_add')} onChange={(e) => set('allow_user_add', e.target.checked)} /> API writes may add new choices</label>
              <label><input type="checkbox" checked={bool('auto_append_users')} disabled={!!listId} onChange={(e) => set('auto_append_users', e.target.checked)} /> Fill choices with every active user</label>
            </div>
            {bool('single_value') && (
              <label className="field">
                <span>Depends on</span>
                <Select value={str('parent_property')} onChange={(v) => {
                  set('parent_property', v || undefined);
                  // values of the old parent mean nothing under the new one
                  setChoices((cs) => cs.map((c) => ({ ...c, parent_values: [] })));
                }}>
                  <option value="">Nothing</option>
                  {parents.map((s) => <option key={s.api_name} value={s.api_name}>{s.label}</option>)}
                </Select>
              </label>
            )}
            {bool('single_value') && (
              <div className="checks">
                <label>
                  <input type="checkbox" checked={stages} onChange={(e) => setStages(e.target.checked)} /> Stage details: open or closed, and chance of winning per choice
                </label>
                {!stages && property?.dropdown_options?.some(hasDetails) && (
                  <p className="muted small child">Saving clears the stage details these choices have now.</p>
                )}
              </div>
            )}
            <label className="field">
              <span>Default</span>
              <Select value={str('default_value')} onChange={(v) => set('default_value', v)}>
                <option value="">None (the value can be empty)</option>
                {choices.filter((c) => c.existing && c.record_status !== 'archived').map((c) => (
                  <option key={c.api_value} value={c.api_value}>{c.label}: new records start with it, never empty</option>
                ))}
              </Select>
            </label>
            <label className="field">
              <span>Colours</span>
              <Select value={str('color_display') || 'none'} onChange={(v) => set('color_display', v)}>
                <option value="none">None</option>
                {bool('single_value') && <option value="dot">Dot</option>}
                <option value="pill">Pill</option>
              </Select>
            </label>
            <SharedChoices object={object} property={property} listId={listId} setListId={setListId} lists={lists}
              blocked={bool('auto_append_users') ? 'Choices filled with users cannot be shared.' : isCurrency ? 'Currency choices follow Settings > Currencies, so they cannot be shared.' : null} />
            <div className="field">
              <span>Choices</span>
              <div className="choice-list">
                {choices.length === 0 && <div className="muted small">No choices yet.</div>}
                {choices.map((c, i) => (
                  <div key={c.existing?.api_value ?? `new-${i}`} className={`choice-row${c.record_status === 'archived' ? ' archived' : ''}`}>
                    {colored && <ColorPicker value={c.color} onChange={(color) => updateChoice(i, { color })} label={`Colour for ${c.label || 'this choice'}`} />}
                    <input value={c.label} maxLength={63} placeholder="Label" onChange={(e) => updateChoice(i, { label: e.target.value })} aria-label="Choice label" />
                    <input
                      className="mono"
                      value={c.api_value}
                      maxLength={63}
                      placeholder="internal_value"
                      disabled={!!c.existing}
                      onChange={(e) => updateChoice(i, { api_value: e.target.value })}
                      aria-label="Choice internal value"
                    />
                    <button className="icon-btn" onClick={() => moveChoice(i, -1)} disabled={i === 0} aria-label="Move up"><ArrowUp size={14} /></button>
                    <button className="icon-btn" onClick={() => moveChoice(i, 1)} disabled={i === choices.length - 1} aria-label="Move down"><ArrowDown size={14} /></button>
                    {c.existing ? (
                      <button className="btn small" onClick={() => updateChoice(i, { record_status: c.record_status === 'archived' ? 'active' : 'archived' })}>
                        {c.record_status === 'archived' ? 'Unarchive' : 'Archive'}
                      </button>
                    ) : <span className="choice-new muted small">New</span>}
                    <button className="icon-btn" onClick={() => setChoices((cs) => cs.filter((_, j) => j !== i))} aria-label="Remove choice"><Trash2 size={14} /></button>
                    {stages && bool('single_value') && (
                      <div className="choice-details small">
                        <Select
                          value={outcomeOf(c)}
                          aria-label="Stage outcome"
                          onChange={(v) => {
                            const o = v as Outcome;
                            updateChoice(i, { is_closed: o !== 'open', is_won: o === 'won', percent: o === 'won' ? '100' : o === 'lost' ? '0' : '' });
                          }}
                        >
                          <option value="open">Open</option>
                          <option value="won">Closed won</option>
                          <option value="lost">Closed lost</option>
                        </Select>
                        <label>
                          Chance of winning
                          <input
                            type="number" min={0} max={100} step={1} placeholder="--" aria-label="Chance of winning in percent"
                            value={c.is_won ? '100' : c.is_closed ? '0' : c.percent}
                            disabled={c.is_closed}
                            title={c.is_closed ? 'Closed won is always 100%, closed lost always 0%' : undefined}
                            onChange={(e) => updateChoice(i, { percent: e.target.value })}
                          />%
                        </label>
                        {parent && parentChoices.length > 0 && (
                          <span className="choice-parents">
                            <span className="muted">In {parent.label.toLowerCase()}:</span>
                            {parentChoices.map((pc) => (
                              <label key={pc.api_value}>
                                <input
                                  type="checkbox"
                                  checked={c.parent_values.includes(pc.api_value)}
                                  onChange={(e) => updateChoice(i, {
                                    parent_values: e.target.checked ? [...c.parent_values, pc.api_value] : c.parent_values.filter((v) => v !== pc.api_value)
                                  })}
                                /> {pc.label}
                              </label>
                            ))}
                            {c.parent_values.length === 0 && <span className="muted">(none ticked: all)</span>}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div>
                <button className="btn small" onClick={() => setChoices((cs) => [...cs, { api_value: '', label: '', record_status: 'active', auto: true, parent_values: [], is_closed: false, is_won: false, percent: '', color: null }])}>
                  <Plus size={14} /> Add choice
                </button>
              </div>
              {!isNew && (
                <p className="muted small">
                  Archived choices stay on records that have them but can't be picked again. Removing a choice deletes it, which the database refuses while records still use it.
                </p>
              )}
            </div>
          </>
        )}
      </div>
      {error && <div className="error">{error}</div>}
    </Modal>
    {confirmClose && (
      <Modal
        className="discard-confirm"
        title={isNew ? 'Discard this property?' : 'Discard your changes?'}
        onClose={() => setConfirmClose(false)}
        footer={
          <>
            <button className="btn" onClick={() => setConfirmClose(false)} autoFocus>Keep editing</button>
            <button className="btn danger" onClick={onClose}>Discard</button>
          </>
        }
      >
        <p>{isNew ? "The property hasn't been created yet. Closing now loses what you've entered." : 'Closing now loses any changes you haven\'t saved.'}</p>
      </Modal>
    )}
    </>
  );
}

interface CalcResult {
  value: string | null;
  dependencies: { rel_object: string; column_name: string }[];
  ms: number;
}

// Pick a record of the object and run the unsaved expression on it. The API
// applies the same checks as saving, and nothing is written.
// Shared choices: which option list this dropdown follows, and what saving does
function SharedChoices({ object, property, listId, setListId, lists, blocked }: {
  object: string; property: Property | null; listId: string; setListId: (v: string) => void; lists: OptionList[] | null; blocked: string | null;
}) {
  const before = property?.option_list?.id ?? '';
  const list = lists?.find((l) => l.id === listId);
  const others = (list?.members ?? []).filter((m) => !(property && m.object === object && m.property === property.api_name));
  let hint: string | null = null;
  if (blocked && !listId) hint = blocked;
  else if (listId && listId === before) {
    hint = others.length
      ? `Same choices as ${others.map((m) => `${m.object_label} · ${m.property_label}`).join(', ')}. Changing a choice here changes it there too.`
      : 'No other dropdown shares this list yet.';
  } else if (listId) {
    hint = `Saving links this dropdown to ${list?.label ?? 'the list'}: choices with the same internal value become one (the list's label, order and colour win), and its other choices are added to ${others.length ? others.map((m) => `${m.object_label} · ${m.property_label}`).join(', ') : 'the list'}.`;
  } else if (before) {
    hint = 'Saving unlinks this dropdown. It keeps the choices it has now.';
  }
  return (
    <label className="field">
      <span>Shared choices</span>
      <Select value={listId} onChange={setListId} disabled={!!blocked && !listId}>
        <option value="">Only this dropdown</option>
        {(lists ?? []).map((l) => <option key={l.id} value={l.id}>Option list: {l.label}</option>)}
        {listId && !lists?.some((l) => l.id === listId) && <option value={listId}>{property?.option_list?.label ?? 'Option list'}</option>}
      </Select>
      {hint && <p className="muted small shared-list-note">{hint}</p>}
      {!hint && <p className="muted small shared-list-note">Create lists under Settings &gt; Option lists to give dropdowns on different objects the same choices.</p>}
    </label>
  );
}

function CalcTester({ object, sql, outputType }: { object: string; sql: string; outputType: string }) {
  const { objects } = useApp();
  const [record, setRecord] = useState<{ id: string; name: string } | null>(null);
  const [q, setQ] = useState('');
  const [picking, setPicking] = useState(false);
  const [results, setResults] = useState<{ id: string; name: string }[]>([]);
  const [result, setResult] = useState<CalcResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!picking) return;
    const h = setTimeout(async () => {
      try {
        const s = await getSchema(object);
        const res = await api<SearchResult>('QUERY', `/v1/objects/${object}/search`, { query: q.trim() || undefined, limit: 8, properties: nameProperties(s.properties) });
        setResults(res.results.map((r) => ({ id: r.id, name: recordName(r) })));
      } catch (e) {
        setError((e as Error).message);
      }
    }, 250);
    return () => clearTimeout(h);
  }, [picking, q, object]);

  // a stale result would describe different SQL or another record
  useEffect(() => setResult(null), [sql, outputType, record]);

  async function run() {
    if (!record) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await api<CalcResult>('POST', `/v1/schema/${object}/calculations/test`, { calc_sql: sql, calc_output_type: outputType, record_id: record.id }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const objectLabel = (code: string) => objects.find((o) => o.object_type_id === code)?.label_plural ?? code;

  return (
    <div className="calc-test">
      <span className="calc-test-title">Test on a record</span>
      {record && !picking ? (
        <div className="field-row">
          <span className="calc-test-record">{record.name} <span className="muted small">#{record.id}</span></span>
          <button className="btn small" onClick={() => { setPicking(true); setQ(''); }}>Change</button>
          <button className="btn small primary push-right" onClick={run} disabled={busy || !sql.trim()}>{busy ? 'Running…' : 'Run test'}</button>
        </div>
      ) : (
        <div className="calc-test-pick">
          <input type="search" placeholder="Search records" value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setPicking(true)} aria-label="Search records to test on" />
          {picking && (
            <div className="calc-test-results">
              {results.length === 0 && <div className="muted small">No records found.</div>}
              {results.map((r) => (
                <button key={r.id} onClick={() => { setRecord(r); setPicking(false); }}>
                  {r.name} <span className="muted small">#{r.id}</span>
                </button>
              ))}
            </div>
          )}
          {record && picking && <button className="btn small" onClick={() => setPicking(false)}>Cancel</button>}
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {result && (
        <div className="calc-test-result">
          <div>
            Result: {result.value === null ? <span className="muted">empty (null)</span> : <code>{result.value}</code>}
            <span className="muted small"> · {result.ms} ms</span>
          </div>
          {result.dependencies.length > 0 && (
            <div className="muted small">
              Reads: {result.dependencies.map((d) => `${objectLabel(d.rel_object)}${d.column_name === '*' ? '' : `.${d.column_name}`}`).join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
