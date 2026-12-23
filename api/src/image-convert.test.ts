import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { convertibleKind, gifInfo, loopGif, shrinkGif, toJpeg } from './image-convert.js';

const heicHead = Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1');

test('only HEIC and WebP are converted, told by their bytes', async () => {
  assert.equal(convertibleKind(heicHead), 'heic');
  assert.equal(convertibleKind(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')), 'webp');
  assert.equal(convertibleKind(Buffer.from('\0\0\0\x18ftypavif\0\0\0\0', 'latin1')), null);
  assert.equal(convertibleKind(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(convertibleKind(Buffer.alloc(0)), null);
  assert.equal(await toJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.alloc(20)])), null, 'a JPEG is left alone');
});

test('a broken picture answers null, also many at once', async () => {
  assert.deepEqual(await Promise.all(Array.from({ length: 6 }, () => toJpeg(heicHead))), Array(6).fill(null));
});

let magick = true;
try {
  execFileSync('magick', ['-version'], { stdio: 'ignore' });
} catch {
  magick = false;
}
test('a WebP becomes a JPEG', { skip: !magick && 'ImageMagick is not installed' }, async () => {
  const webp = execFileSync('magick', ['-size', '40x30', 'xc:red', 'webp:-']);
  assert.equal(convertibleKind(webp), 'webp');
  const jpeg = await toJpeg(webp);
  assert.deepEqual([...jpeg!.subarray(0, 3)], [0xff, 0xd8, 0xff]);
});

test('an animated GIF without a repeat setting repeats; others are left alone', () => {
  const frame = Buffer.from([0x21, 0xf9, 4, 4, 7, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0]);
  const gif = (n: number) => Buffer.concat([Buffer.from('GIF87a', 'latin1'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]), ...Array(n).fill(frame), Buffer.from([0x3b])]);
  const looped = loopGif(gif(2));
  assert.equal(looped.toString('latin1', 0, 6), 'GIF89a');
  assert.equal(looped.toString('latin1', 22, 33), 'NETSCAPE2.0');
  assert.equal(looped.length, gif(2).length + 19);
  assert.equal(loopGif(looped), looped, 'it has the setting now');
  const still = gif(1);
  assert.equal(loopGif(still), still);
  const cut = gif(2).subarray(0, 24);
  assert.equal(loopGif(cut), cut);
  assert.equal(loopGif(Buffer.from('not a gif at all')).toString(), 'not a gif at all');
});

test('a big GIF is made to fit, as long as before', { skip: !magick && 'ImageMagick is not installed' }, async () => {
  const gif = execFileSync('magick', ['-size', '300x200', '-delay', '5', '-seed', '1', ...Array.from({ length: 12 }, () => 'plasma:red-blue'), 'gif:-'], { maxBuffer: 2e7 });
  const was = gifInfo(gif)!;
  assert.deepEqual([was.width, was.height, was.frames], [300, 200, 12]);
  const limit = Math.round(gif.length / 3);
  const small = await shrinkGif(gif, limit);
  assert.ok(small && small.length <= limit);
  const is = gifInfo(small)!;
  assert.ok(is.width >= 80 && Math.abs(is.width / is.height - 1.5) < 0.05, `${is.width}x${is.height}`);
  assert.ok(Math.abs(is.seconds - was.seconds) < 0.15, `${was.seconds} to ${is.seconds} seconds`);
  assert.equal(loopGif(small), small, 'it repeats');
});

test('what is not a whole GIF is not one', async () => {
  assert.equal(gifInfo(Buffer.from('GIF89a')), null);
  assert.equal(await shrinkGif(Buffer.from('<svg/>'), 1000), null);
});
