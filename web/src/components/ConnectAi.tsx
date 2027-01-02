import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, ExternalLink, Sparkles } from 'lucide-react';
import { Modal } from './ui';
import { CopyField, StatusPill } from './settings';
import { api, getOnce, GET_STARTED } from '../lib/api';
import { useApp } from '../lib/app-context';
import { friendlyDate } from '../lib/date-format';
import { useIsMobile } from '../lib/use-mobile';
import { useSandbox } from '../lib/sandbox';
import { MCP_URL } from '../lib/mcp-url';

// "Connect Claude", "Connect ChatGPT", "Connect Gemini", "Connect Grok Bot": a
// step-by-step guide to adding the CRM's MCP server to an AI assistant. Each assistant is one
// entry in ALL_PROVIDERS, with its own steps; the modal around them, the MCP
// address, the "already connected" check and the "AI access is off" notice
// are shared. Steps follow the provider's own help pages, linked in `help`:
// keep them in step when the provider changes its screens.
// Settings > Connected apps offers all of them. The account menu and Home offer
// only those without `settingsOnly`, so they stay short.

interface Plan {
  id: string;
  label: string;
  steps: (url: string, connectorName: string) => ReactNode;
}

interface AiProvider {
  id: 'claude' | 'chatgpt' | 'gemini' | 'grok-bot';
  name: string;
  // left out of AI_PROVIDERS: offered only in Settings > Connected apps
  settingsOnly?: boolean;
  // matches the app name the assistant registers with the CRM's OAuth
  // server (api/src/oauth.ts), to tell whether this user has connected it
  appName: RegExp;
  help: string;
  // what phones show instead of the address, plans and steps: only a button when
  // the assistant's link fills everything in, else the button and short steps
  phone: (url: string, connectorName: string) => ReactNode;
  // one plan: its steps show without a choice above them
  plans: Plan[];
}

const ext = (href: string, label: string) => (
  <a href={href} target="_blank" rel="noreferrer">{label} <ExternalLink size={12} aria-hidden /></a>
);

// Claude's documented install link: it opens the "Add custom connector"
// dialog with the name and address filled in. The user still reviews and
// confirms there, so it only saves the copy and paste.
// https://claude.com/docs/connectors/building/directory-vs-custom
const claudeAddLink = (base: string, url: string, name: string) =>
  `${base}?modal=add-custom-connector&connectorName=${encodeURIComponent(name)}&connectorUrl=${encodeURIComponent(url)}`;

const addButton = (href: string, label: string) => (
  <p className="connect-ai-add">
    <a className="btn primary" href={href} target="_blank" rel="noreferrer">
      {label} <ExternalLink size={14} aria-hidden />
    </a>
  </p>
);

const addToClaude = (url: string, name: string) => addButton(claudeAddLink('https://claude.ai/customize/connectors', url, name), 'Add to Claude');

// ChatGPT and Gemini have no link that fills in the address (checked
// 2026-12-21), so the button copies it and opens the page to paste it in.
function CopyAndOpen({ url, href, name }: { url: string; href: string; name: string }) {
  return (
    <p className="connect-ai-add">
      <a className="btn primary" href={href} target="_blank" rel="noreferrer" onClick={() => { navigator.clipboard?.writeText(url).catch(() => undefined); }}>
        Copy address and open {name} <ExternalLink size={14} aria-hidden />
      </a>
    </p>
  );
}

// https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt
const chatgptSteps = (url: string, name: string) => (
  <>
    <CopyAndOpen url={url} href="https://chatgpt.com/plugins" name="ChatGPT" />
    <ol>
      <li>Click the button above. It copies your CRM's address and opens ChatGPT's plugins page.</li>
      <li>Click <strong>+</strong>, then <strong>Add custom MCP server</strong>.</li>
      <li>Name it <strong>{name}</strong> and paste the address into <strong>Server URL</strong>.</li>
      <li>Choose <strong>OAuth</strong> for authentication, tick <strong>I understand and want to continue</strong> and click <strong>Create as a plugin</strong>.</li>
      <li>Install the plugin. Sign in to the CRM when it asks, then click <strong>Allow</strong>.</li>
      <li>In a new chat, type <strong>@</strong> and pick it.</li>
    </ol>
    <p className="muted small">
      Add it on ChatGPT's website: its phone app can't. No <strong>Add custom MCP server</strong>? Your plan may not include it,
      or, on a work plan, an admin has to add it.
    </p>
  </>
);

// https://support.google.com/gemini/answer/17209137
const geminiSteps = (url: string) => (
  <>
    <CopyAndOpen url={url} href="https://gemini.google.com" name="Gemini" />
    <ol>
      <li>Click the button above. It copies your CRM's address and opens Gemini.</li>
      <li>Open <strong>Settings</strong> &gt; <strong>Connected Apps</strong>. If it isn't there, open <strong>Personal Intelligence</strong> first.</li>
      <li>Under <strong>Custom apps</strong>, paste the address and click <strong>Next</strong>.</li>
      <li>Sign in to the CRM when it asks, then click <strong>Allow</strong>.</li>
      <li>In a chat, type <strong>@</strong> and pick it.</li>
    </ol>
    <p className="muted small">
      Add it on Gemini's website: its phone app can't, but it works there once added. Google offers this to adults in the US,
      in English, with a personal Google account and History turned on. If you don't see <strong>Custom apps</strong>, your account may not have it yet.
    </p>
  </>
);

// Grok Bot's own app, not Grok chat on grok.com: each keeps its own connectors.
// https://docs.grok.com/grok-bot/mcp (read through search results 2027-01-02)
const grokBotAsk = (url: string) => (
  <CopyField value={`Add this MCP server: ${url}`} label="Message for Grok Bot" />
);

const grokBotSteps = (url: string, name: string) => (
  <>
    <ol>
      <li>Copy the address above.</li>
      <li>In the Grok Bot desktop app, open <strong>Connect apps</strong> and click <strong>Add a custom connector</strong> at the bottom.</li>
      <li>Name it <strong>{name}</strong>, pick <strong>Remote HTTPS</strong> as the type and paste the address into <strong>Server URL</strong>.</li>
      <li>Leave the headers and <strong>OAuth Client ID</strong> empty, then click <strong>Add plugin</strong>.</li>
      <li>Sign in to the CRM when it asks, then click <strong>Allow</strong>.</li>
    </ol>
    <p>Or send your Bot this message:</p>
    {grokBotAsk(url)}
    <p className="muted small">
      Grok chat on grok.com is separate: connecting Grok Bot does not connect it. On a work plan, an admin may have to allow the CRM first.
    </p>
  </>
);

const allow = <li>Sign in to the CRM when it asks, then click <strong>Allow</strong>. Leave all the access options on unless you want the AI to have less.</li>;

const ALL_PROVIDERS: AiProvider[] = [
  {
    id: 'claude',
    name: 'Claude',
    appName: /claude/i,
    help: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
    phone: addToClaude,
    plans: [
      {
        id: 'personal',
        label: 'Free, Pro or Max',
        steps: (url, name) => (
          <>
            {addToClaude(url, name)}
            <ol>
              <li>Click <strong>Add to Claude</strong>. Claude opens with the name and address already filled in.</li>
              <li>Check them, click <strong>Continue</strong>, keep the sign-in settings Claude detects and click <strong>Add</strong>.</li>
              <li>Click <strong>Connect</strong> on the new connector.</li>
              {allow}
              <li>In a chat, turn it on from the <strong>+</strong> button &gt; <strong>Connectors</strong>.</li>
            </ol>
            <p className="muted small">Free plans can add one custom connector. Once added, it also works in the Claude desktop and mobile apps.</p>
          </>
        )
      },
      {
        id: 'team',
        label: 'Team or Enterprise',
        steps: (url, name) => (
          <>
            <p><strong>Your Claude owner adds it once for everyone:</strong></p>
            {addButton(claudeAddLink('https://claude.ai/admin-settings/connectors', url, name), 'Add to your Claude organization')}
            <ol>
              <li>Click the button above. Claude opens its organization connector settings with the name and address already filled in.</li>
              <li>Check them, click <strong>Continue</strong>, then <strong>Add</strong>.</li>
            </ol>
            <p><strong>Then each person connects their own account:</strong></p>
            <ol>
              <li>Open {ext('https://claude.ai/customize/connectors', 'Customize > Connectors')} and find the CRM connector (marked Custom).</li>
              <li>Click <strong>Connect</strong>.</li>
              {allow}
            </ol>
            <p className="muted small">Only owners (and, on Enterprise, roles allowed to manage connectors) can add one. Each person still signs in as themselves, so the AI sees only what they can.</p>
          </>
        )
      },
      {
        id: 'code',
        label: 'Claude Code',
        steps: (url) => (
          <ol>
            <li>In a terminal, run:
              <CopyField value={`claude mcp add --transport http profitpad-crm ${url}`} label="Claude Code command" />
            </li>
            <li>In Claude Code, type <code>/mcp</code>, pick <strong>profitpad-crm</strong> and sign in.</li>
            {allow}
          </ol>
        )
      }
    ]
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    settingsOnly: true,
    appName: /chatgpt|openai/i,
    help: 'https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt',
    phone: chatgptSteps,
    plans: [{ id: 'all', label: 'ChatGPT', steps: chatgptSteps }]
  },
  {
    id: 'gemini',
    name: 'Gemini',
    settingsOnly: true,
    appName: /gemini|google/i,
    help: 'https://support.google.com/gemini/answer/17209137',
    phone: geminiSteps,
    plans: [{ id: 'all', label: 'Gemini', steps: geminiSteps }]
  },
  {
    id: 'grok-bot',
    name: 'Grok Bot',
    settingsOnly: true,
    appName: /grok/i,
    help: 'https://docs.grok.com/grok-bot/mcp',
    phone: (url) => (
      <>
        <p>Send your Bot this message, then sign in to the CRM when it asks and click <strong>Allow</strong>:</p>
        {grokBotAsk(url)}
        <p className="muted small">You can also add it in the Grok Bot desktop app: open this guide on a computer for the steps.</p>
      </>
    ),
    plans: [{ id: 'all', label: 'Grok Bot', steps: grokBotSteps }]
  }
];

export const AI_PROVIDERS = ALL_PROVIDERS.filter((p) => !p.settingsOnly);

export type AiProviderId = AiProvider['id'];

// The assistants still to connect, given the names of the apps the user has connected
export const aiToConnect = (connectedApps: string[]) =>
  AI_PROVIDERS.filter((p) => !connectedApps.some((name) => p.appName.test(name)));

// The same, looked up: on mount and each time `recheck` changes. None until the
// first answer, so a connected one never flashes; all of them if the check fails.
export function useAiToConnect(recheck: unknown): AiProvider[] {
  const [apps, setApps] = useState<string[] | null>(null);
  useEffect(() => {
    let gone = false;
    getOnce<{ connected_apps: string[] }>(GET_STARTED)
      .then((r) => { if (!gone) setApps(r.connected_apps); })
      .catch(() => { if (!gone) setApps((a) => a ?? []); });
    return () => { gone = true; };
  }, [recheck]);
  return apps ? aiToConnect(apps) : [];
}

export interface AiConnection { app_name: string; created_at: string; app_blocked: boolean }

// The apps this user has connected, looked up again on the way back from
// connecting one in another tab or app. Null until the first answer.
export function useMyConnections(): AiConnection[] | null {
  const { me } = useApp();
  const signedIn = !!me.user;
  const [connections, setConnections] = useState<AiConnection[] | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    let gone = false;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      api<{ results: AiConnection[] }>('GET', '/v1/oauth/connections')
        .then((r) => { if (!gone) setConnections(r.results.filter((c) => !c.app_blocked)); })
        .catch(() => {});
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => { gone = true; document.removeEventListener('visibilitychange', check); };
  }, [signedIn]);
  return connections;
}

export function ConnectAiModal({ providerId, onClose }: { providerId: AiProvider['id']; onClose: () => void }) {
  const { me } = useApp();
  const provider = ALL_PROVIDERS.find((p) => p.id === providerId)!;
  const mobile = useIsMobile();
  // so the sandbox and a real CRM can sit side by side in the same assistant
  const connectorName = useSandbox() ? 'ProfitPad CRM Sandbox' : 'ProfitPad CRM';
  const [planId, setPlanId] = useState(provider.plans[0].id);
  const plan = provider.plans.find((p) => p.id === planId)!;
  const connected = useMyConnections()?.find((c) => provider.appName.test(c.app_name));
  const mcpOff = me.security?.mcp_enabled === false;

  return (
    <Modal title={`Connect ${provider.name}`} onClose={onClose} className="mcp-explainer connect-ai"
      footer={mobile ? undefined : <button className="btn primary" onClick={onClose}>Done</button>}>
      {mcpOff && (
        <div className="callout warn">
          <span>
            Connecting AI apps is turned off for this CRM.{' '}
            {me.is_admin
              ? <>Turn it on in <Link to="/settings/security" onClick={onClose}>Settings &gt; Security</Link> first.</>
              : 'Ask an admin to turn it on in Settings > Security.'}
          </span>
        </div>
      )}
      {connected && (
        <p className="connect-ai-status">
          <StatusPill tone="on">Connected</StatusPill>
          <span className="muted small">You connected {connected.app_name} on {friendlyDate(connected.created_at, true)}.</span>
        </p>
      )}
      {mobile ? provider.phone(MCP_URL, connectorName) : <>
      <section>
        <p>
          Chat with your CRM in {provider.name}: look up records, update deals, build views and more, in plain English.
          It works as you, so it sees and changes only what you can. It uses your own {provider.name} plan, not the CRM's.
        </p>
      </section>
      <section>
        <h3>Your CRM's address</h3>
        <CopyField value={MCP_URL} label="MCP server address" />
      </section>
      <section>
        {provider.plans.length > 1 ? (
          <>
            <h3>Which {provider.name} do you use?</h3>
            <div className="segmented connect-ai-plans" role="group" aria-label={`${provider.name} plan`}>
              {provider.plans.map((p) => (
                <button key={p.id} type="button" aria-pressed={p.id === planId} onClick={() => setPlanId(p.id)}>{p.label}</button>
              ))}
            </div>
          </>
        ) : <h3>Add it to {provider.name}</h3>}
        {plan.steps(MCP_URL, connectorName)}
        <p className="muted small">
          Screens look different? See {ext(provider.help, `${provider.name}'s help page`)}. You can see and disconnect
          connected apps in <Link to="/settings/connected-apps" onClick={onClose}>Settings &gt; Connected apps</Link>.
        </p>
      </section>
      </>}
    </Modal>
  );
}

// One button per assistant, for Settings > Connected apps. A connected one says
// so, and still opens its guide.
export function ConnectAiButtons({ connections }: { connections: AiConnection[] | null }) {
  const [open, setOpen] = useState<AiProvider['id'] | null>(null);
  return (
    <div className="connect-ai-buttons">
      {ALL_PROVIDERS.map((p) => {
        const connected = connections?.some((c) => !c.app_blocked && p.appName.test(c.app_name));
        return (
          <button key={p.id} type="button" className={connected ? 'btn' : 'btn primary'} onClick={() => setOpen(p.id)}>
            {connected ? <><Check size={14} aria-hidden /> {p.name} connected</> : <><Sparkles size={14} aria-hidden /> Connect {p.name}</>}
          </button>
        );
      })}
      {open && <ConnectAiModal providerId={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
