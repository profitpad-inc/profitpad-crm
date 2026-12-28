// Run while the API image is built (Dockerfile): writes the JavaScript of every
// src/**/*.ts beside it, so the API does not compile itself at every start.
// Beside it, and not in a folder of its own: the code finds its fonts, icons,
// pages, examples and packages by their place next to it. The .ts files stay,
// for the commands in src/cli (node --import tsx src/cli/...).
//   node compile.mjs [folder]    default: src next to this file
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// tsx brings it, and compiles with it the same way
import { transformSync } from 'esbuild';

const src = path.resolve(process.argv[2] ?? fileURLToPath(new URL('./src', import.meta.url)));
let n = 0;
for (const name of readdirSync(src, { recursive: true })) {
  // example views are data, served as they are
  if (!name.endsWith('.ts') || name.endsWith('.d.ts') || name.split(path.sep)[0] === 'view-examples') continue;
  const file = path.join(src, name);
  if (name.endsWith('.test.ts')) {
    rmSync(file);
    continue;
  }
  const { code } = transformSync(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm', target: 'node24', keepNames: true, sourcefile: name });
  writeFileSync(file.replace(/\.ts$/, '.js'), code);
  n++;
}
console.log(`compiled ${n} files`);
