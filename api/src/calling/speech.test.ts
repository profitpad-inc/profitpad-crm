import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fetchModel, joined, MODEL_FILES, modelState, splitTracks, trackLength, type ModelFile } from './speech.js';

const FOLDER = 'parakeet-tdt-0.6b-v3';

// Runs `fn` with an empty models folder and a server that has /good/a, /good/b and a changed /changed/a
async function withServer(fn: (dir: string, file: (name: string, ...from: string[]) => ModelFile) => Promise<void>): Promise<void> {
  const words: Record<string, string> = { a: 'the first file', b: 'the second' };
  const server = createServer((req, res) => {
    const [, from, name] = (req.url ?? '').split('/');
    // Hugging Face answers with a redirect too
    if (from === 'moved') return void res.writeHead(302, { location: `/good/${name}` }).end();
    if (from === 'good') return void res.end(words[name]);
    if (from === 'changed') return void res.end(words[name].toUpperCase());
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pcrm-model-'));
  try {
    await fn(dir, (name, ...from) => ({
      name, urls: from.map((f) => `${at}/${f}/${name}`), bytes: words[name].length, sha256: createHash('sha256').update(words[name]).digest('hex')
    }));
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('the speech model comes from our own copy, with a second address', () => {
  assert.deepEqual(MODEL_FILES.map((f) => f.name).sort(), ['README.md', 'decoder.int8.onnx', 'encoder.int8.onnx', 'joiner.int8.onnx', 'silero_vad.onnx', 'tokens.txt']);
  for (const f of MODEL_FILES) {
    assert.equal(f.urls[0], `https://github.com/profitpad-inc/profitpad-crm/releases/download/speech-model-1/${f.name}`);
    assert.equal(f.urls.length, 2);
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
  }
});

test('the model folder is there once every file is', () => withServer(async (dir, file) => {
  await fetchModel([file('a', 'moved'), file('b', 'good')], dir);
  assert.deepEqual(await readdir(dir), [FOLDER], 'and the temporary folder is gone');
  assert.equal(await readFile(path.join(dir, FOLDER, 'a'), 'utf8'), 'the first file');
  assert.equal(await readFile(path.join(dir, FOLDER, 'b'), 'utf8'), 'the second');
  assert.equal(modelState().percent, 100);
}));

test('a changed or missing file leaves no model folder', () => withServer(async (dir, file) => {
  await assert.rejects(fetchModel([file('b', 'good'), file('a', 'changed')], dir), /not the expected file/);
  assert.deepEqual(await readdir(dir), []);
  await assert.rejects(fetchModel([file('b', 'good'), file('a', 'gone')], dir), /answered 404/);
  assert.deepEqual(await readdir(dir), []);
}));

test('a file with a second address is taken there when the first fails', () => withServer(async (dir, file) => {
  await fetchModel([file('a', 'gone', 'good'), file('b', 'changed', 'good')], dir);
  assert.equal(await readFile(path.join(dir, FOLDER, 'a'), 'utf8'), 'the first file');
  assert.equal(await readFile(path.join(dir, FOLDER, 'b'), 'utf8'), 'the second');
}));

test('both sides of a call are listened to in one go, and told apart again', () => {
  assert.equal(joined(2, 480), true);
  assert.equal(joined(1, 480), false, 'a voicemail has one side');
  assert.equal(joined(2, 7200), false, 'a long call is done a side at a time');
  assert.equal(joined(2, 0), false, 'nor one of unknown length');
  const length = trackLength(9.4);
  assert.equal(length, 12);
  assert.deepEqual(splitTracks([{ start: 1, text: 'hi' }, { start: 13.5, text: 'hello' }, { start: 20, text: 'bye' }], 2, length),
    [[{ start: 1, text: 'hi' }], [{ start: 1.5, text: 'hello' }, { start: 8, text: 'bye' }]]);
});
