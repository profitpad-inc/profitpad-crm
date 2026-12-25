import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Workflow } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from './confirm';
import { Loading } from './Loading';
import { EmptyState } from './settings';
import { RunStatus } from './AutomationCard';

// A record's Automations tab (left of Changes): which automations changed it,
// and which it is enrolled in, from record history (kept long-term) and
// auth.automation_enrollments. Names link to the automation for people who can
// open automations.

interface Changed {
  automation_id: string;
  name: string | null;
  key: string | null;
  runs: number;
  last_change: string;
  last_run_id: string | null;
  last_run_status: string | null;
  // the viewer may open the automation
  linked: boolean;
}

interface Enrollment {
  id: string;
  automation_id: string;
  name: string;
  status: 'active' | 'finished' | 'unenrolled' | 'failed';
  times: number;
  enrolled_at: string;
  left_at: string | null;
  reason: string | null;
  run_id: string | null;
  run_status: string | null;
  next_wake: string | null;
  current_step: string | null;
  linked: boolean;
  can_edit: boolean;
}

interface Answer {
  changed_by: Changed[];
  enrollments: Enrollment[];
}

const cache = new Map<string, Promise<Answer>>();
const load = (object: string, id: string, fresh = false) => {
  const k = `${object}:${id}`;
  if (fresh || !cache.has(k)) cache.set(k, api<Answer>('GET', `/v1/objects/${object}/${id}/automations`));
  return cache.get(k)!;
};

// How many automations the tab lists, for its count (loaded once per record).
export function RecordAutomationCount({ object, id, onCount }: { object: string; id: string; onCount: (n: number) => void }) {
  useEffect(() => {
    let live = true;
    load(object, id, true)
      .then((a) => live && onCount(new Set([...a.changed_by.map((c) => c.automation_id), ...a.enrollments.filter((e) => e.status === 'active').map((e) => e.automation_id)]).size))
      .catch(() => live && onCount(0));
    return () => {
      live = false;
    };
  }, [object, id]);
  return null;
}

export function RecordAutomations({ object, id }: { object: string; id: string }) {
  const { toast } = useApp();
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'changed' | 'enrolled'>('changed');

  const refresh = (fresh = false) => load(object, id, fresh).then(setData).catch((e: Error) => setError(e.message));
  useEffect(() => {
    void refresh();
  }, [object, id]);

  async function unenroll(e: Enrollment) {
    if (!e.run_id) return;
    if (!(await confirmDialog(`This record leaves "${e.name}". Its waiting run is canceled.`, { title: 'Unenroll this record?', confirmLabel: 'Unenroll', danger: true }))) return;
    try {
      await api('POST', `/v1/automation-runs/${e.run_id}/cancel`);
      toast('Unenrolled');
      await refresh(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (error) return <div className="error">{error}</div>;
  if (!data) return <Loading />;
  const name = (aid: string, n: string | null, linked: boolean) => (linked ? <Link to={`/objects/automations/${aid}`}>{n ?? 'Automation'}</Link> : <span>{n ?? 'Automation'}</span>);
  const active = data.enrollments.filter((e) => e.status === 'active');
  return (
    <div className="record-automations">
      <div className="field-row history-filters">
        <span className="segmented small">
          <button aria-pressed={filter === 'changed'} onClick={() => setFilter('changed')}>Changed this record</button>
          <button aria-pressed={filter === 'enrolled'} onClick={() => setFilter('enrolled')}>Enrolled{active.length ? ` (${active.length})` : ''}</button>
        </span>
      </div>
      {filter === 'changed' ? (
        data.changed_by.length === 0 ? (
          <EmptyState icon={<Workflow size={18} />} title="No automation has changed this record">Changes made by automations show here, with a link to the run.</EmptyState>
        ) : (
          <table className="automation-table">
            <thead><tr><th>Automation</th><th>Last change</th><th>Runs</th><th>Last run</th></tr></thead>
            <tbody>
              {data.changed_by.map((c) => (
                <tr key={c.automation_id}>
                  <td>{name(c.automation_id, c.name, c.linked)}</td>
                  <td>{new Date(c.last_change).toLocaleString()}</td>
                  <td>{c.runs}</td>
                  <td>
                    {c.last_run_status && <RunStatus status={c.last_run_status} />}{' '}
                    {c.last_run_id && c.linked && <Link to={`/objects/automations/${c.automation_id}?run=${c.last_run_id}`}>run {c.last_run_id}</Link>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : data.enrollments.length === 0 ? (
        <EmptyState icon={<Workflow size={18} />} title="Not enrolled in any automation">Automations with enrollment settings list this record here while it goes through them.</EmptyState>
      ) : (
        <table className="automation-table">
          <thead><tr><th>Automation</th><th>Status</th><th>Step</th><th>Next</th><th /></tr></thead>
          <tbody>
            {data.enrollments.map((e) => (
              <tr key={e.id}>
                <td>{name(e.automation_id, e.name, e.linked)}{e.times > 1 && <span className="muted small"> ({e.times} times)</span>}</td>
                <td>{e.status === 'active' ? <RunStatus status={e.run_status ?? 'queued'} /> : <span className="muted small">{e.status}{e.reason ? `: ${e.reason}` : ''}</span>}</td>
                <td>{e.current_step ?? ''}</td>
                <td>{e.status === 'active' && e.run_status === 'waiting' && e.next_wake ? new Date(e.next_wake).toLocaleString() : ''}</td>
                <td>{e.status === 'active' && e.can_edit && <button className="btn small ghost" onClick={() => void unenroll(e)}>Unenroll</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
