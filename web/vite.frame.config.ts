import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { noIconGroups } from './vite.icons.ts';

// The custom view frame (src/view-runtime) as one self-contained HTML file at
// public/view-frame/index.html, so both the dev server and the main build
// serve it. It runs in a sandboxed iframe with an opaque origin, where 'self'
// and module scripts are unreliable, so everything is inline: the script
// (allowed by its hash), the styles and the fonts. 'unsafe-eval' runs the
// view's compiled module. Nothing may load from the network (connect-src and
// img-src allow no hosts), so a view cannot send its data anywhere in a
// request or an image URL; the page also stops a view that navigates its frame
// (pages/CustomView.tsx), since CSP cannot forbid that.
//
// Views may also import npm packages by pinned URL from an allowed view script
// domain (api/src/view-outside-code.ts, which serves this file with the CRM's
// own policy). Such packages must share the frame's React, so an import map
// sends their bare "react", "react-dom", ... imports to data: modules that
// re-export the frame's own copies (globalThis.__pcrmShared, set by
// src/view-runtime/main.tsx before any module loads). The map is fixed for a
// React version, so it is built here and allowed by its hash.
const SHARED = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'];
function importMap(): string {
  const require = createRequire(import.meta.url);
  const imports: Record<string, string> = {};
  for (const name of SHARED) {
    const names = Object.keys(require(name) as object).filter((k) => k !== 'default' && /^[A-Za-z_$][\w$]*$/.test(k));
    const code = `const m=globalThis.__pcrmShared[${JSON.stringify(name)}];export default m;${names.length ? `export const {${names.join(',')}}=m;` : ''}`;
    imports[name] = `data:text/javascript;charset=utf-8,${encodeURIComponent(code)}`;
  }
  return JSON.stringify({ imports });
}

// Each font file is listed as woff2 and again as woff, for browsers older than
// the ones the CRM runs in. Inline, both would be part of the page, so only
// woff2 stays.
function woff2Only(): Plugin {
  return {
    name: 'pcrm-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@fontsource') || !id.endsWith('.css')) return undefined;
      return code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, '');
    }
  };
}

function singleHtml(): Plugin {
  return {
    name: 'pcrm-view-frame-html',
    apply: 'build',
    // after Vite's CSS plugin has emitted the stylesheet
    enforce: 'post',
    generateBundle(_options, bundle) {
      let js = '';
      let css = '';
      for (const [name, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') js += item.code;
        else if (name.endsWith('.css')) css += String(item.source);
        delete bundle[name];
      }
      // a literal "</script" inside the bundle would end the tag early
      js = js.replace(/<\/script/gi, '<\\/script');
      css = css.replace(/<\/style/gi, '<\\/style');
      const hash = createHash('sha256').update(js).digest('base64');
      const map = importMap();
      const mapHash = createHash('sha256').update(map).digest('base64');
      // the policy when this file is opened as it is; the CRM serves it
      // through the API with a header policy instead (view-outside-code.ts)
      const policy = [
        "default-src 'none'",
        `script-src 'sha256-${hash}' 'sha256-${mapHash}' 'unsafe-eval'`,
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "connect-src 'none'",
        "base-uri 'none'",
        "form-action 'none'"
      ].join('; ');
      this.emitFile({
        type: 'asset',
        fileName: 'index.html',
        source: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script type="importmap">${map}</script>
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script>${js}</script>
</body>
</html>
`
      });
    }
  };
}

export default defineConfig({
  plugins: [react(), noIconGroups(), woff2Only(), singleHtml()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'public/view-frame',
    emptyOutDir: true,
    copyPublicDir: false,
    cssCodeSplit: false,
    assetsInlineLimit: () => true,
    lib: {
      entry: fileURLToPath(new URL('src/view-runtime/main.tsx', import.meta.url)),
      formats: ['iife'],
      name: 'PcrmViewFrame',
      fileName: () => 'frame.js'
    }
  }
});
