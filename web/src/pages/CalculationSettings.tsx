import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { EmptyValue, SaveBar, SettingRow, SettingsPage, SettingsSection, TableSkeleton } from '../components/settings';
import { friendlyDateTime } from '../lib/date-format';
import { Select, type SelectOption } from '../components/Select';
import { useDirty } from '../lib/use-dirty';

// Settings > Calculations (Properties permission): when every calculation is
// recomputed each night, and how much calculation work is waiting
// (api/src/calc-settings.ts, migration 0168).

interface CalcSettings {
  nightly_hour: number;
  nightly_time_zone: string;
  updated_by: string | null;
  updated_at: string | null;
  last_run_at: string | null;
  last_run_count: number | null;
  next_run_at: string | null;
  waiting_now: number;
  waiting_later: number;
  chains_waiting: number;
}

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const zones = (): string[] => (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [browserZone()];
const when = (iso: string | null) => (iso ? friendlyDateTime(iso) : <EmptyValue />);
const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const count = (n: number) => n.toLocaleString();

export function CalculationSettings() {
  const { toast } = useApp();
  const [settings, setSettings] = useState<CalcSettings | null>(null);
  const [draft, setDraft] = useState<{ nightly_hour: number; nightly_time_zone: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function show(s: CalcSettings) {
    setSettings(s);
    setDraft({ nightly_hour: s.nightly_hour, nightly_time_zone: s.nightly_time_zone });
  }

  useEffect(() => {
    api<CalcSettings>('GET', '/v1/calculation-settings').then(show).catch((err) => setError((err as Error).message));
  }, []);

  const zoneOptions = useMemo<SelectOption[]>(() => {
    const list = zones();
    const extra = [settings?.nightly_time_zone, 'UTC'].filter((z): z is string => !!z && !list.includes(z));
    return [...extra, ...list].map((z) => ({ value: z, label: z.replace(/_/g, ' ') }));
  }, [settings?.nightly_time_zone]);
  const hourOptions = useMemo<SelectOption[]>(() => Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) })), []);
  // through useDirty so leaving with an unsaved time asks first (UnsavedGuard); a save starts a new snapshot
  const { dirty } = useDirty(draft, settings ? `saved:${settings.updated_at}` : null);

  const description = 'Calculation properties update as soon as what they read changes. Every calculation is also recomputed once a night, to catch changes more than three associations away.';
  if (!settings || !draft) {
    return <SettingsPage className="calc-settings" title="Calculations" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={3} />}</SettingsPage>;
  }

  // one plain status line first; the queue's parts are under Details
  const waiting = settings.waiting_now + settings.waiting_later + settings.chains_waiting;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      show(await api<CalcSettings>('PUT', '/v1/calculation-settings', draft));
      toast('Calculation settings saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsPage className="calc-settings" title="Calculations" description={description}>
      <SettingsSection title="Status">
        <p className="calc-status" role="status">
          {waiting === 0
            ? 'All calculations are up to date.'
            : `${count(waiting)} ${waiting === 1 ? 'record is' : 'records are'} waiting to be recalculated. This happens in the background; nothing needs doing.`}
        </p>
        <details className="calc-details">
          <summary>Details</summary>
          <p className="muted small">
            Records that changed, and the records directly associated with them, are recalculated first. Records further away along associations, and the
            nightly run, follow once nothing else is waiting.
          </p>
          <div className="setting-rows">
            <SettingRow label="Changed records and their direct associations">{count(settings.waiting_now)}</SettingRow>
            <SettingRow label="Records two or three associations away, and the nightly run">{count(settings.waiting_later)}</SettingRow>
            <SettingRow label="Changes still to be followed through associations" hint="Every 30 seconds, the records two and three associations away from each change join the queue.">{count(settings.chains_waiting)}</SettingRow>
          </div>
        </details>
      </SettingsSection>

      <SettingsSection title="Nightly recompute">
        <SettingRow
          label="Time"
          htmlFor="calc-hour"
          hint="Starts within 5 minutes of this time, once a day. Records are worked through in the background, after any changes waiting to be calculated."
        >
          <div className="rate-options">
            <label className="field" htmlFor="calc-hour">
              <span>At</span>
              <Select id="calc-hour" value={String(draft.nightly_hour)} onChange={(v) => setDraft({ ...draft, nightly_hour: Number(v) })} options={hourOptions} />
            </label>
            <label className="field" htmlFor="calc-zone">
              <span>Time zone</span>
              <Select id="calc-zone" value={draft.nightly_time_zone} onChange={(v) => setDraft({ ...draft, nightly_time_zone: v })} options={zoneOptions} search />
            </label>
          </div>
        </SettingRow>
        <SettingRow label="Last run">
          {settings.last_run_at
            ? <span>{when(settings.last_run_at)}<span className="muted small"> · {count(settings.last_run_count ?? 0)} records queued</span></span>
            : <span className="muted">Not yet</span>}
        </SettingRow>
        <SettingRow label="Next run" hint="Shown in your time zone.">
          {when(settings.next_run_at)}
        </SettingRow>
      </SettingsSection>

      <SaveBar dirty={dirty} error={error}>
        <button className="btn" disabled={!dirty || busy} onClick={() => setDraft({ nightly_hour: settings.nightly_hour, nightly_time_zone: settings.nightly_time_zone })}>Discard</button>
        <button className="btn primary" disabled={!dirty || busy} onClick={save}>Save</button>
      </SaveBar>
    </SettingsPage>
  );
}
