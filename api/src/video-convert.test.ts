import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isPhoneVideo, toMp4 } from './video-convert.js';

test('phone videos are told by their bytes, and anything else is left alone', async () => {
  assert.equal(isPhoneVideo(Buffer.from('\0\0\0\x18ftyp3gp4')), true);
  assert.equal(isPhoneVideo(Buffer.from('\0\0\0\x14ftypqt  ')), true);
  assert.equal(isPhoneVideo(Buffer.from('#EXTM3U\nhttp://x')), false);
  assert.equal(await toMp4(Buffer.from('#EXTM3U\nhttp://x')), null);
  assert.equal(await toMp4(Buffer.from('\0\0\0\x18ftyp3gp4 not really')), null, 'a broken one answers null');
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
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=176x144:rate=15:duration=1', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'h263', '-c:a', 'aac', '-f', '3gp', file]);
    const mp4 = await toMp4(readFileSync(file));
    assert.ok(mp4);
    const bytes = mp4.toString('latin1');
    assert.equal(bytes.slice(4, 8), 'ftyp');
    assert.ok(bytes.includes('avc1') && bytes.includes('mp4a'), 'H.264 with sound');
    assert.ok(bytes.indexOf('moov') < bytes.indexOf('mdat'), 'plays before all of it is read');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
