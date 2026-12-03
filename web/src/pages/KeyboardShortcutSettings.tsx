import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Keyboard, Plus } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from '../components/confirm';
import { SaveHint } from '../components/SaveHint';
import { Select } from '../components/Select';
import { useDirty } from '../lib/use-dirty';
import { EditPanel, EmptyState, SettingsPage, StatusPill, TableSkeleton } from '../components/settings';
import {
  altCombo, clearKeyboardShortcutCache, keyCaps, keyOf, keysProblem, shortcutPlaces, targetProblem, type KeyboardShortcut
} from '../lib/keyboard-shortcuts';
import '../settings-access.css';

// Settings > Keyboard shortcuts: keys people pick to open a CRM page or a web
// address (api/src/keyboard-shortcuts.ts). Everyone adds their own; Super
// Admins can also share one with everyone. One of yours with a shared one's
// keys replaces it for you. ShortcutsHost (the "?" sheet) runs them, and its
// "Add a shortcut for this page" opens this page with ?new=1&target=<path>&label=<title>.

const CUSTOM = '__custom';

interface Draft {
  id: string | null;
  keys: string;
  label: string;
  target: string;
  shared: boolean;
}

function Caps({ keys }: { keys: string }) {
  return (
    <span className="key-caps">
      {keyCaps(keys).map((k, i) => (k === 'then' ? <span key={i} className="muted small"> then </span> : <kbd key={i}>{k}</kbd>))}
    </span>
  );
}

// A box that records the keys pressed in it: Alt (Option) with a letter or
// digit, or two letters or digits one after the other. Tab and Escape still
// move on; Backspace clears it.
function KeyCapture({ value, onChange, describedBy, invalid }: { value: string; onChange: (keys: string) => void; describedBy?: string; invalid?: boolean }) {
  const [first, setFirst] = useState<string | null>(null);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Tab' || e.key === 'Escape' || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    if (e.key === 'Backspace' || e.key === 'Delete') {
      setFirst(null);
      onChange('');
      return;
    }
    if (e.altKey) {
      const combo = altCombo(e);
      if (combo) { setFirst(null); onChange(combo); }
      return;
    }
    const k = e.shiftKey ? null : keyOf(e);
    if (!k) return;
    if (first) {
      setFirst(null);
      onChange(`${first} ${k}`);
    } else {
      setFirst(k);
    }
  };
  return (
    <button type="button" className="key-capture" onKeyDown={onKeyDown} onBlur={() => setFirst(null)}
      aria-describedby={describedBy} aria-invalid={invalid} aria-label={value ? `Keys: ${keyCaps(value).join(' ')}. Press new keys to change them` : 'Press the keys for this shortcut'}>
      {first ? <><kbd>{first.toUpperCase()}</kbd><span className="muted small"> then …</span></>
        : value ? <Caps keys={value} />
        : <span className="muted">Click here and press the keys</span>}
    </button>
  );
}

export function KeyboardShortcutSettings() {
  const { me, nav, navCanEdit, objects, objectByName, customViews, toast } = useApp();
  const [params, setParams] = useSearchParams();
  const [list, setList] = useState<KeyboardShortcut[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [labelTouched, setLabelTouched] = useState(false);
  const [custom, setCustom] = useState(false);
  const [busy, setBusy] = useState(false);
  const canAdd = !!me.user || me.is_admin;
  const places = useMemo(() => shortcutPlaces({ me, nav, navCanEdit, objects, objectByName, customViews }), [me, nav, navCanEdit, objects, objectByName, customViews]);
  const placeLabel = (t: string) => places.find((p) => p.value === t)?.label;

  const load = () => api<{ results: KeyboardShortcut[] }>('GET', '/v1/keyboard-shortcuts')
    .then((r) => { setList(r.results); setError(null); })
    .catch((e: Error) => setError(e.message));
  useEffect(() => { void load(); }, []);

  function start(d: Draft) {
    setDraft(d);
    setLabelTouched(!!d.id || !!d.label);
    setCustom(!!d.target && !places.some((p) => p.value === d.target));
    setError(null);
  }

  // "Add a shortcut for this page" in the "?" sheet: ?new=1&target=<path>&label=<the page's title>
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || params.get('new') !== '1' || !canAdd || places.length === 0) return;
    opened.current = true;
    const target = params.get('target') ?? '';
    const ok = target && !targetProblem(target) && target.startsWith('/');
    const label = ok ? placeLabel(target) ?? (params.get('label') ?? '').slice(0, 100) : '';
    start({ id: null, keys: '', label, target: ok ? target : '', shared: false });
    setParams((p) => { p.delete('new'); p.delete('target'); p.delete('label'); return p; }, { replace: true });
  }, [params, places]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(d: Draft) {
    setBusy(true);
    setError(null);
    try {
      const body = { keys: d.keys, label: d.label, target: d.target.trim(), ...(me.is_admin ? { shared: d.shared } : {}) };
      if (d.id) await api('PATCH', `/v1/keyboard-shortcuts/${d.id}`, body);
      else await api('POST', '/v1/keyboard-shortcuts', body);
      clearKeyboardShortcutCache();
      setDraft(null);
      toast(d.id ? 'Shortcut saved' : 'Shortcut created');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(s: KeyboardShortcut) {
    if (!(await confirmDialog(`${keyCaps(s.keys).join(' ')} will no longer open ${s.label}${s.shared ? ' for anyone' : ''}.`, { title: `Delete "${s.label}"?`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api('DELETE', `/v1/keyboard-shortcuts/${s.id}`);
      clearKeyboardShortcutCache();
      toast('Shortcut deleted');
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const d = draft;
  const { dirty } = useDirty(d, d ? d.id ?? 'new' : null);
  const mineKeys = new Set(list?.filter((s) => !s.shared).map((s) => s.keys));
  // another of the same kind already has these keys (the API refuses it too)
  const clash = d && d.keys ? list?.find((s) => s.id !== d.id && s.keys === d.keys && s.shared === d.shared) : undefined;
  const keysError = d ? keysProblem(d.keys) ?? (clash ? `Already used by "${clash.label}".` : null) : null;
  const targetError = d ? targetProblem(d.target) : null;
  const newDraft = (): Draft => ({ id: null, keys: '', label: '', target: '', shared: !me.user });

  const table = (rows: KeyboardShortcut[]) => (
    <div className="access-table pin-ends">
      <table className="grid">
        <thead>
          <tr><th>Keys</th><th>Name</th><th>Opens</th><th>Who has it</th><th aria-label="Actions" /></tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td style={{ whiteSpace: 'nowrap' }}><Caps keys={s.keys} /></td>
              <td className="primary-cell wrap">
                {s.label}
                {s.shared && mineKeys.has(s.keys) && <> <StatusPill tone="off">Replaced by yours</StatusPill></>}
              </td>
              <td className="muted wrap">{placeLabel(s.target) ?? <code>{s.target}</code>}</td>
              <td className="muted">{s.shared ? 'Everyone' : 'Only you'}</td>
              <td className="row-actions">
                {s.can_edit && (
                  <span className="row-actions-inner">
                    <button className="btn small ghost" onClick={() => start({ id: s.id, keys: s.keys, label: s.label, target: s.target, shared: s.shared })}>Edit</button>
                    <button className="btn small ghost danger-text" onClick={() => remove(s)}>Delete</button>
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <SettingsPage
      className="wide"
      title="Keyboard shortcuts"
      description={<>
        Your own keys for the places you open most. Press Alt (Option on a Mac) with a letter or digit, or two letters one after the other,
        like <kbd>G</kbd> then <kbd>D</kbd>. They work anywhere outside a text box; press <kbd>?</kbd> to see them all.
        {me.is_admin && ' As a Super Admin you can also share a shortcut with everyone.'}
      </>}
      actions={!d && canAdd && <button className="btn primary" onClick={() => start(newDraft())}><Plus size={14} /> Create shortcut</button>}
    >
      {error && <div className="error">{error}</div>}
      {d && (
        <EditPanel
          title={d.id ? `Edit "${d.label}"` : 'New shortcut'}
          onSubmit={() => save(d)}
          footer={<>
            <SaveHint missing={[!d.keys && 'the keys', !d.target.trim() && 'what it opens', !d.label.trim() && 'a name']} />
            <button className="btn" type="button" onClick={() => setDraft(null)}>Cancel</button>
            <button className="btn primary" type="submit"
              disabled={busy || !d.keys || !!keysError || !d.target.trim() || !!targetError || !d.label.trim() || (!!d.id && !dirty)}>
              {d.id ? 'Save' : 'Create shortcut'}
            </button>
          </>}
        >
          <div className="field-row">
            <label>Keys
              <KeyCapture value={d.keys} onChange={(keys) => setDraft({ ...d, keys })} describedBy="shortcut-keys-error" invalid={!!keysError} />
              {keysError && <span id="shortcut-keys-error" className="field-error" role="alert">{keysError}</span>}
            </label>
            <label>Opens
              <Select value={custom ? CUSTOM : d.target} placeholder="Pick a page"
                options={[...places, { value: CUSTOM, label: 'Another page or web address…' }]}
                onChange={(v) => {
                  if (v === CUSTOM) { setCustom(true); setDraft({ ...d, target: '' }); return; }
                  setCustom(false);
                  setDraft({ ...d, target: v, label: labelTouched ? d.label : placeLabel(v) ?? d.label });
                }} />
            </label>
          </div>
          {custom && (
            <label>Address
              <input value={d.target} maxLength={2000} placeholder="/objects/deals?view=12 or https://example.com" aria-invalid={!!targetError}
                aria-describedby="shortcut-target-error" onChange={(e) => setDraft({ ...d, target: e.target.value })} />
              {targetError
                ? <span id="shortcut-target-error" className="field-error" role="alert">{targetError}</span>
                : <span className="muted small">A CRM page opens here; a web address opens in a new tab. Copy a CRM page's address from after the site name, starting with /.</span>}
            </label>
          )}
          <div className="field-row">
            <label>Name
              <input value={d.label} maxLength={100} placeholder="Open deals"
                onChange={(e) => { setLabelTouched(true); setDraft({ ...d, label: e.target.value }); }} />
            </label>
            {me.is_admin && (
              <label className="check" title="Off: only you have this shortcut">
                <input type="checkbox" checked={d.shared} disabled={!me.user} onChange={(e) => setDraft({ ...d, shared: e.target.checked })} /> Shared with everyone
              </label>
            )}
          </div>
        </EditPanel>
      )}
      {!list && !error && <TableSkeleton rows={3} />}
      {list && list.length === 0 && !d && (
        <EmptyState icon={<Keyboard size={18} />} title="No shortcuts yet" action={canAdd ? <button className="btn primary" onClick={() => start(newDraft())}>Create shortcut</button> : undefined}>
          Pick keys for a page you open often, like <kbd>G</kbd> then <kbd>D</kbd> for your deals.
        </EmptyState>
      )}
      {list && list.length > 0 && table(list)}
    </SettingsPage>
  );
}
