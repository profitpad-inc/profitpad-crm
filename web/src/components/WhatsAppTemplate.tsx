import { useEffect, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { api } from '../lib/api';
import { Loading } from './Loading';
import { Select } from './Select';

// In place of the message box when WhatsApp only takes a template: nobody
// wrote in the last 24 hours (api/src/sms/whatsapp.ts).

interface Template { sid: string; name: string; language: string | null; category: string | null; body: string; variables: { key: string; example: string }[] }
// body: the words with everything filled in, as the contact gets them
// agreed: whoever sends it says the contact agreed to WhatsApp messages
export interface FilledTemplate { sid: string; variables: Record<string, string>; body: string; agreed?: boolean }

// for the hint only, the API decides: +1 numbers are Canadian and others' too
const marketing = (t: Template) => t.category?.toUpperCase() === 'MARKETING';

// ask: nobody said yet that they agreed, and they never wrote on WhatsApp
export function WhatsAppTemplate({ first, used, ask, paused, to, canSetUp, onSend }: { first: string; used: boolean; ask: boolean; paused: string | null; to: string; canSetUp: boolean; onSend: (t: FilledTemplate) => void }) {
  const [list, setList] = useState<Template[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sid, setSid] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [agreed, setAgreed] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ results: Template[] }>('GET', '/v1/sms/whatsapp-templates')
      .then((r) => { if (live) setList(r.results); })
      .catch((err) => { if (live) setError((err as Error).message); });
    return () => { live = false; };
  }, []);

  const why = used ? `More than 24 hours have passed since ${first}’s last WhatsApp message, so WhatsApp only takes a template.`
    : `${first} has not written on WhatsApp yet, so WhatsApp only takes a template.`;
  if (paused) return <div className="sms-shared" role="note">WhatsApp templates are paused. {paused} You can still answer someone who wrote in the last 24 hours.</div>;
  if (error) return <div className="error" role="alert">{error}</div>;
  if (!list) return <Loading inline label="Loading the templates" />;
  if (!list.length) {
    return <div className="sms-shared">{why} There are no approved ones yet. {canSetUp ? 'Create one in Twilio (Content Template Builder) and wait for approval.' : 'Ask an admin to add one in Twilio.'}</div>;
  }
  const t = list.find((x) => x.sid === sid);
  const value = (key: string) => (values[key] ?? '').replace(/\s+/g, ' ').trim();
  const words = t?.body.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (whole, key: string) => value(key) || whole) ?? '';
  const ready = !!t && (!ask || agreed) && t.variables.every((v) => value(v.key));
  function send() {
    if (!t || !ready) return;
    onSend({ sid: t.sid, variables: Object.fromEntries(t.variables.map((v) => [v.key, value(v.key)])), body: words, ...(ask ? { agreed } : {}) });
    setSid('');
    setValues({});
  }
  return (
    <form className="sms-template" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="sms-shared">{why}</div>
      <Select value={sid} onChange={(v) => { setSid(v); setValues({}); }} placeholder="Pick a template" aria-label="WhatsApp template"
        options={list.map((x) => ({ value: x.sid, label: x.name, hint: [marketing(x) ? 'Marketing' : null, x.language].filter(Boolean).join(', ') || undefined }))} />
      {t?.variables.map((v) => (
        <label key={v.key} className="sms-template-value">
          <span>{`{{${v.key}}}`}</span>
          <input value={values[v.key] ?? ''} placeholder={v.example} onChange={(e) => setValues((x) => ({ ...x, [v.key]: e.target.value }))} />
        </label>
      ))}
      {t && marketing(t) && (
        <div className="sms-shared">
          Meta counts this as marketing.{to.startsWith('+1') || to.startsWith('US.') ? ' It does not deliver those to people in the United States.' : ''}
          {/\b(stop|opt.?out|unsubscribe)\b/i.test(t.body) ? '' : ' It does not say how to opt out, which makes people more likely to report it.'}
        </div>
      )}
      {t && ask && (
        <label className="sms-template-agreed">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>{first} agreed to hear from us on WhatsApp</span>
        </label>
      )}
      {t && (
        <div className="sms-template-send">
          <div className="sms-template-words">{words}</div>
          <button type="submit" className="sms-send" disabled={!ready} aria-label="Send WhatsApp template" title="Send"><ArrowUp size={17} strokeWidth={2.75} aria-hidden /></button>
        </div>
      )}
    </form>
  );
}
