import { useState } from 'react';
import { Clock, Paperclip } from 'lucide-react';
import { api } from '../lib/api';
import { friendlyDate } from '../lib/date-format';
import { laterOk, laterPresets, localStamp } from '../lib/send-later';
import { CHANNEL_NAMES, type Channel } from '../lib/message-channels';
import { TextArea } from '../lib/snippets';
import { confirmDialog } from './confirm';
import { DatePicker } from './DatePicker';
import { Modal } from './ui';

// Texts that wait for their time, under the newest text on the Texts tab
// (api/src/sms/scheduled.ts), and the row where that time is picked.

export interface ScheduledText {
  id: string;
  channel: Channel;
  body: string;
  to_number: string;
  send_at: string;
  status: 'queued' | 'failed';
  error: string | null;
  sender: { id: string; name: string | null };
  media: { index: number; content_type: string; file_id: string }[];
}

export function SendAt({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="sms-later">
      <div className="sms-later-at">
        <span>Send at</span>
        <DatePicker withTime noPastDays value={value} onChange={onChange} ariaLabel="Send at" />
      </div>
      <div className="sms-later-presets" role="group" aria-label="Quick send times">
        {laterPresets().map((p) => <button key={p.label} type="button" className="btn small" onClick={() => onChange(p.value)}>{p.label}</button>)}
      </div>
      {value && !laterOk(value) && <div className="error" role="alert">Pick a time at least a minute from now.</div>}
    </div>
  );
}

function attached(media: ScheduledText['media'], channel: Channel): string | null {
  if (!media.length) return null;
  const voice = media.filter((m) => m.content_type.startsWith('audio/')).length;
  const pdfs = media.filter((m) => m.content_type === 'application/pdf').length;
  const pictures = media.length - voice - pdfs;
  return [pictures ? `${pictures} picture${pictures > 1 ? 's' : ''}` : '', voice ? 'voice note' : '', pdfs ? `${pdfs} PDF${pdfs > 1 ? 's' : ''}${channel === 'sms' ? ' (as a link)' : ''}` : ''].filter(Boolean).join(', ');
}

export function SmsScheduled({ texts, meId, canChange, maxChars, onChanged }: {
  texts: ScheduledText[]; meId: string | null; canChange: boolean; maxChars: number; onChanged: () => void;
}) {
  const [editing, setEditing] = useState<ScheduledText | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; message: string } | null>(null);

  async function act(t: ScheduledText, run: () => Promise<unknown>) {
    setBusy(t.id);
    setProblem(null);
    try {
      await run();
    } catch (err) {
      setProblem({ id: t.id, message: (err as Error).message });
    } finally {
      setBusy(null);
      onChanged();
    }
  }
  const url = (t: ScheduledText) => `/v1/sms/scheduled/${t.id}`;
  async function cancel(t: ScheduledText) {
    const sure = await confirmDialog('It will not be sent.', { title: t.status === 'failed' ? 'Remove this text?' : 'Cancel this scheduled text?', confirmLabel: t.status === 'failed' ? 'Remove' : 'Cancel text', cancelLabel: 'Keep it', danger: true });
    if (sure) await act(t, () => api('DELETE', url(t)));
  }

  return (
    <div className="sms-planned" role="group" aria-label="Scheduled texts">
      {texts.map((t) => {
        const files = attached(t.media, t.channel);
        const failed = t.status === 'failed';
        const who = t.sender.id === meId ? '' : ` by ${t.sender.name ?? 'someone else'}`;
        return (
          <div key={t.id} className="sms-planned-text">
            <div className="sms-planned-when"><Clock size={12} aria-hidden /> {failed ? 'Was scheduled' : 'Scheduled'}{who}{t.channel === 'sms' ? '' : ` on ${CHANNEL_NAMES[t.channel]}`} for {friendlyDate(localStamp(new Date(t.send_at)), true)}</div>
            <div className="sms-planned-bubble">
              {files && <div className="sms-planned-files"><Paperclip size={13} aria-hidden /> {files}</div>}
              {t.body}
            </div>
            {failed && <div className="sms-status failed">{!t.error?.includes('may or may not') && <strong>Not sent. </strong>}{t.error}</div>}
            {problem?.id === t.id && <div className="sms-status failed" role="alert">{problem.message}</div>}
            {canChange && (
              <div className="sms-planned-actions">
                <button type="button" className="sms-retry" disabled={busy === t.id} onClick={() => void act(t, () => api('POST', `${url(t)}/send`))}>Send now</button>
                <button type="button" className="sms-retry" disabled={busy === t.id} onClick={() => setEditing(t)}>Edit</button>
                <button type="button" className="sms-retry" disabled={busy === t.id} onClick={() => void cancel(t)}>{failed ? 'Remove' : 'Cancel'}</button>
              </div>
            )}
          </div>
        );
      })}
      {editing && <EditScheduled text={editing} maxChars={maxChars} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged(); }} />}
    </div>
  );
}

function EditScheduled({ text, maxChars, onClose, onSaved }: { text: ScheduledText; maxChars: number; onClose: () => void; onSaved: () => void }) {
  const was = localStamp(new Date(text.send_at));
  const [body, setBody] = useState(text.body);
  const [at, setAt] = useState(was);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const words = body.trim();
  const dirty = words !== text.body || at !== was;
  const ok = dirty && laterOk(at) && words.length <= maxChars && (!!words || text.media.length > 0);
  async function save() {
    setSaving(true);
    setError(null);
    try {
      await api('PATCH', `/v1/sms/scheduled/${text.id}`, { body: words, send_at: new Date(at).toISOString() });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }
  return (
    <Modal title="Edit scheduled text" onClose={onClose} dirty={dirty && !saving} footer={<>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="button" className="btn primary" disabled={!ok || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
    </>}>
      <div className="sms-edit">
        <TextArea grow rows={3} aria-label="Text message" value={body} onChange={(e) => setBody(e.target.value)} />
        {words.length > maxChars && <div className="error">A text can have at most {maxChars.toLocaleString()} characters.</div>}
        <SendAt value={at} onChange={setAt} />
        {error && <div className="error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}
