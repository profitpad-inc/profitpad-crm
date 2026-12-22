import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Sparkles } from 'lucide-react';
import { Modal } from './ui';
import { CopyField, StatusPill } from './settings';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { friendlyDate } from '../lib/date-format';
import { useIsMobile } from '../lib/use-mobile';
import { useSandbox } from '../lib/sandbox';
import { MCP_URL } from '../pages/ConnectedApps';

// "Connect Claude": a step-by-step guide to adding the CRM's MCP server to an
// AI assistant. Each assistant is one entry in AI_PROVIDERS (ChatGPT and
// Gemini come next), with its own steps; the modal around them, the MCP
// address, the "already connected" check and the "AI access is off" notice
// are shared. Steps follow the provider's own help pages, linked in `help`:
// keep them in step when the provider changes its screens.

interface Plan {
  id: string;
  label: string;
  steps: (url: string, connectorName: string) => ReactNode;
}

interface AiProvider {
  id: 'claude';
  name: string;
  // matches the app name the assistant registers with the CRM's OAuth
  // server (api/src/oauth.ts), to tell whether this user has connected it
  appName: RegExp;
  help: string;
  // the one button phones show, instead of the plans and their steps
  addButton: (url: string, connectorName: string) => ReactNode;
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

const allow = <li>Sign in to the CRM when it asks, then click <strong>Allow</strong>. Leave all the access options on unless you want the AI to have less.</li>;

export const AI_PROVIDERS: AiProvider[] = [
  {
    id: 'claude',
    name: 'Claude',
    appName: /claude/i,
    help: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
    addButton: addToClaude,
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
  }
];

interface Connection { app_name: string; created_at: string }

export function ConnectAiModal({ providerId, onClose }: { providerId: AiProvider['id']; onClose: () => void }) {
  const { me } = useApp();
  const provider = AI_PROVIDERS.find((p) => p.id === providerId)!;
  const mobile = useIsMobile();
  // so the sandbox and a real CRM can sit side by side in the same assistant
  const connectorName = useSandbox() ? 'ProfitPad CRM Sandbox' : 'ProfitPad CRM';
  const [planId, setPlanId] = useState(provider.plans[0].id);
  const plan = provider.plans.find((p) => p.id === planId)!;
  const [connected, setConnected] = useState<Connection | null>(null);
  const mcpOff = me.security?.mcp_enabled === false;

  useEffect(() => {
    if (!me.user) return;
    api<{ results: Connection[] }>('GET', '/v1/oauth/connections')
      .then((r) => setConnected(r.results.find((c) => provider.appName.test(c.app_name)) ?? null))
      .catch(() => {});
  }, [me.user, provider]);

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
      {mobile ? provider.addButton(MCP_URL, connectorName) : <>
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
        <h3>Which {provider.name} do you use?</h3>
        <div className="segmented connect-ai-plans" role="group" aria-label={`${provider.name} plan`}>
          {provider.plans.map((p) => (
            <button key={p.id} type="button" aria-pressed={p.id === planId} onClick={() => setPlanId(p.id)}>{p.label}</button>
          ))}
        </div>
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

// One button per assistant, for Settings > Connected apps.
export function ConnectAiButtons() {
  const [open, setOpen] = useState<AiProvider['id'] | null>(null);
  return (
    <>
      {AI_PROVIDERS.map((p) => (
        <button key={p.id} type="button" className="btn primary" onClick={() => setOpen(p.id)}>
          <Sparkles size={14} aria-hidden /> Connect {p.name}
        </button>
      ))}
      {open && <ConnectAiModal providerId={open} onClose={() => setOpen(null)} />}
    </>
  );
}
