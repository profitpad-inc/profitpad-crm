import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Router, UNSAFE_LocationContext, UNSAFE_NavigationContext, UNSAFE_RouteContext, createPath, parsePath, useLocation, useNavigate,
  type Location, type Navigator, type To
} from 'react-router-dom';
import { api, getSchema, type CrmRecord, type ObjectDef } from '../lib/api';
import { useApp } from '../lib/app-context';
import { DialogsOnBody } from '../lib/dialogs-on-body';
import { displayName } from '../lib/display';
import { LiveContext, bumpVersions, useLiveRecords, type LiveEvents } from '../lib/live';
import { SnippetRecordProvider } from '../lib/snippets';
import { ActivityStream, loadAssociatedPage, NO_CALL_OR_EMAIL, useCompose, type ActivityTab, type Associated } from '../pages/RecordPage';
import type { RecordTab, RecordTabsContent } from '../view-runtime/protocol';
import { COMPOSE_OBJECTS } from './ActivityComposer';
import { Loading } from './Loading';

// <RecordTabs> in a custom view: the record page's own Emails and SMS tabs
// (ActivityStream in pages/RecordPage.tsx, the same components, not copies),
// drawn by the CRM page over the box the view keeps for them
// (pages/CustomView.tsx). They run with the viewer's session, so sending,
// live updates, dialogs and permissions are the record page's, and the view's
// code never sees a message.

const TAB_OF: Record<RecordTab, ActivityTab> = { emails: 'emails', sms: 'sms_messages' };

// ---- the tabs' own address ---------------------------------------------------------

// On a record page the open tab, an opened email, the search and the picked
// contact live in the address. A view's address is the view's own, so here
// they live in the history entry's state instead: the browser's Back still
// closes an opened email, and a reload keeps it open.
interface Place { search: string; state: unknown; key: string }
interface HistoryState { recordTabs?: Record<string, Place>; recordPanel?: { object: string; id: string } }
// (BrowserRouter keeps a navigation's state in usr)
const historyState = () => ((window.history.state as { usr?: HistoryState } | null)?.usr ?? null);
// what the view's own navigations carry along, so they close neither an email
// nor the record panel (ViewRecordPanel.tsx)
export const keepRecordTabs = (): HistoryState | undefined => {
  const { recordTabs, recordPanel } = historyState() ?? {};
  return recordTabs || recordPanel ? { ...(recordTabs && { recordTabs }), ...(recordPanel && { recordPanel }) } : undefined;
};

function TabsRouter({ id, onPush, children }: { id: string; onPush: () => void; children: ReactNode }) {
  const outer = useLocation();
  const outerNavigate = useNavigate();
  const { navigator: outerNavigator } = useContext(UNSAFE_NavigationContext);
  // not an address of the CRM, so a link to the record itself is told from a change of tab
  const pathname = `/record-tabs/${id}`;
  const place = (outer.state as HistoryState | null)?.recordTabs?.[id];
  const location = useMemo<Location>(
    () => ({ pathname, search: place?.search ?? '', hash: '', state: place?.state ?? null, key: place?.key ?? 'default' }) as Location,
    [pathname, place]
  );
  const latest = useRef({ outerNavigate, onPush });
  latest.current = { outerNavigate, onPush };
  const navigator = useMemo<Navigator>(() => {
    const to = (target: To, state: unknown, replace: boolean) => {
      const path = typeof target === 'string' ? parsePath(target) : target;
      const { outerNavigate: go, onPush: pushed } = latest.current;
      // a link out of the tabs: the CRM goes there
      if (path.pathname && path.pathname !== pathname) return void go(target, { state, replace });
      const next: Place = { search: path.search ?? '', state: state ?? null, key: Math.random().toString(36).slice(2, 10) };
      const { pathname: at, search, hash } = window.location;
      if (!replace) pushed();
      void go({ pathname: at, search, hash }, { replace, state: { ...historyState(), recordTabs: { ...historyState()?.recordTabs, [id]: next } } });
    };
    return {
      createHref: (target) => outerNavigator.createHref(target),
      push: (target, state) => to(target, state, false),
      replace: (target, state) => to(target, state, true),
      go: (n) => void latest.current.outerNavigate(n)
    };
  }, [id, pathname, outerNavigator]);
  return (
    // a Router refuses to be inside another one, so this one is told it is not
    <UNSAFE_LocationContext.Provider value={null as never}>
      <UNSAFE_RouteContext.Provider value={{ outlet: null, matches: [], isDataRoute: false }}>
        <Router location={location} navigator={navigator}>{children}</Router>
      </UNSAFE_RouteContext.Provider>
    </UNSAFE_LocationContext.Provider>
  );
}

// ---- the tabs -----------------------------------------------------------------------

type Counts = Record<RecordTab, number>;

// Give it a key of the object, the record and the tabs (recordTabsKey), so
// another record starts fresh.
export function ViewRecordTabs({ object, id, tabs, onPush, onCounts }: RecordTabsContent & {
  // it added a step to the browser's history (an email was opened)
  onPush: () => void;
  onCounts: (counts: Counts) => void;
}) {
  return (
    <DialogsOnBody.Provider value>
      <TabsRouter id={recordTabsKey({ object, id, tabs })} onPush={onPush}>
        <Tabs object={object} id={id} tabs={tabs} onCounts={onCounts} />
      </TabsRouter>
    </DialogsOnBody.Provider>
  );
}
export const recordTabsKey = ({ object, id, tabs }: RecordTabsContent) => `${object}-${id}-${tabs.join('-')}`;

function Tabs({ object, id, tabs, onCounts }: RecordTabsContent & { onCounts: (counts: Counts) => void }) {
  const { objectByName } = useApp();
  const [schema, setSchema] = useState<ObjectDef | null>(null);
  const [record, setRecord] = useState<CrmRecord | null>(null);
  const [associated, setAssociated] = useState<Associated[]>([]);
  const [error, setError] = useState<string | null>(null);
  const associatesWith = objectByName.get(object)?.associates_with;

  // whom an email can go to and what can be attached to it
  const loadAssociations = useCallback(async () => {
    const groups = await Promise.all(['contacts', 'files'].filter((o) => objectByName.has(o) && associatesWith?.includes(o))
      .map((o) => loadAssociatedPage(object, id, o, 100).catch(() => null)));
    setAssociated(groups.filter((g) => g !== null));
  }, [object, id, objectByName, associatesWith]);
  const loadRecord = useCallback(async () => {
    const r = await api<CrmRecord>('GET', `/v1/objects/${encodeURIComponent(object)}/${encodeURIComponent(id)}`);
    // readable only through an @mention: the record page shows no tabs then either
    if (r.via_mention) throw new Error('You do not have access to this record.');
    return r;
  }, [object, id]);
  useEffect(() => {
    let live = true;
    Promise.all([getSchema(object), loadRecord()])
      .then(([s, r]) => { if (live) { setSchema(s); setRecord(r); } })
      .catch((err) => { if (live) setError((err as Error).message); });
    return () => { live = false; };
  }, [object, loadRecord]);
  useEffect(() => { loadAssociations().catch(() => undefined); }, [loadAssociations]);

  // live updates, as on the record page: the record, the contacts whose texts show and the loaded emails
  const [versions, setVersions] = useState<Map<string, number>>(new Map());
  const [stamp, setStamp] = useState(0);
  const [streamKeys, setStreamKeys] = useState('');
  const [smsKeys, setSmsKeys] = useState('');
  const onLoaded = useCallback((keys: string[]) => setStreamKeys(keys.slice(0, 100).join(',')), []);
  // sorted: a new text reorders the contacts, which must not reopen the live stream
  const onSmsContacts = useCallback((ids: string[]) => setSmsKeys(ids.map((x) => `contacts:${x}`).sort().join(',')), []);
  const watch = useMemo(() => [...new Set([`${object}:${id}`, ...smsKeys.split(','), ...streamKeys.split(',')].filter(Boolean))].slice(0, 200), [object, id, smsKeys, streamKeys]);
  useLiveRecords(watch, (events: LiveEvents) => {
    setVersions((prev) => bumpVersions(prev, events, watch));
    setStamp((n) => n + 1);
    if (events !== 'all' && !events.some((e) => e.object === object && e.id === id)) return;
    loadAssociations().catch(() => undefined);
    loadRecord().then(setRecord).catch(() => undefined);
  });
  const live = useMemo(() => ({ versions, stamp }), [versions, stamp]);

  const { compose, canSend, onComposeDirty, startCompose, closeCompose } = useCompose();
  const told = useCallback((c: Record<string, number>) => onCounts({ emails: c.emails ?? 0, sms: c.sms_messages ?? 0 }), [onCounts]);

  if (error) return <div className="error">{error}</div>;
  if (!schema || !record) return <Loading />;
  const has = (o: string) => objectByName.has(o) && schema.activity_types.includes(o);
  const shown = tabs.map((t) => TAB_OF[t]).filter((t) => (t === 'sms_messages' && object !== 'contacts' ? has(t) && objectByName.has('contacts') : has(t) && associatesWith?.includes(t)));
  if (!shown.length) {
    return <div className="muted small">{schema.label_plural} have no {tabs.map((t) => (t === 'sms' ? 'SMS' : 'Emails')).join(' or ')} tab.</div>;
  }
  const canWrite = canSend && record.record_status !== 'archived' && COMPOSE_OBJECTS.includes('emails') && shown.includes('emails') && !NO_CALL_OR_EMAIL.includes(object);
  return (
    <LiveContext.Provider value={live}>
      <SnippetRecordProvider object={object} id={id}>
        {/* phones: whose texts these are, over the conversation while the keyboard is open */}
        <div className="view-record-name">{displayName(record.properties, record.id)}</div>
        <ActivityStream object={object} id={record.id} record={record} associated={associated} schema={schema} only={shown}
          onChanged={loadAssociations} onLoaded={onLoaded} onSmsContacts={onSmsContacts} onCounts={told}
          compose={compose} onComposeDirty={onComposeDirty} canSend={canSend}
          onReply={canWrite ? (to, start) => void startCompose('emails', 'send', { to, start }) : null}
          onCompose={(o, mode) => { if (o) void startCompose(o, mode); else closeCompose(); }} />
      </SnippetRecordProvider>
    </LiveContext.Provider>
  );
}
