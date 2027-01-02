import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { api, type CustomViewSummary, type Me, type NavItem, type ObjectSummary } from './api';
import {
  DEFAULT_DARK_THEME, DEFAULT_THEME, applyMode, applyTheme, defaultDropdownColors, getColorMode, onSystemModeChange,
  resolveMode, saveColorMode, systemPrefersDark, type ColorMode, type Mode, type Theme
} from './theme';
import { clearHistory, openHistory } from './recent';
import { tablePlacesFor } from './table-place';
import { confirmDialog } from '../components/confirm';
import { Loading } from '../components/Loading';
import { setHomeScreenIcon } from '../components/Logo';

// the portal's two palettes (Settings, Theme)
export interface Themes { light: Theme; dark: Theme }

interface AppState {
  me: Me;
  objects: ObjectSummary[];
  objectByName: Map<string, ObjectSummary>;
  nav: NavItem[];
  // which menu the sidebar shows: the user's own, their menu group's, or the default
  navSource: 'default' | 'group' | 'user';
  // whether this user may change their own menu (Super Admins always; others when their group, or the everyone setting, allows it)
  navCanEdit: boolean;
  // objects left out of the sidebar's More menu
  moreHidden: string[];
  // the start page: where the bare CRM address (/) sends this user ({ type: 'home' } for the home page)
  landing: NavItem;
  // mobile bottom bar: the left button, then the links (Search is always added after them)
  // the mobile hotbar's items, in order (Search is always added after them)
  bottomNav: NavItem[];
  // custom views this user can open (menu items for others are hidden)
  customViews: CustomViewSummary[];
  reloadCustomViews: () => Promise<void>;
  // the palette in use now, and both palettes
  theme: Theme;
  themes: Themes;
  // light or dark in use now; colorMode is this person's choice (light, dark or follow the device)
  mode: Mode;
  colorMode: ColorMode;
  setColorMode: (m: ColorMode) => void;
  // Settings, Theme: shows the palette being edited until cleared (null)
  setPreviewMode: (m: Mode | null) => void;
  reloadNav: () => Promise<void>;
  // Settings, Navigation menus: shows the menu being edited in the sidebar and bottom bar until cleared (null)
  navPreview: NavPreview | null;
  setNavPreview: (p: NavPreview | null) => void;
  reloadObjects: () => Promise<void>;
  // live preview of edited palettes (saving is the Theme page's job)
  setThemes: (t: Themes) => void;
  // the 16 colours offered for dropdown choices (Settings, Theme)
  dropdownColors: string[];
  setDropdownColors: (colors: string[]) => void;
  // the portal's logo as a data URL (Settings, Theme), null for the CRM mark
  logo: string | null;
  setLogo: (logo: string | null) => void;
  signOut: () => void;
  // the idle timer's sign-out: coming back signs in with the same account
  signOutIdle: () => void;
  // a short note at the bottom of the screen; an action adds a button (Undo)
  // and keeps the note up a little longer so there is time to press it
  toast: (message?: string, opts?: ToastOptions) => void;
}

export interface ToastOptions {
  action?: { label: string; run: () => void };
}

export interface NavPreview {
  label: string;
  items: NavItem[];
  bottom: NavItem[];
  moreHidden: string[];
}

const Ctx = createContext<AppState | null>(null);

// The app state, or null outside AppProvider (for pieces public pages may share).
export function useAppMaybe(): AppState | null {
  return useContext(Ctx);
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

export function AppProvider({ me, onSignOut, children }: { me: Me; onSignOut: (idle: boolean) => void; children: ReactNode }) {
  const [objects, setObjects] = useState<ObjectSummary[]>([]);
  const [nav, setNav] = useState<NavItem[]>([]);
  const [navSource, setNavSource] = useState<'default' | 'group' | 'user'>('default');
  const [navCanEdit, setNavCanEdit] = useState(false);
  const [bottomNav, setBottomNav] = useState<NavItem[]>([]);
  const [moreHidden, setMoreHidden] = useState<string[]>([]);
  const [landing, setLanding] = useState<NavItem>({ type: 'home' });
  const [navPreview, setNavPreview] = useState<NavPreview | null>(null);
  const [customViews, setCustomViews] = useState<CustomViewSummary[]>([]);
  const [themes, setThemes] = useState<Themes>({ light: DEFAULT_THEME, dark: DEFAULT_DARK_THEME });
  const [colorMode, setColorModeState] = useState<ColorMode>(getColorMode);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);
  const [previewMode, setPreviewMode] = useState<Mode | null>(null);
  const mode = previewMode ?? resolveMode(colorMode, systemDark);
  const [dropdownColors, setDropdownColors] = useState<string[]>(defaultDropdownColors);
  const [logo, setLogo] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastAction, setToastAction] = useState<ToastOptions['action'] | null>(null);
  const timerRef = useRef<number | null>(null);

  const toast = useCallback((msg = 'Saved', opts?: ToastOptions) => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    setToastMessage(msg);
    setToastAction(opts?.action ?? null);
    timerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      setToastAction(null);
    }, opts?.action ? 6000 : 2200);
  }, []);
  const closeToast = useCallback(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    setToastMessage(null);
    setToastAction(null);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  // runs before the pages are drawn (they wait for ready)
  useEffect(() => {
    openHistory(me.user?.id ?? me.actor);
    tablePlacesFor(me.actor);
  }, [me]);

  const reloadObjects = useCallback(async () => {
    const res = await api<{ results: ObjectSummary[] }>('GET', '/v1/schema');
    // admins read every object, including ones created after sign-in (readable_objects is from then)
    setObjects(res.results.filter((o) => me.is_admin || me.readable_objects.includes(o.api_name)));
  }, [me]);

  const reloadNav = useCallback(async () => {
    const res = await api<{ source: 'default' | 'group' | 'user'; items: NavItem[]; bottom: NavItem[]; more_hidden?: string[]; landing?: NavItem; can_edit?: boolean }>('GET', '/v1/ui/nav');
    setNav(res.items);
    setNavSource(res.source);
    setNavCanEdit(res.can_edit === true);
    setBottomNav(res.bottom ?? []);
    setMoreHidden(res.more_hidden ?? []);
    setLanding(res.landing ?? { type: 'home' });
  }, []);

  const reloadCustomViews = useCallback(async () => {
    const res = await api<{ results: CustomViewSummary[] }>('GET', '/v1/views');
    setCustomViews(res.results);
  }, []);

  useEffect(() => {
    Promise.all([
      reloadObjects(),
      reloadNav(),
      reloadCustomViews().catch(() => undefined),
      api<{ theme?: Partial<Theme>; theme_dark?: Partial<Theme>; dropdown_colors?: { colors?: string[] }; logo?: { image?: string | null } }>('GET', '/v1/ui/settings').then((s) => {
        setThemes({ light: { ...DEFAULT_THEME, ...(s.theme ?? {}) }, dark: { ...DEFAULT_DARK_THEME, ...(s.theme_dark ?? {}) } });
        setLogo(s.logo?.image ?? null);
        if (s.dropdown_colors?.colors?.length === 16) setDropdownColors(s.dropdown_colors.colors);
      })
    ]).finally(() => setReady(true));
  }, [reloadObjects, reloadNav, reloadCustomViews]);

  // the home screen icon, which is also the tab icon, follows the theme and logo
  // in use (including the live preview in Settings > Branding)
  useEffect(() => {
    const t = themes[mode];
    void setHomeScreenIcon(logo, t.sidebar_background, t.sidebar_text);
  }, [logo, themes, mode]);
  useEffect(() => onSystemModeChange(setSystemDark), []);
  useEffect(() => {
    applyMode(mode);
    applyTheme(themes[mode], document.documentElement, mode === 'dark' ? DEFAULT_DARK_THEME : DEFAULT_THEME);
  }, [mode, themes]);
  const setColorMode = useCallback((m: ColorMode) => {
    saveColorMode(m);
    setColorModeState(m);
  }, []);
  // The screen is left either way (it may be the idle sign-out, nobody there),
  // but when the server did not confirm, say so and offer to try again: the
  // session would still work after a reload.
  const signingOut = useRef(false);
  const leave = useCallback(async (idle: boolean) => {
    if (signingOut.current) return;
    signingOut.current = true;
    const end = () => api('POST', `/v1/auth/logout${idle ? '?idle=1' : ''}`).then(() => true, () => false);
    let ended = await end();
    clearHistory();
    onSignOut(idle);
    while (!ended) {
      const again = await confirmDialog(
        'The CRM did not confirm that you are signed out. You may still be signed in on this device, and reloading the page could open your account again.',
        { title: 'Sign out did not finish', confirmLabel: 'Try again', cancelLabel: 'Close' }
      );
      if (!again) return;
      ended = await end();
    }
  }, [onSignOut]);
  const signOut = useCallback(() => { void leave(false); }, [leave]);
  const signOutIdle = useCallback(() => { void leave(true); }, [leave]);

  // The same value until something in it changes: a toast, which is drawn here,
  // does not redraw every page and part that reads the app state.
  const objectByName = useMemo(() => new Map(objects.map((o) => [o.api_name, o])), [objects]);
  const value = useMemo<AppState>(() => ({
    me, objects, objectByName,
    nav: navPreview?.items ?? nav, navSource, navCanEdit,
    bottomNav: navPreview?.bottom ?? bottomNav,
    moreHidden: navPreview?.moreHidden ?? moreHidden, landing,
    navPreview, setNavPreview, customViews, theme: themes[mode], themes, mode, colorMode, setColorMode, setPreviewMode,
    reloadNav, reloadObjects, reloadCustomViews, setThemes, dropdownColors, setDropdownColors, logo, setLogo, signOut, signOutIdle, toast
  }), [
    me, objects, objectByName, nav, navSource, navCanEdit, bottomNav, moreHidden, landing, navPreview, customViews, themes, mode, colorMode, setColorMode,
    reloadNav, reloadObjects, reloadCustomViews, dropdownColors, logo, signOut, signOutIdle, toast
  ]);

  if (!ready) return <div className="splash"><Loading /></div>;
  return (
    <Ctx.Provider value={value}>
      {children}
      {toastMessage &&
        createPortal(
          <div className="toast" role="status" aria-live="polite" onClick={closeToast}>
            <Check size={16} className="toast-icon" />
            <span>{toastMessage}</span>
            {toastAction && (
              <button
                type="button"
                className="toast-action"
                onClick={(e) => {
                  // the toast closes on any click; run the action first, then close it
                  e.stopPropagation();
                  const run = toastAction.run;
                  closeToast();
                  run();
                }}
              >
                {toastAction.label}
              </button>
            )}
          </div>,
          document.body
        )}
    </Ctx.Provider>
  );
}
