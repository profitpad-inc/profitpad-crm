import { useEffect, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { api } from '../lib/api';
import { Loading } from './Loading';
import { Select } from './Select';

// In place of the message box when WhatsApp only takes a template: nobody
// wrote in the last 24 hours (api/src/sms/whatsapp.ts).

interface Template { sid: string; name: string; language: string | null; category: string | null; body: string; variables: { key: string; example: string }[] }
// body: the words with everything filled in, as the contact gets them
export interface FilledTemplate { sid: string; variables: Record<string, string>; body: string }

export function WhatsAppTemplate({ first, used, canSetUp, onSend }: { first: string; used: boolean; canSetUp: boolean; onSend: (t: FilledTemplate) => void }) {
  const [list, setList] = useState<Template[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sid, setSid] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    api<{ results: Template[] }>('GET', '/v1/sms/whatsapp-templates')
      .then((r) => { if (live) setList(r.results); })
      .catch((err) => { if (live) setError((err as Error).message); });
    return () => { live = false; };
  }, []);

  const why = used ? `More than 24 hours have passed since ${first}’s last WhatsApp message, so WhatsApp only takes a template.`
    : `${first} has not written on WhatsApp yet, so WhatsApp only takes a template.`;
  if (error) return <div className="error" role="alert">{error}</div>;
  if (!list) return <Loading inline label="Loading the templates" />;
  if (!list.length) {
    return <div className="sms-shared">{why} There are no approved ones yet. {canSetUp ? 'Create one in Twilio (Content Template Builder) and wait for approval.' : 'Ask an admin to add one in Twilio.'}</div>;
  }
  const t = list.find((x) => x.sid === sid);
  const value = (key: string) => (values[key] ?? '').replace(/\s+/g, ' ').trim();
  const words = t?.body.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (whole, key: string) => value(key) || whole) ?? '';
  const ready = !!t && t.variables.every((v) => value(v.key));
  function send() {
    if (!t || !ready) return;
    onSend({ sid: t.sid, variables: Object.fromEntries(t.variables.map((v) => [v.key, value(v.key)])), body: words });
    setSid('');
    setValues({});
  }
  return (
    <form className="sms-template" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="sms-shared">{why}</div>
      <Select value={sid} onChange={(v) => { setSid(v); setValues({}); }} placeholder="Pick a template" aria-label="WhatsApp template"
        options={list.map((x) => ({ value: x.sid, label: x.name, hint: x.language ?? undefined }))} />
      {t?.variables.map((v) => (
        <label key={v.key} className="sms-template-value">
          <span>{`{{${v.key}}}`}</span>
          <input value={values[v.key] ?? ''} placeholder={v.example} onChange={(e) => setValues((x) => ({ ...x, [v.key]: e.target.value }))} />
        </label>
      ))}
      {t && (
        <div className="sms-template-send">
          <div className="sms-template-words">{words}</div>
          <button type="submit" className="sms-send" disabled={!ready} aria-label="Send WhatsApp template" title="Send"><ArrowUp size={17} strokeWidth={2.75} aria-hidden /></button>
        </div>
      )}
    </form>
  );
}
