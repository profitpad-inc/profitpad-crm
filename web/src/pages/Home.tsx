import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { AtSign, Briefcase, Check, CheckSquare, Clock, Sparkles, X } from 'lucide-react';
import { api, can, getOnce, getSchema, GET_STARTED, UNREAD_MENTIONS, type CrmRecord, type ObjectDef, type Property, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { formatValue, objectIcon, recordName } from '../lib/display';
import { useIsMobile } from '../lib/use-mobile';
import { onRecentChange, recentVisits, type RecentVisit } from '../lib/recent';
import { scrollToSection } from '../lib/nav';
import { Loading } from '../components/Loading';
import { InstallAppCard } from '../components/InstallAppCard';
import { AI_PROVIDERS, aiToConnect, ConnectAiModal, type AiProviderId } from '../components/ConnectAi';
import { CopyField, EmptyState } from '../components/settings';
import { useSandboxKnown } from '../lib/sandbox';
import '../home.css';

// Home: a place to start the day. The greeting, then cards across the full
// width: your open tasks (due first, with one-click complete), your open deals
// by stage, the records you looked at last (kept in this browser, lib/recent.ts)
// and unread mentions. The objects in the menu sit in one slim row of counts
// at the bottom. On a first visit a short "get started" card offers a few
// first steps, connecting Claude first, until it is dismissed (remembered in this browser); the public sandbox
// shows things to try instead (SandboxTryCard). On a phone outside
// the installed app, a card offers to add the CRM to the home screen
// (components/InstallAppCard.tsx), except in the sandbox.

const WELCOME_KEY = 'pcrm.home.welcomeDismissed';
const SANDBOX_TRY_KEY = 'pcrm.home.sandboxTryDismissed';
const reportPrompt = (firstName?: string) => 'In ProfitPad CRM Sandbox, build me a report of open deals by stage, with the total value of each stage and a list of the five biggest deals.' + (firstName ? ` Name it "${firstName}'s Dash" and publish it immediately.` : ' Publish it immediately.');
const TASK_LIMIT = 8;
const DEAL_LIMIT = 100;
const DEALS_PER_STAGE = 3;

// Nothing on Home may move once it can be seen: a part shows when what is above
// it has its answer, so it never gets pushed down under someone's finger. After
// this long everything shows, answered or not.
const SHOW_ALL_MS = 4_000;
type Part = 'top' | 'tasks' | 'deals' | 'mentions';
type OnReady = (part: Part) => void;
// calls it once the part has its answer (or failed)
function useReady(part: Part, ready: boolean, onReady: OnReady) {
  useEffect(() => { if (ready) onReady(part); }, [part, ready, onReady]);
}

const first = (v: unknown): string | null => {
  const x = Array.isArray(v) ? v[0] : v;
  return x === null || x === undefined || x === '' ? null : String(x);
};

export function Home() {
  const { me, nav, objectByName } = useApp();
  const objects = [...new Set(nav.flatMap((i) => (i.type === 'section' ? i.items : [i])).filter((i) => i.type === 'object').map((i) => (i as { object: string }).object))]
    .filter((o) => objectByName.has(o));
  const userId = me.user?.id ?? null;

  const firstName = me.user?.first_name || me.user?.name?.split(' ')[0];
  const mobile = useIsMobile();
  const sandbox = useSandboxKnown();
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);

  const [ready, setReady] = useState<ReadonlySet<Part>>(new Set());
  const onReady = useCallback<OnReady>((part) => setReady((prev) => (prev.has(part) ? prev : new Set([...prev, part]))), []);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShowAll(true), SHOW_ALL_MS);
    return () => clearTimeout(t);
  }, []);
  const hasTasks = !!userId && objectByName.has('tasks');
  const hasDeals = !!userId && objectByName.has('deals');
  const topReady = showAll || ((!me.user || ready.has('top')) && (!mobile || sandbox !== null));
  const tasksReady = showAll || !hasTasks || ready.has('tasks');
  const dealsReady = showAll || !hasDeals || ready.has('deals');
  const cardsReady = topReady && tasksReady && dealsReady;
  // it keeps its place in the grid, so the cards beside it do not change size either
  const slot = (shown: boolean) => (shown ? 'home-slot' : 'home-slot waiting');
  return (
    <div className="page home">
      <header className="home-head">
        <div className="home-date">{today}</div>
        <h1 className="page-title">{firstName ? `Welcome back, ${firstName}` : 'Welcome'}</h1>
        {!mobile && <p className="muted">Press <kbd>{mac ? '⌘' : 'Ctrl'}</kbd> <kbd>K</kbd> to search records, pages and actions, or <kbd>?</kbd> for every shortcut.</p>}
      </header>
      {!me.is_admin && me.readable_objects.length === 0 && (
        <div className="callout">You don’t have access to anything yet. Ask an admin to give you a role.</div>
      )}
      <div className="home-top" hidden={!topReady}>
        {/* never in the sandbox: a demo is not worth a place on the home screen */}
        {mobile && sandbox === false && <InstallAppCard />}
        {me.user && <WelcomeCard onReady={onReady} />}
      </div>
      {!topReady && <Loading />}
      <div className="home-grid" hidden={!topReady}>
        {hasTasks && <TasksCard userId={userId} onReady={onReady} />}
        {/* on a phone the deals are under the tasks, on a computer beside them */}
        {hasDeals && <div className={slot(!mobile || tasksReady)}><DealsCard userId={userId} onReady={onReady} /></div>}
        <div className={slot(cardsReady)}><RecentCard /></div>
        {me.user && <div className={slot(cardsReady)}><MentionsCard onReady={onReady} /></div>}
      </div>
      {objects.length > 0 && <div className={slot(cardsReady && (showAll || !me.user || ready.has('mentions')))}><ObjectCounts objects={objects} /></div>}
    </div>
  );
}

// A Home card: a title with an optional link on the right, then its content
function Card({ title, icon, link, children }: { title: string; icon: ReactNode; link?: { to: string; label: string }; children: ReactNode }) {
  return (
    <section className="home-card">
      <div className="home-card-head">
        <h2>{icon}{title}</h2>
        {link && <Link to={link.to} className="home-card-link">{link.label}</Link>}
      </div>
      <div className="home-card-body">{children}</div>
    </section>
  );
}

// First day: a few things worth doing, dismissible for good (in this browser)
function WelcomeCard({ onReady }: { onReady: OnReady }) {
  // nothing until it is known which card belongs here, so the wrong one never flashes
  const sandbox = useSandboxKnown();
  useReady('top', sandbox === true, onReady);
  if (sandbox === null) return null;
  return sandbox ? <SandboxTryCard /> : <GetStartedCard onReady={onReady} />;
}

// Whether a card was dismissed in this browser, and how to dismiss it
function useDismissed(key: string): [boolean, () => void] {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(key) === '1'; } catch { return false; }
  });
  return [dismissed, () => {
    setDismissed(true);
    try { localStorage.setItem(key, '1'); } catch { /* shows again next time */ }
  }];
}

// The public sandbox: things to try, in place of setting up an account that is wiped every week
function SandboxTryCard() {
  const [dismissed, dismiss] = useDismissed(SANDBOX_TRY_KEY);
  const [connecting, setConnecting] = useState<AiProviderId | null>(null);
  const { me } = useApp();
  const firstName = me.user?.first_name?.trim() || me.user?.name?.trim().split(/\s+/)[0];
  if (dismissed) return null;
  return (
    <section className="home-welcome home-try" aria-label="Take it for a spin">
      <div className="home-welcome-text">
        <h2>Take it for a spin</h2>
        <p className="muted">Six things to try while you’re here.</p>
      </div>
      <ol className="home-welcome-steps">
        <li>
          <Link to="/scan">Scan a business card</Link>
          <p className="muted">Take a photo and get a contact from it. Everyone in the sandbox can see what you save.</p>
        </li>
        <li>
          <Link to="/objects/companies?create=1">Create a company</Link>
          <p className="muted">Add your own, or make one up.</p>
        </li>
        <li>
          <Link to="/objects/contacts?create=1">Create a contact and text them</Link>
          <p className="muted">Use your own cell number (US or Canada), then send a text from the contact’s Texts tab. Everyone in the sandbox can see it until the weekly wipe.</p>
        </li>
        <li>
          <Link to="/settings/navigation?tab=hotbar">Customize your hotbar</Link>
          <p className="muted">Pick what shows along the bottom of the screen on your phone.</p>
        </li>
        <li>
          Connect your AI
          <p className="muted">Look up and update records by chatting with it.</p>
          <div className="home-try-ai">
            {AI_PROVIDERS.map((p) => (
              <button key={p.id} type="button" className="btn small" onClick={() => setConnecting(p.id)} aria-label={`Connect ${p.name}`}><Sparkles size={14} aria-hidden /> {AI_PROVIDERS.length > 1 ? p.name : `Connect ${p.name}`}</button>
            ))}
          </div>
        </li>
        <li>
          Create a custom report
          <p className="muted">Once your AI is connected, paste this into a chat:</p>
          <CopyField value={reportPrompt(firstName)} label="Example report prompt" />
        </li>
      </ol>
      <button type="button" className="icon-btn home-welcome-close" onClick={dismiss} aria-label="Dismiss things to try" title="Dismiss">
        <X size={16} />
      </button>
      {/* on <body>, so it doesn't pick up the card's text styles */}
      {connecting && createPortal(<ConnectAiModal providerId={connecting} onClose={() => setConnecting(null)} />, document.body)}
    </section>
  );
}

interface StepsDone { connected_apps: string[]; calendar: boolean; email_signature: boolean }

// Only the steps this user has not done yet; gone once none are left
function GetStartedCard({ onReady }: { onReady: OnReady }) {
  const { me, objectByName } = useApp();
  const [dismissed, dismiss] = useDismissed(WELCOME_KEY);
  const [connecting, setConnecting] = useState<AiProviderId | null>(null);
  const [done, setDone] = useState<StepsDone | null>(null);
  useReady('top', dismissed || !!done, onReady);
  useEffect(() => {
    if (dismissed) return;
    // if the check fails, every step shows
    const check = (first = false) => (first ? getOnce<StepsDone>(GET_STARTED) : api<StepsDone>('GET', GET_STARTED)).then(setDone)
      .catch(() => setDone((d) => d ?? { connected_apps: [], calendar: false, email_signature: false }));
    void check(true);
    // connecting happens in another tab or app: look again on the way back
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [dismissed]);
  // nothing until it is known what is done, so a finished step never flashes
  if (dismissed || !done) return null;
  // with AI access off, only an admin can turn it on (the guide says where)
  const canConnect = me.security?.mcp_enabled !== false || me.is_admin;
  const canImport = objectByName.has('contacts') && can(me, 'import');
  const toConnect = canConnect ? aiToConnect(done.connected_apps) : [];
  // an open guide stays open when its step gets done behind it
  if (!connecting && toConnect.length === 0 && !canImport && done.calendar && done.email_signature) return null;
  return (
    <section className="home-welcome" aria-label="Get started">
      <div className="home-welcome-text">
        <h2>Get started</h2>
        <p className="muted">A few things that make the CRM useful from day one.</p>
      </div>
      <ol className="home-welcome-steps">
        {toConnect.map((p) => (
          <li key={p.id}><button type="button" className="link-btn" onClick={() => setConnecting(p.id)}>Connect {p.name}</button></li>
        ))}
        {canImport && <li><Link to="/objects/contacts?import=1">Import your contacts</Link></li>}
        {!done.calendar && <li><Link to="/settings/calendars">Connect your calendar</Link></li>}
        {!done.email_signature && <li><Link to="/settings#email-signature" onClick={() => scrollToSection('email-signature', 'Email signature')}>Set your email signature</Link></li>}
      </ol>
      <button type="button" className="icon-btn home-welcome-close" onClick={dismiss} aria-label="Dismiss get started" title="Dismiss">
        <X size={16} />
      </button>
      {/* on <body>, so it doesn't pick up the card's text styles */}
      {connecting && createPortal(<ConnectAiModal providerId={connecting} onClose={() => setConnecting(null)} />, document.body)}
    </section>
  );
}

// "See all": the table with the card's own filters, so its count matches
function seeAll(object: string, filters: Record<string, unknown>[]): string {
  return `/objects/${object}?filters=${encodeURIComponent(JSON.stringify([filters]))}`;
}

// Open tasks assigned to me, the soonest due first; the round button completes one
function TasksCard({ userId, onReady }: { userId: string; onReady: OnReady }) {
  const { toast } = useApp();
  const [data, setData] = useState<{ schema: ObjectDef; done: string | null; rows: CrmRecord[]; total: number; filters: Record<string, unknown>[] } | null>(null);
  const [error, setError] = useState(false);
  useReady('tasks', !!data || error, onReady);

  const load = useCallback(async () => {
    try {
      const schema = await getSchema('tasks');
      const status = schema.properties.find((p) => p.api_name === 'status');
      // the "completed" choice, by its value or its label
      const done = status?.dropdown_options?.find((o) => o.api_value === 'completed' || /^complete/i.test(o.label))?.api_value ?? null;
      const has = (n: string) => schema.properties.some((p) => p.api_name === n);
      const filters: Record<string, unknown>[] = [{ property: 'owner', operator: 'in', values: [userId] }];
      if (done) filters.push({ property: 'status', operator: 'not_in', values: [done] });
      const res = await api<SearchResult>('QUERY', '/v1/objects/tasks/search', {
        filter_groups: [{ filters }],
        sorts: has('due_at') ? [{ property: 'due_at', direction: 'asc' }] : undefined,
        limit: TASK_LIMIT,
        properties: ['name', 'subject', 'due_at', 'status', 'priority'].filter(has)
      });
      setData({ schema, done, rows: res.results, total: res.total, filters });
    } catch {
      setError(true);
    }
  }, [userId]);
  useEffect(() => { void load(); }, [load]);

  async function complete(task: CrmRecord) {
    if (!data?.done) return;
    // gone from the list at once; put back if the save fails
    setData((d) => d && { ...d, rows: d.rows.filter((r) => r.id !== task.id), total: d.total - 1 });
    try {
      await api('PATCH', `/v1/objects/tasks/${task.id}`, { properties: { status: data.done } });
      toast('Task completed');
    } catch {
      toast('Could not complete the task. Try again.');
      void load();
    }
  }

  const dueProp = data?.schema.properties.find((p) => p.api_name === 'due_at');
  const now = Date.now();
  return (
    <Card title="Your tasks" icon={<CheckSquare size={16} strokeWidth={1.75} />} link={data && data.total > 0 ? { to: seeAll('tasks', data.filters), label: `See all ${data.total.toLocaleString()}` } : undefined}>
      {error ? <p className="muted">Your tasks could not be loaded. Reload the page to try again.</p>
        : !data ? <Loading />
          : data.rows.length === 0 ? (
            <EmptyState compact title="No open tasks" action={<Link to="/objects/tasks?create=1" className="btn small">Create task</Link>}>
              Tasks assigned to you show here.
            </EmptyState>
          ) : (
            <ul className="home-list">
              {data.rows.map((t) => {
                const due = first(t.properties.due_at);
                const overdue = !!due && new Date(due).getTime() < now;
                return (
                  <li key={t.id} className="home-task">
                    {data.done && data.schema.permissions.edit && (
                      <button type="button" className="home-task-check" onClick={() => void complete(t)} aria-label={`Complete ${recordName(t)}`} title="Mark as completed">
                        <Check size={14} strokeWidth={2.25} />
                      </button>
                    )}
                    <Link to={`/objects/tasks/${t.id}`} className="home-list-main">
                      <span className="home-list-label">{recordName(t)}</span>
                      {due && dueProp && <span className={`home-list-detail${overdue ? ' overdue' : ''}`}>{overdue ? 'Overdue, ' : 'Due '}{formatValue(dueProp, due)}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
    </Card>
  );
}

// An amount in a currency, or plain when the currency is unknown
function money(amount: number, currency: string | null, amountProp: Property | undefined): string {
  if (currency && /^[A-Z]{3}$/.test(currency)) {
    try {
      return amount.toLocaleString(undefined, { style: 'currency', currency, maximumFractionDigits: 2 });
    } catch {
      // an unknown code: shown plain below
    }
  }
  return amountProp ? formatValue(amountProp, amount) : amount.toLocaleString();
}

// My open deals (closed stages left out), grouped by stage in pipeline order, with totals
function DealsCard({ userId, onReady }: { userId: string; onReady: OnReady }) {
  const [data, setData] = useState<{ schema: ObjectDef; rows: CrmRecord[]; total: number; filters: Record<string, unknown>[] } | null>(null);
  const [error, setError] = useState(false);
  useReady('deals', !!data || error, onReady);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const schema = await getSchema('deals');
        const has = (n: string) => schema.properties.some((p) => p.api_name === n);
        const stage = schema.properties.find((p) => p.api_name === 'stage');
        const closed = (stage?.dropdown_options ?? []).filter((o) => o.is_closed).map((o) => o.api_value);
        const filters: Record<string, unknown>[] = [{ property: 'owner', operator: 'in', values: [userId] }];
        if (closed.length) filters.push({ property: 'stage', operator: 'not_in', values: closed });
        const res = await api<SearchResult>('QUERY', '/v1/objects/deals/search', {
          filter_groups: [{ filters }],
          sorts: has('close_date') ? [{ property: 'close_date', direction: 'asc' }] : undefined,
          limit: DEAL_LIMIT,
          properties: ['name', 'amount', 'stage', 'currency', 'close_date'].filter(has)
        });
        if (!cancelled) setData({ schema, rows: res.results, total: res.total, filters });
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => { cancelled = true; };
  }, [userId]);

  const stageProp = data?.schema.properties.find((p) => p.api_name === 'stage');
  const amountProp = data?.schema.properties.find((p) => p.api_name === 'amount');
  // stages in pipeline order (by display order), unknown or empty stages last
  const order = new Map((stageProp?.dropdown_options ?? []).map((o) => [o.api_value, o.display_order]));
  const groups = new Map<string, CrmRecord[]>();
  for (const d of data?.rows ?? []) {
    const s = first(d.properties.stage) ?? '';
    groups.set(s, [...(groups.get(s) ?? []), d]);
  }
  const stages = [...groups.keys()].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
  // a stage's total, one figure per currency
  const totals = (deals: CrmRecord[]) => {
    const sums = new Map<string, number>();
    for (const d of deals) {
      const n = Number(first(d.properties.amount));
      if (!Number.isFinite(n) || first(d.properties.amount) === null) continue;
      const c = first(d.properties.currency) ?? '';
      sums.set(c, (sums.get(c) ?? 0) + n);
    }
    return [...sums].map(([c, n]) => money(n, c || null, amountProp)).join(' + ');
  };

  return (
    <Card title="Your open deals" icon={<Briefcase size={16} strokeWidth={1.75} />} link={data && data.total > 0 ? { to: seeAll('deals', data.filters), label: `See all ${data.total.toLocaleString()}` } : undefined}>
      {error ? <p className="muted">Your deals could not be loaded. Reload the page to try again.</p>
        : !data ? <Loading />
          : data.rows.length === 0 ? (
            <EmptyState compact title="No open deals" action={<Link to="/objects/deals?create=1" className="btn small">Create deal</Link>}>
              Deals you own that are not yet won or lost show here.
            </EmptyState>
          ) : (
            <div className="home-stages">
              {stages.map((s) => {
                const deals = groups.get(s) ?? [];
                const sum = totals(deals);
                return (
                  <div key={s} className="home-stage">
                    <div className="home-stage-head">
                      <span>{s && stageProp ? formatValue(stageProp, s) : 'No stage'} <span className="muted">{deals.length}</span></span>
                      {sum && <span className="home-stage-sum">{sum}</span>}
                    </div>
                    <ul className="home-list">
                      {deals.slice(0, DEALS_PER_STAGE).map((d) => {
                        const amount = first(d.properties.amount);
                        return (
                          <li key={d.id}>
                            <Link to={`/objects/deals/${d.id}`} className="home-list-main row">
                              <span className="home-list-label">{recordName(d)}</span>
                              {amount !== null && <span className="home-list-amount">{money(Number(amount), first(d.properties.currency), amountProp)}</span>}
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                    {deals.length > DEALS_PER_STAGE && <div className="muted home-more">and {deals.length - DEALS_PER_STAGE} more</div>}
                  </div>
                );
              })}
              {data.total > data.rows.length && <div className="muted home-more">Showing the {data.rows.length} closing soonest.</div>}
            </div>
          )}
    </Card>
  );
}

// The records opened last in this browser
function RecentCard() {
  const { objectByName } = useApp();
  const [visits, setVisits] = useState<RecentVisit[]>(recentVisits);
  useEffect(() => onRecentChange(() => setVisits(recentVisits())), []);
  const shown = visits.filter((v) => objectByName.has(v.object) || v.object === 'lists').slice(0, 8);
  return (
    <Card title="Recently viewed" icon={<Clock size={16} strokeWidth={1.75} />}>
      {shown.length === 0 ? (
        <EmptyState compact title="Nothing yet">Records you open show here, so you can get back to them in one click.</EmptyState>
      ) : (
        <ul className="home-list">
          {shown.map((v) => {
            const Icon = objectIcon(v.object);
            return (
              <li key={v.path}>
                <Link to={v.path} className="home-list-main row">
                  <Icon size={16} strokeWidth={1.75} className="home-list-icon" />
                  <span className="home-list-label">{v.label}</span>
                  <span className="home-list-detail">{objectByName.get(v.object)?.label_singular ?? 'List'}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

interface Mention {
  kind: 'note' | 'comment';
  note_id?: string;
  comment_id?: string;
  activity: { object: string; object_type_id: string; id: string };
  created_at: string;
  mentioned_by: { id: string; name: string | null } | null;
  excerpt: string;
  record: { object: string; label: string; id: string; name: string | null } | null;
}

// objects listed in a record's activity stream (the same list as MentionsMenu)
const STREAM_OBJECTS = ['calls', 'emails', 'notes', 'tasks', 'form_submissions'];
// where a mention opens: the same place as in the sidebar's Mentions list
function mentionLink(m: Mention): string {
  const a = m.activity;
  const comment = m.kind === 'comment' ? `comment=${m.comment_id}` : '';
  if (m.record && STREAM_OBJECTS.includes(a.object)) return `/objects/${m.record.object}/${m.record.id}?${a.object_type_id}=${a.id}${comment ? `&${comment}` : ''}`;
  return `/objects/${a.object}/${a.id}${comment ? `?${comment}` : ''}`;
}

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

// Unread mentions (notes and comments someone tagged me in)
function MentionsCard({ onReady }: { onReady: OnReady }) {
  const [list, setList] = useState<Mention[] | null>(null);
  const [error, setError] = useState(false);
  useReady('mentions', !!list || error, onReady);
  useEffect(() => {
    getOnce<{ results: Mention[] }>(UNREAD_MENTIONS)
      .then((r) => setList(r.results))
      .catch(() => setError(true));
  }, []);
  // a bare API key has no mentions: no card
  if (error) return null;
  return (
    <Card title="Mentions" icon={<AtSign size={16} strokeWidth={1.75} />}>
      {!list ? <Loading />
        : list.length === 0 ? (
          <EmptyState compact title="No unread mentions">When someone tags you with @ in a note or a comment, it shows here.</EmptyState>
        ) : (
          <ul className="home-list">
            {list.slice(0, 5).map((m) => (
              <li key={m.comment_id ?? m.note_id}>
                <Link to={mentionLink(m)} className="home-list-main">
                  <span className="home-list-label">{m.mentioned_by?.name ?? 'Someone'} on {m.record?.name ?? m.record?.label ?? 'a record'}</span>
                  <span className="home-list-detail">{m.excerpt} · {ago(m.created_at)}</span>
                </Link>
              </li>
            ))}
            {list.length > 5 && <li className="muted home-more">and {list.length - 5} more in Mentions, at the bottom of the menu</li>}
          </ul>
        )}
    </Card>
  );
}

// The objects in the menu with their record counts, in one slim row
function ObjectCounts({ objects }: { objects: string[] }) {
  const { objectByName } = useApp();
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    objects.forEach((o) =>
      api<SearchResult>('QUERY', `/v1/objects/${o}/search`, { count: 'only' })
        .then((r) => setCounts((c) => ({ ...c, [o]: r.total })))
        .catch(() => undefined)
    );
  }, [objects.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="home-objects" aria-label="Your objects">
      {objects.map((o) => {
        const Icon = objectIcon(o);
        return (
          <Link key={o} to={`/objects/${o}`} className="home-object">
            <Icon size={16} strokeWidth={1.75} />
            <span>{objectByName.get(o)?.label_plural}</span>
            <span className="home-object-count">{counts[o]?.toLocaleString() ?? ''}</span>
          </Link>
        );
      })}
    </section>
  );
}
