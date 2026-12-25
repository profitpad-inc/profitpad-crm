import type { FastifyRequest } from 'fastify';
import { pool } from './db.js';
import { forbidden } from './errors.js';
import { apiBaseUrl, type Principal } from './auth.js';
import { isAdmin, loadFormsSettings } from './routes/ui.js';
import { loadEmailSettings, missing as emailMissing, settingsOutWithLinks } from './email/settings.js';
import { callsReady, loadCallSettings, missingForCalls } from './calling/settings.js';
import { loadSmsSettings, missingSettings as smsMissing, settingsOutWithStatus as smsStatus } from './sms/settings.js';
import { loadSettings as loadAddressSettings } from './address.js';
import { scanSettings } from './card-scan.js';
import { loadSender } from './notifications/emails.js';
import { loadProviders, providerReady } from './mailbox/providers.js';
import { loadZoom, zoomReady } from './calendar/zoom.js';
import { currentConnection, stripeConfigured } from './payments/stripe.js';
import { listArticles, missingTopics } from './knowledge.js';
import { backupStatus } from './routes/security.js';
import { RELEASE } from './version.js';
import { STRICT_MODE, securitySettings, vendorAllowed, type Vendor } from './strict-mode.js';

// The setup checklist for a new install (MCP get_setup_status): every step of
// SETUP_WITH_AI.md that the CRM can see, whether it is done, and the
// Settings page where the admin finishes it. Admins only. It never returns a
// secret (tokens, keys, the Postmark webhook address with its password): the
// admin pastes and copies those on the Settings page itself.

type State = 'done' | 'to_do' | 'problem' | 'not_set_up';

interface Item {
  key: string;
  title: string;
  // required: the CRM is not really usable without it; recommended: most
  // installs want it; optional: only if the business uses it
  need: 'required' | 'recommended' | 'optional';
  state: State;
  detail: string;
  next_step: string | null;
  settings_url: string | null;
  // Strict mode only: the outside service has no confirmed agreement, so the
  // CRM sends nothing to it until a Super Admin confirms one in Settings > Security
  locked_by_strict_mode?: boolean;
  // users only: the roles a new user can be given
  roles?: { name: string; description: string | null; is_admin: boolean }[];
}

const HOUR = 3_600_000;

export async function setupStatus(p: Principal, req: FastifyRequest | undefined) {
  if (!isAdmin(p)) throw forbidden('only admins can see the setup checklist');
  const ui = (process.env.UI_URL ?? '').replace(/\/$/, '') || (req ? apiBaseUrl(req) : '');
  const api = process.env.PUBLIC_API_URL?.replace(/\/$/, '') || (req ? apiBaseUrl(req) : ui);
  const page = (path: string) => `${ui}/settings/${path}`;
  const locked = async (v: Vendor) => (STRICT_MODE ? !(await vendorAllowed(v)) : false);

  const [security, users, roles, email, address, scan, sender, mailboxes, zoom, stripe, forms, articles, backup, sms] = await Promise.all([
    securitySettings(),
    pool.query(`
      with u as (
        select pc_0000_id as id from crm.pc_0000 where record_status = 'active' and status = '{active}'
      ), r as (
        select u.id, rr.is_admin
        from u
        join auth.role_assignments a on a.user_id = u.id
          or a.team_id in (select other_record_id from crm.associations_both
                           where object_type_id = 'pc_0000' and record_id = u.id and other_object_type_id = 'pc_0006')
        join auth.roles rr on rr.id = a.role_id
      )
      select (select count(*) from u)::int as active,
             (select count(distinct id) from r where is_admin)::int as admins,
             (select count(*) from u where id not in (select id from r))::int as no_role`),
    pool.query('select name, description, is_admin from auth.roles order by is_admin desc, name'),
    loadEmailSettings(),
    loadAddressSettings(),
    scanSettings(),
    loadSender(),
    loadProviders(),
    loadZoom(),
    currentConnection(),
    loadFormsSettings(),
    listArticles(p).catch(() => null),
    backupStatus(),
    loadSmsSettings()
  ]);
  const u = users.rows[0] as { active: number; admins: number; no_role: number };
  const items: Item[] = [];

  // ---- sign-in (server .env, not a Settings page)
  const google = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  const microsoft = Boolean(process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET);
  const googleDomains = (process.env.GOOGLE_ALLOWED_DOMAINS ?? '').trim();
  items.push({
    key: 'sign_in',
    title: 'Sign-in with Google or Microsoft',
    need: 'required',
    state: google || microsoft ? 'done' : 'to_do',
    detail: [
      `Google sign-in ${google ? 'is set up' : 'is not set up'} (redirect URIs ${api}/v1/auth/google/callback and ${api}/v1/calendar/google/callback).`,
      `Microsoft sign-in ${microsoft ? 'is set up' : 'is not set up'} (redirect URIs ${api}/v1/auth/microsoft/callback and ${api}/v1/calendar/microsoft/callback).`,
      google ? (googleDomains ? `Google sign-in is limited to ${googleDomains}.` : 'Any Google account whose email matches a CRM user can sign in (GOOGLE_ALLOWED_DOMAINS is not set).') : ''
    ].filter(Boolean).join(' '),
    next_step: google || microsoft ? null : 'Fill in GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (or the MICROSOFT_ ones) in .env on the server, then run sudo docker compose up -d there.',
    settings_url: null
  });

  // ---- people
  items.push({
    key: 'users',
    title: 'Users and roles',
    need: 'required',
    state: u.no_role > 0 ? 'to_do' : 'done',
    detail: `${u.active} active user${u.active === 1 ? '' : 's'}, ${u.admins} admin${u.admins === 1 ? '' : 's'}, ${u.no_role} with no role (they can sign in but see nothing).`,
    next_step: u.no_role > 0 ? 'Give every user a role in Settings > Users.' : u.active <= 1 ? 'Add the rest of the team (create_record on users, with a role from roles below), or in Settings > Users.' : null,
    settings_url: page('users'),
    roles: roles.rows.map((r) => ({ name: r.name as string, description: (r.description as string | null) ?? null, is_admin: r.is_admin as boolean }))
  });

  // ---- backups (server .env)
  const lastGood = typeof backup?.last_success_at === 'string' ? Date.parse(backup.last_success_at) : NaN;
  const backupState: State = !backup ? 'not_set_up' : backup.state === 'error' || !(Date.now() - lastGood < 36 * HOUR) ? 'problem' : 'done';
  items.push({
    key: 'backups',
    title: 'Nightly backups',
    need: 'recommended',
    state: backupState,
    detail: !backup ? 'No backup has run yet (PCRM_BACKUP_TARGET is not set in .env, or the first night has not come).'
      : `Target ${backup.target ?? 'unknown'}, last run ${backup.state ?? 'unknown'}${backup.error ? ` (${backup.error})` : ''}, last good backup ${backup.last_success_at ?? 'never'}.`,
    next_step: backupState === 'done' ? null : !backup
      ? 'Create a private bucket (or pick a Google Drive or OneDrive folder), set PCRM_BACKUP_TARGET (and its keys) in .env on the server, run sudo bash install.sh there (for Drive or OneDrive it offers to sign in to the account), then sudo systemctl start profitpad-crm-backup to take the first one now.'
      : 'Read the backup log on the server: sudo journalctl -u profitpad-crm-backup.',
    settings_url: page('security')
  });

  // ---- notification emails (invites, mentions, task assignments)
  const senderOk = !!sender && sender.enabled && sender.status !== 'error';
  items.push({
    key: 'notification_emails',
    title: 'Notification emails (invites, mentions, tasks)',
    need: 'recommended',
    state: !sender ? 'not_set_up' : senderOk ? 'done' : 'problem',
    detail: !sender ? 'No sender: users get no invite or notification emails.'
      : `Sent through ${sender.provider} from ${sender.from_address}, ${sender.enabled ? 'on' : 'off'}${sender.last_error ? `, last error: ${sender.last_error}` : ''}.`,
    next_step: senderOk ? null : !sender
      ? 'Send them through Google Workspace (or Microsoft 365): connect it in Settings > Mailboxes, then pick the mailbox in Settings > Notification emails. Postmark is only needed for this without either one.'
      : 'Check the sender in Settings > Notification emails and send a test email there.',
    settings_url: page('notification-emails')
  });

  // ---- calendars and meetings
  const calService = [...mailboxes.values()].filter((r) => providerReady(r) && r.calendar_enabled).map((r) => r.provider);
  const { rows: [cal] } = await pool.query<{ connected: number; working: number }>(
    `select count(*)::int as connected, (count(*) filter (where status = 'active' and sync_error is null))::int as working
     from auth.calendar_connections where status <> 'disconnected'`);
  items.push({
    key: 'calendars',
    title: 'Calendars and the meeting booker',
    need: 'recommended',
    state: cal.working ? 'done' : cal.connected ? 'problem' : calService.length ? 'to_do' : 'not_set_up',
    detail: `${cal.connected} calendar${cal.connected === 1 ? '' : 's'} connected${cal.working < cal.connected ? `, ${cal.connected - cal.working} not working` : ''}. `
      + `Connecting everyone's calendar automatically is ${calService.length ? `on (${calService.join(', ')})` : 'off'}. Zoom ${zoomReady(zoom) ? 'is on' : 'is not set up'}.`,
    next_step: cal.working ? null
      : cal.connected ? 'See what each calendar says under Connected calendars in Settings > Meetings. "Needs permission" means the calendar scopes are missing in Google Admin or Microsoft Entra.'
      : calService.length ? 'Calendars connect within a minute for users whose address is in the domains in Settings > Mailboxes.'
      : 'Connect everyone at once: with Google Workspace or Microsoft 365 set up in Settings > Mailboxes, add the calendar scopes shown in Settings > Meetings and turn on Calendars for everyone. Without either, each user connects their own in Settings > Calendars (docs/self-hosting.md, Optional features).',
    settings_url: page('meetings')
  });

  // ---- Postmark
  let hooks: Awaited<ReturnType<typeof settingsOutWithLinks>>['webhooks'] = null;
  let lastHook: string | null = null;
  if (email.token && req) {
    const out = await settingsOutWithLinks(email, req).catch(() => null);
    hooks = out?.webhooks ?? null;
    lastHook = out?.last_webhook_at ?? null;
  }
  const emailGaps = emailMissing(email);
  if (!email.mailing_address) emailGaps.push('a mailing address (required in every marketing email)');
  const hookProblems: string[] = [];
  if (hooks && !hooks.done) {
    for (const [name, h] of [['broadcast', hooks.broadcast], ['transactional', hooks.transactional]] as const) {
      if (h.state === 'missing') hookProblems.push(`the ${name} stream has no webhook to the CRM`);
      else if (h.state === 'old_password') hookProblems.push(`the ${name} stream's webhook has an old password: copy the address again`);
      if (h.missing_triggers.length) hookProblems.push(`the ${name} stream's webhook is missing ${h.missing_triggers.join(', ')}`);
    }
    if (hooks.inbound && hooks.inbound !== 'ok') hookProblems.push('the inbound stream does not post replies to the CRM');
  }
  items.push({
    key: 'email',
    title: 'Email to contacts through Postmark (campaigns and one-to-one)',
    // skipping it is fine; once started, what is missing counts as outstanding
    need: email.token ? 'recommended' : 'optional',
    state: !email.token ? 'not_set_up' : emailGaps.length || hookProblems.length ? 'to_do' : 'done',
    detail: !email.token ? 'No Postmark server token yet.'
      : [
          `Postmark token ending ${email.token_hint ?? '?'}, sending ${email.enabled ? 'on' : 'off'}, from ${email.from_address ?? '(no address)'}, marketing from ${email.marketing_from_address ?? email.from_address ?? '(no address)'}.`,
          emailGaps.length ? `Still needs ${emailGaps.join(', ')}.` : '',
          hooks === null ? 'Could not ask Postmark about webhooks.' : hookProblems.length ? `Webhooks: ${hookProblems.join('; ')}.` : 'Webhooks reach the CRM.',
          lastHook ? `Postmark last reached the CRM at ${lastHook}.` : ''
        ].filter(Boolean).join(' '),
    next_step: !email.token ? 'In Postmark: a server, a sending domain with DKIM and Return-Path confirmed, then paste the server API token in Settings > Sending email.'
      : emailGaps.length ? `Fill in ${emailGaps.join(', ')} in Settings > Sending email.`
      : hookProblems.length ? 'Copy the events webhook address from Settings > Sending email into the Webhooks tab of both Postmark streams, with every trigger the page lists.'
      : 'Send a test with send_setup_test_email, and ask Postmark support to let you manage unsubscribes yourself.',
    settings_url: page('email'),
    ...(await locked('postmark') ? { locked_by_strict_mode: true } : {})
  });

  // ---- text messages (Twilio)
  const smsGaps = smsMissing(sms);
  const smsOut = sms.token && req ? await smsStatus(req, sms).catch(() => null) : null;
  const smsInboundOff = !!smsOut?.inbound && smsOut.inbound !== 'ok' && smsOut.inbound !== 'unknown';
  items.push({
    key: 'text_messages',
    title: 'Text messages through Twilio',
    need: 'optional',
    state: !sms.token ? 'not_set_up' : smsGaps.length || smsInboundOff ? 'to_do' : 'done',
    detail: !sms.token ? 'No Twilio account yet.'
      : [
          smsGaps.length ? `Still needs ${smsGaps.join(', ')}.` : `On, from ${sms.from_number ?? 'a Messaging Service'}.`,
          smsInboundOff ? 'Incoming texts do not come to the CRM yet.' : smsOut?.inbound === 'ok' ? 'Incoming texts come to the CRM.' : '',
          smsOut?.us_registration ? `US registration (A2P 10DLC, only for texting US numbers): ${smsOut.us_registration.replace('_', ' ')}.` : ''
        ].filter(Boolean).join(' '),
    next_step: !sms.token ? 'Only if you text contacts: a paid Twilio account with a US or Canada number, then Settings > Text messages (docs/sms.md).'
      : smsGaps.length ? `Add ${smsGaps.join(', ')} in Settings > Text messages.`
      : smsInboundOff ? 'Follow the Incoming texts step in Settings > Text messages.' : null,
    settings_url: page('text-messages'),
    ...(await locked('twilio') ? { locked_by_strict_mode: true } : {})
  });

  // ---- phone calls
  const calls = await loadCallSettings();
  const callGaps = missingForCalls(calls);
  items.push({
    key: 'phone_calls',
    title: 'Phone calls through Twilio',
    need: 'optional',
    state: callsReady(calls) ? 'done' : calls.main_number ? 'to_do' : 'not_set_up',
    detail: callsReady(calls) ? `On, from ${calls.main_number}. Recording is ${calls.recording ? 'on' : 'off'}.` : `Still needs ${callGaps.join(', ')}.`,
    next_step: callsReady(calls) ? null : 'Only if you call contacts: follow the setup steps in Settings > Calling (docs/calling.md).',
    settings_url: page('calling'),
    ...(await locked('twilio') ? { locked_by_strict_mode: true } : {})
  });

  // ---- address autocomplete
  const addressOn = address.enabled && !!address.key;
  items.push({
    key: 'address_autocomplete',
    title: 'Address autocomplete (Google Maps)',
    need: 'optional',
    state: addressOn ? 'done' : 'not_set_up',
    detail: addressOn ? `On, key ending ${address.key_hint ?? '?'}, countries ${address.countries.join(', ') || 'any'}.`
      : address.key ? 'A key is saved but suggestions are turned off.' : 'No Google Maps key.',
    next_step: addressOn ? null : 'Create a Google Maps Platform API key with Places API (New) turned on, restricted to that API, and paste it in Settings > Google Maps.',
    settings_url: page('address-autocomplete'),
    ...(await locked('google_maps') ? { locked_by_strict_mode: true } : {})
  });

  // ---- card scanner
  items.push({
    key: 'card_scanner',
    title: 'Business card scanner',
    need: 'optional',
    state: 'done',
    detail: scan.reader === 'claude' && scan.key ? `Reads cards with Claude (Anthropic key ending ${scan.key_hint ?? '?'}).` : 'Reads cards with Tesseract, built in. An Anthropic API key gives better results.',
    next_step: scan.reader === 'claude' && scan.key ? null : 'Optional: paste an Anthropic API key in Settings > Card scanner.',
    settings_url: page('card-scanner'),
    ...(scan.reader === 'claude' && await locked('anthropic') ? { locked_by_strict_mode: true } : {})
  });

  // ---- mailboxes (Gmail / Outlook sending and logging)
  const ready = [...mailboxes.values()].filter((r) => providerReady(r)).map((r) => r.provider);
  items.push({
    key: 'mailboxes',
    title: 'Mailboxes (send and log Gmail or Outlook email)',
    need: 'optional',
    state: ready.length ? 'done' : 'not_set_up',
    detail: ready.length ? `Connected: ${ready.join(', ')}.` : 'No Google Workspace or Microsoft 365 mailbox connection.',
    next_step: ready.length ? null : 'Settings > Mailboxes walks through the Google Workspace service account or the Microsoft 365 app.',
    settings_url: page('mailboxes')
  });

  // ---- payments
  items.push({
    key: 'payments',
    title: 'Online payments (Stripe)',
    need: 'optional',
    state: !stripeConfigured() ? 'not_set_up' : stripe?.status === 'active' ? 'done' : stripe ? 'to_do' : 'not_set_up',
    detail: !stripeConfigured() ? 'STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are not set in .env.'
      : stripe ? `Stripe account ${stripe.status}.` : 'Stripe is set up on the server; no account is connected yet.',
    next_step: !stripeConfigured() ? 'Only if you take card payments: docs/self-hosting.md, Optional features, Payments.' : stripe?.status === 'active' ? null : 'Connect the Stripe account in Settings > Payments.',
    settings_url: page('payments')
  });

  // ---- embed domains
  items.push({
    key: 'embed_domains',
    title: 'Forms and booking on your website',
    need: 'optional',
    state: forms.allowed_origins.length ? 'done' : 'not_set_up',
    detail: forms.allowed_origins.length ? `Allowed websites: ${forms.allowed_origins.join(', ')}.` : 'No website may embed forms or booking pages yet.',
    next_step: forms.allowed_origins.length ? null : 'Add the website in Settings > Embed domains and paste the snippet shown there.',
    settings_url: page('embed-domains')
  });

  // ---- knowledge base
  if (articles) {
    const gaps = missingTopics(articles.map((a) => a.title));
    items.push({
      key: 'knowledge_base',
      title: 'Knowledge base (what AI knows about the business)',
      need: 'recommended',
      state: gaps.length ? 'to_do' : 'done',
      detail: `${articles.length} article${articles.length === 1 ? '' : 's'}.${gaps.length ? ` Standard topics with no article: ${gaps.join(', ')}.` : ''}`,
      next_step: gaps.length ? 'Interview the admin about these topics and save each as an article with create_knowledge_article.' : null,
      settings_url: page('knowledge')
    });
  }

  const outstanding = items.filter((i) => i.need !== 'optional' && i.state !== 'done').map((i) => i.key);
  return {
    crm_url: ui,
    mcp_url: `${api}/mcp`,
    version: RELEASE,
    strict_mode: STRICT_MODE,
    ...(STRICT_MODE ? { strict_mode_note: 'Strict mode is on: nothing is sent to an outside service until a Super Admin confirms an agreement with it (a BAA for health data) in Settings > Security. Items marked locked_by_strict_mode wait on that.' } : {}),
    mcp_enabled: security.mcpEnabled,
    outstanding,
    items
  };
}
