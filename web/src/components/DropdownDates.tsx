import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, type Property } from '../lib/api';
import { friendlyDate } from '../lib/date-format';
import { useLiveVersion } from '../lib/live';
import { useApp } from '../lib/app-context';
import { DatePicker } from './DatePicker';
import { Loading } from './Loading';
import { Select } from './Select';

// When a record's dropdown was set to each value (migration 0248), above its
// history. With the "Correct dropdown dates" permission the dates can be
// corrected: change one, remove one, add one. The value the record has now
// always stays, as the newest.

interface Period { value: string; label: string; from: string | null; to: string | null }
export interface DropdownDatesData { property: string; label: string; single_value: boolean; can_correct: boolean; periods: Period[] }

// from and to are ISO times (empty: not known, or none). own: this row has an
// end of its own; without it the row ends when the next one starts.
interface Row { key: number; value: string; from: string; to: string; own: boolean; current: boolean }

const toLocal = (iso: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const toIso = (local: string): string => (local ? new Date(local).toISOString() : '');

let nextKey = 0;
export function rowsOf(d: DropdownDatesData): Row[] {
  return d.periods.map((p, i) => ({
    key: ++nextKey, value: p.value, from: p.from ?? '', to: p.to ?? '', current: p.to === null,
    own: p.to !== null && (!d.single_value || d.periods[i + 1]?.from !== p.to)
  }));
}

export const periodsToSend = (rows: Row[]) => rows.map((r) => ({ value: r.value, from: r.from || null, ...(r.own && r.to ? { to: r.to } : {}) }));

export function DropdownDates({ object, id, property, renderValue, onDirty }: {
  object: string; id: string; property: Property; renderValue: (value: string) => ReactNode; onDirty: (dirty: boolean) => void;
}) {
  const { toast } = useApp();
  const [data, setData] = useState<DropdownDatesData | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const started = useRef('');
  const version = useLiveVersion(object, id);
  const url = `/v1/objects/${object}/${encodeURIComponent(id)}/dropdown-dates`;

  useEffect(() => {
    let live = true;
    api<{ results: DropdownDatesData[] }>('GET', `${url}?property=${encodeURIComponent(property.api_name)}`)
      .then((r) => { if (live) setData(r.results[0] ?? null); })
      .catch((e) => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [url, property.api_name, version]);

  const dirty = rows !== null && JSON.stringify(periodsToSend(rows)) !== started.current;
  const tell = useRef(onDirty);
  tell.current = onDirty;
  useEffect(() => { tell.current(dirty); }, [dirty]);

  const start = () => {
    const r = rowsOf(data!);
    started.current = JSON.stringify(periodsToSend(r));
    setError(null);
    setRows(r);
  };
  const change = (key: number, patch: Partial<Row>) => {
    setError(null);
    setRows((list) => list!.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  const add = () => {
    setError(null);
    const row: Row = { key: ++nextKey, value: '', from: '', to: '', own: !data!.single_value, current: false };
    setRows((list) => {
      // before the value the record has now
      const at = list!.findIndex((r) => r.current);
      return at < 0 ? [...list!, { ...row, own: true }] : [...list!.slice(0, at), row, ...list!.slice(at)];
    });
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      setData(await api<DropdownDatesData>('PUT', `${url}/${encodeURIComponent(property.api_name)}`, { periods: periodsToSend(rows!) }));
      setRows(null);
      toast('Dates corrected');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!data) return error ? <div className="error">{error}</div> : <Loading />;
  if (!rows && data.periods.length === 0) return null;
  const incomplete = !!rows?.some((r) => !r.value || (!r.current && !r.from && !r.to));
  const options = property.dropdown_options ?? [];
  return (
    <section className="dropdown-dates" aria-label={`${property.label} dates`}>
      <div className="dropdown-dates-head">
        <h3>Dates</h3>
        {data.can_correct && !rows && <button type="button" className="btn small" onClick={start}>Correct dates</button>}
      </div>
      {!rows ? (
        <ul className="dropdown-dates-list">
          {data.periods.map((p, i) => (
            <li key={i}>
              <span className="change-value">{renderValue(p.value)}</span>
              <span className="muted">
                {p.from ? friendlyDate(p.from, true) : 'Start not known'} to {p.to ? friendlyDate(p.to, true) : 'now'}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <p className="muted small">
            Reports use these dates. The changes below stay as they happened. {data.single_value ? 'Each value ends when the next one starts.' : ''}
          </p>
          <ul className="dropdown-dates-list editing">
            {rows.map((r) => (
              <li key={r.key}>
                {r.current ? <span className="change-value">{renderValue(r.value)}</span> : (
                  <Select value={r.value} onChange={(v) => change(r.key, { value: v })} aria-label="Value">
                    <option value="">Choose a value</option>
                    {options.map((o) => <option key={o.api_value} value={o.api_value}>{o.label}</option>)}
                    {r.value && !options.some((o) => o.api_value === r.value) && <option value={r.value}>{r.value}</option>}
                  </Select>
                )}
                {/* a date nobody touched keeps its seconds: only a real change replaces it */}
                <DatePicker value={toLocal(r.from)} withTime ariaLabel="From" onChange={(v) => { if (v !== toLocal(r.from)) change(r.key, { from: toIso(v) }); }} />
                {r.own && <span className="muted">to</span>}
                {r.own && <DatePicker value={toLocal(r.to)} withTime ariaLabel="To" onChange={(v) => { if (v !== toLocal(r.to)) change(r.key, { to: toIso(v) }); }} />}
                {r.current ? <span className="muted dropdown-dates-now">Now</span> : (
                  <button type="button" className="icon-btn" onClick={() => { setError(null); setRows((list) => list!.filter((x) => x.key !== r.key)); }} aria-label="Remove" title="Remove"><Trash2 size={15} /></button>
                )}
              </li>
            ))}
          </ul>
          <div className="dropdown-dates-actions">
            <button type="button" className="btn small" onClick={add}><Plus size={14} /> Add a date</button>
            <span className="push-right" />
            <button type="button" className="btn small" onClick={() => { setRows(null); setError(null); }} disabled={saving}>Cancel</button>
            <button type="button" className="btn small primary" onClick={() => void save()} disabled={!dirty || incomplete || saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </>
      )}
      {error && <div className="error" role="alert">{error}</div>}
    </section>
  );
}
