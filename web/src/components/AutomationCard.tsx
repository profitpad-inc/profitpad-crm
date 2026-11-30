import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight, Pencil, Play, Power, UserPlus, Workflow } from 'lucide-react';
import { EnrollDialog, PublishDialog, type EnrollTrigger } from './AutomationEnroll';
import { CodeTextarea } from './CodeTextarea';
import { api, getSchema, type CrmRecord, type SearchResult } from '../lib/api';
import { nameProperties, recordName } from '../lib/display';
import { Select } from './Select';
import { useApp } from '../lib/app-context';
import { CodeBlock } from './CodeBlock';
import { confirmDialog } from './confirm';
import { Loading } from './Loading';
import { Markdown } from './Markdown';
import { McpNotice } from './McpNotice';
import { StatusPill, type Tone } from './settings';

// An automation's record page (docs/automations.md): how it works (a
// flowchart drawn from its steps), its handoff, code and settings, its runs
// with every step, and its versions. Automations are written by AI through
// the MCP; here people read them, publish, turn them on or off and test.

import { AutomationFlow, AutomationFlowModal, type FlowNode } from './AutomationFlow';
import { useMediaQuery } from '../lib/use-mobile';

interface AutomationOut {
  id: string;
  key: string;
  name: string | null;
  status: 'draft' | 'published';
  state: 'off' | 'on' | 'paused';
  paused_reason: string | null;
  triggers: string[];
  draft_triggers: string[];
  published_triggers: string[];
  scopes: string[];
  scopes_added_by_draft: string[];
  has_unpublished_changes: boolean;
  published_at: string | null;
  handoff: string | null;
  published_handoff: string | null;
  config: Record<string, unknown>;
  published_config: Record<string, unknown> | null;
  source: string | null;
  published_source: string | null;
  queries: Record<string, { sql: string; params: Record<string, string> }>;
  published_queries: Record<string, { sql: string; params: Record<string, string> }>;
  flow: FlowNode[];
  published_flow: FlowNode[];
}

export interface RunRow {
  id: string;
  automation_id: string;
  automation_name: string | null;
  trigger: string;
  status: 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'canceled';
  draft: boolean;
  dry_run: boolean;
  object_type_id: string | null;
  record_id: string | null;
  acts_as: string;
  error: string | null;
  ai_cost_usd: number;
  created_at: string;
  run_at: string;
  ms: number | null;
  steps?: number;
}

interface StepRow {
  seq: number;
  name: string;
  kind: string;
  status: string;
  started_at: string;
  ms: number | null;
  summary: Record<string, unknown>;
  detail?: unknown;
  kept?: unknown;
  error: string | null;
}

type Tab = 'flow' | 'handoff' | 'code' | 'settings' | 'runs' | 'versions';

export const RUN_TONE: Record<string, Tone> = { succeeded: 'on', failed: 'failed', waiting: 'pending', running: 'info', queued: 'off', canceled: 'off', dry_run: 'info' };

export function RunStatus({ status }: { status: string }) {
  return <StatusPill tone={RUN_TONE[status] ?? 'off'}>{status.replace('_', ' ')}</StatusPill>;
}

export function AutomationCard({ record, onChanged }: { record: CrmRecord; onChanged: (r: CrmRecord) => void }) {
  const { toast } = useApp();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [a, setA] = useState<AutomationOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const runParam = params.get('run');
  // opens or closes a run in ?run=, keeping the other parameters (on phones
  // ?tab=editor, so the page stays on the Automation tab)
  const openRun = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('run', id);
    else next.delete('run');
    const q = next.toString();
    navigate({ search: q ? `?${q}` : '' });
  };
  const [tab, setTab] = useState<Tab>(runParam ? 'runs' : 'flow');
  const [which, setWhich] = useState<'draft' | 'published'>('published');
  // the line of the step last clicked on the flowchart, marked in Code
  const [picked, setPicked] = useState<[number, number] | null>(null);
  // the diagram opened full size (a click on the one in the card)
  const [flowOpen, setFlowOpen] = useState(false);
  // Publish on an automation that is not on asks whether to turn it on; Enroll records
  const [publishOpen, setPublishOpen] = useState(false);
  const [enrollOpen, setEnrollOpen] = useState(false);
  // bumped after enrolling, so the Runs tab loads the new runs
  const [runsKey, setRunsKey] = useState(0);
  // above tablet width a click on a step opens its code and only the corner
  // button opens the diagram full size; on phones and tablets a click anywhere does
  const wide = !useMediaQuery('(max-width: 1024px)');

  useEffect(() => {
    let live = true;
    api<AutomationOut>('GET', `/v1/automations/${record.id}`)
      .then((x) => {
        if (!live) return;
        setA(x);
        if (!x.published_source) setWhich('draft');
      })
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [record.id, record.properties.updated_at]);

  useEffect(() => {
    if (runParam) setTab('runs');
  }, [runParam]);
  // on phones the tab strip scrolls sideways: keep the open tab in view (a
  // dry run opens Runs, which starts off the right edge)
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = tabsRef.current;
    const active = strip?.querySelector<HTMLElement>('.tab.active');
    if (!strip || !active) return;
    const s = strip.getBoundingClientRect();
    const t = active.getBoundingClientRect();
    if (t.left < s.left) strip.scrollLeft += t.left - s.left - 12;
    else if (t.right > s.right) strip.scrollLeft += t.right - s.right + 12;
  }, [tab, a === null]); // the strip is drawn once the automation has loaded

  async function act(path: string, done: string, confirm?: { title: string; body: string; label: string; danger?: boolean }) {
    if (confirm && !(await confirmDialog(confirm.body, { title: confirm.title, confirmLabel: confirm.label, danger: confirm.danger }))) return;
    setBusy(true);
    setError(null);
    try {
      setA(await api<AutomationOut>('POST', `/v1/automations/${record.id}/${path}`));
      onChanged(await api<CrmRecord>('GET', `/v1/objects/automations/${record.id}`));
      toast(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function publish(turnOn: boolean) {
    setBusy(true);
    setError(null);
    try {
      let out = await api<AutomationOut>('POST', `/v1/automations/${record.id}/publish`);
      if (turnOn) out = await api<AutomationOut>('POST', `/v1/automations/${record.id}/on`);
      setA(out);
      setPublishOpen(false);
      onChanged(await api<CrmRecord>('GET', `/v1/objects/automations/${record.id}`));
      toast(turnOn ? 'Published and turned on' : 'Published (still off)');
    } catch (e) {
      setError((e as Error).message);
      setPublishOpen(false);
    } finally {
      setBusy(false);
    }
  }

  // editing the draft code (Code tab) or handoff (Handoff tab) by hand: kept
  // here so an unsaved edit survives a look at another tab
  const [editing, setEditing] = useState<{ code: boolean; handoff: boolean }>({ code: false, handoff: false });
  const [code, setCode] = useState('');
  const [handoffText, setHandoffText] = useState('');
  const [saveNotes, setSaveNotes] = useState<string[]>([]);
  function startEdit(part: 'code' | 'handoff') {
    if (!a) return;
    setWhich('draft');
    if (part === 'code') setCode(a.source ?? '');
    else setHandoffText(a.handoff ?? '');
    setSaveNotes([]);
    setEditing((e) => ({ ...e, [part]: true }));
  }
  async function saveDraft(part: 'code' | 'handoff') {
    setBusy(true);
    setError(null);
    try {
      const r = await api<AutomationOut & { warnings: string[] }>('PUT', `/v1/automations/${record.id}/draft`, part === 'code' ? { source: code } : { handoff: handoffText });
      setA(r);
      setEditing((e) => ({ ...e, [part]: false }));
      if (part === 'code') setPicked(null);
      // the handoff template is long: the notes show only its first line
      setSaveNotes(r.warnings.map((w) => w.split('\n')[0].replace(/\s*Write it from what the code does.*$/, '')));
      onChanged(await api<CrmRecord>('GET', `/v1/objects/automations/${record.id}`));
      toast('Draft saved');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ run_id: string; status: string; error: string | null }>('POST', `/v1/automations/${record.id}/test`, { dry_run: true });
      // a failed run is an error, not a toast with a tick; its details open below either way
      if (r.status === 'succeeded') toast('Test run finished (dry run)');
      else setError(`Test run ${r.status}${r.error ? `: ${r.error}` : ''}`);
      openRun(r.run_id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (error && !a) return <div className="card"><div className="error">{error}</div></div>;
  if (!a) return <div className="card muted"><Loading /></div>;
  const published = !!a.published_source;
  const added = a.scopes_added_by_draft;
  const draft = which === 'draft';
  // the published triggers that enroll records (record and criteria triggers)
  const enrollTriggers: EnrollTrigger[] = ((a.published_config?.triggers ?? []) as { type?: string; object?: string }[])
    .map((t, index) => ({ index, type: t.type, object: String(t.object ?? ''), label: a.published_triggers[index] ?? `Trigger ${index + 1}` }))
    .filter((t) => (t.type === 'record' || t.type === 'criteria') && t.object)
    .map(({ index, object, label }) => ({ index, object, label }));
  const stateLabel = a.state === 'on' ? 'On' : a.state === 'paused' ? 'Paused' : 'Off';
  return (
    <div className="card automation-card">
      <div className="card-head">
        <h3><Workflow size={15} /> Automation</h3>
        <StatusPill tone={a.state === 'on' ? 'on' : a.state === 'paused' ? 'failed' : 'off'}>{stateLabel}</StatusPill>
        <span className="muted small">
          {published ? (a.has_unpublished_changes ? 'Published, draft has changes' : 'Published') : 'Draft, not published yet'}
        </span>
        {/* on phones this breaks the line, so the buttons get a row of their own */}
        <span className="automation-head-gap" />
        <button className="btn small" disabled={busy || !a.source} title={a.source ? 'Runs the draft as you; writes are only reported' : 'The draft has no code yet'} onClick={() => void test()}>
          <Play size={12} /> Test (dry run)
        </button>
        {published && a.state !== 'on' && (
          <button className="btn small" disabled={busy} onClick={() => void act('on', 'Turned on', {
            title: 'Turn this automation on?', label: 'Turn on',
            body: `Its triggers start runs from now on: ${(a.published_triggers.length ? a.published_triggers : ['only when called']).join('; ')}.`
              + (enrollTriggers.length ? '\n\nIt enrolls only records that start meeting a trigger after you turn it on. Records that already meet it are not enrolled: use Enroll records for those.' : '')
          })}><Power size={12} /> Turn on</button>
        )}
        {published && a.state === 'on' && enrollTriggers.length > 0 && (
          <button className="btn small" disabled={busy} onClick={() => setEnrollOpen(true)}><UserPlus size={12} /> Enroll records</button>
        )}
        {a.state !== 'off' && (
          <button className="btn small" disabled={busy} onClick={() => void act('off', 'Turned off', {
            title: 'Turn this automation off?', label: 'Turn off', danger: true,
            body: 'Its triggers stop starting runs. Runs waiting on a delay stay until it is on again.'
          })}><Power size={12} /> Turn off</button>
        )}
        {(a.has_unpublished_changes || !published) && a.source && (
          <button className="btn small primary" disabled={busy} onClick={() => a.state === 'on'
            ? void act('publish', 'Published', {
              title: 'Publish the draft?', label: 'Publish',
              body: `The draft becomes the running version at once.${added.length ? ` It adds these scopes: ${added.join(', ')}.` : ''}`
            })
            : setPublishOpen(true)}>Publish</button>
        )}
      </div>
      <McpNotice kind="automations" />
      {publishOpen && (
        <PublishDialog scopesAdded={added} triggers={a.draft_triggers} busy={busy} onPublish={(on) => void publish(on)} onClose={() => setPublishOpen(false)}
          enrolls={((a.config.triggers ?? []) as { type?: string }[]).some((t) => t.type === 'record' || t.type === 'criteria')} />
      )}
      {enrollOpen && (
        <EnrollDialog automation={record.id} triggers={enrollTriggers} onClose={() => setEnrollOpen(false)}
          onEnrolled={(n, what) => {
            setEnrollOpen(false);
            toast(n ? `Enrolled ${n.toLocaleString()} ${what}` : 'Nothing to enroll');
            setRunsKey((k) => k + 1);
            setTab('runs');
          }} />
      )}
      {a.state === 'paused' && a.paused_reason && <div className="error">Paused: {a.paused_reason}</div>}
      {error && <div className="error">{error}</div>}
      <div className="tabs" ref={tabsRef}>
        {(['flow', 'handoff', 'code', 'settings', 'runs', 'versions'] as const).map((t) => (
          <div key={t} className={`tab${tab === t ? ' active' : ''}`}>
            <button onClick={() => setTab(t)}>{{ flow: 'How it works', handoff: 'Handoff', code: 'Code', settings: 'Settings', runs: 'Runs', versions: 'Versions' }[t]}</button>
          </div>
        ))}
        <span style={{ flex: 1 }} />
        {['flow', 'handoff', 'code', 'settings'].includes(tab) && published && (
          <span className="segmented small">
            <button aria-pressed={draft} onClick={() => setWhich('draft')}>Draft</button>
            <button aria-pressed={!draft} onClick={() => setWhich('published')}>Published</button>
          </span>
        )}
      </div>
      {tab === 'flow' && (
        <>
          <AutomationFlow triggers={draft ? a.draft_triggers : a.published_triggers} nodes={draft ? a.flow : a.published_flow} onExpand={() => setFlowOpen(true)} expandAnywhere={!wide}
            onPick={wide ? (lines) => { setPicked(lines); setTab('code'); } : undefined} />
          {flowOpen && (
            <AutomationFlowModal triggers={draft ? a.draft_triggers : a.published_triggers} nodes={draft ? a.flow : a.published_flow}
              onPick={(lines) => { setPicked(lines); setTab('code'); }} onClose={() => setFlowOpen(false)} />
          )}
          {!(draft ? a.flow : a.published_flow).length && <p className="muted small">No steps yet: the code has no step(), delay() or branch() calls.</p>}
        </>
      )}
      {(tab === 'code' || tab === 'handoff') && (() => {
        const part = tab;
        const value = part === 'code' ? code : handoffText;
        const saved = (part === 'code' ? a.source : a.handoff) ?? '';
        const close = () => {
          setEditing((e) => ({ ...e, [part]: false }));
          setError(null);
        };
        if (editing[part]) {
          return (
            <div className="automation-code">
              {part === 'code' ? (
                <CodeTextarea value={code} autoFocus aria-label="Draft code" className="automation-editor"
                  placeholder="export default async function run(ctx) { ... }" onChange={(e) => setCode(e.target.value)} />
              ) : (
                <textarea value={handoffText} autoFocus aria-label="Draft handoff" className="automation-editor automation-handoff-editor" spellCheck
                  placeholder="# Name&#10;&#10;## Why&#10;..." onChange={(e) => setHandoffText(e.target.value)} />
              )}
              <div className="template-actions">
                <span className="muted small">
                  {part === 'code'
                    ? 'Saving checks the code compiles and holds no keys; the published version keeps running until you publish.'
                    : 'Markdown. Publishing needs six sections: Why, Triggers, What it does, Reads and writes, Edge cases, Change log.'}
                </span>
                <span style={{ flex: 1 }} />
                {value !== saved
                  ? <button className="btn small ghost" disabled={busy} onClick={close}>Discard</button>
                  : <button className="btn small ghost" onClick={close}>Done</button>}
                <button className="btn small primary" disabled={busy || value === saved || !value.trim()} onClick={() => void saveDraft(part)}>{busy ? 'Saving…' : 'Save draft'}</button>
              </div>
            </div>
          );
        }
        const shown = part === 'code' ? null : draft ? a.handoff : a.published_handoff;
        return (
          <>
            <div className="automation-code-bar">
              {saveNotes.length > 0 && <div className="automation-note">{saveNotes.map((n) => <div key={n}>{n}</div>)}</div>}
              <span style={{ flex: 1 }} />
              <button className="btn small template-edit" onClick={() => startEdit(part)} title={draft ? undefined : 'Edits the draft; the published version keeps running until you publish'}>
                <Pencil size={13} /> Edit{draft ? '' : ' draft'}
              </button>
            </div>
            {part === 'code'
              ? <CodeTab source={draft ? a.source : a.published_source} queries={draft ? a.queries : a.published_queries} highlight={picked} />
              : shown
                ? <div className="automation-handoff"><Markdown>{shown}</Markdown></div>
                : <p className="muted">No handoff yet. Ask your AI to write one, or press Edit.</p>}
          </>
        );
      })()}
      {tab === 'settings' && <SettingsTab config={draft ? a.config : a.published_config} />}
      {tab === 'runs' && <RunList key={runsKey} automation={a.id} objects={triggerObjects(a)} openRun={runParam} onOpen={openRun} />}
      {tab === 'versions' && <Versions automation={a.id} />}
    </div>
  );
}

// ---- code and settings ---------------------------------------------------------------

function CodeTab({ source, queries, highlight }: { source: string | null; queries: Record<string, { sql: string }>; highlight: [number, number] | null }) {
  if (!source) return <p className="muted">No code yet.</p>;
  return (
    <div className="automation-code">
      <CodeBlock text={source} wrap={false} lang="js" highlight={highlight} />
      {Object.entries(queries).map(([name, q]) => (
        <div key={name}>
          <h4 className="small">Query <code>{name}</code></h4>
          <CodeBlock text={q.sql} wrap lang="sql" />
        </div>
      ))}
    </div>
  );
}

function SettingsTab({ config }: { config: Record<string, unknown> | null }) {
  if (!config) return <p className="muted">Not published yet.</p>;
  const scopes = (config.scopes as string[] | undefined) ?? [];
  return (
    <div className="automation-settings">
      <div className="automation-scopes">
        <span className="muted small">Scopes</span>
        {scopes.length ? scopes.map((s) => <code key={s} className="scope-pill">{s}</code>) : <span className="muted small">None</span>}
      </div>
      <CodeBlock text={JSON.stringify(config, null, 2)} wrap lang="js" />
    </div>
  );
}

// ---- runs ---------------------------------------------------------------------------

// The objects an automation's triggers watch (deals for "a deal is updated"),
// draft and published, for the Runs filter
function triggerObjects(a: AutomationOut): string[] {
  const out = new Set<string>();
  for (const c of [a.config, a.published_config]) {
    const triggers = (c?.triggers ?? []) as { object?: unknown }[];
    for (const t of triggers) if (typeof t.object === 'string') out.add(t.object);
  }
  return [...out];
}

type RunFilterValue = { object: string; id: string; name: string } | null;

// Runs for one record of a trigger object: a searchable menu of its records
// (and, when the triggers watch several objects, which object first)
function RunFilter({ objects, value, onChange }: { objects: string[]; value: RunFilterValue; onChange: (v: RunFilterValue) => void }) {
  const { objectByName } = useApp();
  const usable = objects.filter((o) => objectByName.has(o));
  const [object, setObject] = useState(value?.object ?? usable[0] ?? '');
  const [query, setQuery] = useState('');
  const [choices, setChoices] = useState<CrmRecord[] | null>(null);
  const schema = objectByName.get(object);
  useEffect(() => {
    if (!schema) return;
    let cancelled = false;
    setChoices(null);
    const t = window.setTimeout(() => {
      // the full definition (cached) names the properties that make up a record's name
      getSchema(object)
        .then((def) => api<SearchResult>('QUERY', `/v1/objects/${object}/search`, { query: query.trim() || undefined, limit: 20, properties: nameProperties(def.properties) }))
        .then((r) => { if (!cancelled) setChoices(r.results); })
        .catch(() => { if (!cancelled) setChoices([]); });
    }, 200);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [object, query, schema]);
  if (!schema) return null;
  const singular = schema.label_singular.toLowerCase();
  const options = [
    { value: '', label: `Any ${singular}` },
    ...(value && value.object === object && !(choices ?? []).some((r) => r.id === value.id) ? [{ value: value.id, label: value.name }] : []),
    ...(choices ?? []).map((r) => ({ value: r.id, label: recordName(r) }))
  ];
  return (
    <div className="run-filter">
      {usable.length > 1 && (
        <Select value={object} onChange={(o) => { setObject(o); setQuery(''); onChange(null); }} aria-label="Trigger object"
          options={usable.map((o) => ({ value: o, label: objectByName.get(o)!.label_singular }))} />
      )}
      <Select value={value?.object === object ? value.id : ''} options={options} loading={choices === null} onSearch={setQuery}
        aria-label={`Runs for one ${singular}`}
        onChange={(id) => {
          if (!id) return onChange(null);
          const r = (choices ?? []).find((c) => c.id === id);
          onChange({ object, id, name: r ? recordName(r) : value?.name ?? id });
        }} />
      {value && <button type="button" className="btn small ghost" onClick={() => onChange(null)}>Clear</button>}
    </div>
  );
}

function RunList({ automation, objects, openRun, onOpen }: { automation: string; objects: string[]; openRun: string | null; onOpen: (id: string | null) => void }) {
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<RunFilterValue>(null);
  const forRecord = filter ? `&object=${encodeURIComponent(filter.object)}&record_id=${encodeURIComponent(filter.id)}` : '';
  const load = (before?: string) => api<{ results: RunRow[]; next_before: string | null }>('GET', `/v1/automation-runs?automation=${automation}&limit=50${forRecord}${before ? `&before=${before}` : ''}`)
    .then((r) => {
      setRuns((cur) => (before ? [...(cur ?? []), ...r.results] : r.results));
      setNext(r.next_before);
    })
    .catch((e: Error) => setError(e.message));
  useEffect(() => {
    setRuns(null);
    setError(null);
    void load();
  }, [automation, forRecord]);
  const filterBar = objects.length > 0 && <RunFilter objects={objects} value={filter} onChange={setFilter} />;
  if (error) return <>{filterBar}<div className="error">{error}</div></>;
  if (!runs) return <>{filterBar}<Loading /></>;
  if (!runs.length) return <>{filterBar}<p className="muted">{filter ? `No runs for ${filter.name}.` : 'No runs yet.'}</p></>;
  return (
    <>
    {filterBar}
    <div className="automation-runs">
      {runs.map((r) => (
        <div key={r.id} className={`run-row${openRun === r.id ? ' open' : ''}`}>
          <button className="run-head" onClick={() => onOpen(openRun === r.id ? null : r.id)}>
            {openRun === r.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <RunStatus status={r.status} />
            <span>Run {r.id}</span>
            <span className="muted small">{r.trigger}{r.draft ? ', draft' : ''}{r.dry_run ? ', dry run' : ''}</span>
            {r.ms !== null && r.ms !== undefined && <span className="muted small">{r.ms} ms</span>}
            {r.ai_cost_usd > 0 && <span className="muted small">AI ${r.ai_cost_usd.toFixed(4)}</span>}
            <span className="run-head-gap" />
            <time className="muted small" dateTime={r.created_at}>{new Date(r.created_at).toLocaleString()}</time>
          </button>
          {r.error && openRun !== r.id && <div className="error small">{r.error}</div>}
          {openRun === r.id && <RunDetail id={r.id} />}
        </div>
      ))}
      {next && <button className="btn small" onClick={() => void load(next)}>Older runs</button>}
    </div>
    </>
  );
}

export function RunDetail({ id }: { id: string }) {
  const [run, setRun] = useState<(RunRow & { steps: StepRow[]; output: { value?: unknown; logs?: { level: string; text: string }[] } | null; details_hidden?: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    api<typeof run>('GET', `/v1/automation-runs/${id}`).then(setRun).catch((e: Error) => setError(e.message));
  }, [id]);
  if (error) return <div className="error">{error}</div>;
  if (!run) return <Loading />;
  const top = run.steps.filter((s) => s.kind === 'step' || s.kind === 'delay' || s.kind === 'branch' || !s.summary.step);
  const callsOf = (seq: number) => run.steps.filter((s) => s.summary.step === seq);
  return (
    <div className="run-detail">
      {run.details_hidden && <p className="muted small">{run.details_hidden}</p>}
      {run.error && <div className="error">{run.error}</div>}
      {run.status === 'waiting' && <p className="muted small">Waiting until {new Date(run.run_at).toLocaleString()}.</p>}
      <ol className="run-steps">
        {top.map((s) => (
          <li key={s.seq} className={`run-step status-${s.status}`}>
            <button className="run-step-head" onClick={() => setOpen(open === s.seq ? null : s.seq)}>
              <span className="run-step-kind">{s.kind}</span>
              <strong>{s.name}</strong>
              <RunStatus status={s.status === 'ok' ? 'succeeded' : s.status} />
              {s.ms !== null && <span className="muted small">{s.ms} ms</span>}
              {'taken' in s.summary && <span className="muted small">took {String(s.summary.taken)}</span>}
              {'until' in s.summary && <span className="muted small">until {new Date(String(s.summary.until)).toLocaleString()}</span>}
            </button>
            {s.error && <div className="error small">{s.error}</div>}
            {open === s.seq && (
              <div className="run-step-body">
                {callsOf(s.seq).map((c) => (
                  <div key={c.seq} className="run-call">
                    <span className="run-step-kind">{c.kind}</span> {c.name} <RunStatus status={c.status === 'ok' ? 'succeeded' : c.status} />
                    {c.ms !== null && <span className="muted small"> {c.ms} ms</span>}
                    {c.error && <div className="error small">{c.error}</div>}
                    {c.detail !== undefined && c.detail !== null && <CodeBlock text={JSON.stringify(c.detail, null, 2)} wrap lang="js" />}
                  </div>
                ))}
                {s.kept !== undefined && s.kept !== null && <><h4 className="small">Kept</h4><CodeBlock text={JSON.stringify(s.kept, null, 2)} wrap lang="js" /></>}
                {s.detail !== undefined && s.detail !== null && <><h4 className="small">Result</h4><CodeBlock text={JSON.stringify(s.detail, null, 2)} wrap lang="js" /></>}
                {s.detail === null && s.kept === null && !callsOf(s.seq).length && <p className="muted small">No detail kept for this step.</p>}
              </div>
            )}
          </li>
        ))}
      </ol>
      {run.output?.logs && run.output.logs.length > 0 && (
        <><h4 className="small">Log</h4><CodeBlock text={run.output.logs.map((l) => `${l.level === 'log' ? '' : `${l.level}: `}${l.text}`).join('\n')} wrap lang="text" /></>
      )}
      {run.output && run.output.value !== undefined && run.output.value !== null && (
        <><h4 className="small">Output</h4><CodeBlock text={JSON.stringify(run.output.value, null, 2)} wrap lang="js" /></>
      )}
    </div>
  );
}

// ---- versions ------------------------------------------------------------------------

function Versions({ automation }: { automation: string }) {
  const [rows, setRows] = useState<{ id: string; kind: string; created_by_name: string | null; created_at: string; runs: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ versions: NonNullable<typeof rows> }>('GET', `/v1/automations/${automation}/versions`).then((r) => setRows(r.versions)).catch((e: Error) => setError(e.message));
  }, [automation]);
  if (error) return <div className="error">{error}</div>;
  if (!rows) return <Loading />;
  if (!rows.length) return <p className="muted">No versions yet.</p>;
  return (
    <div className="automation-table-wrap">
      <table className="automation-table">
        <thead><tr><th>Version</th><th>Kind</th><th>By</th><th>When</th><th>Runs</th></tr></thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.id}>
              <td>{v.id}</td>
              <td>{v.kind === 'published' ? <StatusPill tone="on">published</StatusPill> : 'draft'}</td>
              <td>{v.created_by_name ?? 'Unknown'}</td>
              <td>{new Date(v.created_at).toLocaleString()}</td>
              <td>{v.runs}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
