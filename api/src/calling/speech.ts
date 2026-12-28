import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { allowedNow, mine, threadsFor } from './pace.js';

// Speech to text on this server: NVIDIA's Parakeet TDT 0.6b v3 (25 European
// languages, English and French among them) run by sherpa-onnx. The sound
// never leaves the server.
//
// The program is in the API image (Dockerfile, /opt/stt). The model is 670 MB,
// so it is not in the image: it is downloaded after an install, when the CRM is
// doing nothing (transcripts.ts), and kept in MODELS_DIR. Each transcript is a program of its own that ends when it is
// done, so its memory (about 1.6 GB) is only used meanwhile.

const run = promisify(execFile);
const STT_DIR = process.env.STT_DIR ?? '/opt/stt';
const MODELS_DIR = process.env.MODELS_DIR ?? '/data/models';
const MODEL = 'parakeet-tdt-0.6b-v3';
// Our own copy, a release of this repository that is never changed: a newer
// model gets a tag of its own (speech-model-2), so older CRMs keep working.
const OURS = 'https://github.com/profitpad-inc/profitpad-crm/releases/download/speech-model-1';
// If that fails: sherpa-onnx's copy on Hugging Face at one commit, which cannot
// change. The commit after it has another encoder. Its GitHub release can
// change, and did (2026-12-25), which stopped every new download.
const PINNED = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/47ae16ffe8296c615b38407145d645adf5f9e8c0';
export interface ModelFile { name: string; urls: string[]; sha256: string; bytes: number }
export const MODEL_FILES: ModelFile[] = [
  // sherpa-onnx has no pinned copy of this one, so its release is the second try
  {
    name: 'silero_vad.onnx', urls: [`${OURS}/silero_vad.onnx`, 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx'],
    sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', bytes: 643_854
  },
  { name: 'README.md', urls: [`${OURS}/README.md`, `${PINNED}/README.md`], sha256: '701a3375e3fe77308d280c673d34146162d2f1602b44f97d99086e3f537a1119', bytes: 4_905 }, // has the licence
  { name: 'tokens.txt', urls: [`${OURS}/tokens.txt`, `${PINNED}/tokens.txt`], sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d', bytes: 93_939 },
  { name: 'joiner.int8.onnx', urls: [`${OURS}/joiner.int8.onnx`, `${PINNED}/joiner.int8.onnx`], sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98', bytes: 6_355_277 },
  { name: 'decoder.int8.onnx', urls: [`${OURS}/decoder.int8.onnx`, `${PINNED}/decoder.int8.onnx`], sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5', bytes: 11_845_274 },
  { name: 'encoder.int8.onnx', urls: [`${OURS}/encoder.int8.onnx`, `${PINNED}/encoder.int8.onnx`], sha256: '269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8', bytes: 653_312_901 }
];
const DISK_NEEDED = 4 * 1024 ** 3; // the model (0.7 GB), and room left for the database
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

async function download(url: string, f: ModelFile, to: string, onPart: (n: number) => void): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(90 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
  const hash = createHash('sha256');
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      hash.update(chunk);
      onPart(size);
      done(size > f.bytes ? new Error('the download is not the expected file') : null, chunk);
    }
  });
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), check, createWriteStream(to));
  if (hash.digest('hex') !== f.sha256) throw new Error('the download is not the expected file');
}

// The first of its addresses that gives the expected file
async function downloadAny(f: ModelFile, to: string, onPart: (n: number) => void): Promise<void> {
  for (const [i, url] of f.urls.entries()) {
    try {
      return await download(url, f, to, onPart);
    } catch (err) {
      if (i === f.urls.length - 1) throw err;
    }
  }
}

export async function fetchModel(files = MODEL_FILES, dir = MODELS_DIR): Promise<void> {
  const tmp = path.join(dir, 'download');
  await rm(tmp, { recursive: true, force: true });
  await mkdir(path.join(tmp, 'model'), { recursive: true });
  try {
    const disk = await statfs(dir);
    if (disk.bavail * disk.bsize < DISK_NEEDED) throw new Error('the server needs 4 GB of free disk space');
    const total = files.reduce((n, f) => n + f.bytes, 0);
    let before = 0;
    for (const f of files) {
      await downloadAny(f, path.join(tmp, 'model', f.name), (n) => { percent = Math.floor(((before + n) / total) * 100); });
      before += f.bytes;
    }
    // last, so a model folder that exists is whole
    await rename(path.join(tmp, 'model'), path.join(dir, MODEL));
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

// Loading the model takes seconds, so both tracks of a call are listened to in
// one go: one after the other in one sound file, with a silence between. Not a
// long call, whose sound is in memory whole, and where loading matters little.
const JOIN_SECONDS = 30 * 60;
export const joined = (tracks: number, seconds: number): boolean => tracks > 1 && seconds > 0 && seconds <= JOIN_SECONDS;
// Where the next track begins
export const trackLength = (seconds: number): number => Math.ceil(seconds) + 2;
export function splitTracks(said: Said[], tracks: number, length: number): Said[][] {
  const out: Said[][] = Array.from({ length: tracks }, () => []);
  for (const x of said) {
    const track = Math.min(tracks - 1, Math.floor(x.start / length));
    out[track]!.push({ ...x, start: x.start - track * length });
  }
  return out;
}

// What was said on each track of a sound file
export async function listen(file: string, tracks: number, seconds: number): Promise<Said[][]> {
  const all = Array.from({ length: tracks }, (_, t) => t);
  if (joined(tracks, seconds)) {
    const length = trackLength(seconds);
    const each = all.map((t) => `[0:a:0]pan=mono|c0=c${t},aresample=16000,apad,atrim=0:${length},asetpts=N/SR/TB[t${t}]`);
    return splitTracks(await hear(file, ['-filter_complex', `${each.join(';')};${all.map((t) => `[t${t}]`).join('')}concat=n=${tracks}:v=0:a=1`], tracks * seconds), tracks, length);
  }
  const out: Said[][] = [];
  for (const t of all) out.push(await hear(file, ['-vn', '-af', `pan=mono|c0=c${t}`], seconds));
  return out;
}

async function hear(file: string, filter: string[], seconds: number): Promise<Said[]> {
  const wav = `${file}.wav`;
  try {
    const made = run('nice', ['-n', '19', 'ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'file', '-i', file, ...filter,
      '-ar', '16000', '-c:a', 'pcm_s16le', '-y', wav], { timeout: 10 * 60_000, killSignal: 'SIGKILL' });
    mine(made.child);
    await made;
    const m = (n: string) => path.join(modelDir, n);
    const threads = threadsFor(allowedNow());
    // through the C library beside it: the image is Alpine, the program is not
    return readSaid(await paced(threads, 'nice', ['-n', '19', path.join(STT_DIR, 'ld.so'), '--library-path', path.join(STT_DIR, 'lib'), path.join(STT_DIR, 'transcribe'),
      `--silero-vad-model=${m('silero_vad.onnx')}`,
      // below the usual 0.5, which drops short words at the start of a sentence
      '--silero-vad-threshold=0.2', '--silero-vad-min-silence-duration=0.5', '--silero-vad-max-speech-duration=20', `--num-threads=${threads}`, '--model-type=nemo_transducer', '--print-args=false',
      `--tokens=${m('tokens.txt')}`, `--encoder=${m('encoder.int8.onnx')}`, `--decoder=${m('decoder.int8.onnx')}`, `--joiner=${m('joiner.int8.onnx')}`, wav
    ], (600 + seconds * 6) * 1000));
  } finally {
    await rm(wav, { force: true });
  }
}

// Paused part of the time, so its threads together use what pace.ts allows,
// which can change while it runs
const TURN_MS = 500;
function paced(threads: number, cmd: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    mine(p);
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    p.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-2000); });
    let turn: NodeJS.Timeout | undefined;
    const go = () => {
      const busy = Math.min(1, allowedNow() / threads);
      p.kill('SIGCONT');
      turn = busy < 1 ? setTimeout(rest, TURN_MS * busy, busy) : setTimeout(go, TURN_MS);
    };
    const rest = (busy: number) => {
      p.kill('SIGSTOP');
      turn = setTimeout(go, TURN_MS * (1 - busy));
    };
    go();
    const late = setTimeout(() => p.kill('SIGKILL'), timeout);
    const over = () => { clearTimeout(turn); clearTimeout(late); };
    p.on('error', (e) => { over(); reject(e); });
    p.on('close', (code, signal) => {
      over();
      if (code === 0) resolve(out);
      else reject(new Error(signal === 'SIGKILL' ? 'it ran out of memory or time' : `the speech program failed (${code}): ${err.trim().split('\n').pop()?.slice(0, 200) ?? ''}`));
    });
  });
}
