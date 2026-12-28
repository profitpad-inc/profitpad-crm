import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';
import { ICON_GROUPS, iconGroup } from './src/lib/icon-groups.ts';

// The Lucide icons in small files, so drawing a few by name does not download
// all of them (src/lib/lucide-icons.tsx). Two kinds of module, both made here:
//   virtual:icon-groups     one loader per group, and Lucide's version
//   virtual:icon-group-<n>  that group's icons: { ChartColumn: <drawing>, ... }
const LIST = 'virtual:icon-groups';
const GROUP = 'virtual:icon-group-';

export function iconGroups(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve('lucide-react/package.json'));
  const icons = join(root, 'dist/esm/icons');

  // every name the package's index exports, with the drawing in its file
  async function readGroups(): Promise<Record<string, unknown>[]> {
    const groups = Array.from({ length: ICON_GROUPS }, (): Record<string, unknown> => ({}));
    const index = await readFile(join(icons, 'index.mjs'), 'utf8');
    const lines = index.split('\n').filter((l) => l.startsWith('export'));
    await Promise.all(lines.map(async (line) => {
      const m = /^export \{ default as (\w+) \} from '\.\/([\w-]+\.mjs)';$/.exec(line);
      // the drawing is a plain object literal in the file
      const literal = m && /const __iconData = (\{[\s\S]*?\n\});/.exec(await readFile(join(icons, m[2]!), 'utf8'))?.[1];
      if (!literal) throw new Error(`lucide-react's icons are laid out differently now, see web/vite.icons.ts: ${line}`);
      const data: unknown = new Function(`return ${literal}`)();
      groups[iconGroup(m[1]!)]![m[1]!] = data;
    }));
    // in a fixed order, so the file names only change when an icon does
    return groups.map((g) => Object.fromEntries(Object.entries(g).sort(([a], [b]) => (a < b ? -1 : 1))));
  }
  let groups: ReturnType<typeof readGroups> | null = null;

  return {
    name: 'pcrm-icon-groups',
    resolveId: (id) => (id === LIST || id.startsWith(GROUP) ? `\0${id}` : undefined),
    async load(id) {
      if (id === `\0${LIST}`) {
        const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string };
        const loaders = Array.from({ length: ICON_GROUPS }, (_, n) => `() => import('${GROUP}${n}')`);
        return `export const version = ${JSON.stringify(version)};\nexport const groups = [${loaders.join(', ')}];`;
      }
      if (!id.startsWith(`\0${GROUP}`)) return undefined;
      const group = (await (groups ??= readGroups()))[Number(id.slice(GROUP.length + 1))];
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(group))});`;
    }
  };
}

// The same modules with no icons in them, for the custom view frame: it is one
// file, so every group would be inside it, and it never draws an icon by name.
export function noIconGroups(): Plugin {
  return {
    name: 'pcrm-no-icon-groups',
    resolveId: (id) => (id === LIST ? `\0${id}` : undefined),
    load: (id) => (id === `\0${LIST}` ? "export const version = '';\nexport const groups = [];" : undefined)
  };
}
