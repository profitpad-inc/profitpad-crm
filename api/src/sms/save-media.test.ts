import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mediaFileName, toSave } from './save-media.js';
import { mediaOf } from './send.js';

test('saved attachments are named by what they are and the day they came', () => {
  const at = new Date('2026-12-23T18:43:27Z');
  assert.equal(mediaFileName('video/mp4', at), 'video-2026-12-23.mp4');
  assert.equal(mediaFileName('image/jpeg', at), 'picture-2026-12-23.jpg');
  assert.equal(mediaFileName('audio/mpeg', at), 'voice-note-2026-12-23.mp3');
  assert.equal(mediaFileName('Image/BMP', at), 'picture-2026-12-23');
  assert.equal(mediaFileName('application/x-thing', at), 'attachment-2026-12-23');
});

test('only what is still at Twilio is saved, and not what cannot be', () => {
  const list = mediaOf(JSON.stringify([
    { url: 'https://api.twilio.com/a', content_type: 'image/png' },
    { url: 'https://api.twilio.com/b', content_type: 'image/png', file_id: '000000002c' },
    { url: 'https://api.twilio.com/c', content_type: 'image/png', unsaved: 'gone' },
    { file_id: '000000002d', content_type: 'image/png' }
  ]));
  assert.deepEqual(list.map(toSave), [true, false, false, false]);
});
