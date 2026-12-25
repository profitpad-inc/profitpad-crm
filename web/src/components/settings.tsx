import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, Copy, Eye, EyeOff, KeyRound } from 'lucide-react';
import { friendlyDateTime } from '../lib/date-format';
import { SANDBOX_LOCKED } from '../lib/sandbox';

// Building blocks shared by every Settings page (styles in settings.css). A page is a header (title, description,
// main action top right) and a body of sections; settings themselves are label/control rows, lists are framed
// tables, and cards are kept for things (an endpoint, a calendar, a form being filled in).

export function SettingsPage({ title, description, actions, children, className }: {
  title: string; description?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string;
}) {
  return (
    <section className={`settings-page${className ? ` ${className}` : ''}`}>
      <header className="settings-head">
        <div className="settings-head-text">
          <h1>{title}</h1>
          {description && <p className="settings-desc">{description}</p>}
        </div>
        {actions && <div className="settings-head-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

// id: an address to scroll to (a link to "#backups", the search palette's
// scrollToSection), set on the section itself so it lands on the heading.
export function SettingsSection({ title, description, actions, children, className, id }: {
  title?: string; description?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; id?: string;
}) {
  return (
    <div className={`settings-section${className ? ` ${className}` : ''}`} id={id}>
      {(title || actions) && (
        <div className="settings-section-head">
          <div>
            {title && <h2>{title}</h2>}
            {description && <p className="settings-section-desc">{description}</p>}
          </div>
          {actions && <div className="settings-head-actions">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  );
}

// One setting: what it is on the left, the control on the right (stacked on narrow screens).
export function SettingRow({ label, hint, children, htmlFor, id }: { label: ReactNode; hint?: ReactNode; children?: ReactNode; htmlFor?: string; id?: string }) {
  return (
    <div className="setting-row" id={id}>
      <div className="setting-row-label">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {hint && <p>{hint}</p>}
      </div>
      <div className="setting-row-control">{children}</div>
    </div>
  );
}

// A form being filled in, inline on the page. The footer holds Cancel then the main action.
export function EditPanel({ title, onSubmit, footer, children, className }: {
  title?: string; onSubmit?: () => void; footer?: ReactNode; children?: ReactNode; className?: string;
}) {
  const body = (
    <>
      {title && <div className="edit-panel-head">{title}</div>}
      <div className="edit-panel-body">{children}</div>
      {footer && <div className="edit-panel-foot">{footer}</div>}
    </>
  );
  const cls = `edit-panel${className ? ` ${className}` : ''}`;
  if (!onSubmit) return <div className={cls}>{body}</div>;
  return <form className={cls} onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>{body}</form>;
}

// compact: a one-line version for a section inside a page that already says what it is for
export function EmptyState({ icon, title, children, action, compact }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  if (compact) {
    return (
      <div className="empty-state compact">
        {icon && <span className="empty-state-icon" aria-hidden>{icon}</span>}
        <p><strong>{title}.</strong> {children}</p>
        {action}
      </div>
    );
  }
  return (
    <div className="empty-state">
      {icon && <span className="empty-state-icon" aria-hidden>{icon}</span>}
      <div className="empty-state-title">{title}</div>
      {children && <p>{children}</p>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

// An empty value in a table cell, a property row or a list: one muted dash
// (the .empty-value style in styles.css), read out as "Empty" by screen readers.
// Use it in place of "--" text.
export const EMPTY_DASH = '\u2013';
export function EmptyValue({ className }: { className?: string }) {
  return (
    <span className={`empty-value${className ? ` ${className}` : ''}`}>
      <span aria-hidden="true">{EMPTY_DASH}</span><span className="sr-only">Empty</span>
    </span>
  );
}

export function TableSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="table-skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <span key={i} />)}
    </div>
  );
}

// A key, token or secret that is stored sealed: shows that one is saved and its last characters, with Replace
// (the page then shows its input) and, where allowed, Remove.
// locked: shown but not changeable (the sandbox, lib/sandbox.ts)
export function SavedSecret({ noun = 'Token', last, detail, busy, locked, onReplace, onRemove }: {
  noun?: string; last?: string | null; detail?: ReactNode; busy?: boolean; locked?: boolean; onReplace: () => void; onRemove?: () => void;
}) {
  const why = locked ? SANDBOX_LOCKED : undefined;
  return (
    <div className="saved-secret">
      <span className="saved-secret-icon"><KeyRound size={16} /></span>
      <span className="saved-secret-text">
        <span className="saved-secret-title">{noun} saved</span>
        {detail ?? <code>{'\u2022'.repeat(8)}{last ?? ''}</code>}
      </span>
      <span className="saved-secret-actions">
        <button type="button" className="btn" disabled={busy || locked} title={why} onClick={onReplace}>Replace</button>
        {onRemove && <button type="button" className="btn ghost danger-text" disabled={busy || locked} title={why} onClick={onRemove}>Remove</button>}
      </span>
    </div>
  );
}

export type Tone = 'on' | 'off' | 'failed' | 'pending' | 'warn' | 'info';

export function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`status-pill ${tone}`}>{children}</span>;
}

// Admin approval (migration 0061): integrations, webhooks and embed domains set up from outside the CRM (an AI over
// MCP, an API key) wait for an admin to turn them on here.
export interface Approval {
  awaiting_approval: boolean;
  requested_via: string | null;
  requested_at: string | null;
}

// pill: false where the item's own status pill already says it is waiting
export function ApprovalNote({ item, pill = true }: { item: Approval; pill?: boolean }) {
  if (!item.awaiting_approval) return null;
  return (
    <span className="sub approval-note">
      {pill && <><StatusPill tone="warn">Waiting for approval</StatusPill>{' '}</>}
      {item.requested_via ? `Added by ${item.requested_via}` : 'Added outside the CRM'}
      {item.requested_at && `, ${friendlyDateTime(item.requested_at)}`}. Check where it sends data, then turn it on.
    </span>
  );
}

// ?review=<id> (the link the AI hands out): the id under review. Its element (id="review-<id>", given the "reviewing"
// class by the page) is scrolled into view once it is on the page.
export function useReview(): string | null {
  const [params] = useSearchParams();
  const review = params.get('review');
  useEffect(() => {
    if (!review) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      const el = document.getElementById(`review-${review}`);
      if (el || ++tries > 40) window.clearInterval(timer);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 100);
    return () => window.clearInterval(timer);
  }, [review]);
  return review;
}

// Sticky bar at the bottom of pages whose one Save covers several sections.
export function SaveBar({ dirty, message, error, children }: { dirty?: boolean; message?: string | null; error?: string | null; children: ReactNode }) {
  return (
    <div className={`save-bar${dirty ? ' dirty' : ''}`}>
      <span className={`save-bar-note${error ? ' failed' : ''}`} role="status">
        {error ?? (dirty ? 'You have unsaved changes.' : message ?? '')}
      </span>
      <div className="save-bar-actions">{children}</div>
    </div>
  );
}

// A value to copy (an address, a secret shown once).
export function CopyField({ value, label, secret }: { value: string; label: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  // a secret stays covered until Show is pressed (Copy always copies the real value): an address
  // with a password in it (https://name:password@host) covers only the password
  const [shown, setShown] = useState(false);
  const covered = /:\/\/[^:@/]+:[^@/]+@/.test(value) ? value.replace(/(:\/\/[^:@/]+:)[^@/]+@/, '$1••••••••@') : '••••••••••••••••';
  return (
    <div className={`copy-field${secret ? ' secret' : ''}`}>
      <code aria-label={label}>{secret && !shown ? covered : value}</code>
      {secret && (
        <button type="button" className="btn small" aria-pressed={shown} onClick={() => setShown((s) => !s)}>
          {shown ? <EyeOff size={14} /> : <Eye size={14} />} {shown ? 'Hide' : 'Show'}
        </button>
      )}
      <button type="button" className="btn small" onClick={() => {
        navigator.clipboard.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined);
      }}>
        {/* both labels share one spot, so the button keeps the wider one's size */}
        <span className="copy-states">
          <span className={copied ? 'off' : undefined}><Copy size={14} /> Copy</span>
          <span className={copied ? undefined : 'off'}><Check size={14} /> Copied</span>
        </span>
      </button>
    </div>
  );
}

// Google Admin's Domain-wide delegation page, where the service account's client ID and scopes go.
export const GOOGLE_DELEGATION_URL = 'https://admin.google.com/ac/owl/domainwidedelegation';

// Google Cloud's page that turns on the APIs the Google service account uses, all at once
// (the same list, plus the Maps ones, is in SETUP_WITH_AI.md)
export function GoogleApisLink() {
  return (
    <a href="https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,calendar-json.googleapis.com,meet.googleapis.com" target="_blank" rel="noreferrer">
      Gmail, Google Calendar and Google Meet APIs
    </a>
  );
}

export function GoogleDelegationLink({ children = 'Domain-wide delegation' }: { children?: ReactNode }) {
  return <a href={GOOGLE_DELEGATION_URL} target="_blank" rel="noreferrer">{children}</a>;
}
