import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Phones and carriers send videos by text as 3GPP or QuickTime, which not
// every browser plays. ffmpeg (in the API image, see Dockerfile) turns them
// into MP4 (H.264 and AAC). They come from strangers, so it runs as a program
// of its own with limits on time and size, reads one local file, and nothing else.

const TIMEOUT_MS = 45_000;
const MAX_SECONDS = 600;
const MAX_OUTPUT = 40 * 1024 * 1024;

export const isPhoneVideo = (b: Buffer): boolean => /^.{4}ftyp(3g|qt|mp4|isom|M4V)/s.test(b.toString('latin1', 0, 12));

let last: Promise<unknown> = Promise.resolve();
// The video as an MP4, one at a time, or null when it is not one of these
// kinds or could not be converted (the caller then uses the original).
export function toMp4(video: Buffer): Promise<Buffer | null> {
  if (!isPhoneVideo(video)) return Promise.resolve(null);
  const mine = last.then(() => convert(video));
  last = mine.catch(() => undefined);
  return mine;
}

// Carriers put a portrait video in a small wide frame with black sides (or a
// wide one in a tall frame). What ffmpeg's cropdetect says about the whole
// video, as a crop to make, or null: only for even bars on two opposite sides,
// so a dark scene is not taken for one.
export function barsOf(log: string): string | null {
  const frame = [...log.matchAll(/Video: wrapped_avframe.*?, (\d+)x(\d+)/g)].at(-1);
  const seen = [...log.matchAll(/ crop=(\d+):(\d+):(\d+):(\d+)/g)].at(-1);
  if (!frame || !seen) return null;
  const [W, H] = [Number(frame[1]), Number(frame[2])];
  const [w, h, x, y] = seen.slice(1).map(Number) as [number, number, number, number];
  const bars = (all: number, size: number, from: number) => {
    const after = all - size - from;
    return all - size >= all * 0.06 && size >= all * 0.2 && after >= 0 && Math.abs(from - after) <= Math.max(6, all * 0.04);
  };
  const whole = (all: number, size: number) => all - size <= Math.max(4, all * 0.03);
  if (whole(H, h) && bars(W, w, x)) return `crop=${w}:${H}:${x}:0`;
  if (whole(W, w) && bars(H, h, y)) return `crop=${W}:${h}:0:${y}`;
  return null;
}

// Looks at two pictures a second. Any trouble: no crop.
const findBars = (file: string): Promise<string | null> => new Promise((resolve) => {
  execFile('ffmpeg', ['-hide_banner', '-nostats', '-nostdin', '-protocol_whitelist', 'file', '-max_pixels', '40000000', '-f', 'mov', '-i', file,
    '-map', '0:v:0', '-t', String(MAX_SECONDS), '-vf', 'fps=2,cropdetect=limit=24:round=2:reset=0:skip=0', '-f', 'null', '-'
  ], { timeout: TIMEOUT_MS / 2, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 }, (err, _out, log) => resolve(err ? null : barsOf(log)));
});

async function convert(video: Buffer): Promise<Buffer | null> {
  // files, not pipes: the index can be at the end, and an MP4 is written back to front
  const file = path.join(tmpdir(), `pcrm-video-${randomUUID()}`);
  const out = `${file}.mp4`;
  try {
    await writeFile(file, video, { mode: 0o600 });
    const crop = await findBars(file);
    const err = await new Promise<Error | null>((resolve) => {
      execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'file', '-max_pixels', '40000000', '-f', 'mov', '-i', file,
        '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-t', String(MAX_SECONDS),
        // at most 1280 px, never larger than it came, and even sides, which H.264 needs
        '-vf', `${crop ? `${crop},` : ''}scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads', '2',
        '-c:a', 'aac', '-ac', '2', '-ar', '44100', '-b:a', '96k', '-movflags', '+faststart', '-fs', String(MAX_OUTPUT), '-f', 'mp4', '-y', out
      ], { timeout: TIMEOUT_MS, killSignal: 'SIGKILL' }, (e) => resolve(e));
    });
    if (!err && (await stat(out)).size > 200) return await readFile(out);
    console.warn(`could not convert a video to MP4: ${err ? (err as NodeJS.ErrnoException).code ?? 'failed' : 'no output'}`);
    return null;
  } finally {
    await Promise.all([rm(file, { force: true }), rm(out, { force: true })]);
  }
}
