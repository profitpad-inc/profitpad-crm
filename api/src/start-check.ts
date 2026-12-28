import { access, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { FastifyInstance } from 'fastify';
import { LOCAL_FONTS, localFont } from './templates.js';
import { VIEW_EXAMPLES } from './view-examples.js';

// node src/server.js --check: loads everything the API is made of and reads
// the files it only opens later on, without touching the database, starting a
// job or listening. Run while the image is built (api/Dockerfile), and by the
// installer before it takes the running version away (deploy/install/install.sh).
export async function checkStart(app: FastifyInstance): Promise<void> {
  await app.ready();
  const missing: string[] = [];
  const need = async (what: string, read: () => unknown) => {
    try {
      if (!(await read())) missing.push(what);
    } catch (err) {
      missing.push(`${what}: ${(err as Error).message}`);
    }
  };
  for (const font of LOCAL_FONTS) await need(font, () => localFont(`https://fonts.invalid/${font}`));
  for (const e of VIEW_EXAMPLES) {
    const dir = new URL(e.dir === 'templates' ? './view-examples/' : '../packages/defense/views/', import.meta.url);
    for (const ext of ['.tsx', '.queries.json']) await need(e.file + ext, () => readFile(new URL(e.file + ext, dir), 'utf8'));
  }
  await need('packages', () => readFile(new URL('../packages/defense/manifest.json', import.meta.url), 'utf8'));
  await need('icons', () => createRequire(import.meta.url).resolve('lucide/package.json'));
  // the process automations run in; tsx: the commands in src/cli
  const { CHILD } = await import('./automations/sandbox.js');
  await need('sandbox', () => access(CHILD).then(() => true));
  await need('isolated-vm', () => import('isolated-vm'));
  await need('tsx', () => createRequire(import.meta.url).resolve('tsx'));
  if (missing.length) throw new Error(`missing: ${missing.join('; ')}`);
}
