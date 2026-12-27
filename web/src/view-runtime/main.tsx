import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import { chartsModule } from './charts';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import * as kit from './kit';
import { applyFrameTheme, call, listen, post, report } from './bridge';
import { hasScheme } from './external-url';
import 'flatpickr/dist/flatpickr.min.css';
import '../date-picker.css';
import './frame.css';
import { installTooltips } from '../lib/tooltips';
import { installNoAutofill } from '../lib/no-autofill';
import { attachComplete, snippetTrigger, type Snippet } from '../lib/text-complete';

installTooltips();
installNoAutofill();

// The view frame: a sandboxed iframe (no same-origin) that runs one view's
// compiled module. Built into a single HTML file (vite.frame.config.ts) whose
// CSP allows only this inline script (by hash) plus eval for the module, and
// no network at all: data comes through the bridge.

// recharts with straight lines, gaps for missing dates and CRM-style ticks (charts.tsx)
const MODULES: Record<string, unknown> = { react: React, 'react/jsx-runtime': jsxRuntime, '@pcrm/view': kit, recharts: chartsModule };

// Packages a view imports by URL (api/src/view-outside-code.ts) get the
// frame's own React through the import map (vite.frame.config.ts), whose
// data: modules read these. Set before any module loads.
(globalThis as unknown as { __pcrmShared: Record<string, unknown> }).__pcrmShared = {
  react: React, 'react/jsx-runtime': jsxRuntime, 'react-dom': ReactDOM, 'react-dom/client': ReactDOMClient
};

// import() through Function, so the bundler leaves it alone ('unsafe-eval'
// already runs the view's own module)
const importUrl = new Function('u', 'return import(u)') as (url: string) => Promise<Record<string, unknown>>;

// esm.sh builds a package with React left out when asked, so it uses the
// frame's (above) instead of a second copy that would break hooks
function moduleUrl(url: string): string {
  try {
    const u = new URL(url);
    if ((u.hostname === 'esm.sh' || u.hostname.endsWith('.esm.sh')) && !u.searchParams.has('external')) u.searchParams.set('external', 'react,react-dom');
    return u.toString();
  } catch {
    return url;
  }
}

// The view's pinned https:// imports, loaded before it starts; require()
// then finds them in MODULES. Marked as ES modules so a default import gets
// the module's default export, not the whole module.
async function loadUrlImports(code: string): Promise<void> {
  const urls = [...new Set([...code.matchAll(/\brequire\(\s*(['"])(https:\/\/[^'"]+)\1\s*\)/g)].map((m) => m[2]))];
  await Promise.all(urls.map(async (url) => {
    if (url in MODULES) return;
    try {
      const ns = await importUrl(moduleUrl(url));
      MODULES[url] = { __esModule: true, ...ns };
    } catch (err) {
      const host = (() => { try { return new URL(url).hostname; } catch { return url; } })();
      throw new Error(`could not import ${url} (${(err as Error).message}). If ${host} is not an allowed view script domain, a Super Admin can allow it in Settings > Security > View script domains.`);
    }
  }));
}

// what the view says about itself besides its component
interface Loaded {
  View: React.ComponentType;
  fill: boolean;
}

function load(code: string): Loaded {
  const module = { exports: {} as Record<string, unknown> };
  const require = (name: string) => {
    if (!(name in MODULES)) throw new Error(`views cannot import "${name}"`);
    return MODULES[name];
  };
  new Function('require', 'exports', 'module', code)(require, module.exports, module);
  const view = module.exports.default;
  if (typeof view !== 'function') throw new Error('the view has no default export');
  return { View: view as React.ComponentType, fill: module.exports.frame === 'fill' };
}

// Errors the viewer would otherwise only see in the browser console are
// reported to the page (and logged for the view's builder).
const errorText = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : (() => { try { return JSON.stringify(e); } catch { return String(e); } })());
window.addEventListener('error', (e) => report('error', e.message || errorText(e.error), e.error instanceof Error ? e.error.stack : undefined));
window.addEventListener('unhandledrejection', (e) => report('error', `Unhandled promise rejection: ${errorText(e.reason)}`, e.reason instanceof Error ? e.reason.stack : undefined));
const consoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  consoleError(...args);
  const first = args[0];
  // React's own note after a caught render error repeats the crash report
  if (typeof first === 'string' && /The above error occurred/.test(first)) return;
  report('console', args.map(errorText).join(' ').slice(0, 2000), args.find((a): a is Error => a instanceof Error)?.stack);
};

// A plain <a href="https://..."> would navigate the sandboxed frame away (and
// stop the view) or, with target="_blank", do nothing (no popups allowed):
// hand such clicks to openUrl, which the CRM page opens in a new tab.
// Relative and #hash links are left alone; a view's own onClick that calls
// preventDefault wins.
const onLinkClick = (e: MouseEvent) => {
  // left click (any modifier) or middle click: either way it opens a new tab
  if (e.defaultPrevented || (e.type === 'click' ? e.button !== 0 : e.button !== 1)) return;
  const href = (e.target as Element | null)?.closest?.('a[href]')?.getAttribute('href');
  if (!href || !hasScheme(href)) return;
  e.preventDefault();
  kit.openUrl(href).catch((err: Error) => report('error', err.message));
};
document.addEventListener('click', onLinkClick);
document.addEventListener('auxclick', onLinkClick);

// Snippets: when the view allows them, every <textarea> it draws offers them
// on # (the CRM page reads and fills them in with the viewer's access).
function installSnippets(): void {
  const trigger = snippetTrigger(
    () => call<Snippet[]>('snippets', []),
    (s) => call<string>('renderSnippet', [s.id])
  );
  const attached = new WeakSet<HTMLTextAreaElement>();
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLTextAreaElement) || attached.has(el) || el.readOnly || el.dataset.snippets === 'off') return;
    attached.add(el);
    attachComplete(el, [trigger]);
  });
}

listen(async (msg) => {
  if (msg.snippets) installSnippets();
  applyFrameTheme(msg.theme, msg.mode);
  const el = document.getElementById('root')!;
  try {
    await loadUrlImports(msg.module);
    const { View, fill } = load(msg.module);
    // Either way the view's page scrolls, inside a frame as tall as the screen.
    // (The frame used to grow and the CRM page scroll around it, but then a
    // header could only be moved after the scroll, by script, and trailed it.)
    // fill: the view lays itself out to that height; else it is one long page.
    const scrolls = fill || !msg.full_page;
    document.documentElement.classList.toggle('v-fill', scrolls);
    document.documentElement.classList.toggle('v-long', !fill);
    post({ type: 'pcrm:mode', fill: scrolls, long: !fill });
    ReactDOMClient.createRoot(el).render(
      <kit.ErrorBoundary>
        <View />
      </kit.ErrorBoundary>
    );
  } catch (err) {
    post({ type: 'pcrm:error', message: (err as Error).message });
    report('start', (err as Error).message, (err as Error).stack);
    ReactDOMClient.createRoot(el).render(<div className="v-page"><kit.ErrorBox error={`This view could not start: ${(err as Error).message}`} /></div>);
  }
});

// a full-page render_view sizes the iframe to its content (otherwise the view
// scrolls itself and the page ignores this). Measured on
// body, which is as tall as its content: the root element is never shorter
// than the frame itself, so measuring it would let the frame grow but never
// shrink (a short tab after a long one, or the next view after a long one).
new ResizeObserver(() => post({ type: 'pcrm:height', height: Math.ceil(document.body.scrollHeight) })).observe(document.body);
post({ type: 'pcrm:ready' });
