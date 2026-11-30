import { useEffect, useState } from 'react';
import { api, can } from '../lib/api';
import { useApp } from '../lib/app-context';
import { Loading } from './Loading';

// Who opened this record (api/src/access-log.ts): shown under Changes to
// Super Admins and roles with the Security log permission while Strict mode
// is on. One line per person and hour.

interface Row {
  id: string;
  occurred_at: string;
  actor: string;
  user_id: string | null;
  user_name: string | null;
  signed_in_as_by: string | null;
  channel: 'crm_ui' | 'api' | 'mcp';
  ip: string | null;
}

const VIA: Record<Row['channel'], string> = { crm_ui: 'CRM', api: 'API', mcp: 'AI app' };

export function RecordAccessLog({ object, id }: { object: string; id: string }) {
  const { me } = useApp();
  // files: opening a PHI file is logged in any CRM, not only in Strict mode
  const allowed = (!!me.security?.strict_mode || object === 'files') && can(me, 'security_log');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) return;
    setRows(null);
    api<{ results: Row[]; next_before: string | null }>('GET', `/v1/objects/${object}/${encodeURIComponent(id)}/access-log`)
      .then((r) => { setRows(r.results); setNext(r.next_before); })
      .catch((err) => setError((err as Error).message));
  }, [allowed, object, id]);

  if (!allowed) return null;
  async function more() {
    if (!next) return;
    const r = await api<{ results: Row[]; next_before: string | null }>('GET', `/v1/objects/${object}/${encodeURIComponent(id)}/access-log?before=${next}`);
    setRows((cur) => [...(cur ?? []), ...r.results]);
    setNext(r.next_before);
  }

  return (
    <section className="card record-access-log">
      <h3>Viewed by</h3>
      {error ? <div className="error">{error}</div>
        : !rows ? <Loading />
        : rows.length === 0 ? <p className="muted">{object === 'files' && !me.security?.strict_mode ? 'No one has opened this file since it was marked as containing PHI.' : 'No one has opened this record since Strict mode was turned on.'}</p>
        : (
          <table className="grid">
            <thead><tr><th>When</th><th>Who</th><th>Through</th><th>IP address</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{new Date(r.occurred_at).toLocaleString()}</td>
                  <td>{r.user_name ?? r.actor}{r.signed_in_as_by ? ' (signed in as by a Super Admin)' : ''}</td>
                  <td>{VIA[r.channel]}</td>
                  <td className="muted">{r.ip ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      {next && <button type="button" className="btn ghost" onClick={more}>Show more</button>}
    </section>
  );
}
