import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api, getSchema, type CrmRecord, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { nameProperties, recordName } from '../lib/display';
import { Modal } from './ui';
import { Select } from './Select';
import { Loading } from './Loading';

// The triggers that enroll records (record and criteria triggers), with their
// index in the published config and their sentence.
export interface EnrollTrigger { index: number; object: string; label: string }

// Publish on an automation that is not on: publishing alone runs nothing, so
// ask whether to turn it on too, and say what turning on does and does not do.
export function PublishDialog({ scopesAdded, triggers, enrolls, busy, onPublish, onClose }: {
  scopesAdded: string[]; triggers: string[]; enrolls: boolean; busy: boolean;
  onPublish: (turnOn: boolean) => void; onClose: () => void;
}) {
  return (
    <Modal title="Publish the draft?" onClose={onClose} className="publish-dialog"
      footer={<>
        <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn" onClick={() => onPublish(false)} disabled={busy}>Publish, leave off</button>
        <button className="btn primary" onClick={() => onPublish(true)} disabled={busy} autoFocus>Publish and turn on</button>
      </>}>
      <p className="confirm-message">
        The draft becomes the running version.{scopesAdded.length ? ` It adds these scopes: ${scopesAdded.join(', ')}.` : ''}
      </p>
      <div className="publish-live">
        <h4>Turn it on now?</h4>
        <p>This automation is off, so publishing alone runs nothing. Once it's on, its triggers start runs:</p>
        <ul>{(triggers.length ? triggers : ['only when called']).map((t) => <li key={t}>{t}</li>)}</ul>
        {enrolls && (
          <p>
            It enrolls only records that <strong>start</strong> meeting a trigger after you turn it on. Records that already
            meet it are not enrolled. To add them, use Enroll records once it's on.
          </p>
        )}
      </div>
    </Modal>
  );
}

const MODES = [
  { key: 'criteria', title: (p: string) => `${p} meeting the trigger now`, about: (p: string) => `Every one of the ${p} that meets the trigger's filters today and was never enrolled.` },
  { key: 'list_new', title: () => 'A list, only new ones', about: () => 'Members of a list who were never enrolled in this automation.' },
  { key: 'list_all', title: () => 'A list, everyone', about: () => 'Every member of a list, including those enrolled before.' },
  { key: 'records', title: (p: string) => `Pick ${p.toLowerCase()}`, about: () => 'Search and add them one at a time. They are enrolled even if they were before.' }
] as const;
type Mode = (typeof MODES)[number]['key'];

interface Preview {
  matched: number; already_enrolled: number; in_progress: number; to_enroll: number; enrolled: number; too_many: boolean;
}

// Records (or lists) to choose from as the search text changes
function useChoices(load: (query: string) => Promise<{ value: string; label: string }[]>, deps: unknown[]) {
  const [query, setQuery] = useState('');
  const [choices, setChoices] = useState<{ value: string; label: string }[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setChoices(null);
    const t = window.setTimeout(() => {
      load(query).then((c) => { if (!cancelled) setChoices(c); }).catch(() => { if (!cancelled) setChoices([]); });
    }, 200);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [query, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  return { choices, setQuery };
}

// Enroll records by hand (POST /v1/automations/:key/enroll): those meeting the
// trigger now, a list's members (new ones or all) or picked records. Shows
// how many it will enroll before it does.
export function EnrollDialog({ automation, triggers, onClose, onEnrolled }: {
  automation: string; triggers: EnrollTrigger[]; onClose: () => void; onEnrolled: (n: number, plural: string) => void;
}) {
  const { objectByName } = useApp();
  const [trigger, setTrigger] = useState(triggers[0]?.index ?? 0);
  const object = triggers.find((t) => t.index === trigger)?.object ?? '';
  const def = objectByName.get(object);
  const singular = (def?.label_singular ?? 'record').toLowerCase();
  const plural = (def?.label_plural ?? 'records').toLowerCase();
  const [mode, setMode] = useState<Mode>('criteria');
  const [list, setList] = useState<{ id: string; label: string } | null>(null);
  const [picked, setPicked] = useState<{ id: string; name: string }[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lists = useChoices((query) => api<SearchResult>('QUERY', '/v1/objects/lists/search', {
    query: query.trim() || undefined, limit: 50, properties: ['name', 'member_count'], sorts: [{ property: 'name', direction: 'asc' }],
    filter_groups: [{ filters: [{ property: 'list_object', operator: 'in', values: [object] }] }]
  }).then((r) => r.results.map((l) => ({ value: l.id, label: `${String(l.properties.name ?? 'Untitled list')} (${Number(l.properties.member_count ?? 0).toLocaleString()})` }))), [object]);
  const records = useChoices((query) => getSchema(object)
    .then((s) => api<SearchResult>('QUERY', `/v1/objects/${object}/search`, { query: query.trim() || undefined, limit: 20, properties: nameProperties(s.properties) }))
    .then((r) => r.results.map((rec: CrmRecord) => ({ value: rec.id, label: recordName(rec) }))), [object]);

  const body = () => ({
    mode, trigger,
    ...(mode === 'list_new' || mode === 'list_all' ? { list: list?.id } : {}),
    ...(mode === 'records' ? { ids: picked.map((r) => r.id) } : {})
  });
  const ready = mode === 'criteria' || (mode === 'records' ? picked.length > 0 : !!list);
  const key = JSON.stringify(body());
  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!ready) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      api<Preview>('POST', `/v1/automations/${automation}/enroll`, { ...body(), preview: true })
        .then((r) => { if (!cancelled) setPreview(r); })
        .catch((e: Error) => { if (!cancelled) setError(e.message); });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [automation, key, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  async function enroll() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<Preview>('POST', `/v1/automations/${automation}/enroll`, body());
      onEnrolled(r.enrolled, r.enrolled === 1 ? singular : plural);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const n = preview?.to_enroll ?? 0;
  const skipped = preview ? [
    preview.already_enrolled ? `${preview.already_enrolled.toLocaleString()} enrolled before` : null,
    preview.in_progress ? `${preview.in_progress.toLocaleString()} still mid-run` : null
  ].filter(Boolean) : [];
  return (
    <Modal title="Enroll records" onClose={onClose} className="enroll-dialog"
      footer={<>
        <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn primary" onClick={() => void enroll()} disabled={busy || !preview || n === 0 || preview.too_many}>
          {busy ? 'Enrolling…' : n ? `Enroll ${n.toLocaleString()} ${n === 1 ? singular : plural}` : 'Enroll'}
        </button>
      </>}>
      {triggers.length > 1 && (
        <label className="enroll-field">
          <span>Trigger</span>
          <Select value={String(trigger)} onChange={(v) => { setTrigger(Number(v)); setList(null); setPicked([]); }} aria-label="Trigger"
            options={triggers.map((t) => ({ value: String(t.index), label: t.label }))} />
        </label>
      )}
      <div className="enroll-modes" role="radiogroup" aria-label="Which records">
        {MODES.map((m) => (
          <button type="button" key={m.key} role="radio" aria-checked={mode === m.key} className={`enroll-mode${mode === m.key ? ' on' : ''}`} onClick={() => setMode(m.key)}>
            <span className="enroll-mode-title">{m.title(plural.charAt(0).toUpperCase() + plural.slice(1))}</span>
            <span className="muted small">{m.about(plural)}</span>
          </button>
        ))}
      </div>
      {(mode === 'list_new' || mode === 'list_all') && (
        <label className="enroll-field">
          <span>List of {plural}</span>
          <Select value={list?.id ?? ''} aria-label="List" loading={lists.choices === null} onSearch={lists.setQuery}
            options={[{ value: '', label: 'Choose a list' }, ...(list && !(lists.choices ?? []).some((c) => c.value === list.id) ? [{ value: list.id, label: list.label }] : []), ...(lists.choices ?? [])]}
            onChange={(id) => setList(id ? { id, label: (lists.choices ?? []).find((c) => c.value === id)?.label ?? list?.label ?? id } : null)} />
        </label>
      )}
      {mode === 'records' && (
        <div className="enroll-field">
          <span>Add {plural}</span>
          <Select value="" aria-label={`Add ${singular}`} loading={records.choices === null} onSearch={records.setQuery}
            options={[{ value: '', label: `Search ${plural}` }, ...(records.choices ?? []).filter((c) => !picked.some((p) => p.id === c.value))]}
            onChange={(id) => {
              const c = (records.choices ?? []).find((x) => x.value === id);
              if (c) setPicked((cur) => [...cur, { id: c.value, name: c.label }]);
            }} />
          {picked.length > 0 && (
            <ul className="enroll-picked">
              {picked.map((r) => (
                <li key={r.id}>
                  <span>{r.name}</span>
                  <button type="button" className="icon-btn" aria-label={`Remove ${r.name}`} onClick={() => setPicked((cur) => cur.filter((x) => x.id !== r.id))}><X size={14} /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="enroll-summary" aria-live="polite">
        {error ? <div className="error">{error}</div>
          : !ready ? <span className="muted small">{mode === 'records' ? `Add the ${plural} to enroll.` : 'Choose a list.'}</span>
          : !preview ? <Loading />
          : preview.too_many ? <div className="error">More than 10,000 {plural} match. Enroll a list instead, or narrow the trigger.</div>
          : (
            <p className="small">
              {n ? <><strong>{n.toLocaleString()} {n === 1 ? singular : plural}</strong> will be enrolled and run now.</> : `No ${plural} to enroll.`}
              {skipped.length > 0 && <> Skipped: {skipped.join(', ')}.</>}
            </p>
          )}
      </div>
    </Modal>
  );
}
