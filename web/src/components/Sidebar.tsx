import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import type { LucideProps } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useCalling } from '../lib/calling';
import { Link, useLocation } from 'react-router-dom';
import { CalendarPlus, ChevronDown, ChevronRight, Ellipsis, Eye, Folder, Keyboard, LogOut, Moon, PanelLeftClose, PanelLeftOpen, Phone, Search, Settings as SettingsIcon, Sparkles, Sun } from 'lucide-react';
import { useApp } from '../lib/app-context';
import type { NavItem } from '../lib/api';
import { MORE_OFF, moreGroups, objectIcon } from '../lib/display';
import { flatNavLinks, isNavActive, navHolds, navLink } from '../lib/nav';
import type { ColorMode } from '../lib/theme';
import { DEMO_FORM_URL, useSandbox } from '../lib/sandbox';
import { browserLink } from '../lib/browser-link';
import { FRESH_TRAIL, useNavPlace } from '../lib/trail';
import { DEFAULT_VIEW_ICON, ViewIcon } from '../lib/lucide-icons';
import { onFrameFocus } from '../lib/frame-focus';
import { SearchPalette } from './SearchPalette';
import { BrandMark } from './Logo';
import { MentionsButton } from './MentionsMenu';
import { UserAvatar } from './UserAvatar';
import { ShortcutsHost, openShortcuts } from './ShortcutsSheet';
import { ConnectAiModal, useAiToConnect, type AiProviderId } from './ConnectAi';
import '../nav.css';

const EXPANDED_KEY = 'pcrm.sidebarExpanded';

function readExpanded(): boolean {
  try {
    return localStorage.getItem(EXPANDED_KEY) === '1';
  } catch {
    return false;
  }
}

// 'rail' is the desktop sidebar; 'drawer' is the same menu, always expanded,
// inside the phone hamburger drawer (More and sections open inline there).
// On the rail, More and each section open a flyout beside the sidebar, one at a time.
type Flyout = { key: string; top: number };
export function Sidebar({ variant = 'rail' }: { variant?: 'rail' | 'drawer' }) {
  const { me, nav, navPreview, objectByName, objects, customViews, logo, moreHidden, landing, mode, setColorMode } = useApp();
  const calling = useCalling();
  const sandbox = useSandbox();
  const otherMode = mode === 'dark' ? { value: 'light' as const, label: 'Light mode', Icon: Sun } : { value: 'dark' as const, label: 'Dark mode', Icon: Moon };
  // the logo opens the menu's start page (Home when there is none this user can open)
  const startTo = navLink(landing, objectByName, customViews)?.to ?? '/';
  const moreObjects = objects.map((o) => o.api_name).filter((o) => !moreHidden.includes(o));
  const moreOff = moreHidden.includes(MORE_OFF);
  const drawer = variant === 'drawer';
  const [expandedPref, setExpanded] = useState(readExpanded);
  const expanded = drawer || expandedPref;
  const [searchOpen, setSearchOpen] = useState(false);
  const [flyout, setFlyout] = useState<Flyout | null>(null);
  const moreOpen = flyout?.key === 'more';
  // On the rail, hovering a section or More opens its flyout (switching from
  // another one), like hovering the groups inside More; a click opens it too
  // (touch, keyboard) and never closes it, since hover already opened it. In
  // the phone drawer a tap toggles the inline list.
  const openFlyout = (key: string, el: HTMLElement) =>
    setFlyout((f) => (f?.key === key ? f : { key, top: el.getBoundingClientRect().top }));
  const toggleFlyout = (key: string, el: HTMLElement) => {
    if (!drawer) openFlyout(key, el);
    else setFlyout((f) => (f?.key === key ? null : { key, top: 0 }));
  };
  const hoverFlyout = (key: string) => (drawer ? undefined : (e: React.MouseEvent<HTMLElement>) => openFlyout(key, e.currentTarget));
  const closeFlyout = () => setFlyout(null);
  // where the menu shows you: this page, or the menu page you came from
  const location = useNavPlace(nav);
  const navRef = useRef<HTMLElement>(null);
  useTruncatedTitles(navRef, expanded, [nav, customViews, objects]);

  useEffect(() => {
    try {
      localStorage.setItem(EXPANDED_KEY, expandedPref ? '1' : '0');
    } catch {
      // per-viewer convenience only
    }
  }, [expandedPref]);

  // Cmd/Ctrl+K opens search
  useEffect(() => {
    if (drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer]);

  // a page reached through More (an object that is in no menu item): More shows as the place you are
  const pageObject = /^\/objects\/([^/]+)/.exec(location.pathname)?.[1];
  const inMore = !!pageObject && moreObjects.includes(pageObject) && !nav.some((item) => navHolds(item, location));

  const userName = me.user?.name || [me.user?.first_name, me.user?.last_name].filter(Boolean).join(' ') || me.key_name;
  function renderItem(item: NavItem, key: string) {
    if (item.type === 'divider') return <div key={key} className="nav-divider" />;
    if (item.type === 'section') {
      const open = flyout?.key === key;
      const holdsActive = navHolds(item, location);
      return (
        <div key={key} className="nav-section">
          <button
            className={`nav-item${open || holdsActive ? ' active' : ''}`}
            onClick={(e) => toggleFlyout(key, e.currentTarget)}
            onMouseEnter={hoverFlyout(key)}
            aria-label={expanded ? undefined : item.label}
            aria-expanded={open}
            data-flyout-toggle
          >
            <ViewIcon icon={item.icon} fallback={Folder} size={20} strokeWidth={1.75} />
            {expanded && (
              <>
                <span>{item.label}</span>
                {drawer && open ? <ChevronDown size={16} className="push-right" /> : <ChevronRight size={16} className="push-right" />}
              </>
            )}
          </button>
          {drawer && open && <div className="nav-section-inline">{item.items.map((child, i) => renderItem(child, `${key}.${i}`))}</div>}
        </div>
      );
    }
    const link = navLink(item, objectByName, customViews);
    if (!link) return null;
    const { to, label, Icon, iconName } = link;
    return (
      <Link key={key} to={to} state={FRESH_TRAIL} className={`nav-item${isNavActive(item, location) ? ' active' : ''}`} title={expanded ? undefined : label}>
        <ViewIcon icon={iconName} fallback={Icon} size={20} strokeWidth={1.75} />
        {expanded && <span>{label}</span>}
      </Link>
    );
  }

  return (
    <>
      <nav ref={navRef} className={`sidebar${expanded ? ' expanded' : ''}${drawer ? ' drawer-menu' : ''}`}>
        <div className="sidebar-top">
          <div className="sidebar-brand">
            <Link to={startTo} state={FRESH_TRAIL} className="logo" title="ProfitPad CRM" aria-label="ProfitPad CRM"><BrandMark src={logo} size={28} /></Link>
            {sandbox && expanded && <a className="btn primary small sidebar-demo" {...browserLink(DEMO_FORM_URL)}>Request a demo</a>}
          </div>
          {/* the collapsed sidebar has no room beside the logo: an icon below it */}
          {sandbox && !expanded && (
            <a className="nav-item" {...browserLink(DEMO_FORM_URL)} title="Request a demo" aria-label="Request a demo">
              <CalendarPlus size={20} strokeWidth={1.75} />
            </a>
          )}
          <button className="nav-item" onClick={() => setSearchOpen(true)} title={expanded ? undefined : 'Search (⌘K)'}>
            <Search size={20} strokeWidth={1.75} />
            {expanded && <span>Search</span>}
          </button>
        </div>
        {navPreview && (
          <div className="nav-preview-note" title={`Previewing ${navPreview.label}. Your own menu comes back when you leave this page.`}>
            <Eye size={16} strokeWidth={1.75} />
            {expanded && <span>Previewing {navPreview.label}</span>}
          </div>
        )}
        <div className="sidebar-items">
          {nav.map((item, i) => renderItem(item, String(i)))}
          {!moreOff && <button className={`nav-item${moreOpen || inMore ? ' active' : ''}`} onClick={(e) => toggleFlyout('more', e.currentTarget)} onMouseEnter={hoverFlyout('more')} aria-label={expanded ? undefined : 'More'} aria-expanded={moreOpen} data-flyout-toggle>
            <Ellipsis size={20} strokeWidth={1.75} />
            {expanded && (
              <>
                <span>More</span>
                {drawer && moreOpen ? <ChevronDown size={16} className="push-right" /> : <ChevronRight size={16} className="push-right" />}
              </>
            )}
          </button>}
          {!moreOff && drawer && moreOpen && <InlineMore objects={moreObjects} pinned={flatNavLinks(nav, objectByName, customViews).map((l) => l.to)} />}
        </div>
        <div className="sidebar-bottom">
          {calling?.on && (
            <button className="nav-item" onClick={() => calling.setDialer(true)} title={expanded ? undefined : 'Call a number'} aria-label="Call a number">
              <Phone size={18} strokeWidth={1.75} />
              {expanded && <span>Call</span>}
            </button>
          )}
          {me.user && <MentionsButton expanded={expanded} sheet={drawer} />}
          {/* the sandbox: one click between light and dark; elsewhere it is in the account menu */}
          {sandbox && (
            <button className="nav-item" onClick={() => setColorMode(otherMode.value)} title={expanded ? undefined : otherMode.label} aria-label={otherMode.label}>
              <otherMode.Icon size={18} strokeWidth={1.75} />
              {expanded && <span>{otherMode.label}</span>}
            </button>
          )}
          {!drawer && (
            <button className="nav-item" onClick={() => setExpanded((v) => !v)} title={expanded ? 'Collapse' : 'Expand'}>
              {expanded ? <PanelLeftClose size={18} strokeWidth={1.75} /> : <PanelLeftOpen size={18} strokeWidth={1.75} />}
              {expanded && <span>Collapse</span>}
            </button>
          )}
          <UserMenu userName={userName} expanded={expanded} drawer={drawer} />
        </div>
      </nav>
      {!drawer && <ShortcutsHost />}
      {!drawer && flyout && (flyout.key === 'more'
        ? !moreOff && <MoreMenu objects={moreObjects} anchorTop={flyout.top} onClose={closeFlyout} />
        : <SectionMenu section={nav[Number(flyout.key)]} anchorTop={flyout.top} onClose={closeFlyout} />)}
      {searchOpen && <SearchPalette onClose={() => setSearchOpen(false)} />}
    </>
  );
}

// Fixed size, top aligned with the More button (kept on screen), so it
// doesn't jump when hovering between groups of different lengths.
const MORE_MENU_HEIGHT = 580;

// A More menu group with its links: the object groups from moreGroups, plus
// "Custom views" (every view this user can open, A to Z) last, below Custom objects.
type MoreLink = { key: string; to: string; label: string; Icon: ComponentType<Omit<LucideProps, 'name'>>; iconName?: string | null };
type MoreLinkGroup = { label: string; links: MoreLink[] };

function useMoreLinkGroups(objects: string[]): MoreLinkGroup[] {
  const { objectByName, customViews } = useApp();
  const groups: MoreLinkGroup[] = moreGroups(objects).map((g) => ({
    label: g.label,
    links: g.objects.map((o) => ({ key: o, to: `/objects/${o}`, label: objectByName.get(o)?.label_plural ?? o, Icon: objectIcon(o) }))
  }));
  const views = customViews
    .map((v) => ({ v, name: v.name?.trim() || v.slug }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
    .map(({ v, name }) => ({
      key: `view:${v.slug}`,
      to: `/view/#${v.slug}`,
      label: v.status === 'draft' ? `${name} (draft)` : name,
      Icon: DEFAULT_VIEW_ICON,
      iconName: v.icon
    }));
  // last, below Custom objects
  if (views.length > 0) groups.push({ label: 'Custom views', links: views });
  return groups;
}

// Drawer version of More: every group listed in place, no flyout. Links already
// in the menu above (pinned: their addresses) are left out, so the long list
// holds only what is not one tap away already.
function InlineMore({ objects, pinned }: { objects: string[]; pinned: string[] }) {
  const groups = useMoreLinkGroups(objects)
    .map((g) => ({ ...g, links: g.links.filter((l) => !pinned.includes(l.to)) }))
    .filter((g) => g.links.length > 0);
  if (groups.length === 0) return <div className="nav-section-head">Everything is in the menu already</div>;
  return (
    <div className="nav-section">
      {groups.map((g) => (
        <div key={g.label} className="nav-section">
          <div className="nav-section-head">{g.label}</div>
          {g.links.map((l) => (
            <Link key={l.key} to={l.to} state={FRESH_TRAIL} className="nav-item">
              <ViewIcon icon={l.iconName} fallback={l.Icon} size={20} strokeWidth={1.75} />
              <span>{l.label}</span>
            </Link>
          ))}
        </div>
      ))}
    </div>
  );
}

// Closes a flyout on a click outside it (anywhere in the sidebar too, except the
// More and section buttons, which open it themselves), Escape, or focus moving into a view's frame.
function useFlyoutClose(ref: RefObject<HTMLDivElement | null>, onClose: () => void) {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as HTMLElement).closest('[data-flyout-toggle]')) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    const offFrame = onFrameFocus(onClose);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      offFrame();
    };
  }, [ref, onClose]);
}

function MoreMenu({ objects, anchorTop, onClose }: { objects: string[]; anchorTop: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const groups = useMoreLinkGroups(objects);
  const [group, setGroup] = useState(groups[0]?.label);
  useFlyoutClose(ref, onClose);

  const current = groups.find((g) => g.label === group) ?? groups[0];
  return (
    <div
      className="more-menu"
      ref={ref}
      style={{
        height: Math.min(MORE_MENU_HEIGHT, window.innerHeight - 16),
        top: Math.max(8, Math.min(anchorTop - 16, window.innerHeight - MORE_MENU_HEIGHT - 8))
      }}
    >
      <div className="more-groups">
        <h3>More</h3>
        {groups.length === 0 && <div className="section-menu-empty">Everything here is hidden</div>}
        {groups.map((g) => (
          <button key={g.label} className={`more-group${g.label === current?.label ? ' active' : ''}`} onMouseEnter={() => setGroup(g.label)} onClick={() => setGroup(g.label)}>
            <span>{g.label}</span>
            <ChevronRight size={16} />
          </button>
        ))}
      </div>
      <div className="more-objects">
        {current?.links.map((l) => (
          <Link key={l.key} to={l.to} state={FRESH_TRAIL} className="more-object" onClick={onClose}>
            <ViewIcon icon={l.iconName} fallback={l.Icon} size={16} strokeWidth={1.75} />
            <span>{l.label}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

// A section's flyout: its links in one column, top aligned with the section's
// button and moved up when it would run off the bottom of the window.
function SectionMenu({ section, anchorTop, onClose }: { section: NavItem | undefined; anchorTop: number; onClose: () => void }) {
  const { nav, objectByName, customViews } = useApp();
  const location = useNavPlace(nav);
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(Math.max(8, anchorTop - 16));
  useFlyoutClose(ref, onClose);
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0;
    setTop(Math.max(8, Math.min(anchorTop - 16, window.innerHeight - h - 8)));
  }, [anchorTop, section]);

  if (section?.type !== 'section') return null;
  return (
    <div className="more-menu section-menu" ref={ref} style={{ top, maxHeight: window.innerHeight - 16 }}>
      <h3>{section.label}</h3>
      {section.items.map((item, i) => {
        if (item.type === 'divider') return <div key={i} className="section-menu-divider" />;
        const link = navLink(item, objectByName, customViews);
        if (!link) return null;
        const { to, label, Icon, iconName } = link;
        return (
          <Link key={i} to={to} state={FRESH_TRAIL} className={`more-object${isNavActive(item, location) ? ' active' : ''}`} onClick={onClose}>
            <ViewIcon icon={iconName} fallback={Icon} size={16} strokeWidth={1.75} />
            <span>{label}</span>
          </Link>
        );
      })}
      {section.items.length === 0 && <div className="section-menu-empty">Nothing in this section yet</div>}
    </div>
  );
}

// Expanded sidebar: a label cut off with an ellipsis gets a tooltip with its
// full name (collapsed, every item already has one). Measured after each draw
// and on resize; only titles set here are removed again.
function useTruncatedTitles(ref: RefObject<HTMLElement | null>, expanded: boolean, deps: unknown[]) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !expanded) return;
    const measure = () => {
      el.querySelectorAll<HTMLElement>('.nav-item, .avatar-btn').forEach((item) => {
        // the label, not the avatar's initials
        const span = item.querySelector<HTMLElement>(':scope > span:not(.avatar)');
        if (!span) return;
        if (span.scrollWidth > span.clientWidth + 1) {
          item.setAttribute('title', span.textContent ?? '');
          item.dataset.truncTitle = '1';
        } else if (item.dataset.truncTitle) {
          item.removeAttribute('title');
          delete item.dataset.truncTitle;
        }
      });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [expanded, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
}

const COLOR_MODES: { value: ColorMode; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Match device' }
];

// The avatar at the bottom of the sidebar: a small menu with Settings,
// Appearance (light, dark or match device, for this browser), Keyboard
// shortcuts and Sign out. On the rail it opens beside the sidebar; in the
// phone drawer, above the avatar. A click outside, Escape, a link or leaving
// the page closes it.
function UserMenu({ userName, expanded, drawer }: { userName: string; expanded: boolean; drawer: boolean }) {
  const { me, colorMode, setColorMode, signOut } = useApp();
  // width is set in the drawer so the menu lines up with the drawer's rows;
  // byKey is true when Enter or Space opened it, the only time focus moves in.
  const [at, setAt] = useState<{ left: number; bottom: number; width?: number; byKey: boolean } | null>(null);
  const [connecting, setConnecting] = useState<AiProviderId | null>(null);
  // a connected assistant is left out; Settings > Connected apps still has its guide
  const toConnect = useAiToConnect(!!at);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const close = () => setAt(null);

  useEffect(() => close(), [location.key]);
  useEffect(() => {
    if (!at) return;
    if (at.byKey) menuRef.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !btnRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      close();
      btnRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    const offFrame = onFrameFocus(close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      offFrame();
    };
  }, [at]);

  function toggle(e: ReactMouseEvent) {
    if (at) return close();
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const byKey = e.detail === 0;
    if (drawer) {
      const width = Math.min(r.width, window.innerWidth - 16);
      setAt({ left: Math.max(8, r.left), bottom: window.innerHeight - r.top + 8, width, byKey });
      return;
    }
    const width = 260;
    setAt({ left: Math.min(r.right + 8, window.innerWidth - width - 8), bottom: Math.max(8, window.innerHeight - r.bottom), byKey });
  }

  return (
    <>
      <button ref={btnRef} type="button" className="avatar-btn" onClick={toggle} aria-haspopup="true" aria-expanded={!!at}
        aria-label={`${userName}, account menu`} title={expanded ? undefined : userName}>
        <UserAvatar userId={me.user?.id} name={userName} className="avatar" />
        {expanded && <span className="avatar-name">{userName}</span>}
      </button>
      {at && createPortal(
        <div ref={menuRef} className="menu user-menu" style={{ left: at.left, bottom: at.bottom, width: at.width }} aria-label="Account menu">
          <div className="user-menu-head">
            <strong>{userName}</strong>
            {me.user?.email && <span className="muted">{me.user.email}</span>}
          </div>
          <div className="menu-sep" />
          <Link to="/settings" state={FRESH_TRAIL} className="user-menu-item" onClick={close}>
            <SettingsIcon size={16} strokeWidth={1.75} /> Settings
          </Link>
          {toConnect.map((p) => (
            <button key={p.id} type="button" className="user-menu-item" onClick={() => { close(); setConnecting(p.id); }}>
              <Sparkles size={16} strokeWidth={1.75} /> Connect {p.name}
            </button>
          ))}
          <div className="menu-label" id="user-menu-appearance">Appearance</div>
          <div className="segmented user-menu-modes" role="group" aria-labelledby="user-menu-appearance">
            {COLOR_MODES.map((m) => (
              <button key={m.value} type="button" aria-pressed={colorMode === m.value} onClick={() => setColorMode(m.value)}>{m.label}</button>
            ))}
          </div>
          {!drawer && (
            <button type="button" className="user-menu-item" onClick={() => { close(); openShortcuts(); }}>
              <Keyboard size={16} strokeWidth={1.75} /> Keyboard shortcuts <kbd className="push-right">?</kbd>
            </button>
          )}
          <div className="menu-sep" />
          <button type="button" className="user-menu-item" onClick={signOut}>
            <LogOut size={16} strokeWidth={1.75} /> Sign out
          </button>
        </div>,
        document.body
      )}
      {/* on <body>, so it doesn't pick up the sidebar's colors */}
      {connecting && createPortal(<ConnectAiModal providerId={connecting} onClose={() => setConnecting(null)} />, document.body)}
    </>
  );
}
