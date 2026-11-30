import { Link } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useApp } from '../lib/app-context';

const NAMES: Record<string, string> = {
  postmark: 'Postmark',
  google_workspace: 'Google Workspace',
  microsoft_365: 'Microsoft 365',
  zoom: 'Zoom',
  anthropic: 'Anthropic',
  google_maps: 'Google Maps Platform',
  stripe: 'Stripe'
};

// Shown to admins while Strict mode holds back outside services that are set
// up but have no confirmed data protection agreement (strict-mode.ts).
export function StrictModeBanner() {
  const { me } = useApp();
  const locked = me.security?.locked ?? [];
  if (!me.security?.strict_mode || locked.length === 0) return null;
  return (
    <div className="strict-mode-banner" role="status">
      <ShieldAlert size={16} aria-hidden />
      <span>
        Strict mode is on. Nothing is sent to {locked.map((v) => NAMES[v] ?? v).join(', ')} until an admin confirms a data protection agreement with {locked.length === 1 ? 'it' : 'them'}.
      </span>
      <Link to="/settings/security">Settings &gt; Security</Link>
    </div>
  );
}
