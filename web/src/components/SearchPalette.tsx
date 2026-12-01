import { FRESH_TRAIL } from '../lib/trail';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { useIsMobile } from '../lib/use-mobile';
import { useLockPageScroll } from '../lib/pin-editor';
import { useApp } from '../lib/app-context';
import { api, getSchema, type SearchResult } from '../lib/api';
import { nameProperties, objectIcon, recordName } from '../lib/display';

// Searches the objects people look things up in most, five results each.
// a chip picked: this many of that object's matches
const ONLY_LIMIT = 50;
const SEARCHED = ['contacts', 'companies', 'deals', 'tickets', 'products', 'orders', 'invoices', 'quotes', 'services'];

export function SearchPalette({ onClose }: { onClose: () => void }) {
  // on a phone the page behind holds still
  useLockPageScroll(useIsMobile());
  const { objects, objectByName } = useApp();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ object: string; result: SearchResult }[]>([]);
  const [busy, setBusy] = useState(false);
  // a chip under the search box: only that object's matches, more of them
  const [only, setOnly] = useState<string | null>(null);
  const [onlyResult, setOnlyResult] = useState<SearchResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setBusy(true);
    const handle = setTimeout(async () => {
      const searchable = [...SEARCHED.filter((o) => objectByName.has(o)), ...objects.filter((o) => o.kind === 'custom').map((o) => o.api_name)];
      const found = await Promise.all(
        searchable.map(async (object) => {
          try {
            const schema = await getSchema(object);
            const result = await api<SearchResult>('QUERY', `/v1/objects/${object}/search`, {
              query, limit: 5, properties: nameProperties(schema.properties)
            });
            return { object, result };
          } catch {
            return { object, result: { total: 0, results: [], next: null } };
          }
        })
      );
      if (!cancelled) {
        setResults(found.filter((f) => f.result.total > 0));
        setBusy(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [q, objects, objectByName]);

  // the chosen object no longer has matches (the query changed): back to all
  useEffect(() => {
    if (only && !results.some((r) => r.object === only)) setOnly(null);
  }, [results, only]);

  useEffect(() => {
    setOnlyResult(null);
    const query = q.trim();
    if (!only || query.length < 2) return;
    let cancelled = false;
    void (async () => {
      try {
        const schema = await getSchema(only);
        const result = await api<SearchResult>('QUERY', `/v1/objects/${only}/search`, {
          query, limit: ONLY_LIMIT, properties: nameProperties(schema.properties)
        });
        if (!cancelled) setOnlyResult(result);
      } catch {
        // the five from the all-objects search stay on screen
      }
    })();
    return () => { cancelled = true; };
  }, [only, q]);

  const shown = only
    ? results.filter((r) => r.object === only).map((r) => ({ ...r, result: onlyResult ?? r.result }))
    : results;

  function go(path: string) {
    onClose();
    navigate(path, { state: FRESH_TRAIL });
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Search size={18} />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search records" />
          <button className="palette-cancel" onClick={onClose}>Cancel</button>
        </div>
        {/* one chip per object that has matches (none for a single object: nothing to choose) */}
        {results.length > 1 && (
          <div className="palette-chips" role="tablist" aria-label="Search in">
            <button type="button" role="tab" aria-selected={!only} className={`palette-chip${!only ? ' on' : ''}`} onClick={() => setOnly(null)}>All</button>
            {results.map(({ object, result }) => (
              <button key={object} type="button" role="tab" aria-selected={only === object} className={`palette-chip${only === object ? ' on' : ''}`}
                onClick={() => setOnly(only === object ? null : object)}>
                {objectByName.get(object)?.label_plural ?? object} <span className="palette-chip-count">{result.total.toLocaleString()}</span>
              </button>
            ))}
          </div>
        )}
        <div className="palette-results">
          {q.trim().length < 2 && <div className="muted pad">Type at least 2 characters.</div>}
          {q.trim().length >= 2 && !busy && results.length === 0 && <div className="muted pad">No matches.</div>}
          {shown.map(({ object, result }) => {
            const Icon = objectIcon(object);
            return (
              <div key={object} className="palette-group">
                <div className="palette-group-head">
                  {objectByName.get(object)?.label_plural} <span className="muted">{result.total.toLocaleString()}</span>
                </div>
                {result.results.map((r) => (
                  <button key={r.id} className="palette-row" onClick={() => go(`/objects/${object}/${r.id}`)}>
                    <Icon size={16} strokeWidth={1.75} />
                    <span>{recordName(r)}</span>
                  </button>
                ))}
                {result.total > result.results.length && (
                  <button className="palette-more" onClick={() => go(`/objects/${object}?s=${encodeURIComponent(q.trim())}`)}>
                    See all {result.total.toLocaleString()}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
