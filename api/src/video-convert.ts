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

async function convert(video: Buffer): Promise<Buffer | null> {
  // files, not pipes: the index can be at the end, and an MP4 is written back to front
  const file = path.join(tmpdir(), `pcrm-video-${randomUUID()}`);
  const out = `${file}.mp4`;
  try {
    await writeFile(file, video, { mode: 0o600 });
    const err = await new Promise<Error | null>((resolve) => {
      execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'file', '-max_pixels', '40000000', '-f', 'mov', '-i', file,
        '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-t', String(MAX_SECONDS),
        // at most 1280 px, never larger than it came, and even sides, which H.264 needs
        '-vf', "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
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
