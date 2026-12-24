import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

// Speech to text on this server: NVIDIA's Parakeet TDT 0.6b v3 (25 European
// languages, English and French among them) run by sherpa-onnx. The sound
// never leaves the server.
//
// The program is in the API image (Dockerfile, /opt/stt). The model is 490 MB,
// so it is not in the image: it is downloaded after an install, when the CRM is
// doing nothing (transcripts.ts), and kept in MODELS_DIR. Each transcript is a program of its own that ends when it is
// done, so its memory (about 1.6 GB) is only used meanwhile.

const run = promisify(execFile);
const STT_DIR = process.env.STT_DIR ?? '/opt/stt';
const MODELS_DIR = process.env.MODELS_DIR ?? '/data/models';
const MODEL = 'parakeet-tdt-0.6b-v3';
const FROM = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
const FILES = {
  model: { url: `${FROM}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`, sha256: 'a2bc508667e1016024d4a335627c1f3d866a0b9e70a2279fed299b18e756e3d1', bytes: 488_251_891 },
  vad: { url: `${FROM}/silero_vad.onnx`, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', bytes: 643_854 }
};
const DISK_NEEDED = 4 * 1024 ** 3; // the download and what is in it, for a moment both (1.2 GB), and room left for the database
export const MEMORY_NEEDED_MB = 2000;

const modelDir = path.join(MODELS_DIR, MODEL);
export const engineHere = (): boolean => existsSync(path.join(STT_DIR, 'transcribe'));
export const modelHere = (): boolean => existsSync(modelDir);

// Memory programs could still use, or null where Linux does not say (a Mac)
export async function freeMemoryMb(): Promise<number | null> {
  const text = await readFile('/proc/meminfo', 'utf8').catch(() => '');
  const kb = text.match(/^MemAvailable:\s+(\d+)/m)?.[1];
  return kb ? Math.floor(Number(kb) / 1024) : null;
}

// ---- the model ---------------------------------------------------------------------------

let loading: Promise<void> | null = null;
let percent = 0;
let failed: string | null = null;
let failedAt = 0;
export const modelFailedAt = (): number => failedAt;
export const modelState = (): { state: 'ready' | 'downloading' | 'failed' | 'none'; percent: number; error: string | null } => ({
  state: modelHere() ? 'ready' : loading ? 'downloading' : failed ? 'failed' : 'none', percent, error: failed
});

async function download(f: { url: string; sha256: string; bytes: number }, to: string, onPart?: (n: number) => void): Promise<void> {
  const res = await fetch(f.url, { signal: AbortSignal.timeout(60 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
  const hash = createHash('sha256');
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      hash.update(chunk);
      onPart?.(size);
      done(size > f.bytes ? new Error('the download is not the expected file') : null, chunk);
    }
  });
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), check, createWriteStream(to));
  if (hash.digest('hex') !== f.sha256) throw new Error('the download is not the expected file');
}

async function fetchModel(): Promise<void> {
  const tmp = path.join(MODELS_DIR, 'download');
  await rm(tmp, { recursive: true, force: true });
  await mkdir(path.join(tmp, 'model'), { recursive: true });
  try {
    const disk = await statfs(MODELS_DIR);
    if (disk.bavail * disk.bsize < DISK_NEEDED) throw new Error('the server needs 4 GB of free disk space');
    await download(FILES.vad, path.join(tmp, 'model', 'silero_vad.onnx'));
    await download(FILES.model, path.join(tmp, 'model.tar.bz2'), (n) => { percent = Math.floor((n / FILES.model.bytes) * 100); });
    await run('nice', ['-n', '19', 'tar', '-xjf', path.join(tmp, 'model.tar.bz2'), '-C', tmp], { timeout: 30 * 60_000 });
    const from = (await readdir(tmp)).find((n) => n.startsWith('sherpa-onnx-'));
    if (!from) throw new Error('the download is not the expected file');
    for (const n of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt', 'README.md']) await rename(path.join(tmp, from, n), path.join(tmp, 'model', n));
    // last, so a model folder that exists is whole
    await rename(path.join(tmp, 'model'), modelDir);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

const RETRY_MS = 60 * 60_000;
// Whether the download starts now: in a quiet moment, or at once when a
// recording waits for it; an hour after one that failed
export const downloadNow = (x: { state: ReturnType<typeof modelState>['state']; failedAt: number; waiting: boolean; idle: boolean; now: number }): boolean =>
  (x.state === 'none' || (x.state === 'failed' && x.now - x.failedAt >= RETRY_MS)) && (x.waiting || x.idle);

// Starts the download unless it is here or on its way
export function ensureModel(): Promise<void> {
  if (modelHere()) return Promise.resolve();
  failed = null;
  percent = 0;
  loading ??= fetchModel().catch((err: Error) => {
    failed = err.message;
    failedAt = Date.now();
    throw err;
  }).finally(() => { loading = null; });
  return loading;
}

// ---- listening ------------------------------------------------------------------------------

export interface Said { start: number; text: string }

// "7.654 -- 13.580: Hi, it's Mike." a line. The model writes amounts without
// the space before them ("was$48,500").
export function readSaid(out: string): Said[] {
  return out.split('\n').flatMap((line) => {
    const m = line.match(/^\s*(\d+(?:\.\d+)?) -- \d+(?:\.\d+)?:\s*(.*\S)\s*$/);
    return m ? [{ start: Number(m[1]), text: m[2].replace(/([\p{L}\d])\$(?=\d)/gu, '$1 $$') }] : [];
  });
}

export async function audioInfo(file: string): Promise<{ channels: number; seconds: number }> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'a:0', '-show_entries', 'stream=channels:format=duration', '-of', 'json', file], { timeout: 60_000 });
  const j = JSON.parse(stdout) as { streams?: { channels?: number }[]; format?: { duration?: string } };
  return { channels: j.streams?.[0]?.channels ?? 1, seconds: Number(j.format?.duration) || 0 };
}

// What was said on one track of a sound file
export async function listen(file: string, track: number, seconds: number): Promise<Said[]> {
  const wav = `${file}.${track}.wav`;
  try {
    await run('nice', ['-n', '19', 'ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'file', '-i', file, '-vn', '-af', `pan=mono|c0=c${track}`,
      '-ar', '16000', '-c:a', 'pcm_s16le', '-y', wav], { timeout: 10 * 60_000, killSignal: 'SIGKILL' });
    const m = (n: string) => path.join(modelDir, n);
    // through the C library beside it: the image is Alpine, the program is not
    return readSaid(await atHalfSpeed('nice', ['-n', '19', path.join(STT_DIR, 'ld.so'), '--library-path', path.join(STT_DIR, 'lib'), path.join(STT_DIR, 'transcribe'),
      `--silero-vad-model=${m('silero_vad.onnx')}`,
      // below the usual 0.5, which drops short words at the start of a sentence
      '--silero-vad-threshold=0.2', '--silero-vad-min-silence-duration=0.5', '--silero-vad-max-speech-duration=20', '--num-threads=1', '--model-type=nemo_transducer', '--print-args=false',
      `--tokens=${m('tokens.txt')}`, `--encoder=${m('encoder.int8.onnx')}`, `--decoder=${m('decoder.int8.onnx')}`, `--joiner=${m('joiner.int8.onnx')}`, wav
    ], (600 + seconds * 3) * 1000));
  } finally {
    await rm(wav, { force: true });
  }
}

// One core at most, and only every other quarter second: "nice" yields to this
// container's own work, but not to the database or other apps on the server.
function atHalfSpeed(cmd: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let paused = false;
    p.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    p.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-2000); });
    const pace = setInterval(() => {
      paused = !paused;
      p.kill(paused ? 'SIGSTOP' : 'SIGCONT');
    }, 250);
    const late = setTimeout(() => p.kill('SIGKILL'), timeout);
    const over = () => { clearInterval(pace); clearTimeout(late); };
    p.on('error', (e) => { over(); reject(e); });
    p.on('close', (code, signal) => {
      over();
      if (code === 0) resolve(out);
      else reject(new Error(signal === 'SIGKILL' ? 'it ran out of memory or time' : `the speech program failed (${code}): ${err.trim().split('\n').pop()?.slice(0, 200) ?? ''}`));
    });
  });
}
