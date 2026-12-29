import { Loading } from '../components/Loading';
import { lazyPart, preloadWhenIdle, type LazyPart } from './lazy-part';
import { pageName, type PageName } from './start-list';
import { preloadViewFrame } from './view-prefetch';

// The app's pages, each in its own file that downloads when the page is
// opened (lib/lazy-part.tsx). The page an address opens starts downloading as
// the app starts, the usual next ones when the browser is idle, and any page
// as soon as a link to it is pointed at.
const fallback = <div className="page"><Loading /></div>;
type Page = LazyPart<object>;

export const Home: Page = lazyPart(() => import('../pages/Home').then((m) => m.Home), { fallback });
export const ObjectTable: Page = lazyPart(() => import('../pages/ObjectTable').then((m) => m.ObjectTable), { fallback });
export const RecordPage: Page = lazyPart(() => import('../pages/RecordPage').then((m) => m.RecordPage), { fallback });
export const ListPage: Page = lazyPart(() => import('../pages/ListPage').then((m) => m.ListPage), { fallback });
export const CustomView: Page = lazyPart(() => import('../pages/CustomView').then((m) => m.CustomView), { fallback });
export const CardScanner: Page = lazyPart(() => import('../pages/CardScanner').then((m) => m.CardScanner), { fallback });
export const Settings: Page = lazyPart(() => import('../pages/Settings').then((m) => m.Settings), { fallback });

const PAGES: Record<PageName, Page> = { Home, ObjectTable, ListPage, RecordPage, CustomView, CardScanner, Settings };

export function pageAt(pathname: string): Page | null {
  const name = pageName(pathname, import.meta.env.BASE_URL);
  return name && PAGES[name];
}

function onPoint(e: Event): void {
  const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (a && a.origin === window.location.origin) pageAt(a.pathname)?.preload();
}

export function installPagePreload(): () => void {
  preloadWhenIdle([...[ObjectTable, RecordPage, CustomView, Home, ListPage].map((p) => p.preload), preloadViewFrame]);
  const events = ['pointerover', 'focusin', 'touchstart'] as const;
  for (const type of events) document.addEventListener(type, onPoint, { passive: true });
  return () => {
    for (const type of events) document.removeEventListener(type, onPoint);
  };
}
