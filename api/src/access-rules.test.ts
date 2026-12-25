import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// db.ts uses these rules, and nearly everything imports db.ts: if access-rules.ts
// ever imports a module that runs, whichever of these loads first can fail
// with "Cannot access 'ApiError' before initialization".
test('modules load whichever of them comes first', async () => {
  await Promise.all(['errors', 'sandbox-mode', 'values', 'db', 'auth', 'forms'].map((name) =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `await import('./${name}.ts'); process.exit(0)`],
      { cwd: fileURLToPath(new URL('.', import.meta.url)) })));
});
