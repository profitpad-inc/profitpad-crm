import { execFile } from 'node:child_process';

// Pictures that came in by text, made fit to show.
//
// Turns the picture kinds phones send that not every browser or program
// opens (HEIC, WebP) into JPEG, with ImageMagick (the API image has it, see
// Dockerfile). The pictures come from strangers, so it runs as a program of
// its own with limits on time and memory, and only ever reads them as the
// kind their first bytes say, from stdin.

const TIMEOUT_MS = 20_000;
const MAX_OUTPUT = 20 * 1024 * 1024;
const MAX_EDGE = 2560;
// one big photo can take a few hundred MB while it is converted
const AT_ONCE = 2;

export function convertibleKind(b: Buffer): 'heic' | 'webp' | null {
  if (b.length < 16) return null;
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return b.toString('latin1', 4, 8) === 'ftyp' && /^(hei[cxms]|hev[cxms]|mif1|msf1)$/.test(b.toString('latin1', 8, 12)) ? 'heic' : null;
}

let running = 0;
const waiting: (() => void)[] = [];
async function turn<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else running++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next(); // takes over this place
    else running--;
  }
}

// The picture as a JPEG, or null when it is not one of these kinds or could
// not be converted (the caller then uses the original).
export async function toJpeg(image: Buffer): Promise<Buffer | null> {
  const kind = convertibleKind(image);
  if (!kind) return null;
  return turn(() => new Promise<Buffer | null>((resolve) => {
    const child = execFile('magick', [
      '-limit', 'memory', '512MiB', '-limit', 'map', '512MiB', '-limit', 'disk', '1GiB', '-limit', 'width', '16KP', '-limit', 'height', '16KP', '-limit', 'thread', '2',
      `${kind}:-[0]`, // the first frame of an animation
      '-auto-orient', '-background', 'white', '-alpha', 'remove', '-alpha', 'off', '-resize', `${MAX_EDGE}x${MAX_EDGE}>`,
      '+profile', '!icc,*', // keeps the colours, drops the place it was taken
      '-quality', '85', 'jpeg:-'
    ], { timeout: TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: MAX_OUTPUT, encoding: 'buffer' }, (err, stdout) => {
      const ok = !err && stdout.length > 3 && stdout[0] === 0xff && stdout[1] === 0xd8;
      if (!ok) console.warn(`could not convert a ${kind} picture to JPEG: ${err ? (err as NodeJS.ErrnoException).code ?? 'failed' : 'no output'}`);
      resolve(ok ? stdout : null);
    });
    child.stdin?.on('error', () => undefined); // it stopped reading: the callback above says why
    child.stdin?.end(image);
  }));
}

// Animated GIFs can lose their repeat setting on the way through a phone
// carrier: they then play once and stop. This puts it back (repeat for ever).
// A GIF that has the setting, has one frame or is damaged is returned as is.
const LOOP = Buffer.from('\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00', 'latin1');
export function loopGif(b: Buffer): Buffer {
  if (b.length < 14 || !/^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return b;
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const start = 13 + table(b[10]!);
  let i = start;
  let frames = 0;
  while (i < b.length && frames < 2) {
    if (b[i] === 0x2c) {
      frames++;
      i += 10 + table(b[i + 9] ?? 0) + 1;
    } else if (b[i] === 0x21) {
      if (b[i + 1] === 0xff && /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(b.toString('latin1', i + 3, i + 14))) return b;
      i += 2;
    } else break;
    while (b[i]) i += b[i]! + 1; // the blocks of data, up to an empty one
    i++;
  }
  if (frames < 2) return b;
  // the setting came with version 89a
  return Buffer.concat([Buffer.from('GIF89a', 'latin1'), b.subarray(6, start), LOOP, b.subarray(start)]);
}

// ---- GIFs to send ----

export interface GifInfo { width: number; height: number; frames: number; seconds: number }
// Reads the frames of a GIF without decoding them. Null: not a whole GIF.
export function gifInfo(b: Buffer): GifInfo | null {
  if (b.length < 14 || !/^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return null;
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let i = 13 + table(b[10]!);
  let frames = 0;
  let hundredths = 0;
  let delay = 10;
  while (i < b.length && b[i] !== 0x3b) {
    if (b[i] === 0x2c) {
      frames++;
      hundredths += delay;
      i += 10 + table(b[i + 9] ?? 0) + 1;
    } else if (b[i] === 0x21) {
      // browsers and phones play 0 and 1 as a tenth of a second
      if (b[i + 1] === 0xf9 && i + 6 < b.length) delay = b.readUInt16LE(i + 4) > 1 ? b.readUInt16LE(i + 4) : 10;
      i += 2;
    } else return null;
    while (b[i]) i += b[i]! + 1;
    i++;
  }
  return frames ? { width: b.readUInt16LE(6), height: b.readUInt16LE(8), frames, seconds: hundredths / 100 } : null;
}

function runMagick(input: Buffer, args: string[], timeout: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const child = execFile('magick', ['-limit', 'memory', '512MiB', '-limit', 'map', '512MiB', '-limit', 'disk', '2GiB', '-limit', 'thread', '2', ...args],
      { timeout, killSignal: 'SIGKILL', maxBuffer: MAX_WORK, encoding: 'buffer' }, (err, stdout) => resolve(err || !stdout.length ? null : stdout));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}

// the frames in full between two steps
const MAX_WORK = 400 * 1024 * 1024;
// every frame drawn in full takes this many pixels at most
const MAX_GIF_PIXELS = 120_000_000;
const GIF_TIME_MS = 45_000;

// A GIF made to fit into limit bytes, giving up what shows least first:
// faint changes and colours, frames beyond about eight a second, then size.
// Null when that cannot be done (too long, or not a GIF).
export async function shrinkGif(gif: Buffer, limit: number): Promise<Buffer | null> {
  const info = gifInfo(gif);
  if (!info || info.width * info.height * info.frames > MAX_GIF_PIXELS) return null;
  const until = Date.now() + GIF_TIME_MS;
  const left = () => Math.max(1000, until - Date.now());
  const seconds = Math.max(info.seconds, 0.1);
  // drops frames down to at least this many a second, but never below four in all
  const everyNth = (frames: number, fps: number) => Math.max(1, Math.min(Math.floor(frames / seconds / fps), Math.floor(frames / 4)));
  const thin = (frames: number, n: number) => (n > 1 ? ['-delete', Array.from({ length: frames }, (_, i) => i).filter((i) => i % n !== 0).join(',')] : []);
  return turn(async () => {
    // once: every frame in full, no larger than a phone shows it. The rest works from this
    const first = everyNth(info.frames, 12);
    const start = Math.min(1, 480 / Math.max(info.width, info.height));
    const full = await runMagick(gif, ['gif:-', '-coalesce', ...thin(info.frames, first), ...(start < 1 ? ['-resize', `${Math.round(info.width * start)}x`] : []), '-depth', '8', 'miff:-'], left());
    if (!full) return null;
    const frames = Math.ceil(info.frames / first);
    const widest = Math.round(info.width * start);
    let width = widest;
    let nth = 1;
    let best: Buffer | null = null;
    let bestWidth = 0;
    for (let attempt = 0; attempt < 6 && Date.now() < until; attempt++) {
      const delay = Math.max(2, Math.round((seconds * 100) / Math.ceil(frames / nth)));
      const out = await runMagick(full, ['miff:-', ...thin(frames, nth), '-set', 'delay', String(delay), ...(width < widest ? ['-resize', `${width}x`] : []),
        '+dither', '-colors', '96', '-fuzz', '3%', '-layers', 'OptimizeTransparency', '-loop', '0', 'gif:-'], left());
      if (!out) break;
      if (out.length <= limit && width > bestWidth) {
        best = out;
        bestWidth = width;
        // close enough, or as large as it gets
        if (out.length > limit * 0.8 || width === widest) break;
      }
      let ratio = limit / out.length;
      if (!best && ratio < 0.5) {
        const slower = everyNth(frames, 7);
        if (slower > nth) {
          ratio *= slower / nth;
          nth = slower;
        }
      }
      // size follows the number of pixels, roughly
      const next = Math.min(widest, Math.round(width * Math.sqrt(ratio) * 0.95));
      if (next < 80 || (best && next <= bestWidth)) break;
      width = next === width ? Math.round(width * 0.9) : next;
    }
    return best;
  });
}
