import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Phones send voice notes by text as AMR or 3GPP, WhatsApp as Ogg and Signal as
// AAC, which not every browser plays.
// ffmpeg (in the API image, see Dockerfile) turns them into MP3. They come
// from strangers, so it runs as a program of its own with a time limit, reads
// one local file as the kind its first bytes say, and nothing else.

const TIMEOUT_MS = 20_000;
const MAX_SECONDS = 1800;

type Kind = 'amr' | 'mov' | 'ogg' | 'aac';
export function phoneAudioKind(b: Buffer): Kind | null {
  const start = b.toString('latin1', 0, 12);
  if (start.startsWith('OggS')) return 'ogg';
  // AAC as Signal on Android records it: the start of an ADTS frame
  if (b.length > 7 && b[0] === 0xff && (b[1]! & 0xf6) === 0xf0) return 'aac';
  if (/^#!AMR(-WB)?\n/.test(start)) return 'amr';
  return /^.{4}ftyp3g/s.test(start) ? 'mov' : null;
}

let last: Promise<unknown> = Promise.resolve();
// The sound as an MP3, one at a time, or null when it is not one of these
// kinds or could not be converted (the caller then uses the original).
export function toMp3(sound: Buffer): Promise<Buffer | null> {
  const kind = phoneAudioKind(sound);
  if (!kind) return Promise.resolve(null);
  const mine = last.then(() => convert(sound, kind));
  last = mine.catch(() => undefined);
  return mine;
}

async function convert(sound: Buffer, kind: Kind): Promise<Buffer | null> {
  // a file, not stdin: 3GPP can have its index at the end
  const file = path.join(tmpdir(), `pcrm-voice-${randomUUID()}`);
  try {
    await writeFile(file, sound, { mode: 0o600 });
    return await new Promise((resolve) => {
      execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'file', '-f', kind, '-i', file,
        '-vn', '-sn', '-dn', '-map_metadata', '-1', '-t', String(MAX_SECONDS), '-ac', '1', '-ar', '22050', '-c:a', 'libmp3lame', '-b:a', '48k', '-f', 'mp3', 'pipe:1'
      ], { timeout: TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 20 * 1024 * 1024, encoding: 'buffer' }, (err, stdout) => {
        const ok = !err && stdout.length > 200;
        if (!ok) console.warn(`could not convert a voice note to MP3: ${err ? (err as NodeJS.ErrnoException).code ?? 'failed' : 'no output'}`);
        resolve(ok ? stdout : null);
      });
    });
  } finally {
    await rm(file, { force: true });
  }
}
