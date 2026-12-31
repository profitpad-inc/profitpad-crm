import type { Location } from 'react-router-dom';
import { IdCard, type LucideIcon } from 'lucide-react';
import { can, type CustomViewSummary, type Me, type NavItem, type ObjectSummary, type RolePermission } from './api';
import { HomeIcon, objectIcon, type ObjectIconComponent } from './display';
import { DEFAULT_VIEW_ICON } from './lucide-icons';

export interface NavLinkTarget {
  to: string;
  label: string;
  Icon: LucideIcon | ObjectIconComponent;
  // a custom view's Lucide icon name; draw it with ViewIcon (Icon is the fallback)
  iconName?: string | null;
}

// Where a menu link goes, or null when this user cannot open it (and for dividers and sections).
export function navLink(item: NavItem, objectByName: Map<string, ObjectSummary>, customViews: CustomViewSummary[]): NavLinkTarget | null {
  if (item.type === 'home') return { to: '/', label: 'Home', Icon: HomeIcon };
  // shown to people who can see contacts; the page itself says when they cannot add any
  if (item.type === 'card_scanner') return objectByName.has('contacts') ? { to: '/scan', label: item.label ?? 'Card scanner', Icon: IdCard } : null;
  if (item.type === 'custom_view') {
    const view = customViews.find((v) => v.slug === item.slug);
    if (!view) return null; // not published, or not for this user
    return { to: `/view/#${item.slug}`, label: item.label ?? view.name ?? item.slug, Icon: DEFAULT_VIEW_ICON, iconName: view.icon };
  }
  if (item.type === 'object' || item.type === 'view') {
    const obj = objectByName.get(item.object);
    if (!obj) return null; // not readable for this user, or archived
    return {
      to: item.type === 'view' ? `/objects/${item.object}?view=${item.view_id}` : `/objects/${item.object}`,
      label: item.label ?? obj.label_plural,
      Icon: objectIcon(item.object)
    };
  }
  return null;
}

export function isNavActive(item: NavItem, location: Location): boolean {
  const params = new URLSearchParams(location.search);
  if (item.type === 'home') return location.pathname === '/';
  if (item.type === 'card_scanner') return location.pathname === '/scan';
  if (item.type === 'custom_view') return location.pathname.startsWith('/view') && location.hash.replace(/^#/, '').split('?')[0].toLowerCase() === item.slug;
  if (item.type === 'object') return location.pathname.startsWith(`/objects/${item.object}`) && !params.get('view');
  if (item.type === 'view') return location.pathname.startsWith(`/objects/${item.object}`) && params.get('view') === String(item.view_id);
  return false;
}

// A link that is active, or a section with an active link anywhere inside it
export function navHolds(item: NavItem, location: Location): boolean {
  if (item.type === 'section') return item.items.some((child) => navHolds(child, location));
  return isNavActive(item, location);
}

// Every menu link, sections opened up (dividers and links this user cannot open left out)
export function flatNavLinks(items: NavItem[], objectByName: Map<string, ObjectSummary>, customViews: CustomViewSummary[]): NavLinkTarget[] {
  const out: NavLinkTarget[] = [];
  for (const item of items) {
    if (item.type === 'section') out.push(...flatNavLinks(item.items, objectByName, customViews));
    else {
      const link = navLink(item, objectByName, customViews);
      if (link) out.push(link);
    }
  }
  return out;
}

// Every Settings page by name, for the search palette's "Go to" group. Mirrors GROUPS in
// pages/Settings.tsx (keep the two in step); gate says who sees the page there.
// keywords: other words people type when looking for it.
export type SettingsGate = 'all' | 'user' | 'admin' | 'nav' | 'knowledge' | 'automations' | RolePermission[];
export interface SettingsPageLink { path: string; label: string; gate: SettingsGate; keywords?: string }
export const SETTINGS_PAGES: SettingsPageLink[] = [
  { path: '', label: 'Account', gate: 'all', keywords: 'profile name photo notifications sign out' },
  { path: 'connected-apps', label: 'Connected apps', gate: 'all', keywords: 'claude mcp oauth' },
  { path: 'calendars', label: 'Calendars', gate: 'user', keywords: 'google outlook connect calendar' },
  { path: 'snippets', label: 'Snippets', gate: 'all', keywords: 'canned text' },
  { path: 'keyboard-shortcuts', label: 'Keyboard shortcuts', gate: 'all', keywords: 'keys hotkeys custom' },
  { path: 'navigation', label: 'Navigation menus', gate: 'nav', keywords: 'sidebar hotbar menu' },
  { path: 'theme', label: 'Branding', gate: 'admin', keywords: 'theme logo colors colours' },
  { path: 'knowledge', label: 'Knowledge base', gate: 'knowledge', keywords: 'articles help' },
  { path: 'objects', label: 'Objects', gate: 'admin', keywords: 'custom objects' },
  { path: 'properties', label: 'Properties', gate: ['properties'], keywords: 'fields columns' },
  { path: 'option-lists', label: 'Option lists', gate: ['properties'], keywords: 'dropdown choices' },
  { path: 'association-labels', label: 'Association labels', gate: ['properties'], keywords: 'associations' },
  { path: 'calculations', label: 'Calculations', gate: ['properties'], keywords: 'formula' },
  { path: 'currencies', label: 'Currencies', gate: 'admin', keywords: 'exchange rates money' },
  { path: 'imports', label: 'Imports and exports', gate: 'all', keywords: 'import export csv history' },
  { path: 'automations', label: 'Automation settings', gate: 'automations', keywords: 'workflows' },
  { path: 'users', label: 'Users', gate: ['users', 'roles'], keywords: 'people team invite' },
  { path: 'roles', label: 'Roles', gate: ['roles'], keywords: 'permissions access' },
  { path: 'owner-rotations', label: 'Owner rotations', gate: ['owner_rotations'], keywords: 'round robin assign' },
  { path: 'territories', label: 'Territories', gate: ['owner_rotations'], keywords: 'zip postal code region routing map county' },
  { path: 'connections', label: 'Connections', gate: ['integrations'], keywords: 'integrations' },
  { path: 'email', label: 'Sending email', gate: ['integrations'], keywords: 'postmark smtp' },
  { path: 'text-messages', label: 'Text messages', gate: ['integrations'], keywords: 'sms twilio texting whatsapp signal' },
  { path: 'calling', label: 'Calling', gate: ['integrations'], keywords: 'phone calls twilio voicemail ivr menu recording ring group' },
  { path: 'notification-emails', label: 'Notification emails', gate: ['integrations'] },
  { path: 'mailboxes', label: 'Mailboxes', gate: ['integrations'], keywords: 'inbox email logging' },
  { path: 'meetings', label: 'Meetings', gate: ['integrations'], keywords: 'zoom video' },
  { path: 'payments', label: 'Payments', gate: ['integrations'], keywords: 'stripe' },
  { path: 'embed-domains', label: 'Embed domains', gate: ['integrations'] },
  { path: 'webhooks', label: 'Webhooks', gate: ['integrations'] },
  { path: 'inbound-webhooks', label: 'Inbound webhooks', gate: ['integrations'] },
  { path: 'card-scanner', label: 'Card scanner settings', gate: ['integrations'], keywords: 'business card' },
  { path: 'address-autocomplete', label: 'Google Maps', gate: ['integrations'], keywords: 'address autocomplete places geocoding territory map' },
  { path: 'security', label: 'Security', gate: ['security_log'], keywords: 'strict mode backups' },
  { path: 'api-keys', label: 'API keys', gate: ['api_keys'], keywords: 'tokens' },
  { path: 'security-log', label: 'Security log', gate: ['security_log'], keywords: 'audit' },
  { path: 'profitpad', label: 'ProfitPad', gate: 'all', keywords: 'about version update upgrade restart' }
];

// Whether this user sees a Settings page (the same test as pages/Settings.tsx)
export function settingsAllowed(gate: SettingsGate, me: Me, navCanEdit: boolean, objects: ObjectSummary[]): boolean {
  if (gate === 'all') return true;
  if (Array.isArray(gate)) return gate.some((x) => can(me, x));
  if (gate === 'automations') return objects.some((o) => o.api_name === 'automations');
  if (gate === 'user') return !!me.user;
  if (gate === 'nav') return me.is_admin || navCanEdit;
  if (gate === 'knowledge') return me.is_admin || (me.knowledge_access ?? 'read') !== 'none';
  return me.is_admin;
}

// Sections inside Settings > Account that people look for by name. The page is
// opened and then scrolled to the section: by its id when the page gives it one,
// else by its heading's text.
export const ACCOUNT_SECTIONS = [
  { id: 'appearance', label: 'Appearance', heading: 'Appearance', keywords: 'dark mode light mode theme' },
  { id: 'email-signature', label: 'Email signature', heading: 'Email signature', keywords: 'signature sign-off' },
  { id: 'calls', label: 'Calls', heading: 'Calls', keywords: 'phone ring calling my number' },
  { id: 'notifications', label: 'Notifications', heading: 'Notifications', keywords: 'alerts' }
] as const;

// Scrolls to a section of the page once it has drawn (tries for about two seconds).
// Sections above it may still be loading and push it down, so for a few seconds
// it scrolls again whenever the section moves, until the user touches the page.
export function scrollToSection(id: string, heading: string): void {
  let tries = 0;
  const find = (): HTMLElement | null => {
    const byId = document.getElementById(id);
    if (byId) return byId;
    const headings = document.querySelectorAll<HTMLElement>('.main h1, .main h2, .main h3, .main label');
    for (const h of headings) if (h.textContent?.trim().toLowerCase() === heading.toLowerCase()) return h;
    return null;
  };
  const scrollerOf = (el: HTMLElement): Element => {
    for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
    return document.scrollingElement ?? document.documentElement;
  };
  // where the section sits in the page and how long the page is, the same wherever it is scrolled to
  const placeOf = (el: HTMLElement): string => {
    const s = scrollerOf(el);
    return `${Math.round(el.getBoundingClientRect().top + s.scrollTop)}/${s.scrollHeight}`;
  };
  const TAKES_OVER = ['touchstart', 'wheel', 'pointerdown', 'keydown'] as const;
  let timer = 0;
  const stop = () => {
    window.clearTimeout(timer);
    for (const e of TAKES_OVER) window.removeEventListener(e, stop, true);
  };
  let last = '';
  const follow = (until: number) => {
    const el = find();
    if (!el || Date.now() > until) return stop();
    const place = placeOf(el);
    if (place !== last) {
      last = place;
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    timer = window.setTimeout(() => follow(until), 100);
  };
  const tick = () => {
    if (find()) {
      for (const e of TAKES_OVER) window.addEventListener(e, stop, { capture: true, passive: true });
      follow(Date.now() + 4000);
      return;
    }
    if (++tries < 20) window.setTimeout(tick, 100);
  };
  window.setTimeout(tick, 50);
}
