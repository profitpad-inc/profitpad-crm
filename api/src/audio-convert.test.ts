import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { phoneAudioKind, toMp3 } from './audio-convert.js';

test('phone recordings are told by their bytes, and anything else is left alone', async () => {
  assert.equal(phoneAudioKind(Buffer.from('#!AMR\n<q')), 'amr');
  assert.equal(phoneAudioKind(Buffer.from('#!AMR-WB\n<q')), 'amr');
  assert.equal(phoneAudioKind(Buffer.from('\0\0\0\x18ftyp3gp4')), 'mov');
  assert.equal(phoneAudioKind(Buffer.from('\0\0\0\x18ftypmp42')), null);
  assert.equal(phoneAudioKind(Buffer.from('#EXTM3U\nhttp://x')), null);
  assert.equal(await toMp3(Buffer.from('ID3 already an mp3')), null);
  assert.equal(await toMp3(Buffer.from('#!AMR\nnot really')), null, 'a broken one answers null');
});

let ffmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  ffmpeg = false;
}
// one second of silence: the header, then fifty silent AMR frames
const silence = Buffer.concat([Buffer.from('#!AMR\n'), ...Array.from({ length: 50 }, () => Buffer.from('3c0000000000000000000000000000000000000000000000000000000000000000'.slice(0, 64), 'hex'))]);
test('an AMR voice note becomes an MP3', { skip: !ffmpeg && 'ffmpeg is not installed' }, async () => {
  const [a, b] = await Promise.all([toMp3(silence), toMp3(silence)]);
  for (const mp3 of [a, b]) assert.ok(mp3 && (mp3.toString('latin1', 0, 3) === 'ID3' || mp3[0] === 0xff), 'an MP3');
});
