import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageData } from './templates.js';

// http.get stand-in: answers every request with a redirect to `location`
function redirectTo(location: string, seen: string[]) {
  return ((url: URL, _options: unknown, answer: (res: unknown) => void) => {
    seen.push(url.href);
    const req = Object.assign(new EventEmitter(), { destroy: () => undefined });
    setImmediate(() => answer(Object.assign(new EventEmitter(), { statusCode: 302, headers: { location }, resume: () => undefined })));
    return req;
  }) as unknown as typeof http.get;
}

test('images: an address written as numbers in a private network is never requested', async (t) => {
  const seen: string[] = [];
  t.mock.method(http, 'get', redirectTo('http://x.invalid/', seen));
  t.mock.method(https, 'get', redirectTo('http://x.invalid/', seen));
  for (const url of [
    'http://127.0.0.1/a.png', 'http://169.254.169.254/latest/a.png', 'https://10.0.0.5/a.png', 'http://[::1]/a.png',
    'http://[::ffff:127.0.0.1]/a.png', 'http://2130706433/a.png', 'http://0x7f.1/a.png'
  ]) assert.equal(await imageData(url), null, url);
  assert.deepEqual(seen, []);
});

test('images: a redirect to a private address is not followed', async (t) => {
  const seen: string[] = [];
  t.mock.method(https, 'get', redirectTo('http://169.254.169.254/latest/meta-data', seen));
  t.mock.method(http, 'get', redirectTo('http://x.invalid/', seen));
  assert.equal(await imageData('https://images.example.com/moved.png'), null);
  assert.deepEqual(seen, ['https://images.example.com/moved.png']);
});

test('images: a redirect to something that is not an address gives no image', async (t) => {
  const seen: string[] = [];
  t.mock.method(https, 'get', redirectTo('http://[', seen));
  assert.equal(await imageData('https://images.example.com/broken.png'), null);
  assert.equal(seen.length, 1);
});
