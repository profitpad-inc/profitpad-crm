import { useEffect, useState } from 'react';
import { ClipboardList } from 'lucide-react';
import { api } from '../lib/api';
import { useSandbox } from '../lib/sandbox';
import { alertDialog, confirmDialog } from './confirm';
import { Menu } from './ui';

// The survey button in the message box of the Texts tab: puts the contact's own
// link to a published NPS or CSAT form in the text (GET /v1/surveys and
// POST /v1/objects/forms/:id/survey-link, api/src/routes/surveys.ts). Not
// there when the CRM has no published survey.

interface Survey { id: string; name: string | null; type: 'nps' | 'csat' }

export function SmsSurveyButton({ contactId, contactName, about, onPick, onError }: {
  contactId: string;
  contactName: string;
  // the record the survey is about, when it is texted from another record's Texts tab
  about?: { object: string; id: string };
  onPick: (url: string) => void;
  onError: (message: string | null) => void;
}) {
  const sandbox = useSandbox();
  const [surveys, setSurveys] = useState<Survey[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ results: Survey[] }>('GET', '/v1/surveys').then((r) => { if (live) setSurveys(r.results); }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  async function pick(s: Survey) {
    onError(null);
    setBusy(true);
    try {
      const link = await api<{ url: string; due: boolean; answered_at: string | null }>('POST', `/v1/objects/forms/${s.id}/survey-link`, { contact_id: contactId, ...(about ? { about } : {}) });
      if (!link.due) {
        const when = link.answered_at ? ` on ${new Date(link.answered_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : ' recently';
        const sure = await confirmDialog(`${contactName} answered ${s.type === 'nps' ? 'an NPS' : 'a CSAT'} survey${when}. Until this survey can be answered again, the link only shows a thank-you.`,
          { title: 'Already answered', confirmLabel: 'Insert the link anyway' });
        if (!sure) return;
      }
      onPick(link.url);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!surveys.length) return null;
  const label = 'Insert a survey link';
  if (sandbox) {
    return (
      <button type="button" className="sms-attach" aria-haspopup="dialog" aria-label={label} title={label}
        onClick={() => void alertDialog('You can text survey links in the regular CRM, just not in the sandbox.', { title: 'Links are off in the sandbox' })}><ClipboardList size={18} aria-hidden /></button>
    );
  }
  return (
    <Menu trigger={(open) => <button type="button" className="sms-attach" disabled={busy} aria-label={label} title={label} onClick={open}><ClipboardList size={18} aria-hidden /></button>}>
      {(close) => surveys.map((s) => (
        <button key={s.id} type="button" onClick={() => { close(); void pick(s); }}>{s.name ?? 'Survey'} <span className="muted small">{s.type.toUpperCase()}</span></button>
      ))}
    </Menu>
  );
}
