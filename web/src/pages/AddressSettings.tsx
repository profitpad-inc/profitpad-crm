import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { api, getSchema, type ObjectDef, type Property } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from '../components/confirm';
import { EmptyState, SaveBar, SavedSecret, SettingRow, SettingsPage, SettingsSection, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';
import { reloadAddressConfig, type AddressGroup, type GroupPart } from '../components/AddressInput';
import { SANDBOX_LOCKED, useSandbox } from '../lib/sandbox';
import '../settings-access.css';
import '../components/email-composer.css';

// Settings → Google Maps (admins; the page's address is still
// /settings/address-autocomplete): the Google Maps API key, the territory
// map's browser key and Map ID, and the
// address groups whose street box suggests addresses (api/src/address.ts).
// The key is stored sealed and never shown again, only its last four
// characters.

interface State {
  enabled: boolean;
  has_key: boolean;
  key_unreadable: boolean;
  key_hint: string | null;
  countries: string[];
  groups: AddressGroup[];
  using_defaults: boolean;
  default_groups: AddressGroup[];
  can_store_secrets: boolean;
  maps_browser_key: string | null;
  maps_map_id: string | null;
}

interface Draft { enabled: boolean; countries: string[]; groups: AddressGroup[]; defaults: boolean; mapsKey: string; mapId: string }

const PARTS: { key: GroupPart; label: string; choice?: boolean }[] = [
  { key: 'street_1', label: 'Street (suggests addresses)' },
  { key: 'street_2', label: 'Street 2 (unit, suite)' },
  { key: 'city', label: 'City' },
  { key: 'province', label: 'State/Province', choice: true },
  { key: 'postal_code', label: 'Zip/Postal code' },
  { key: 'county', label: 'County (optional)' },
  { key: 'country', label: 'Country', choice: true }
];

const draftOf = (s: State): Draft => ({ enabled: s.enabled, countries: s.countries, groups: s.groups, defaults: s.using_defaults, mapsKey: s.maps_browser_key ?? '', mapId: s.maps_map_id ?? '' });
const countryList = (text: string) => text.split(/[\s,;]+/).map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c));
const MAX_COUNTRIES = 15;
const sameGroups = (a: AddressGroup[], b: AddressGroup[]) => JSON.stringify(a) === JSON.stringify(b);

// properties that can hold a part: text for all, single-value dropdowns for province and country
function fits(p: Property, choice: boolean): boolean {
  if (p.record_status !== 'active' || p.is_base || p.read_only) return false;
  if (p.type === 'text') return p.options.display !== 'phone' && p.options.display !== 'html' && p.options.display !== 'code';
  return choice && p.type === 'dropdown' && p.options.single_value === true;
}

export function AddressSettings() {
  const { toast, objects } = useApp();
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [schemas, setSchemas] = useState<Record<string, ObjectDef>>({});
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useSandbox();

  useEffect(() => {
    api<State>('GET', '/v1/address/settings')
      .then((s) => { setState(s); setDraft(draftOf(s)); })
      .catch((err) => setError((err as Error).message));
  }, []);

  // property lists for the objects the groups use
  const used = [...new Set(draft?.groups.map((g) => g.object).filter(Boolean) ?? [])];
  useEffect(() => {
    for (const o of used) {
      if (schemas[o]) continue;
      getSchema(o).then((s) => setSchemas((m) => ({ ...m, [o]: s }))).catch(() => undefined);
    }
  }, [used.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  async function put(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      const s = await api<State>('PUT', '/v1/address/settings', body);
      setState(s);
      setDraft(draftOf(s));
      setKey('');
      setReplacing(false);
      reloadAddressConfig();
      toast(done);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeKey() {
    if (await confirmDialog('Address boxes stop suggesting addresses until a new key is saved. Remove the Google Maps API key?', { title: 'Remove key', confirmLabel: 'Remove key', danger: true })) put({ google_key: null }, 'API key removed. Street boxes no longer suggest addresses.');
  }

  const description = 'Address boxes suggest places from Google Maps as people type. Picking a street fills in the rest of the address. The city, state or province, postal code and country boxes suggest places of their own kind, or any address when you type one. Picking a place fills in what it knows at its level and broader: an address fills everything, a postal code the state or province and the country. Street 2 stays a plain box.';
  if (!state || !draft) {
    return <SettingsPage title="Google Maps" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={3} />}</SettingsPage>;
  }

  const dirty = draft.enabled !== state.enabled
    || draft.countries.join(',') !== state.countries.join(',')
    || draft.defaults !== state.using_defaults
    || draft.mapsKey.trim() !== (state.maps_browser_key ?? '')
    || draft.mapId.trim() !== (state.maps_map_id ?? '')
    || (!draft.defaults && !sameGroups(draft.groups, state.groups));

  const setGroup = (i: number, g: AddressGroup) => setDraft({ ...draft, defaults: false, groups: draft.groups.map((x, j) => (j === i ? g : x)) });
  const save = () => put({
    enabled: draft.enabled,
    countries: draft.countries,
    groups: draft.defaults ? null : draft.groups,
    maps_browser_key: draft.mapsKey.trim(),
    maps_map_id: draft.mapId.trim()
  }, 'Google Maps settings saved.');

  return (
    <SettingsPage title="Google Maps" description={description}>
      <SettingsSection title="Google Maps" description="Suggestions come from Google Places, billed to your own Google Cloud account. Create a key in the Google Cloud console with Places API (New) turned on. The key is used from this CRM's server, so restrict it by API (Places API (New)) rather than by website.">
        <SettingRow
          label="Google Maps API key"
          htmlFor="google-key"
          hint={locked ? SANDBOX_LOCKED : state.has_key ? 'Stored encrypted. It is never shown again, only its last four characters.' : 'Checked with Google before it is saved, then stored encrypted.'}
        >
          {state.key_unreadable && <div className="error">The saved key can't be opened on this server (its encryption key changed). Save the API key again.</div>}
          {!state.can_store_secrets ? (
            <div className="callout warn">This server can't store secrets yet (MASTER_ENCRYPTION_KEY is not set).</div>
          ) : (
            state.has_key && !replacing ? (
              <SavedSecret noun="Key" last={state.key_hint} busy={busy} locked={locked} onReplace={() => setReplacing(true)} onRemove={removeKey} />
            ) : (
              replacing ? (
                <>
                  <input
                    id="google-key"
                    type="password"
                    autoComplete="off"
                    autoFocus={replacing}
                    placeholder={state.has_key ? 'Paste the new key' : 'AIza...'}
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                  <div className="key-row">
                    <button className="btn primary" disabled={busy || !key.trim()} onClick={() => put({ google_key: key.trim() }, 'API key saved.')}>
                      {busy ? 'Checking…' : state.has_key ? 'Replace key' : 'Save key'}
                    </button>
                    <button className="btn ghost" disabled={busy} onClick={() => { setReplacing(false); setKey(''); }}>Cancel</button>
                  </div>
                </>
              ) : (
                <div className="key-row">
                  <input
                    id="google-key"
                    type="password"
                    autoComplete="off"
                    autoFocus={replacing}
                    placeholder={state.has_key ? 'Paste the new key' : 'AIza...'}
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                  <button className="btn primary" disabled={busy || !key.trim()} onClick={() => put({ google_key: key.trim() }, 'API key saved.')}>
                    {busy ? 'Checking…' : state.has_key ? 'Replace key' : 'Save key'}
                  </button>
                </div>
              )
            )
          )}
        </SettingRow>
        <SettingRow label="Suggest addresses" hint={locked ? SANDBOX_LOCKED : state.has_key ? 'Turn off to stop suggestions without removing the key.' : 'Add a key first.'}>
          <label><input type="checkbox" role="switch" checked={draft.enabled} disabled={locked} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> {draft.enabled ? 'On' : 'Off'}</label>
        </SettingRow>
        <SettingRow label="Countries" htmlFor="address-countries" hint="2-letter country codes (up to 15). Each code becomes a pill as you type it. Leave empty to suggest addresses anywhere.">
          <CountryChips id="address-countries" value={draft.countries} onChange={(countries) => setDraft({ ...draft, countries })} />
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title="Address groups"
        description="Each group is one address on one object, shown and edited as one Address field on record pages, tables and forms: the street property that suggests addresses, and the properties a picked address fills. Leave a part empty to skip it."
        actions={
          <>
            {!draft.defaults && (
              <button className="btn" onClick={() => setDraft({ ...draft, defaults: true, groups: state.default_groups })}>Use the defaults</button>
            )}
            <button className="btn" onClick={() => setDraft({ ...draft, defaults: false, groups: [...draft.groups, { object: '', street_1: '' }] })}>
              <Plus size={16} /> Add address group
            </button>
          </>
        }
      >
        {draft.defaults && <p className="muted small">Using the defaults: Street 1 on contacts and companies.</p>}
        {draft.groups.length === 0 ? (
          <EmptyState
            compact
            title="No address groups"
            action={<button className="btn" onClick={() => setDraft({ ...draft, defaults: false, groups: [{ object: '', street_1: '' }] })}><Plus size={16} /> Add address group</button>}
          >
            The street boxes that suggest addresses will appear here. Until you add one, no street box suggests addresses.
          </EmptyState>
        ) : (
          <div className="address-groups">
            {draft.groups.map((g, i) => {
              const schema = g.object ? schemas[g.object] : undefined;
              return (
                <div key={i} className="address-group">
                  <div className="address-group-head">
                    <label className="field">
                      <span>Object</span>
                      <Select
                        value={g.object}
                        onChange={(v) => setGroup(i, { object: v, street_1: '' })}
                        options={[{ value: '', label: 'Choose an object' }, ...objects.map((o) => ({ value: o.api_name, label: o.label_plural }))]}
                      />
                    </label>
                    {g.object && (
                      <label className="field">
                        <span>Name</span>
                        <input value={g.label ?? ''} placeholder="Address" maxLength={60} aria-label="Name of this address"
                          onChange={(e) => setGroup(i, { ...g, label: e.target.value || undefined })} />
                      </label>
                    )}
                    <button className="btn ghost icon" aria-label="Remove this address group" title="Remove" onClick={() => setDraft({ ...draft, defaults: false, groups: draft.groups.filter((_, j) => j !== i) })}>
                      <Trash2 size={16} />
                    </button>
                  </div>
                  {g.object && (
                    <div className="address-group-parts">
                      {PARTS.map((part) => {
                        const props = (schema?.properties ?? []).filter((p) => fits(p, !!part.choice) && (part.key !== 'street_1' || p.type === 'text'));
                        return (
                          <label key={part.key} className="field">
                            <span>{part.label}</span>
                            <Select
                              value={g[part.key] ?? ''}
                              onChange={(v) => setGroup(i, { ...g, [part.key]: v || undefined })}
                              options={[
                                { value: '', label: part.key === 'street_1' ? 'Choose a property' : 'None' },
                                ...props.map((p) => ({ value: p.api_name, label: p.label }))
                              ]}
                            />
                            {g[part.key] && <code className="address-part-name">{g[part.key]}</code>}
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        title="Territory map"
        description="Settings > Territories > Map draws zip codes and counties on a Google map. That needs a second key, one the browser loads the map with: turn on Maps JavaScript API for it and restrict it to this CRM's web address (HTTP referrers). It also needs a Map ID (Google Cloud > Map Management, type JavaScript, Vector) whose map style has the Postal code and Administrative area level 2 boundary layers switched on. Finding where zips are uses the API key above, which needs Geocoding API turned on."
      >
        <SettingRow label="Browser key" htmlFor="maps-browser-key" hint={locked ? SANDBOX_LOCKED : 'Restricted by website, so it is not a secret: every browser that opens the map sees it.'}>
          <input id="maps-browser-key" className="mono" autoComplete="off" disabled={locked} value={draft.mapsKey} placeholder="AIza..." onChange={(e) => setDraft({ ...draft, mapsKey: e.target.value })} />
        </SettingRow>
        <SettingRow label="Map ID" htmlFor="maps-map-id" hint={locked ? SANDBOX_LOCKED : undefined}>
          <input id="maps-map-id" className="mono" autoComplete="off" disabled={locked} value={draft.mapId} onChange={(e) => setDraft({ ...draft, mapId: e.target.value })} />
        </SettingRow>
      </SettingsSection>

      <SaveBar dirty={dirty} error={error}>
        <button className="btn" disabled={!dirty || busy} onClick={() => setDraft(draftOf(state))}>Discard</button>
        <button className="btn primary" disabled={!dirty || busy} onClick={save}>Save</button>
      </SaveBar>
    </SettingsPage>
  );
}

// Country codes as pills, like the email To box: two letters make a pill,
// comma, space, Enter or leaving the box also add one, Backspace removes the last.
function CountryChips({ id, value, onChange }: { id: string; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const full = value.length >= MAX_COUNTRIES;

  const add = (raw: string) => {
    const next = [...value];
    for (const c of countryList(raw)) if (!next.includes(c) && next.length < MAX_COUNTRIES) next.push(c);
    if (next.length !== value.length) onChange(next);
    setText('');
  };

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === ',' || e.key === ';' || e.key === ' ') {
      e.preventDefault();
      if (text.trim()) add(text);
      return;
    }
    if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
  }

  return (
    <div className="country-chips" onClick={() => input.current?.focus()}>
      {value.map((c) => (
        <span key={c} className="ec-chip">
          {c}
          <button type="button" aria-label={`Remove ${c}`} onClick={(e) => { e.stopPropagation(); onChange(value.filter((x) => x !== c)); }}><X size={12} /></button>
        </span>
      ))}
      {!full && (
        <input ref={input} id={id} type="text" autoComplete="off" value={text} maxLength={40}
          placeholder={value.length ? '' : 'Anywhere'}
          onChange={(e) => {
            const t = e.target.value;
            // two letters alone are a whole code: make the pill now
            if (/^[a-zA-Z]{2}$/.test(t.trim()) || /[\s,;]/.test(t)) add(t);
            else setText(t.replace(/[^a-zA-Z]/g, ''));
          }}
          onKeyDown={onKey}
          onBlur={() => { if (text.trim()) add(text); }} />
      )}
    </div>
  );
}
