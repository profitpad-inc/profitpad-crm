import { useEffect, useState } from 'react';
import { Captions, Trash2 } from 'lucide-react';
import { api, API_BASE } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from './confirm';
import { VoiceNote } from './VoiceNote';
import './sms-thread.css';
import './call-dock.css';

// The recording or voicemail of a call, played from Twilio through the API,
// and what was said on it
export function CallRecording({ id, recordingSid, voicemail, canDelete, transcript }: { id: string; recordingSid: unknown; voicemail: boolean; canDelete: boolean; transcript: unknown }) {
  const { toast } = useApp();
  const [gone, setGone] = useState(false);
  const [broken, setBroken] = useState(false);
  const has = typeof recordingSid === 'string' && !!recordingSid && !gone;
  const text = typeof transcript === 'string' ? transcript : '';
  if (!has && !text) return null;
  const what = voicemail ? 'voicemail' : 'recording';

  async function remove() {
    if (!(await confirmDialog(`The ${what} is deleted at Twilio too. This cannot be undone.${text ? ' Its transcript stays on the call.' : ''}`, { title: `Delete this ${what}?`, confirmLabel: `Delete ${what}`, danger: true }))) return;
    try {
      await api('DELETE', `/v1/calls/${id}/recording`);
      setGone(true);
      toast(voicemail ? 'Voicemail deleted' : 'Recording deleted');
    } catch (err) {
      toast((err as Error).message);
    }
  }
  return (
    <div onClick={(e) => e.stopPropagation()}>
      {has && (
        <div className="call-recording">
          {broken ? <span className="muted small">This {what} could not be played.</span>
            : <VoiceNote src={`${API_BASE}/v1/calls/${id}/recording`} label={voicemail ? 'Voicemail' : 'Call recording'} onError={() => setBroken(true)} />}
          {canDelete && <button type="button" className="btn small" onClick={() => void remove()} aria-label={`Delete the ${what}`} title={`Delete the ${what}`}><Trash2 size={14} aria-hidden /></button>}
        </div>
      )}
      {text ? <Transcript text={text} /> : has && <TranscriptStatus id={id} />}
    </div>
  );
}

// "**Name** (mm:ss): text" a turn (api/src/calling/transcripts.ts). One a
// person has edited out of that shape is shown as it is.
function Transcript({ text }: { text: string }) {
  return (
    <details className="call-transcript">
      <summary>Transcript</summary>
      <div>
        {text.split(/\n{2,}/).map((turn, i) => {
          const m = turn.match(/^(?:\*\*(.+?)\*\* )?\(([\d:]+)\): ([\s\S]*)$/);
          return m ? <p key={i}><span className="muted small"><b>{m[1]}</b> {m[2]}</span>{m[3]}</p> : <p key={i}>{turn}</p>;
        })}
      </div>
    </details>
  );
}

type State = 'none' | 'waiting' | 'working' | 'done' | 'failed';
function TranscriptStatus({ id }: { id: string }) {
  const { toast } = useApp();
  const [at, setAt] = useState<{ state: State; can_start: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const going = at?.state === 'waiting' || at?.state === 'working';
  // the text itself comes with the record, which reloads when it is written
  useEffect(() => {
    let on = true;
    const load = () => api<{ state: State; can_start: boolean }>('GET', `/v1/calls/${id}/transcript`).then((r) => { if (on) setAt(r); }).catch(() => undefined);
    if (!going) void load();
    const every = going ? window.setInterval(load, 5000) : undefined;
    return () => { on = false; window.clearInterval(every); };
  }, [id, going]);

  async function start() {
    setBusy(true);
    try {
      await api('POST', `/v1/calls/${id}/transcript`);
      setAt((a) => a && { ...a, state: 'waiting' });
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!at) return null;
  if (going) return <p className="muted small" role="status">{at.state === 'working' ? 'Writing the transcript…' : 'Waiting to write the transcript…'}</p>;
  if (at.state === 'done') return <p className="muted small">No speech was found for a transcript.</p>;
  if (!at.can_start) return at.state === 'failed' ? <p className="muted small">The transcript could not be written.</p> : null;
  return (
    <p className="call-transcribe">
      {at.state === 'failed' && <span className="muted small">The transcript could not be written.</span>}
      <button type="button" className="btn small" disabled={busy} onClick={() => void start()}><Captions size={14} aria-hidden /> {at.state === 'failed' ? 'Try again' : 'Transcribe'}</button>
    </p>
  );
}
