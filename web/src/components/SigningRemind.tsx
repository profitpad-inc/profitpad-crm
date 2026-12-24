import { useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { friendlyDate } from '../lib/date-format';
import { Modal } from './ui';

// Reminders on a signing request's page (api/src/signing-reminders.ts): what
// went out to each signer, and the dialog that sends one now.

export interface Reminders {
  can_remind: { signer_id: string; email_problem: string | null; text_problem: string | null }[];
  // newest first
  reminders: { signer_id: string; channel: 'email' | 'text'; at: string; automatic: boolean; status: 'sending' | 'sent' | 'skipped' | 'failed'; reason: string | null }[];
}

// The latest that went out, and the latest that did not when nothing followed it.
export function RemindedNote({ all, signerId }: { all: Reminders | null; signerId: string }) {
  const mine = all?.reminders.filter((r) => r.signer_id === signerId) ?? [];
  const went = mine.filter((r) => r.status === 'sent');
  const last = mine[0];
  const how = (r: Reminders['reminders'][number]) => (r.channel === 'email' ? 'by email' : 'by text');
  return (
    <>
      {went[0] && <div>Reminded {friendlyDate(went[0].at, true)} {how(went[0])}{went.length > 1 ? ` (${went.length} reminders in all)` : ''}</div>}
      {last && (last.status === 'failed' || last.status === 'skipped') && <div>Reminder {how(last)} not sent {friendlyDate(last.at, true)}: {last.reason}</div>}
    </>
  );
}

export function RemindModal({ requestId, signer, problems, onClose, onDone }: {
  requestId: string;
  signer: { id: string; name: string | null; email: string | null };
  problems: Reminders['can_remind'][number];
  onClose: () => void;
  onDone: () => void;
}) {
  const { toast } = useApp();
  const [email, setEmail] = useState(!problems.email_problem);
  const [text, setText] = useState(!!problems.email_problem && !problems.text_problem);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setSending(true);
    setError(null);
    try {
      const { results } = await api<{ results: { channel: 'email' | 'text'; sent: boolean; error: string | null }[] }>('POST', `/v1/signing/requests/${requestId}/signers/${signer.id}/remind`, { email, text });
      const bad = results.filter((r) => !r.sent);
      onDone();
      if (!bad.length) {
        toast('Reminder sent');
        onClose();
        return;
      }
      // what went out is not sent again from here
      for (const r of results.filter((x) => x.sent)) (r.channel === 'email' ? setEmail : setText)(false);
      setError(bad.map((r) => `${r.channel === 'email' ? 'Email' : 'Text'} not sent: ${r.error}`).join(' '));
    } catch (e) {
      setError((e as Error).message);
    }
    setSending(false);
  }

  return (
    <Modal title={`Remind ${signer.name ?? 'the signer'}`} onClose={onClose} footer={<>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="button" className="btn primary" disabled={sending || (!email && !text)} onClick={() => void send()}>{sending ? 'Sending…' : 'Send reminder'}</button>
    </>}>
      <p className="small muted">Sends their link again, with the reminder wording the signing flow had when this was sent.</p>
      <label className="check">
        <input type="checkbox" role="switch" checked={email} disabled={!!problems.email_problem} onChange={(e) => setEmail(e.target.checked)} /> Email, from your mailbox
      </label>
      <p className="small muted">{problems.email_problem ?? signer.email}</p>
      <label className="check">
        <input type="checkbox" role="switch" checked={text} disabled={!!problems.text_problem} onChange={(e) => setText(e.target.checked)} /> Text message
      </label>
      {problems.text_problem && <p className="small muted">{problems.text_problem}</p>}
      {error && <div className="error" role="alert">{error}</div>}
    </Modal>
  );
}
