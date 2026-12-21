import { useEffect, useState } from 'react';

// Installing the CRM to the phone's home screen (Home, InstallAppCard).
// Android Chrome (and other Chromium browsers) fire beforeinstallprompt once
// the page is installable; keeping that event lets a button show the
// browser's own install dialog. The event can fire before React draws Home,
// so the listener is added when this module loads (imported by main.tsx).
// iPhone and iPad have no such event: Safari only installs through
// Share > Add to Home Screen, so the card explains the steps instead.

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    // keeps the browser's own mini bar away; the card's button asks instead
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferred = null;
    notify();
  });
}

// already running as the installed app (Android standalone, or the iOS home screen app)
export function runningAsApp(): boolean {
  if (typeof window === 'undefined') return false;
  if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  return ['standalone', 'fullscreen', 'minimal-ui'].some((m) => window.matchMedia(`(display-mode: ${m})`).matches);
}

// iPhone, iPad (iPadOS reports itself as a Mac with a touch screen) and iPod
export function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

export function useInstallApp() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((n) => n + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return {
    // the browser can show its own install dialog
    canPrompt: deferred !== null,
    installed: installed || runningAsApp(),
    // shows the browser's dialog; true when the person chose to install
    async prompt(): Promise<boolean> {
      const e = deferred;
      if (!e) return false;
      // each event can be used only once
      deferred = null;
      notify();
      await e.prompt();
      const { outcome } = await e.userChoice;
      return outcome === 'accepted';
    },
  };
}
