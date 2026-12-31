import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MessageCircle, Plus, SquareArrowOutUpRight } from 'lucide-react';
import { api, getSchema, type ObjectDef } from '../lib/api';
import { encodeEntries } from '../lib/multi-values';
import { displayPhone } from '../lib/phone-display';
import { CreateRecordPanel } from './CreateRecordPanel';
import { Loading } from './Loading';
import { Select, type SelectOption } from './Select';
import { EmptyState } from './settings';
import { SmsThread } from './SmsThread';

// The Texts tab of a company, deal, ticket, service or custom object record:
// the texts of one of its associated contacts, with a switcher under the message box.
// GET /v1/objects/:object/:id/sms-contacts (api/src/sms/send.ts) has the
// contacts, the one with the newest text first.

interface ContactToText { id: string; name: string | null; texts: number; last_text_at: string | null }
export interface SmsContacts {
  results: ContactToText[];
  // every associated contact; results stops at 100
  total: number;
  // a company's own number, when it can be texted and no contact has it
  unlisted_number: string | null;
}

// the contact picked in the switcher, kept in the address
const PARAM = 'sms_contact';
const ADD = '+';

const urlOf = (object: string, id: string, q: Record<string, string | null>) => {
  const s = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString();
  return `/v1/objects/${object}/${encodeURIComponent(id)}/sms-contacts${s ? `?${s}` : ''}`;
};

// Read again when refresh changes (a live update, a text sent from here).
// Null while it is read the first time, and always when off.
export function useSmsContacts(object: string, id: string, on: boolean, refresh: string): { list: SmsContacts | null; error: string | null } {
  const [params] = useSearchParams();
  const picked = params.get(PARAM);
  const of = `${object}/${id}`;
  const [state, setState] = useState<{ of: string; list: SmsContacts | null; error: string | null }>({ of: '', list: null, error: null });
  useEffect(() => {
    if (!on) return;
    let live = true;
    api<SmsContacts>('GET', urlOf(object, id, { contact: picked }))
      .then((list) => { if (live) setState({ of, list, error: null }); })
      .catch((err) => { if (live) setState((s) => ({ of, list: s.of === of ? s.list : null, error: (err as Error).message })); });
    return () => { live = false; };
  }, [object, id, of, on, picked, refresh]);
  return on && state.of === of ? state : { list: null, error: null };
}

const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const yearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function lastText(c: ContactToText): string {
  if (!c.last_text_at) return 'no texts';
  const d = new Date(c.last_text_at);
  return `last text ${(d.getFullYear() === new Date().getFullYear() ? dayFmt : yearFmt).format(d)}`;
}
const nameOf = (c: ContactToText) => c.name ?? `Contact ${c.id}`;
const optionOf = (c: ContactToText): SelectOption => ({ value: c.id, label: nameOf(c), hint: lastText(c) });

export function SmsRecordTab({ object, id, label, archived, list, error, onSent, onChanged }: {
  object: string;
  id: string;
  // what one record is called: "company"
  label: string;
  archived: boolean;
  list: SmsContacts | null;
  error: string | null;
  onSent: () => void;
  // a contact was added
  onChanged: () => Promise<void>;
}) {
  const [params, setParams] = useSearchParams();
  const picked = params.get(PARAM);
  const pick = useCallback((contact: string) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    next.set(PARAM, contact);
    return next;
  }, { replace: true }), [setParams]);

  // The conversation it opened on stays, even when another contact's text
  // comes in and makes them the first: nobody types to the wrong person.
  const [held, setHeld] = useState<string | null>(null);
  const has = (x: string | null) => list?.results.find((c) => c.id === x);
  const contact = has(picked) ?? has(held) ?? list?.results[0];
  const contactId = contact?.id ?? null;
  useEffect(() => { if (contactId) setHeld(contactId); }, [contactId]);

  // more contacts than the list holds: the search asks the server
  const more = !!list && list.total > list.results.length;
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ q: string; results: ContactToText[] } | null>(null);
  const q = more ? query.trim() : '';
  useEffect(() => {
    if (!q) return;
    let live = true;
    const t = window.setTimeout(() => {
      api<SmsContacts>('GET', urlOf(object, id, { q }))
        .then((r) => { if (live) setFound({ q, results: r.results }); })
        .catch(() => { if (live) setFound({ q, results: [] }); });
    }, 250);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, object, id]);

  // a company's number that no contact has: only contacts are texted, so offer to make one
  const number = archived ? null : list?.unlisted_number ?? null;
  const [contacts, setContacts] = useState<ObjectDef | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (!number) return;
    let live = true;
    getSchema('contacts').then((s) => { if (live) setContacts(s); }).catch(() => undefined);
    return () => { live = false; };
  }, [number]);
  const canAdd = !!number && !!contacts?.permissions.create;

  if (!list) return error ? <div className="error">{error}</div> : <Loading />;

  const panel = creating && contacts && (
    <CreateRecordPanel object={contacts} associations={[{ object, id }]} prefill={number ? { phone: encodeEntries([{ value: number }]) } : undefined}
      onClose={() => setCreating(false)}
      onCreated={(r) => {
        setCreating(false);
        pick(r.id);
        void onChanged();
      }} />
  );

  if (!contact) {
    return (
      <>
        <EmptyState icon={<MessageCircle size={18} />} title="No contacts to text"
          action={canAdd ? <button type="button" className="btn small" onClick={() => setCreating(true)}><Plus size={14} /> Add a contact with {displayPhone(number!)}</button> : undefined}>
          {canAdd ? `Texts go to contacts. This ${label}'s own number is not on one yet: add a contact with it to text it here.`
            : `Texts go to contacts. Associate a contact with this ${label} to text them here.`}
        </EmptyState>
        {panel}
      </>
    );
  }

  const options = q ? (found?.q === q ? found.results.map(optionOf) : [])
    : [...list.results.map(optionOf), ...(canAdd ? [{ value: ADD, label: `Add a contact with ${displayPhone(number!)}` }] : [])];
  return (
    <>
      <SmsThread key={contact.id} contactId={contact.id} contactName={nameOf(contact)} about={{ object, id }} archived={false} onSent={onSent} />
      <div className="sms-who">
        <Select value={contact.id} onChange={(v) => (v === ADD ? setCreating(true) : pick(v))} options={options} face={nameOf(contact)} aria-label="Contact to text"
          loading={!!q && found?.q !== q} onSearch={more ? setQuery : undefined} />
        <Link className="icon-btn" to={`/objects/contacts/${contact.id}`} aria-label={`Open ${nameOf(contact)}`} title="Open contact"><SquareArrowOutUpRight size={15} aria-hidden /></Link>
      </div>
      {panel}
    </>
  );
}
