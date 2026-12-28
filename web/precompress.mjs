// Writes a brotli copy (.br) beside every script, style sheet and page of the
// built UI, at brotli's smallest setting, for Caddy to send instead of
// compressing on every request (Caddyfile, "ui-files"; the same file types).
// No zstd copies: browsers that take zstd take brotli too, and brotli is
// smaller here. Run by the Dockerfile after the build: node precompress.mjs [folder]
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompress, constants } from 'node:zlib';
import { promisify } from 'node:util';

const dir = process.argv[2] ?? 'dist';
const compress = promisify(brotliCompress);
const files = readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f)))
  .filter((f) => /\.(js|mjs|css|html)$/.test(f) && statSync(f).size > 1024);

const total = { plain: 0, br: 0 };
// a few at a time (zlib runs them on its own threads)
const queue = files.values();
await Promise.all(Array.from({ length: 4 }, async () => {
  for (const file of queue) {
    const data = readFileSync(file);
    const out = await compress(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
    writeFileSync(`${file}.br`, out);
    total.plain += data.length;
    total.br += out.length;
  }
}));
const kb = (n) => `${Math.round(n / 1024)} KB`;
console.log(`${files.length} files: ${kb(total.plain)}, ${kb(total.br)} as brotli`);
