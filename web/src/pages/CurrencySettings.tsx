import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Coins, MoreHorizontal, Plus } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { Menu, Modal } from '../components/ui';
import { SaveHint } from '../components/SaveHint';
import { useDirty } from '../lib/use-dirty';
import { EmptyState, EmptyValue, SaveBar, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { friendlyDate, friendlyDateTime } from '../lib/date-format';
import { Select, type SelectOption } from '../components/Select';

// Settings -> Currencies (admins): the base currency, how exchange rates are
// kept (typed by hand, or looked up on a schedule from a free provider), each
// currency's rate with manual pins, and the rate history that reports convert
// with (api/src/currency.ts, migration 0068a).
//
// Rates are shown and typed as "1 <base> = x <currency>", the way people
// quote them; the API stores the inverse (rate_to_base).

interface Currency {
  code: string;
  name: string;
  symbol: string | null;
  decimals: number;
  rate_to_base: string;
  is_base: boolean;
  record_status: 'active' | 'archived';
  rate_date: string | null;
  rate_source: 'manual' | 'provider' | null;
  rate_manual: boolean;
}

interface Provider { key: string; label: string; about: string; url: string; terms_url: string }

interface CurrencySettingsState {
  base_currency: string;
  mode: 'manual' | 'automatic';
  schedule: string;
  provider: string;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_status: 'ok' | 'partial' | 'failed' | null;
  last_error: string | null;
  next_fetch_at: string | null;
  schedules: string[];
  providers: Provider[];
}

interface FetchOutcome { status: 'ok' | 'partial' | 'failed' | 'skipped'; reason?: string; error?: string; updated?: string[] }

interface RateRow { rate_date: string; from_code: string; to_code: string; rate: string; source: 'manual' | 'provider'; provider: string | null; created_by: string | null }

const SCHEDULE_LABEL: Record<string, string> = {
  daily: 'Every day',
  every_2_days: 'Every 2 days',
  weekly: 'Every 7 days',
  every_14_days: 'Every 14 days',
  monthly: 'On the 1st of every month',
  quarterly: 'On the 1st of every quarter (Jan, Apr, Jul, Oct)'
};

const num = (v: number, digits = 6) => v.toLocaleString(undefined, { maximumSignificantDigits: digits });
// "1 base = x code" from the stored "1 code = rate_to_base base"
const perBase = (c: Currency) => 1 / Number(c.rate_to_base);
const when = (iso: string | null) => (iso ? friendlyDateTime(iso) : <EmptyValue />);
const day = (d: string | null) => (d ? friendlyDate(d) : <EmptyValue />);

function fetchMessage(f: FetchOutcome | undefined): string | null {
  if (!f) return null;
  if (f.status === 'ok') return `Rates updated${f.updated?.length ? ` for ${f.updated.join(', ')}` : ''}.`;
  if (f.status === 'partial') return `Some rates updated. ${f.error ?? ''}`;
  if (f.status === 'failed') return `The rate lookup failed: ${f.error ?? 'unknown error'}`;
  return `No lookup: ${f.reason ?? 'skipped'}.`;
}

export function CurrencySettings() {
  const { toast } = useApp();
  const [settings, setSettings] = useState<CurrencySettingsState | null>(null);
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [draft, setDraft] = useState<{ base_currency: string; mode: string; schedule: string; provider: string } | null>(null);
  // the rate of a new base that has none yet: 1 current base = baseRate of it
  const [baseRate, setBaseRate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // "Show archived" is kept in the address (?archived=1), like other settings list filters
  const [params, setParams] = useSearchParams();
  const showArchived = params.get('archived') === '1';
  const setShowArchived = (on: boolean) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (on) next.set('archived', '1'); else next.delete('archived');
    return next;
  }, { replace: true });
  const [editing, setEditing] = useState<Currency | 'new' | null>(null);
  const [historyKey, setHistoryKey] = useState(0);

  async function load() {
    const [s, c] = await Promise.all([
      api<CurrencySettingsState>('GET', '/v1/currency-settings'),
      api<{ results: Currency[] }>('GET', '/v1/currencies')
    ]);
    setSettings(s);
    setCurrencies(c.results);
    setDraft({ base_currency: s.base_currency, mode: s.mode, schedule: s.schedule, provider: s.provider });
    setBaseRate('');
    setHistoryKey((k) => k + 1);
  }

  useEffect(() => {
    load().catch((err) => setError((err as Error).message));
  }, []);

  async function run(fn: () => Promise<{ fetch?: FetchOutcome } | void>, done: string) {
    setBusy(true);
    setError(null);
    try {
      const out = await fn();
      await load();
      const f = out && 'fetch' in out ? out.fetch : undefined;
      toast(fetchMessage(f) ?? done);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const description = 'Pick the currency totals are reported in and how exchange rates are kept. Deals, quotes and invoices keep their own currency; reports and views convert with these rates.';
  if (!settings || !currencies || !draft) {
    return <SettingsPage className="currency-settings" title="Currencies" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={4} />}</SettingsPage>;
  }

  const base = currencies.find((c) => c.is_base);
  const active = currencies.filter((c) => c.record_status === 'active');
  const shown = showArchived ? currencies : active;
  const provider = settings.providers.find((p) => p.key === draft.provider);
  const dirty = draft.base_currency !== settings.base_currency || draft.mode !== settings.mode
    || draft.schedule !== settings.schedule || draft.provider !== settings.provider;
  const automatic = settings.mode === 'automatic';
  const noRate = active.filter((c) => !c.is_base && !c.rate_date);
  // the base can be any currency: one that is not in the list (or archived, or
  // without a rate) needs a rate first, typed here or, in automatic mode,
  // looked up when saved
  const baseChanged = draft.base_currency !== settings.base_currency;
  const nextBase = active.find((c) => c.code === draft.base_currency);
  const baseNeedsRate = baseChanged && !nextBase?.rate_date;
  const baseRateNum = Number(baseRate.replace(/,/g, ''));
  const baseRateOk = baseRate.trim() !== '' && Number.isFinite(baseRateNum) && baseRateNum > 0;
  const baseRateMissing = baseNeedsRate && (baseRate.trim() === '' ? draft.mode !== 'automatic' : !baseRateOk);
  const saveBody = {
    ...draft,
    ...(baseNeedsRate && baseRateOk ? { base_rate: baseRateNum } : {}),
    ...(baseChanged && !currencies.some((c) => c.code === draft.base_currency)
      ? { base_name: isoDetails(draft.base_currency)?.name, base_decimals: isoDetails(draft.base_currency)?.decimals }
      : {})
  };

  return (
    <SettingsPage className="currency-settings" title="Currencies" description={description}>
      <SettingsSection title="Base currency and rates">
        <SettingRow
          label="Base currency"
          htmlFor="base-currency"
          hint={baseChanged
            ? `Every rate is converted to ${draft.base_currency} through today's rates. Reports for earlier days keep using the rates of those days.`
            : 'Totals across currencies are converted to this one.'}
        >
          <Select
            id="base-currency"
            value={draft.base_currency}
            onChange={(v) => { setDraft({ ...draft, base_currency: v }); setBaseRate(''); }}
            options={baseChoices(currencies, settings.base_currency)}
            search
          />
          {baseNeedsRate && (
            <>
              <label className="field" htmlFor="base-rate">
                <span>1 {settings.base_currency} =</span>
                <div className="key-row">
                  <input
                    id="base-rate"
                    inputMode="decimal"
                    value={baseRate}
                    placeholder={draft.mode === 'automatic' ? 'Looked up when you save' : '0.00'}
                    onChange={(e) => setBaseRate(e.target.value)}
                  />
                  <span className="muted">{draft.base_currency}</span>
                </div>
              </label>
              <p className="muted small">
                {draft.mode === 'automatic'
                  ? `${draft.base_currency} has no rate yet. Leave this blank to look it up when you save, or type the rate.`
                  : `${draft.base_currency} has no rate yet. Type it so the other rates can be converted.`}
              </p>
            </>
          )}
        </SettingRow>
        <SettingRow
          label="Keep rates up to date"
          hint={draft.mode === 'manual'
            ? 'You type each rate below. Nothing is looked up.'
            : 'Checked every hour; days are counted in UTC from the last successful lookup. You can still pin a rate by hand for any currency; lookups then leave that currency alone.'}
        >
          <div className="rate-options">
            <label className="field" htmlFor="rate-mode">
              <span>Rates</span>
              <Select
                id="rate-mode"
                value={draft.mode}
                onChange={(v) => setDraft({ ...draft, mode: v })}
                options={[
                  { value: 'manual', label: 'Manual: type each rate' },
                  { value: 'automatic', label: 'Automatic lookup' }
                ]}
              />
            </label>
            {draft.mode === 'automatic' && (
              <>
                <label className="field" htmlFor="rate-schedule">
                  <span>How often</span>
                  <Select
                    id="rate-schedule"
                    value={draft.schedule}
                    onChange={(v) => setDraft({ ...draft, schedule: v })}
                    options={settings.schedules.map((s) => ({ value: s, label: SCHEDULE_LABEL[s] ?? s }))}
                  />
                </label>
                <label className="field" htmlFor="rate-provider">
                  <span>Rates from</span>
                  <Select
                    id="rate-provider"
                    value={draft.provider}
                    onChange={(v) => setDraft({ ...draft, provider: v })}
                    options={settings.providers.map((p) => ({ value: p.key, label: p.label }))}
                  />
                </label>
              </>
            )}
          </div>
          {draft.mode === 'automatic' && provider && (
            <p className="muted small">{provider.about} <a href={provider.url} target="_blank" rel="noreferrer">About {provider.label}</a></p>
          )}
        </SettingRow>
        {automatic && (
          <SettingRow label="Last lookup">
            <div className="stack-sm">
              <div>
                {settings.last_status === 'ok' && <StatusPill tone="on">Updated</StatusPill>}
                {settings.last_status === 'partial' && <StatusPill tone="warn">Partly updated</StatusPill>}
                {settings.last_status === 'failed' && <StatusPill tone="failed">Failed</StatusPill>}
                {!settings.last_status && <StatusPill tone="off">Not yet</StatusPill>}
                {' '}<span className="muted small">{when(settings.last_attempt_at)}{settings.next_fetch_at && ` · next ${friendlyDateTime(settings.next_fetch_at)}`}</span>
              </div>
              {settings.last_error && <div className="small error">{settings.last_error}</div>}
              <div>
                <button
                  className="btn"
                  disabled={busy || dirty}
                  title={dirty ? 'Save your changes first' : undefined}
                  onClick={() => run(() => api<{ fetch: FetchOutcome }>('POST', '/v1/currency-rates/fetch', {}), 'Rates looked up.')}
                >
                  {busy ? 'Looking up…' : 'Look up rates now'}
                </button>
              </div>
            </div>
          </SettingRow>
        )}
      </SettingsSection>

      <SettingsSection
        title="Currencies"
        description={base ? `Rates are shown as 1 ${base.code} = x of each currency.` : undefined}
        actions={
          <>
            <label className="small muted"><input type="checkbox" role="switch" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived</label>
            <button className="btn primary" onClick={() => setEditing('new')}><Plus size={14} /> Add currency</button>
          </>
        }
      >
        {noRate.length > 0 && (
          <div className="callout warn">
            {noRate.length > 8 ? `${noRate.length} currencies` : noRate.map((c) => c.code).join(', ')} {noRate.length === 1 ? 'has' : 'have'} no rate yet, so amounts in {noRate.length === 1 ? 'it' : 'them'} are left out of converted totals.
            {automatic ? ' Look up rates now, or set a rate by hand.' : ' Set a rate for each.'}
          </div>
        )}
        {shown.length === 0 ? (
          <EmptyState icon={<Coins size={18} />} title="No currencies">Add the currencies your deals, quotes and invoices use.</EmptyState>
        ) : (
          <div className="access-table">
            <table className="grid">
              <thead>
                <tr><th>Currency</th><th className="num">{base ? `1 ${base.code} =` : 'Rate'}</th><th>As of</th><th>Rate from</th><th /></tr>
              </thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={c.code} className={c.record_status === 'archived' ? 'muted' : undefined}>
                    <td className="primary-cell"><code>{c.code}</code> {c.name}</td>
                    <td className="num">{c.is_base ? '1' : c.rate_date ? `${num(perBase(c))} ${c.code}` : <EmptyValue />}</td>
                    <td>{c.is_base ? <EmptyValue /> : day(c.rate_date)}</td>
                    <td>
                      {c.is_base ? <StatusPill tone="info">Base</StatusPill>
                        : c.record_status === 'archived' ? <StatusPill tone="off">Archived</StatusPill>
                        : !c.rate_date ? <StatusPill tone="warn">No rate</StatusPill>
                        : c.rate_manual ? <StatusPill tone="pending">Pinned by hand</StatusPill>
                        : c.rate_source === 'provider' ? 'Lookup'
                        : 'Typed by hand'}
                    </td>
                    <td className="row-actions">
                      {!c.is_base && (
                        <Menu align="right" trigger={(open) => <button className="icon-btn" onClick={open} aria-label={`Actions for ${c.code}`}><MoreHorizontal size={16} /></button>}>
                          {(close) => (
                            <>
                              {c.record_status === 'active' && <button onClick={() => { close(); setEditing(c); }}>{automatic ? 'Pin rate' : 'Set rate'}</button>}
                              {automatic && c.rate_manual && (
                                <button onClick={() => { close(); run(() => api('PATCH', `/v1/currencies/${c.code}`, { rate_manual: false }), `${c.code} follows the lookup again.`); }}>
                                  Use looked up rate
                                </button>
                              )}
                              {c.record_status === 'active'
                                ? <button onClick={() => { close(); run(() => api('PATCH', `/v1/currencies/${c.code}`, { record_status: 'archived' }), `${c.code} archived.`); }}>Archive</button>
                                : <button onClick={() => { close(); run(() => api('PATCH', `/v1/currencies/${c.code}`, { record_status: 'active' }), `${c.code} restored.`); }}>Restore</button>}
                            </>
                          )}
                        </Menu>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          Archiving a currency hides it here and from conversions; records keep their amounts. Archive it in the currency dropdowns too (Settings &gt; Properties) to stop people picking it.
        </p>
      </SettingsSection>

      <SettingsSection title="Rate history" description="The rate used each day. Reports can convert an amount at the rate of its own day (for example a deal's close date).">
        <RateHistory key={historyKey} currencies={active} />
      </SettingsSection>

      <SaveBar dirty={dirty} error={error}>
        <button className="btn" disabled={!dirty || busy} onClick={() => { setDraft({ base_currency: settings.base_currency, mode: settings.mode, schedule: settings.schedule, provider: settings.provider }); setBaseRate(''); }}>Discard</button>
        <button className="btn primary" disabled={!dirty || busy || baseRateMissing} onClick={() => run(() => api('PUT', '/v1/currency-settings', saveBody), 'Currency settings saved.')}>Save</button>
      </SaveBar>

      {editing && base && (
        <CurrencyEditor
          currency={editing === 'new' ? null : editing}
          base={base}
          automatic={automatic}
          existing={currencies}
          onClose={() => setEditing(null)}
          onSaved={async (message, f) => { setEditing(null); await load(); toast(fetchMessage(f) ? `${message} ${fetchMessage(f)}` : message); }}
        />
      )}
    </SettingsPage>
  );
}

function RateHistory({ currencies }: { currencies: Currency[] }) {
  const [code, setCode] = useState('');
  const [rows, setRows] = useState<RateRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRows(null);
    api<{ results: RateRow[] }>('GET', `/v1/currency-rates?limit=100${code ? `&code=${code}` : ''}`)
      .then((r) => setRows(r.results))
      .catch((err) => setError((err as Error).message));
  }, [code]);
  if (error) return <div className="error">{error}</div>;
  return (
    <>
      <div className="settings-toolbar">
        <Select
          value={code}
          onChange={setCode}
          aria-label="Currency"
          options={[{ value: '', label: 'All currencies' }, ...currencies.filter((c) => !c.is_base).map((c) => ({ value: c.code, label: c.code }))]}
        />
      </div>
      {!rows ? <TableSkeleton rows={3} /> : rows.length === 0 ? (
        <EmptyState compact title="No rates yet">Rates appear here once they are typed or looked up.</EmptyState>
      ) : (
        <div className="access-table">
          <table className="grid">
            <thead><tr><th>Day</th><th>Currency</th><th className="num">1 base =</th><th>From</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.rate_date}-${r.from_code}-${r.to_code}`}>
                  <td>{day(r.rate_date)}</td>
                  <td><code>{r.from_code}</code></td>
                  <td className="num">1 {r.to_code} = {num(1 / Number(r.rate))} {r.from_code}</td>
                  <td>{r.source === 'manual' ? 'Typed by hand' : `Lookup (${r.provider})`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// The name and usual decimals of an ISO code, from the browser.
function isoDetails(code: string): { name: string; decimals: number } | null {
  if (!/^[A-Z]{3}$/.test(code)) return null;
  try {
    const name = new Intl.DisplayNames(undefined, { type: 'currency' }).of(code);
    const decimals = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
    return name && name !== code ? { name, decimals } : null;
  } catch {
    return null;
  }
}

// Base currency choices: every currency in the list (archived ones too, they
// are restored) plus every other ISO 4217 code the browser knows a name for.
function baseChoices(existing: Currency[], current: string): SelectOption[] {
  const out: SelectOption[] = [];
  const seen = new Set<string>();
  const order = (c: Currency) => (c.code === current ? 0 : c.record_status === 'active' ? 1 : 2);
  for (const c of [...existing].sort((a, b) => order(a) - order(b))) {
    seen.add(c.code);
    out.push({ value: c.code, label: `${c.code}, ${c.name}` });
  }
  let codes: string[] = [];
  try {
    codes = Intl.supportedValuesOf('currency');
  } catch {
    return out;
  }
  for (const code of codes) {
    if (seen.has(code)) continue;
    const name = isoDetails(code)?.name;
    if (name) out.push({ value: code, label: `${code}, ${name}` });
  }
  return out;
}

// Every ISO 4217 code the browser knows a name for, as Add currency choices:
// those already in the list are left out, archived ones are offered back.
function codeChoices(existing: Currency[]): SelectOption[] {
  let codes: string[] = [];
  try {
    codes = Intl.supportedValuesOf('currency');
  } catch {
    return [];
  }
  const have = new Map(existing.map((c) => [c.code, c]));
  const out: SelectOption[] = [];
  for (const code of codes) {
    const had = have.get(code);
    if (had?.record_status === 'active') continue;
    const name = had?.name ?? isoDetails(code)?.name;
    if (!name) continue;
    out.push({ value: code, label: `${code}, ${name}${had ? ' (archived: restore it)' : ''}` });
  }
  return out;
}

function CurrencyEditor({ currency, base, automatic, existing, onClose, onSaved }: {
  currency: Currency | null; base: Currency; automatic: boolean; existing: Currency[]; onClose: () => void; onSaved: (message: string, fetch?: FetchOutcome) => Promise<void>;
}) {
  const isNew = currency === null;
  const [code, setCode] = useState(currency?.code ?? '');
  const [name, setName] = useState(currency?.name ?? '');
  const [autoName, setAutoName] = useState(isNew);
  const [rate, setRate] = useState(currency?.rate_date ? String(Number(perBase(currency).toPrecision(8))) : '');
  const [toDropdowns, setToDropdowns] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const details = useMemo(() => isoDetails(code), [code]);
  const choices = useMemo(() => (isNew ? codeChoices(existing) : []), [isNew, existing]);
  const archived = isNew ? existing.find((c) => c.code === code && c.record_status === 'archived') : undefined;
  const shownCode = code || 'XXX';
  const rateNum = Number(rate.replace(/,/g, ''));
  const rateOk = rate.trim() !== '' && Number.isFinite(rateNum) && rateNum > 0;
  const needRate = !isNew || !automatic;

  function onCode(c: string) {
    setCode(c);
    const had = existing.find((x) => x.code === c);
    if (had) setName(had.name);
    else if (autoName) setName(isoDetails(c)?.name ?? '');
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (archived) {
        await api('PATCH', `/v1/currencies/${archived.code}`, { record_status: 'active' });
        await onSaved(`${archived.code} restored.`);
      } else if (isNew) {
        const out = await api<Currency & { added_to: string[]; fetch?: FetchOutcome }>('POST', '/v1/currencies', {
          code,
          name: name.trim(),
          decimals: details?.decimals ?? 2,
          rate_to_base: rateOk ? String(1 / rateNum) : undefined,
          add_to_dropdowns: toDropdowns
        });
        await onSaved(`${out.code} added${out.added_to.length ? ` and offered in ${out.added_to.length} currency dropdowns` : ''}.`, out.fetch);
      } else {
        await api('PATCH', `/v1/currencies/${currency.code}`, { rate_to_base: String(1 / rateNum) });
        await onSaved(automatic ? `${currency.code} pinned at ${num(rateNum)} per ${base.code}.` : `${currency.code} rate saved.`);
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  // a manual rate saves only when changed; with automatic rates, saving the
  // fetched rate as it is pins it there, which is a change of its own
  const { dirty } = useDirty(rate);
  const canSave = !busy && (archived ? true : isNew ? /^[A-Z]{3}$/.test(code) && !!name.trim() && (rate.trim() === '' ? !needRate : rateOk) : rateOk && (automatic || dirty));

  return (
    <Modal
      locked={busy}
      title={isNew ? 'Add currency' : `${automatic ? 'Pin' : 'Set'} the ${currency.code} rate`}
      onClose={onClose}
      footer={
        <>
          {isNew && !archived && <SaveHint missing={[!/^[A-Z]{3}$/.test(code) && 'a currency', !name.trim() && 'a name', rate.trim() === '' ? needRate && 'a rate' : !rateOk && 'a rate above 0']} />}
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={!canSave}>{archived ? 'Restore' : isNew ? 'Add' : 'Save rate'}</button>
        </>
      }
    >
      <div className="prop-editor">
        {isNew && (
          <div className="field-row">
            <label className="field" htmlFor="currency-code">
              <span>Currency</span>
              <Select
                id="currency-code"
                value={code}
                onChange={onCode}
                options={choices}
                search
                autoFocus
                face={code ? undefined : <span className="muted">{choices.length ? 'Pick a currency' : 'Every currency is in the list'}</span>}
              />
            </label>
            <label className="field grow">
              <span>Name</span>
              <input value={name} maxLength={63} placeholder="Euro" disabled={!!archived} onChange={(e) => { setAutoName(false); setName(e.target.value); }} />
            </label>
          </div>
        )}
        {archived ? (
          <p className="muted small">
            {archived.code} is archived. Restoring it brings it back here and in conversions{automatic ? ', and the next lookup updates its rate' : ''}. Its choices in the currency dropdowns stay as they are.
          </p>
        ) : (<>
        <label className="field">
          <span>1 {base.code} =</span>
          <div className="key-row">
            <input inputMode="decimal" value={rate} placeholder={isNew && automatic ? 'Looked up when added' : '0.00'} onChange={(e) => setRate(e.target.value)} autoFocus={!isNew} />
            <span className="muted">{shownCode}</span>
          </div>
        </label>
        {rateOk && <p className="muted small">So 1 {shownCode} = {num(1 / rateNum)} {base.code}.</p>}
        {automatic && (
          <p className="muted small">
            {isNew
              ? 'Leave the rate blank to look it up now. A rate typed here is pinned: lookups leave it alone until you choose "Use looked up rate".'
              : `Lookups leave ${currency.code} at this rate until you choose "Use looked up rate".`}
          </p>
        )}
        {isNew && (
          <div className="checks">
            <label><input type="checkbox" role="switch" checked={toDropdowns} onChange={(e) => setToDropdowns(e.target.checked)} /> Offer it in the currency dropdowns of deals, quotes, invoices and other money records</label>
          </div>
        )}
        </>)}
        {error && <div className="error">{error}</div>}
      </div>
    </Modal>
  );
}
