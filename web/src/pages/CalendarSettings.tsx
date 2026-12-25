import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CalendarDays } from 'lucide-react';
import { API_BASE, api, can } from '../lib/api';
import { useApp } from '../lib/app-context';
import { CopyField, EmptyState, SettingsPage, StatusPill, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';
import { ServerNotes } from '../components/ServerNotes';
import '../booking.css';
import { confirmDialog } from '../components/confirm';
import { SANDBOX_LOCKED, useSandbox } from '../lib/sandbox';
import '../settings-access.css';

// Settings -> Calendars: the user's Google and Microsoft calendars for the
// meeting booker (api/src/calendar/connect.ts). Connecting leaves the CRM for
// the provider's consent screen and comes back here with ?calendar=connected
// or ?calendar_error=<code>. Booking pages check every connected calendar for
// busy times and add new meetings to the one marked for new meetings.
// Calendars the organization connected through its service account
// (via_service) show here too and cannot be disconnected by the user.

interface CalendarInfo {
  id: string;
  name: string;
  primary: boolean;
  can_write: boolean;
}

interface Connection {
  id: string;
  provider: 'google' | 'microsoft';
  email: string | null;
  busy_calendar_ids: string[];
  write_calendar_id: string | null;
  use_for_new_events: boolean;
  status: 'active' | 'needs_reconnect';
  error: string | null;
  calendars: CalendarInfo[] | null;
  created_at: string;
  // connected by the organization's service account (Settings → Meetings)
  via_service: boolean;
  sync_ok_at: string | null;
  meetings_logged: number;
}

interface Config {
  google: boolean;
  microsoft: boolean;
  google_domains: string[];
  // calendars for everyone (Settings > Meetings) is on
  organization: boolean;
  // someone has connected their own calendar on this CRM, so it can be done here
  own_works: boolean;
  // Google or Microsoft is set up in Settings > Mailboxes
  organization_ready: boolean;
  setup: Record<'google' | 'microsoft', AppSetup>;
}

interface AppSetup { redirect_uri: string; scopes: string[] }

const PROVIDER = { google: 'Google Calendar', microsoft: 'Microsoft Outlook' };

export const CALENDAR_ERRORS: Record<string, string> = {
  cancelled: 'Connecting was cancelled.',
  domain_not_allowed: 'That account cannot be connected.',
  missing_permission: 'Calendar access was not allowed on the consent screen. Try again and allow it.',
  signed_out: 'Your CRM session ended while connecting. Sign in and try again.',
  not_configured: 'Calendar connections are not set up on the server yet.',
  failed: 'The calendar could not be connected.'
};

export function CalendarSettings() {
  const { me, toast } = useApp();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [config, setConfig] = useState<Config | null>(null);
  const [list, setList] = useState<Connection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const locked = useSandbox();
  const lockedTitle = locked ? SANDBOX_LOCKED : undefined;

  const load = useCallback(async () => {
    const [c, l] = await Promise.all([api<Config>('GET', '/v1/calendar/config'), api<{ results: Connection[] }>('GET', '/v1/calendar/connections')]);
    setConfig(c);
    setList(l.results);
  }, []);

  useEffect(() => {
    load().catch((e) => setError((e as Error).message));
  }, [load]);

  // result of the provider round trip, shown once
  useEffect(() => {
    const failed = params.get('calendar_error');
    if (params.get('calendar') === 'connected') toast('Calendar connected');
    else if (failed) setNotice([CALENDAR_ERRORS[failed] ?? CALENDAR_ERRORS.failed, params.get('calendar_detail')].filter(Boolean).join(' '));
    if (params.has('calendar') || failed) navigate('/settings/calendars', { replace: true });
  }, [params, navigate, toast]);

  async function run(fn: () => Promise<unknown>, message: string) {
    setError(null);
    try {
      await fn();
      toast(message);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const connect = (p: 'google' | 'microsoft') => {
    window.location.href = `${API_BASE}/v1/calendar/${p}/connect`;
  };
  const patch = (c: Connection, body: Record<string, unknown>, message = 'Saved') =>
    run(() => api('PATCH', `/v1/calendar/connections/${c.id}`, body), message);

  const busyIds = (c: Connection) => (c.busy_calendar_ids.length ? c.busy_calendar_ids : (c.calendars ?? []).filter((x) => x.primary).map((x) => x.id));
  const toggleBusy = (c: Connection, id: string, on: boolean) => {
    const next = on ? [...busyIds(c), id] : busyIds(c).filter((x) => x !== id);
    if (!next.length) return setError('Keep at least one calendar checked for busy times.');
    void patch(c, { busy_calendar_ids: next });
  };

  const providers = config && (
    <>
      {config.google && <button className="btn" onClick={() => connect('google')} disabled={locked} title={lockedTitle}>Connect Google Calendar</button>}
      {config.microsoft && <button className="btn" onClick={() => connect('microsoft')} disabled={locked} title={lockedTitle}>Connect Microsoft Outlook</button>}
    </>
  );
  const hasProvider = !!config && (config.google || config.microsoft);
  // Connecting your own needs calendar access on the sign-in app, which most
  // CRMs don't have: until someone has done it, point to calendars for everyone.
  const offerOwn = hasProvider && (config.own_works || locked);
  const isMeetingAdmin = can(me, 'integrations');
  const meetingsButton = isMeetingAdmin && !locked && <Link className={`btn${offerOwn ? '' : ' primary'}`} to="/settings/meetings">Open Settings &gt; Meetings</Link>;

  return (
    <SettingsPage
      title="Calendars"
      description={<>
        Booking pages offer only the times when your connected calendars are free, and add booked meetings to your calendar with the visitor invited.
        When your organization marks meetings with contacts, events on your main calendar with a contact invited show up on that contact.
        {config && config.google_domains.length > 0 && ` Google accounts must be ${config.google_domains.join(' or ')} accounts.`}
      </>}
      actions={list && list.length > 0 && offerOwn ? providers : undefined}
    >
      {notice && <div className="error">{notice}</div>}
      {error && <div className="error">{error}</div>}
      {!list && !error && <TableSkeleton rows={2} />}
      {list && list.length === 0 && (
        <EmptyState
          icon={<CalendarDays size={18} />}
          title="No calendars connected"
          action={(offerOwn || meetingsButton) && <div className="cal-provider-row">{offerOwn && providers}{(!offerOwn || config?.organization) && meetingsButton}</div>}
        >
          {config?.organization
            ? <>Your organization connects calendars automatically, usually within a minute. If yours doesn't show up, {isMeetingAdmin ? 'check Connected calendars in Settings > Meetings.' : 'ask an admin to check Settings > Meetings.'}</>
            : offerOwn ? 'Connect a calendar so booking pages can see when you are busy and add meetings for you.'
            : isMeetingAdmin ? 'Connect everyone\u2019s calendar at once, yours included, under Calendars for everyone in Settings > Meetings.'
            : 'Calendars are not set up yet. Ask an admin to turn on Calendars for everyone in Settings > Meetings.'}
        </EmptyState>
      )}
      {/* neither Google Workspace nor Microsoft 365 is connected: the sign-in app can be set up for people to
          connect their own instead. The button sits after the steps, since it fails until they are done. */}
      {list && list.length === 0 && config && !config.organization && !config.organization_ready && !offerOwn && hasProvider && isMeetingAdmin && (
        <ServerNotes summary="No Google Workspace or Microsoft 365?">
          <p>Each person can connect their own calendar instead. The app people sign in with needs calendar access first:</p>
          {config.google && <OwnSteps provider="google" setup={config.setup.google} onConnect={() => connect('google')} />}
          {config.microsoft && <OwnSteps provider="microsoft" setup={config.setup.microsoft} onConnect={() => connect('microsoft')} />}
          <p>Once yours is connected, everyone else gets a connect button on this page.</p>
        </ServerNotes>
      )}
      <div className="thing-list">
        {list?.map((c) => (
          <div className="thing" key={c.id}>
            <div className="thing-head">
              <div>
                <div className="thing-title">
                  {PROVIDER[c.provider]}
                  {c.via_service && <StatusPill tone="info">Connected by your organization</StatusPill>}
                  {c.status === 'needs_reconnect' && <StatusPill tone="warn">Needs to be connected again</StatusPill>}
                  {c.use_for_new_events && c.status === 'active' && <StatusPill tone="on">New meetings go here</StatusPill>}
                </div>
                {c.email && <div className="thing-sub">{c.email}</div>}
              </div>
              <div className="thing-actions">
                {c.status === 'needs_reconnect' && <button className="btn primary small" disabled={locked} title={lockedTitle} onClick={() => connect(c.provider)}>Connect again</button>}
                {!c.use_for_new_events && c.status === 'active' && (
                  <button className="btn small" onClick={() => patch(c, { use_for_new_events: true }, 'New meetings go to this calendar')}>Use for new meetings</button>
                )}
                {!c.via_service && <button className="btn small ghost danger-text" onClick={async () => (await confirmDialog('Booking pages stop checking it.', { title: `Disconnect ${PROVIDER[c.provider]}${c.email ? ` (${c.email})` : ''}?`, confirmLabel: 'Disconnect', danger: true }))
                  && run(() => api('DELETE', `/v1/calendar/connections/${c.id}`), 'Calendar disconnected')}>Disconnect</button>}
              </div>
            </div>
            {(c.error || c.calendars) && (
              <div className="thing-body">
                {c.error && <div className="error">{c.error}</div>}
                {c.calendars && (
                  <>
                    <div className="cal-calendars">
                      <span className="cal-calendars-title">Count as busy</span>
                      {c.calendars.map((cal) => (
                        <label key={cal.id}>
                          <input type="checkbox" checked={busyIds(c).includes(cal.id)} onChange={(e) => toggleBusy(c, cal.id, e.target.checked)} />
                          {cal.name}{cal.primary ? ' (main)' : ''}
                        </label>
                      ))}
                    </div>
                    <label className="field cal-write">
                      <span>Add new meetings to</span>
                      <Select value={c.write_calendar_id ?? ''} onChange={(v) => patch(c, { write_calendar_id: v || null })}>
                        <option value="">Main calendar</option>
                        {c.calendars.filter((cal) => cal.can_write && !cal.primary).map((cal) => <option key={cal.id} value={cal.id}>{cal.name}</option>)}
                      </Select>
                    </label>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </SettingsPage>
  );
}

// What the sign-in app needs before people can connect their own calendar, then the button to try it
function OwnSteps({ provider, setup, onConnect }: { provider: 'google' | 'microsoft'; setup: AppSetup; onConnect: () => void }) {
  const google = provider === 'google';
  return (
    <ol className="cal-own-steps">
      {google && <li>In Google Cloud, open the project of your sign-in app and enable the <strong>Google Calendar API</strong>.</li>}
      <li>
        {google ? 'Open the sign-in app\u2019s client and add this authorized redirect URI:' : 'In Microsoft Entra, open the sign-in app\u2019s registration and add this redirect URI (Web):'}
        <CopyField value={setup.redirect_uri} label="Redirect URI" />
      </li>
      <li>
        {google ? 'Add these scopes to the app\u2019s consent screen:' : 'Add these delegated Microsoft Graph permissions:'}
        <CopyField value={setup.scopes.join(google ? '\n' : ', ')} label={google ? 'Scopes' : 'Permissions'} />
      </li>
      <li><button type="button" className="btn small" onClick={onConnect}>Connect {PROVIDER[provider]}</button></li>
    </ol>
  );
}
