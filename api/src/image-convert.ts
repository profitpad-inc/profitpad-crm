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
