import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { confirmDialog } from './confirm';
import { forgetUnsavedChanges, hasUnsavedChanges } from '../lib/use-dirty';

// Asks before a form with unsaved changes (lib/use-dirty.ts) is left behind:
// a click on a link to another page gets the CRM's own confirm, and closing or
// reloading the tab gets the browser's (the only one a tab may show there).
// Links are caught on the way down, before the router sees the click, because
// the app's router (BrowserRouter) has no way to hold a navigation.
export function UnsavedGuard() {
  const navigate = useNavigate();
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedChanges()) e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      if (!hasUnsavedChanges() || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download') || a.origin !== window.location.origin) return;
      // the same page (another tab of it, an anchor on it) keeps the form
      if (a.pathname === window.location.pathname) return;
      // pages outside the app (public pages, the API) are full page loads: the browser's own question covers them
      if (/^\/(p|v1|view-frame)\//.test(a.pathname)) return;
      e.preventDefault();
      e.stopPropagation();
      void confirmDialog('Your changes on this page have not been saved.', { title: 'Leave without saving?', confirmLabel: 'Leave', danger: true }).then((leave) => {
        if (!leave) return;
        forgetUnsavedChanges();
        navigate(a.pathname + a.search + a.hash);
      });
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [navigate]);
  return null;
}
