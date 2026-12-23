import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { api, API_BASE } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from './confirm';
import { VoiceNote } from './VoiceNote';
import './sms-thread.css';
import './call-dock.css';

// The recording or voicemail of a call, played from Twilio through the API
export function CallRecording({ id, recordingSid, voicemail, canDelete }: { id: string; recordingSid: unknown; voicemail: boolean; canDelete: boolean }) {
  const { toast } = useApp();
  const [gone, setGone] = useState(false);
  const [broken, setBroken] = useState(false);
  if (typeof recordingSid !== 'string' || !recordingSid || gone) return null;
  const what = voicemail ? 'voicemail' : 'recording';

  async function remove() {
    if (!(await confirmDialog(`The ${what} is deleted at Twilio too. This cannot be undone.`, { title: `Delete this ${what}?`, confirmLabel: `Delete ${what}`, danger: true }))) return;
    try {
      await api('DELETE', `/v1/calls/${id}/recording`);
      setGone(true);
      toast(voicemail ? 'Voicemail deleted' : 'Recording deleted');
    } catch (err) {
      toast((err as Error).message);
    }
  }
  return (
    <div className="call-recording" onClick={(e) => e.stopPropagation()}>
      {broken ? <span className="muted small">This {what} could not be played.</span>
        : <VoiceNote src={`${API_BASE}/v1/calls/${id}/recording`} label={voicemail ? 'Voicemail' : 'Call recording'} onError={() => setBroken(true)} />}
      {canDelete && <button type="button" className="btn small" onClick={() => void remove()} aria-label={`Delete the ${what}`} title={`Delete the ${what}`}><Trash2 size={14} aria-hidden /></button>}
    </div>
  );
}
