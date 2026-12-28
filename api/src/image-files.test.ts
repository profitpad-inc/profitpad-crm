import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const api = fileURLToPath(new URL('..', import.meta.url));

// The API as api/Dockerfile puts it into the image: only what its COPY lines
// name, compiled by compile.mjs, started with --check (start-check.ts).
test('the compiled API starts with only the files the image has', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pcrm-image-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const docker = await readFile(path.join(api, 'Dockerfile'), 'utf8');
  const copied = [...docker.matchAll(/^COPY (?!--from)(.+) (\S+)$/gm)].flatMap((m) => m[1].split(' ').map((from) => ({ from, to: m[2] })));
  assert.ok(copied.length >= 4);
  for (const { from, to } of copied) await cp(path.join(api, from), path.join(dir, to.endsWith('/') ? path.join(to, from) : to), { recursive: true });
  await symlink(path.join(api, 'node_modules'), path.join(dir, 'node_modules'));
  await run('node', ['compile.mjs'], { cwd: dir });

  const files = await readdir(path.join(dir, 'src'), { recursive: true });
  assert.ok(!files.some((f) => f.endsWith('.test.ts')));
  for (const f of files) if (f.endsWith('.ts') && !f.startsWith('view-examples')) assert.ok(files.includes(f.replace(/\.ts$/, '.js')), f);

  const cmd = /^CMD (\[.+\])$/m.exec(docker);
  assert.deepEqual(JSON.parse(cmd![1]), ['node', 'src/server.js']);
  // no database behind this address
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', PGHOST: '127.0.0.1', PGPORT: '1', FILES_DIR: path.join(dir, 'files'), LOG_LEVEL: 'silent' };
  const ok = await run('node', ['src/server.js', '--check'], { cwd: dir, env, timeout: 60_000 });
  assert.match(ok.stdout, /the API can start/);

  // each of these is only read later, so starting alone would not notice
  for (const gone of ['src/assets/fonts/inter-latin-600-normal.woff2', 'src/view-examples/deals-report.queries.json', 'packages/defense', 'src/automations/sandbox-child.js']) {
    await rm(path.join(dir, gone), { recursive: true });
    await assert.rejects(run('node', ['src/server.js', '--check'], { cwd: dir, env, timeout: 60_000 }), (err: { stderr: string }) => {
      assert.match(err.stderr, new RegExp(path.basename(gone).replace(/\.js$/, '').slice(0, 7)));
      return true;
    });
  }
});
