import type { ReactNode } from 'react';
import '../settings-access.css';

// Install settings (.env), SQL, provider scopes and similar detail on the integration and security pages:
// most admins never need it, so it sits closed behind this disclosure, after a plain sentence that says
// what the setting does. The default summary is for things only the person running the server can do;
// pass another (such as "Setup steps") for provider console steps an admin follows.
export function ServerNotes({ summary = 'For the person running the server', children }: { summary?: string; children: ReactNode }) {
  return (
    <details className="server-notes">
      <summary>{summary}</summary>
      {children}
    </details>
  );
}
