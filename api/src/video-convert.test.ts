import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { barsOf, isPhoneVideo, toMp4 } from './video-convert.js';

test('phone videos are told by their bytes, and anything else is left alone', async () => {
  assert.equal(isPhoneVideo(Buffer.from('\0\0\0\x18ftyp3gp4')), true);
  assert.equal(isPhoneVideo(Buffer.from('\0\0\0\x14ftypqt  ')), true);
  assert.equal(isPhoneVideo(Buffer.from('#EXTM3U\nhttp://x')), false);
  assert.equal(await toMp4(Buffer.from('#EXTM3U\nhttp://x')), null);
  assert.equal(await toMp4(Buffer.from('\0\0\0\x18ftyp3gp4 not really')), null, 'a broken one answers null');
});

test('even black bars are cropped, a dark scene is not', () => {
  const log = (size: string, crop: string) => `Stream #0:0: Video: wrapped_avframe, yuv420p(tv, progressive), ${size}, q=2-31\n[x] limit:24 crop=2:2:0:0\n[x] limit:24 crop=${crop}\n`;
  assert.equal(barsOf(log('176x144', '80:144:50:0')), 'crop=80:144:50:0', 'as a carrier sent it');
  assert.equal(barsOf(log('144x176', '144:80:0:48')), 'crop=144:80:0:48');
  assert.equal(barsOf(log('176x144', '176:144:0:0')), null, 'no bars');
  assert.equal(barsOf(log('176x144', '80:144:90:0')), null, 'dark on one side');
  assert.equal(barsOf(log('176x144', '80:60:48:42')), null, 'a light in the dark');
  assert.equal(barsOf(log('176x144', '10:144:84:0')), null, 'next to nothing left');
  assert.equal(barsOf(''), null);
});

let ffmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  ffmpeg = false;
}
test('a 3GPP video becomes an MP4 with its index first', { skip: !ffmpeg && 'ffmpeg is not installed' }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pcrm-video-test-'));
  try {
    const file = path.join(dir, 'a.3gp');
    // H.263 at 176x144 with sound, as old phones and carriers make them
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=80x144:rate=15:duration=1,pad=176:144:48:0', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'h263', '-c:a', 'aac', '-f', '3gp', file]);
    const mp4 = await toMp4(readFileSync(file));
    assert.ok(mp4);
    const bytes = mp4.toString('latin1');
    assert.equal(bytes.slice(4, 8), 'ftyp');
    assert.ok(bytes.includes('avc1') && bytes.includes('mp4a'), 'H.264 with sound');
    const out = path.join(dir, 'a.mp4');
    writeFileSync(out, mp4);
    const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).toString().trim().split(',').map(Number) as [number, number];
    assert.ok(Math.abs(w - 80) <= 4 && h === 144, `the black sides are gone: ${w}x${h}`);
    assert.ok(bytes.indexOf('moov') < bytes.indexOf('mdat'), 'plays before all of it is read');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
