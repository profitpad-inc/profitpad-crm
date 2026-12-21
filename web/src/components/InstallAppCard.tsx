import { useState } from 'react';
import { EllipsisVertical, Share, SquarePlus, X } from 'lucide-react';
import { Modal } from './ui';
import { isIos, useInstallApp } from '../lib/install-app';

// Home on a phone, outside the installed app: a card that offers to add the
// CRM to the home screen. Where the browser can install it (Android Chrome and
// other Chromium browsers), Install shows the browser's own dialog. On an
// iPhone or iPad, and in browsers that give no install event, the same Install button opens
// the steps instead. Dismissing hides it for good in this browser.

const DISMISS_KEY = 'pcrm.home.installDismissed';

export function InstallAppCard() {
  const app = useInstallApp();
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
  });
  const [steps, setSteps] = useState(false);
  if (dismissed || app.installed) return null;

  function dismiss() {
    setDismissed(true);
    try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* shows again next time */ }
  }
  const ios = isIos();

  return (
    <section className="home-welcome home-install" aria-label="Install the app">
      <img className="home-install-icon" src="/apple-touch-icon.png" alt="" width={44} height={44} />
      <div className="home-welcome-text">
        <h2>Add ProfitPad to your home screen</h2>
        <p className="muted">Open the CRM like an app, full screen, in one tap.</p>
      </div>
      <button
        type="button"
        className="btn small primary"
        onClick={() => (app.canPrompt ? void app.prompt() : setSteps(true))}
      >
        Install
      </button>
      <button type="button" className="icon-btn home-welcome-close" onClick={dismiss} aria-label="Dismiss add to home screen" title="Dismiss">
        <X size={16} />
      </button>
      {steps && (
        <Modal
          title="Add to home screen"
          onClose={() => setSteps(false)}
          footer={<button type="button" className="btn primary" onClick={() => setSteps(false)}>Done</button>}
        >
          {ios ? (
            <ol className="install-steps">
              <li>Tap the Share button <Share size={16} aria-label="Share" /> in Safari’s toolbar. In Chrome it is at the right of the address bar.</li>
              <li>Scroll down and tap <strong>Add to Home Screen</strong> <SquarePlus size={16} aria-hidden /></li>
              <li>Tap <strong>Add</strong>. ProfitPad now opens from its own icon.</li>
            </ol>
          ) : (
            <ol className="install-steps">
              <li>Open the browser menu <EllipsisVertical size={16} aria-label="menu" /> at the top right.</li>
              <li>Tap <strong>Add to Home screen</strong> or <strong>Install app</strong>.</li>
              <li>Tap <strong>Install</strong> or <strong>Add</strong>. ProfitPad now opens from its own icon.</li>
            </ol>
          )}
        </Modal>
      )}
    </section>
  );
}
