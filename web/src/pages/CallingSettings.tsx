import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Trash2, X } from 'lucide-react';
import { api, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { displayName } from '../lib/display';
import { displayPhone } from '../lib/phone-display';
import { useDirty } from '../lib/use-dirty';
import { SANDBOX_LOCKED, useSandbox } from '../lib/sandbox';
import { confirmDialog } from '../components/confirm';
import { Select, type SelectOption } from '../components/Select';
import { SetupSteps, type SetupStep } from '../components/SetupSteps';
import { SaveBar, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton, type Tone } from '../components/settings';
import './calling-settings.css';

// Settings > Calling (api/src/calling/settings.ts): the numbers, who incoming
// calls ring, phone menus, business hours, voicemail and recording. The Twilio
// account is the one on Settings > Text messages.

type ActionType = 'owner' | 'user' | 'group' | 'menu' | 'voicemail' | 'number' | 'message';
interface Action { type: ActionType; user_id?: string; group_id?: string; menu_id?: string; number?: string; text?: string }
interface Group { id: string; name: string; user_ids: string[] }
interface PhoneMenu { id: string; name: string; greeting: string; options: { digit: string; action: Action }[]; fallback: Action }
type Hours = Record<string, [string, string]>;
interface Fields {
  enabled: boolean; main_number: string | null; ring_seconds: number; recording: boolean; transcripts: boolean; summaries: boolean; recording_notice: string; voicemail_greeting: string;
  groups: Group[]; menus: PhoneMenu[]; main_group: string | null; incoming: Action; hours: Hours | null; time_zone: string; after_hours: Action;
}
interface Transcription { available: boolean; model: { state: 'ready' | 'downloading' | 'failed' | 'none'; percent: number; error: string | null }; waiting: number; low_memory: boolean }
interface State extends Fields {
  transcription: Transcription;
  // whose key summaries would use; null when there is none
  summary_ai: 'anthropic' | 'gemini' | null;
  summary_ai_from: 'connection' | 'card_scanner' | null;
  has_account: boolean; set_up: boolean; ready: boolean; text_number: string | null; incoming_url: string;
  numbers: Record<string, string>; number_states: Record<string, 'ok' | 'missing' | 'not_found' | 'no_voice'>;
}
interface Draft extends Fields { main_number: string; people: { user_id: string; number: string }[] }

const draftOf = (s: State): Draft => ({
  enabled: s.enabled, main_number: s.main_number ? displayPhone(s.main_number) : '', ring_seconds: s.ring_seconds, recording: s.recording, transcripts: s.transcripts, summaries: s.summaries,
  recording_notice: s.recording_notice, voicemail_greeting: s.voicemail_greeting, groups: s.groups, menus: s.menus, main_group: s.main_group, incoming: s.incoming,
  hours: s.hours, time_zone: s.time_zone, after_hours: s.after_hours, people: Object.entries(s.numbers).map(([user_id, n]) => ({ user_id, number: displayPhone(n) }))
});
// people who can sign in: not the built-in Automations user, not someone deactivated
const first = (v: unknown) => String(Array.isArray(v) ? v[0] : v ?? '');
const canRing = (p: Record<string, unknown>) => first(p.user_type) !== 'automation' && first(p.status) !== 'deactivated';
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join('');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const OFFICE: Hours = Object.fromEntries([1, 2, 3, 4, 5].map((d) => [String(d), ['09:00', '17:00'] as [string, string]]));
const zones = (): string[] => (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
const ALL_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '*', '#'];
const NUMBER_STATES: Record<string, [Tone, string]> = {
  ok: ['on', 'Connected'], missing: ['pending', 'Not connected yet'], not_found: ['failed', 'Not on this Twilio account'], no_voice: ['failed', 'Cannot take calls']
};

export function CallingSettings() {
  const { toast } = useApp();
  const locked = useSandbox();
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [users, setUsers] = useState<SelectOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { dirty, markSaved } = useDirty(draft);
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  function take(s: State) {
    setState(s);
    setDraft(draftOf(s));
    markSaved(draftOf(s));
  }
  useEffect(() => {
    api<State>('GET', '/v1/calls/settings').then(take).catch((err) => setError((err as Error).message));
    api<SearchResult>('QUERY', '/v1/objects/users/search', { limit: 200, properties: ['name', 'first_name', 'last_name', 'email', 'status', 'user_type'], sorts: [{ property: 'name', direction: 'asc' }] })
      .then((r) => setUsers(r.results.filter((u) => canRing(u.properties)).map((u) => ({ value: u.id, label: displayName(u.properties, u.id) })))).catch((err) => setError((err as Error).message));
    // once, on opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(work: () => Promise<State>, done: string) {
    setBusy(true);
    setError(null);
    try {
      take(await work());
      toast(done);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const save = () => {
    if (!draft) return;
    const { people, ...fields } = draft;
    const chosen = people.filter((x) => x.user_id && x.number.trim());
    void run(() => api<State>('PUT', '/v1/calls/settings', { ...fields, main_number: draft.main_number.trim() || null, numbers: Object.fromEntries(chosen.map((x) => [x.user_id, x.number])) }), 'Calling settings saved.');
  };
  async function connect() {
    if (await confirmDialog('Incoming calls to the numbers on this page will come to this CRM. This replaces where Twilio sends them now, so anything else answering them stops.',
      { title: state?.set_up ? 'Update calls on Twilio?' : 'Set up calls on Twilio?', confirmLabel: state?.set_up ? 'Update' : 'Set up' })) {
      await run(() => api<State>('POST', '/v1/calls/settings/connect'), 'Twilio now sends calls to this CRM.');
    }
  }

  const description = 'Call contacts from the CRM and take their calls, through your own Twilio account. For numbers in the US and Canada.';
  if (!state || !draft) return <SettingsPage title="Calling" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={4} />}</SettingsPage>;

  const off = locked || busy;
  const lists = { users, groups: draft.groups.map((g) => ({ value: g.id, label: g.name || 'Unnamed group' })), menus: draft.menus.map((m) => ({ value: m.id, label: m.name || 'Unnamed menu' })) };
  const mainState = state.main_number ? state.number_states[state.main_number] : undefined;
  const connected = state.set_up && Object.values(state.number_states).length > 0 && Object.values(state.number_states).every((x) => x === 'ok');
  // set up before, but these numbers' calls still go elsewhere (added since, or changed at Twilio)
  const unconnected = state.set_up ? Object.values(state.number_states).filter((x) => x === 'missing').length : 0;
  const connectLabel = !state.set_up ? 'Set up on Twilio' : unconnected ? `Connect ${unconnected === 1 ? 'the new number' : 'the new numbers'}` : 'Run setup again';
  const steps: SetupStep[] = [
    { done: state.has_account, label: 'Twilio account', target: 'calling-account', hint: state.has_account ? 'Shared with text messages.' : 'Add it on Settings > Text messages.' },
    { done: !!state.main_number, label: 'Main number', target: 'calling-main', hint: state.main_number ? displayPhone(state.main_number) : 'A number on that account with Voice, then Save.' },
    { done: connected, label: 'Set up on Twilio', target: 'calling-connect', hint: connected ? 'Calls come to this CRM.' : `Click ${connectLabel} below.` },
    { done: state.enabled, label: 'Calling turned on', target: 'calling-enabled', hint: state.enabled ? 'On.' : 'The last step, then Save.' }
  ];
  const canTurnOn = state.has_account && state.set_up && !!draft.main_number.trim();
  const patch = <T extends { id: string }>(list: T[], id: string, p: Partial<T>) => list.map((x) => (x.id === id ? { ...x, ...p } : x));

  return (
    <SettingsPage title="Calling" description={description} className="calling-settings"
      actions={state.ready ? <StatusPill tone="on">Ready</StatusPill> : <StatusPill tone={state.main_number ? 'pending' : 'off'}>{state.main_number ? 'Almost ready' : 'Not set up'}</StatusPill>}>
      {locked ? <div className="callout">{SANDBOX_LOCKED}</div> : steps.some((s) => !s.done) && <SetupSteps steps={steps} />}
      <div className="callout">The CRM cannot call 911 or other emergency numbers. Keep a phone at hand for those.</div>

      <SettingsSection title="Numbers">
        <SettingRow label="Make and take calls" htmlFor="calling-enabled" hint={canTurnOn ? undefined : 'First finish the setup steps above.'}>
          <label className="toggle"><input id="calling-enabled" type="checkbox" role="switch" checked={draft.enabled && canTurnOn} disabled={off || !canTurnOn} onChange={(e) => set({ enabled: e.target.checked })} /> {draft.enabled && canTurnOn ? 'On' : 'Off'}</label>
        </SettingRow>
        <SettingRow label="Twilio account" id="calling-account-row" hint="The same account as text messages."><Link id="calling-account" to="/settings/text-messages">{state.has_account ? 'Connected' : 'Add it on Text messages'}</Link></SettingRow>
        <SettingRow label="Main number" htmlFor="calling-main" hint="Contacts see it when you call them, and call it back. It can be the number texts use.">
          <input id="calling-main" type="tel" value={draft.main_number} disabled={off} maxLength={40} placeholder="+1 555-555-5555" onChange={(e) => set({ main_number: e.target.value })} />
          {!draft.main_number.trim() && state.text_number && <button type="button" className="btn small" disabled={off} onClick={() => set({ main_number: displayPhone(state.text_number!) })}>Use {displayPhone(state.text_number)}, as for texts</button>}
          {mainState && <StatusPill tone={NUMBER_STATES[mainState]![0]}>{NUMBER_STATES[mainState]![1]}</StatusPill>}
        </SettingRow>
        <SettingRow label="People with their own number" hint="Optional. Their calls go out from it, and calls to it ring only them, at any hour.">
          {draft.people.map((x, i) => {
            const change = (p: Partial<typeof x>) => set({ people: draft.people.map((y, j) => (j === i ? { ...y, ...p } : y)) });
            const st = Object.entries(state.number_states).find(([n]) => displayPhone(n) === x.number)?.[1];
            return (
              <div key={i} className="calling-line">
                <Select value={x.user_id} disabled={off} options={users.filter((u) => u.value === x.user_id || !draft.people.some((y) => y.user_id === u.value))} placeholder="Choose a person" onChange={(v) => change({ user_id: v })} aria-label="Person" />
                <input type="tel" value={x.number} disabled={off} maxLength={40} placeholder="+1 555-555-5555" aria-label="Their Twilio number" onChange={(e) => change({ number: e.target.value })} />
                <Remove what="number" disabled={off} onClick={() => set({ people: draft.people.filter((_, j) => j !== i) })} />
                {st && st !== 'ok' && <StatusPill tone={NUMBER_STATES[st]![0]}>{NUMBER_STATES[st]![1]}</StatusPill>}
              </div>
            );
          })}
          <button type="button" className="btn small" disabled={off} onClick={() => set({ people: [...draft.people, { user_id: '', number: '' }] })}><Plus size={14} aria-hidden /> Add a number</button>
        </SettingRow>
        <SettingRow label="Twilio" id="calling-connect-row" hint={connected ? 'Your numbers send their calls to this CRM. Run setup again only if calls stop arriving.' : unconnected ? 'Some numbers do not send their calls to this CRM yet.' : 'Points your numbers at this CRM and makes the key browsers call with.'}>
          {connected && <StatusPill tone="on">Set up</StatusPill>}
          <button type="button" id="calling-connect" className={connected ? 'btn small' : 'btn'} disabled={off || dirty || !state.has_account || !state.main_number} title={dirty ? 'Save your changes first.' : undefined} onClick={() => void connect()}>{busy ? 'Working…' : connectLabel}</button>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Incoming calls" description="What happens when someone calls the main number.">
        <SettingRow label="When someone calls"><ActionPicker value={draft.incoming} lists={lists} disabled={off} onChange={(incoming) => set({ incoming })} label="When someone calls" /></SettingRow>
        <SettingRow label="Main group" htmlFor="calling-main-group" hint="Rings when a contact's owner does not answer, and for callers the CRM does not know.">
          <Select id="calling-main-group" value={draft.main_group ?? ''} disabled={off} onChange={(v) => set({ main_group: v || null })} options={[{ value: '', label: 'None, go to voicemail' }, ...lists.groups]} />
        </SettingRow>
        <SettingRow label="Ring for" htmlFor="calling-seconds" hint="Seconds, before trying the next people or voicemail.">
          <input id="calling-seconds" className="input-narrow" type="number" min={5} max={60} value={draft.ring_seconds} disabled={off} onChange={(e) => set({ ring_seconds: Number(e.target.value) })} />
        </SettingRow>
        <SettingRow label="Business hours" htmlFor="calling-hours" hint="Off: calls are taken at any hour.">
          <label className="toggle"><input id="calling-hours" type="checkbox" role="switch" checked={!!draft.hours} disabled={off} onChange={(e) => set({ hours: e.target.checked ? OFFICE : null })} /> {draft.hours ? 'On' : 'Off'}</label>
          {draft.hours && (
            <>
              <div className="calling-hours">
                {WEEK.map((d) => {
                  const range = draft.hours![String(d)];
                  const change = (v: [string, string] | null) => {
                    const { [String(d)]: _gone, ...rest } = draft.hours!;
                    set({ hours: v ? { ...rest, [String(d)]: v } : rest });
                  };
                  return (
                    <div key={d}>
                      <label className="toggle"><input type="checkbox" role="switch" checked={!!range} disabled={off} onChange={(e) => change(e.target.checked ? ['09:00', '17:00'] : null)} /> {DAYS[d]}</label>
                      {range ? (
                        <span>
                          <input type="time" value={range[0]} disabled={off} aria-label={`${DAYS[d]} opens`} onChange={(e) => change([e.target.value, range[1]])} /> to{' '}
                          <input type="time" value={range[1]} disabled={off} aria-label={`${DAYS[d]} closes`} onChange={(e) => change([range[0], e.target.value])} />
                        </span>
                      ) : <span className="muted">Closed</span>}
                    </div>
                  );
                })}
              </div>
              <Select value={draft.time_zone} disabled={off} aria-label="Time zone" onChange={(time_zone) => set({ time_zone })} options={[...new Set([draft.time_zone, ...zones()])].map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))} />
            </>
          )}
        </SettingRow>
        {draft.hours && <SettingRow label="After hours"><ActionPicker value={draft.after_hours} lists={lists} disabled={off} onChange={(after_hours) => set({ after_hours })} label="After hours" /></SettingRow>}
      </SettingsSection>

      <SettingsSection title="Groups" description="People who are rung together. The first to answer gets the call. Up to ten ring at once, counting browsers and phones."
        actions={<button type="button" className="btn" disabled={off} onClick={() => set({ groups: [...draft.groups, { id: newId(), name: '', user_ids: [] }] })}><Plus size={14} aria-hidden /> Add group</button>}>
        {draft.groups.map((g) => (
          <div key={g.id} className="calling-card">
            <div className="calling-line">
              <input value={g.name} disabled={off} maxLength={60} placeholder="Group name, such as Sales" aria-label="Group name" onChange={(e) => set({ groups: patch(draft.groups, g.id, { name: e.target.value }) })} />
              <Remove what="group" disabled={off} onClick={() => set({ groups: draft.groups.filter((x) => x.id !== g.id), ...(draft.main_group === g.id ? { main_group: null } : {}) })} />
            </div>
            <div className="calling-people">
              {g.user_ids.map((u) => {
                const name = users.find((x) => x.value === u)?.label ?? 'Former user';
                return <span key={u} className="calling-chip">{name}<button type="button" disabled={off} aria-label={`Remove ${name}`} onClick={() => set({ groups: patch(draft.groups, g.id, { user_ids: g.user_ids.filter((x) => x !== u) }) })}><X size={12} /></button></span>;
              })}
              {g.user_ids.length < 10 && <Select value="" disabled={off} placeholder="Add a person" aria-label={`Add a person to ${g.name || 'the group'}`} options={users.filter((u) => !g.user_ids.includes(u.value))} onChange={(v) => v && set({ groups: patch(draft.groups, g.id, { user_ids: [...g.user_ids, v] }) })} />}
            </div>
          </div>
        ))}
        {!draft.groups.length && <p className="muted">No groups yet.</p>}
      </SettingsSection>

      <SettingsSection title="Phone menus" description="Press 1 for sales, 2 for support. A key can open another menu. To use one, choose it above for incoming calls."
        actions={<button type="button" className="btn" disabled={off} onClick={() => set({ menus: [...draft.menus, { id: newId(), name: '', greeting: '', options: [{ digit: '1', action: { type: 'owner' } }], fallback: { type: 'voicemail' } }] })}><Plus size={14} aria-hidden /> Add menu</button>}>
        {draft.menus.map((m) => {
          const change = (p: Partial<PhoneMenu>) => set({ menus: patch(draft.menus, m.id, p) });
          const free = ALL_KEYS.filter((k) => !m.options.some((o) => o.digit === k));
          return (
            <div key={m.id} className="calling-card">
              <div className="calling-line">
                <input value={m.name} disabled={off} maxLength={60} placeholder="Menu name, such as Main menu" aria-label="Menu name" onChange={(e) => change({ name: e.target.value })} />
                <Remove what="menu" disabled={off} onClick={() => set({ menus: draft.menus.filter((x) => x.id !== m.id) })} />
              </div>
              <label>What callers hear
                <textarea rows={3} value={m.greeting} disabled={off} maxLength={1000} placeholder="Thanks for calling. For sales, press 1. For support, press 2." onChange={(e) => change({ greeting: e.target.value })} />
              </label>
              {m.options.map((o, i) => {
                const edit = (p: Partial<typeof o>) => change({ options: m.options.map((x, j) => (j === i ? { ...x, ...p } : x)) });
                return (
                  <div key={i} className="calling-key">
                    <Select value={o.digit} disabled={off} aria-label="Key" options={ALL_KEYS.filter((k) => k === o.digit || free.includes(k)).map((k) => ({ value: k, label: k }))} onChange={(digit) => edit({ digit })} />
                    <ActionPicker value={o.action} lists={lists} disabled={off} onChange={(action) => edit({ action })} label={`Key ${o.digit}`} />
                    <Remove what="key" disabled={off || m.options.length === 1} onClick={() => change({ options: m.options.filter((_, j) => j !== i) })} />
                  </div>
                );
              })}
              {free.length > 0 && <button type="button" className="btn small" disabled={off} onClick={() => change({ options: [...m.options, { digit: free[0]!, action: { type: 'owner' } }] })}><Plus size={14} aria-hidden /> Add key</button>}
              <div className="calling-key none">
                <span>No key pressed</span>
                <ActionPicker value={m.fallback} lists={lists} disabled={off} onChange={(fallback) => change({ fallback })} label="No key pressed" />
              </div>
            </div>
          );
        })}
        {!draft.menus.length && <p className="muted">No menus yet.</p>}
      </SettingsSection>

      <SettingsSection title="Voicemail and recording">
        <SettingRow label="Voicemail greeting" htmlFor="calling-greeting" hint="Read out by Twilio's voice. The people who were rung get an email when someone leaves a message.">
          <textarea id="calling-greeting" rows={3} value={draft.voicemail_greeting} disabled={off} maxLength={600} onChange={(e) => set({ voicemail_greeting: e.target.value })} />
        </SettingRow>
        <SettingRow label="Record calls" htmlFor="calling-recording" hint="Both people are told first. Consent laws differ by place, so check the ones that apply to you. Recordings are kept in your Twilio account until deleted.">
          <label className="toggle"><input id="calling-recording" type="checkbox" role="switch" checked={draft.recording} disabled={off} onChange={(e) => set({ recording: e.target.checked })} /> {draft.recording ? 'On' : 'Off'}</label>
        </SettingRow>
        {draft.recording && (
          <SettingRow label="What contacts hear" htmlFor="calling-notice">
            <input id="calling-notice" value={draft.recording_notice} disabled={off} maxLength={300} onChange={(e) => set({ recording_notice: e.target.value })} />
          </SettingRow>
        )}
        <SettingRow label="Transcripts" htmlFor="calling-transcripts" hint="Writes what was said on new recordings and voicemails. Made on this server, so the sound goes to no other company. Needs 2 GB of free memory while it works.">
          <label className="toggle"><input id="calling-transcripts" type="checkbox" role="switch" checked={draft.transcripts} disabled={off || (!draft.transcripts && !state.transcription.available)} onChange={(e) => set({ transcripts: e.target.checked })} /> {draft.transcripts ? 'On' : 'Off'}</label>
          {!state.transcription.available ? <p className="muted small">This server cannot make transcripts yet. Update the CRM first.</p> : !locked && state.transcripts && draft.transcripts && <TranscriptsNow initial={state.transcription} />}
        </SettingRow>
        <SettingRow label="AI summaries" htmlFor="calling-summaries" hint="A sentence or two on each new transcript: what the call was about and who agreed to do what. The transcript's text, never the sound, goes to the AI company whose key is used, and its cost counts toward the monthly cap in Settings > Automations.">
          <label className="toggle"><input id="calling-summaries" type="checkbox" role="switch" checked={draft.summaries} disabled={off || (!draft.summaries && (!state.summary_ai || !draft.transcripts))} onChange={(e) => set({ summaries: e.target.checked })} /> {draft.summaries ? 'On' : 'Off'}</label>
          {!state.summary_ai ? <p className="muted small">Add an Anthropic key in <Link to="/settings/card-scanner">Settings &gt; Card scanner</Link>, or an Anthropic or Gemini key in <Link to="/settings/connections">Settings &gt; Connections</Link>, first.</p>
            : !draft.transcripts ? <p className="muted small">Summaries are made from transcripts, which are off.</p>
              : <p className="muted small">Uses {state.summary_ai_from === 'card_scanner' ? 'the Anthropic (Claude) key in Settings > Card scanner' : state.summary_ai === 'anthropic' ? 'your Anthropic (Claude) key' : 'your Google Gemini key'}.</p>}
        </SettingRow>
      </SettingsSection>

      <SaveBar dirty={dirty} error={error}>
        <button className="btn" disabled={!dirty || busy} onClick={() => { setDraft(draftOf(state)); setError(null); }}>Discard</button>
        <button className="btn primary" disabled={!dirty || off} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </SaveBar>
    </SettingsPage>
  );
}

// The speech model's download, then how many recordings wait
function TranscriptsNow({ initial }: { initial: Transcription }) {
  const [t, setT] = useState(initial);
  useEffect(() => {
    const every = window.setInterval(() => void api<Transcription>('GET', '/v1/calls/settings/transcripts').then(setT).catch(() => undefined), 5000);
    return () => window.clearInterval(every);
  }, []);
  const { state, percent, error } = t.model;
  if (state === 'failed') return <p className="small"><StatusPill tone="failed">Download failed</StatusPill> The speech model could not be downloaded: {error}. It is tried again within the hour, once nobody is using the CRM or a recording waits.</p>;
  if (state === 'none') return <p className="small" role="status"><StatusPill tone="pending">Getting ready</StatusPill> The speech model (490 MB) downloads by itself once nobody has used the CRM for ten minutes, or as soon as there is a recording to write out.</p>;
  if (state !== 'ready') return <p className="small" role="status"><StatusPill tone="pending">Getting ready</StatusPill> Downloading the speech model (490 MB){percent ? `, ${percent}%` : ''}. Recordings wait until it is here.</p>;
  if (t.low_memory && t.waiting) return <p className="small"><StatusPill tone="pending">Waiting for memory</StatusPill> {t.waiting} waiting. The server has less than 2 GB of free memory.</p>;
  return <p className="small"><StatusPill tone="on">Ready</StatusPill>{t.waiting ? ` ${t.waiting} waiting` : ''}</p>;
}

function Remove({ what, disabled, onClick }: { what: string; disabled: boolean; onClick: () => void }) {
  return <button type="button" className="btn small" disabled={disabled} onClick={onClick} aria-label={`Remove this ${what}`} title={`Remove this ${what}`}><Trash2 size={14} aria-hidden /></button>;
}

const ACTIONS: { value: ActionType; label: string }[] = [
  { value: 'owner', label: "Ring the contact's owner, then the main group" }, { value: 'group', label: 'Ring a group' }, { value: 'user', label: 'Ring a person' },
  { value: 'menu', label: 'Play a phone menu' }, { value: 'voicemail', label: 'Take a voicemail' }, { value: 'number', label: 'Forward to another number' },
  { value: 'message', label: 'Say something and hang up' }
];

function ActionPicker({ value, lists, disabled, onChange, label }: {
  value: Action; lists: { users: SelectOption[]; groups: SelectOption[]; menus: SelectOption[] }; disabled: boolean; onChange: (a: Action) => void; label: string;
}) {
  const t = value.type;
  return (
    <div className="calling-action">
      <Select value={t} options={ACTIONS} disabled={disabled} aria-label={label} onChange={(v) => onChange({ type: v as ActionType })} />
      {t === 'group' && <Select value={value.group_id ?? ''} placeholder={lists.groups.length ? 'Choose a group' : 'Add a group below first'} options={lists.groups} disabled={disabled} aria-label={`${label}: group`} onChange={(group_id) => onChange({ type: t, group_id })} />}
      {t === 'user' && <Select value={value.user_id ?? ''} placeholder="Choose a person" options={lists.users} disabled={disabled} aria-label={`${label}: person`} onChange={(user_id) => onChange({ type: t, user_id })} />}
      {t === 'menu' && <Select value={value.menu_id ?? ''} placeholder={lists.menus.length ? 'Choose a menu' : 'Add a menu below first'} options={lists.menus} disabled={disabled} aria-label={`${label}: menu`} onChange={(menu_id) => onChange({ type: t, menu_id })} />}
      {t === 'voicemail' && <Select value={value.group_id ?? ''} options={[{ value: '', label: 'Email the owner, or the main group' }, ...lists.groups.map((g) => ({ ...g, label: `Email ${g.label}` }))]} disabled={disabled} aria-label={`${label}: who is told`} onChange={(group_id) => onChange(group_id ? { type: t, group_id } : { type: t })} />}
      {t === 'number' && <input type="tel" value={value.number ?? ''} maxLength={40} placeholder="+1 555-555-5555" disabled={disabled} aria-label={`${label}: number`} onChange={(e) => onChange({ type: t, number: e.target.value })} />}
      {t === 'message' && <textarea rows={2} value={value.text ?? ''} maxLength={600} placeholder="We are closed today. Please call back tomorrow." disabled={disabled} aria-label={`${label}: message`} onChange={(e) => onChange({ type: t, text: e.target.value })} />}
    </div>
  );
}
