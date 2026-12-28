import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build, type Rolldown } from 'vite';

// The script inside index.html that asks for the app's first answers and the
// open page's files before the app's own code has arrived (src/lib/start-inline.ts).
// Built from the same list the app uses, so the two cannot differ. The page's
// Content Security Policy allows this one script by its hash (vite.config.ts).

const PAGES = ['Home', 'ObjectTable', 'ListPage', 'RecordPage', 'CustomView', 'CardScanner', 'Settings'];

type Bundle = Record<string, Rolldown.OutputChunk | Rolldown.OutputAsset>;

// each page's files, without the ones index.html names itself
function pageFiles(bundle: Bundle, html: string): Record<string, string[]> {
  const chunks = Object.values(bundle).filter((f): f is Rolldown.OutputChunk => f.type === 'chunk');
  return Object.fromEntries(PAGES.map((name) => {
    const page = chunks.find((c) => c.facadeModuleId?.endsWith(`/src/pages/${name}.tsx`));
    if (!page) throw new Error(`the page ${name} has no file of its own any more, see web/vite.start.ts`);
    const files = new Set<string>();
    const add = (file: string) => {
      if (files.has(file) || html.includes(`/${file}"`)) return;
      files.add(file);
      const chunk = bundle[file];
      if (chunk?.type === 'chunk') chunk.imports.forEach(add);
    };
    add(page.fileName);
    return [name, [...files]];
  }));
}

export async function startScript(bundle: Bundle, html: string, mode: string): Promise<{ code: string; source: string }> {
  const built = await build({
    configFile: false,
    mode,
    logLevel: 'warn',
    publicDir: false,
    build: {
      write: false,
      copyPublicDir: false,
      lib: { entry: fileURLToPath(new URL('src/lib/start-inline.ts', import.meta.url)), formats: ['iife'], name: 'pcrmStart' }
    }
  });
  const output = (Array.isArray(built) ? built[0]! : built as Rolldown.RolldownOutput).output;
  const code = output[0].code.trim().replaceAll('__PAGE_FILES__', () => JSON.stringify(pageFiles(bundle, html)));
  if (output.length !== 1 || !code.includes('ObjectTable-') || /<\/script|<!--/i.test(code)) throw new Error('the start script did not build as expected, see web/vite.start.ts');
  return { code, source: `'sha256-${createHash('sha256').update(code).digest('base64')}'` };
}
