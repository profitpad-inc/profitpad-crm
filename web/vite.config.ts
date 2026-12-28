import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { iconGroups } from './vite.icons.ts';
import { startScript } from './vite.start.ts';

// The API runs on :3000 (api/) unless API_URL says otherwise; the dev
// server proxies /v1 to it.
//
// The CRM app (index.html) and the public quote, invoice, form, booking and
// landing pages (p/quote/, p/sign/, p/invoice/, p/form/, p/book/, p/page/), which import nothing from the app so customers only
// download the public code. embed.js is built separately (vite.embed.config.ts).
const page = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Content Security Policy as a <meta> tag on every page, so it holds on any
// static host, including ones that cannot send headers. Built pages only: the dev server injects inline scripts.
// Scripts only from the site itself, so injected markup (say, a form's custom
// HTML) cannot run code; requests only to the site and the API. Images may
// come from any https site (custom form HTML). frame-ancestors cannot be set
// from a meta tag. Frames only from the site itself: the custom view frame
// (public/view-frame, built by vite.frame.config.ts).
// The CRM app alone (index.html) may also load Google Maps, for the territory
// map (Settings > Territories > Map): Google's script, its workers (blob:),
// tiles and fonts. 'wasm-unsafe-eval' lets its label worker compile WebAssembly (without it the
// map draws with no place names); it does not allow eval(). The public pages never load it; their address suggestions
// go through the API.
// One script is written into the app's page itself (vite.start.ts), allowed by
// its hash alone: 'unsafe-inline' stays out.
function csp(apiUrl: string, mode: string): Plugin {
  const api = apiUrl ? new URL(apiUrl).origin : '';
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self'${api ? ` ${api}` : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self'${api ? ` ${api}` : ''}`,
    "frame-src 'self'",
    // blob: a form's own patterns are checked in a worker (public/pattern-check.ts)
    "worker-src 'self' blob:"
  ].join('; ');
  // The landing page shell (p/page/) frames the page's HTML, which may come
  // from another host (PAGES_URL on the API), so any https frame there.
  const pagePolicy = policy.replace("frame-src 'self'", "frame-src 'self' https:");
  const google = 'https://*.googleapis.com https://*.gstatic.com https://*.google.com';
  const appPolicy = policy
    .replace("script-src 'self'", `script-src 'self' ${google} https://*.ggpht.com https://*.googleusercontent.com blob: 'wasm-unsafe-eval'`)
    .replace("style-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com")
    .replace("font-src 'self' data:", "font-src 'self' data: https://fonts.gstatic.com")
    .replace("connect-src 'self'", `connect-src 'self' ${google} data: blob:`)
    // calls (lib/calling.tsx): Twilio's signaling, and its ring and key sounds
    .replace("connect-src 'self'", "connect-src 'self' https://*.twilio.com wss://*.twilio.com")
    .replace("frame-src 'self'", "frame-src 'self' https://*.google.com")
    // blob: a voice note played before it is sent
    + `; media-src 'self' blob: https://sdk.twilio.com${api ? ` ${api}` : ''}`;
  const policyFor = (path: string) => {
    const p = path.replace(/\\/g, '/');
    if (/(^|\/)p\/page\/index\.html$/.test(p)) return pagePolicy;
    return /^\/?index\.html$/.test(p) ? appPolicy : policy;
  };
  return {
    name: 'pcrm-csp',
    apply: 'build',
    transformIndexHtml: {
      // post: the pages' files have their names
      order: 'post',
      handler: async (html, ctx) => {
        let content = policyFor(ctx.path);
        if (content === appPolicy) {
          const start = await startScript(ctx.bundle!, html, mode);
          content = content.replace("script-src 'self'", `script-src 'self' ${start.source}`);
          // before the app's files, which it does not wait for
          const at = html.indexOf('<script type="module"');
          if (at < 0) throw new Error('index.html names no app file, so the start script has no place');
          html = `${html.slice(0, at)}<script>${start.code}</script>\n    ${html.slice(at)}`;
        }
        return { html, tags: [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }] };
      }
    }
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), iconGroups(), csp(loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL ?? '', mode)],
  server: {
    port: 5173,
    // keep the browser's Host so the API builds sign-in callbacks on this
    // origin (http://localhost:5173/v1/auth/.../callback), where its cookies are.
    // /files: public file links, which the API builds on the same origin
    proxy: {
      '/v1': { target: process.env.API_URL ?? 'http://127.0.0.1:3000', changeOrigin: false },
      '/files/': { target: process.env.API_URL ?? 'http://127.0.0.1:3000', changeOrigin: false },
      // landing pages at a path address: the API sends the shell with the page's head
      '^/p/page/[a-z0-9][a-z0-9-]{1,58}[a-z0-9]/?(\\?.*)?$': { target: process.env.API_URL ?? 'http://127.0.0.1:3000', changeOrigin: false }
    }
  },
  build: {
    rollupOptions: {
      input: {
        app: page('index.html'),
        quote: page('p/quote/index.html'),
        sign: page('p/sign/index.html'),
        invoice: page('p/invoice/index.html'),
        form: page('p/form/index.html'),
        book: page('p/book/index.html'),
        unsubscribe: page('p/unsubscribe/index.html'),
        page: page('p/page/index.html')
      }
    }
  }
}));
