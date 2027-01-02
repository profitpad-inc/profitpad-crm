import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import './app-styles';
import { ApiError, apiOnce, forgetEarly, type Me } from './lib/api';
import { finishReauth, onReauthChange, reauthPending } from './lib/reauth';
import { AppProvider, useApp } from './lib/app-context';
import { CallingProvider } from './lib/calling';
import { navLink } from './lib/nav';
import { clearTablePlaces } from './lib/table-place';
import { installTooltips } from './lib/tooltips';
import { installNoAutofill } from './lib/no-autofill';
import { installViewPrefetch } from './lib/view-prefetch';
import { CardScanner, CustomView, Home, ListPage, ObjectTable, RecordPage, Settings, installPagePreload, pageAt } from './lib/pages';
import { ME_PATH, rememberSignedIn, startRequests } from './lib/start';
import { installUpdateRecovery } from './lib/updated-app';
import './lib/install-app'; // catches the install event before Home is drawn
import { Sidebar } from './components/Sidebar';
import { BottomBar } from './components/MobileNav';
import { Crumbs } from './components/Crumbs';
import { TrailProvider } from './lib/trail';
import { useIsMobile } from './lib/use-mobile';
import { Login } from './pages/Login';
import { SignedInAsBanner } from './components/SignedInAsBanner';
import { StrictModeBanner } from './components/StrictModeBanner';
import { SandboxFrame } from './components/SandboxBanner';
import { StrictContentPolicy } from './components/StrictContentPolicy';
import { IdleSignOut } from './components/IdleSignOut';
import { UnsavedGuard } from './components/UnsavedGuard';
import { applyMode, getColorMode, resolveMode } from './lib/theme';
import { Loading } from './components/Loading';
import { ConnectionNotice, Unreachable } from './components/Unreachable';
import { EmptyState } from './components/settings';

// Desktop: sidebar rail on the left. Phone: bottom bar, with the full menu
// in a hamburger drawer on the home page.
// A Super Admin signed in as another user sees a banner above the page
// (beside the sidebar) that cannot be closed.
function Layout() {
  // calls ring on every page (lib/calling.tsx)
  return <CallingProvider><Pages /></CallingProvider>;
}

function Pages() {
  const mobile = useIsMobile();
  useEffect(installViewPrefetch, []);
  useEffect(installPagePreload, []);
  // every page scrolls in this one element, so another page would open as far down as the last one was;
  // tabs and filters only change the search (?tab=), and keep their place
  const mainRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useLayoutEffect(() => { mainRef.current?.scrollTo({ top: 0, left: 0 }); }, [pathname]);
  return (
    <TrailProvider>
      <div className={`app${mobile ? ' mobile' : ''}`}>
        {!mobile && <Sidebar />}
        <div className="main-col">
          <SignedInAsBanner />
          <StrictModeBanner />
          <StrictContentPolicy />
          <IdleSignOut />
          <UnsavedGuard />
          <Crumbs mobile={mobile} />
          <main className="main" ref={mainRef}>
            <Outlet />
          </main>
        </div>
        {mobile && <BottomBar />}
      </div>
    </TrailProvider>
  );
}

// The address the tab was opened at. Only a visit that opens the bare address (/) goes to the menu's start
// page; Home links and Back inside the app still show the home page (the logo links to the start page itself).
const OPENED_AT = window.location.pathname + window.location.search + window.location.hash;
let startPageUsed = false;

// / : the home page, or on opening the CRM at its bare address, the menu's start page when there is one
// this user can open (else Home)
// an address the CRM has no page for (a mistyped or outdated one)
function NotFound() {
  return (
    <div className="page">
      <EmptyState title="This page does not exist" action={<Link className="btn" to="/">Go to Home</Link>}>
        The address may be mistyped, or the page may have moved.
      </EmptyState>
    </div>
  );
}

function StartPage() {
  const { landing, objectByName, customViews } = useApp();
  const target = !startPageUsed && OPENED_AT === '/' && landing.type !== 'home' ? navLink(landing, objectByName, customViews)?.to : undefined;
  // flipped after render (not during it), so StrictMode's second render still redirects
  useEffect(() => { startPageUsed = true; }, []);
  return target ? <Navigate to={target} replace /> : <Home />;
}

function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(true);
  const [unreachable, setUnreachable] = useState(false);
  // how this page was left, if it was: decides whether Login may sign in by itself
  const [left, setLeft] = useState<'signed-out' | 'idle' | null>(null);

  // Signed in through a session cookie. Only the API's own 401 shows the login
  // page: no connection, or the CRM restarting, says nothing about who is signed in.
  // Answers whether that is known now.
  const load = useCallback(async () => {
    let known = true;
    try {
      setMe(await apiOnce<Me>('GET', ME_PATH));
      rememberSignedIn(true);
    } catch (err) {
      known = err instanceof ApiError && err.status === 401;
      if (known) rememberSignedIn(false);
      forgetEarly();
      if (known) clearTablePlaces();
      setMe(null);
    }
    setUnreachable(!known);
    setChecking(false);
    return known;
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const [reauth, setReauth] = useState(reauthPending);
  useEffect(() => onReauthChange(() => setReauth(reauthPending())), []);

  if (checking) return <div className="splash"><Loading /></div>;
  if (unreachable) return <Unreachable onTry={load} />;
  if (!me) return <Login left={left} onSignedIn={(m) => m && setMe(m)} />;
  return (
    <AppProvider me={me} onSignOut={(idle) => { setLeft(idle ? 'idle' : 'signed-out'); rememberSignedIn(false); forgetEarly(); clearTablePlaces(); setMe(null); }}>
      {reauth && <Login reauth onSignedIn={() => finishReauth(true)} onCancel={() => finishReauth(false)} />}
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<StartPage />} />
          <Route path="objects/:object" element={<ObjectTable />} />
          <Route path="objects/lists/:id" element={<ListPage />} />
          <Route path="objects/:object/:id" element={<RecordPage />} />
          <Route path="view" element={<CustomView />} />
          <Route path="scan" element={<CardScanner />} />
          {/* the old mock dashboard became the Reporting custom view */}
          <Route path="reporting" element={<Navigate to="/view/#reporting" replace />} />
          <Route path="settings/*" element={<Settings />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </AppProvider>
  );
}

// light or dark before the first paint (the login page too); AppProvider takes over once signed in
applyMode(resolveMode(getColorMode()));
installTooltips();
installNoAutofill();
installUpdateRecovery();
// the open page's code and first requests, side by side
pageAt(window.location.pathname)?.preload();
startRequests();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SandboxFrame>
        <App />
        <ConnectionNotice />
      </SandboxFrame>
    </BrowserRouter>
  </StrictMode>
);
