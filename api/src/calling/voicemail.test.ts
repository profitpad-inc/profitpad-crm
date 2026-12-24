import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reachedVoicemail } from './voicemail.js';

const said = (...x: [number, string][]) => x.map(([start, text]) => ({ start, text }));

test('a voicemail is heard from their greeting or from our message', () => {
  // speech recognition got the greeting wrong; ours says what it is
  assert.equal(reachedVoicemail(
    said([10, 'Hey there. Uh just leaving a message for Sam.'], [14, 'You can give us a call back.']),
    said([0, "Hey, it's Sam. Let me know how it can help you. In a message. Bye."])), true);
  assert.equal(reachedVoicemail(said([9, 'Hi, it is Alex about the quote.']), said([0, 'You have reached Sam. Please leave your name and number after the tone.'])), true);
  assert.equal(reachedVoicemail([], said([0, 'I can\u2019t come to the phone right now.'])), true);
  assert.equal(reachedVoicemail([], said([0, 'Your call has been forwarded to an automated voice mail system.'])), true);
});

test('a conversation is not a voicemail', () => {
  assert.equal(reachedVoicemail(said([4, 'This is me talking from my computer.']), said([11, 'And this is me talking to my phone.'])), false);
  assert.equal(reachedVoicemail(said([2, 'Is Sam there?']), said([0, 'Front desk.'], [5, 'No, would you like to leave a message?'])), false);
  assert.equal(reachedVoicemail(
    said([2, 'Hi, I left a message yesterday.'], [8, 'About the quote.'], [15, 'Great.']),
    said([0, 'Hello?'], [5, 'Yes, what about?'], [11, 'It looks good.'])), false, 'back and forth');
  assert.equal(reachedVoicemail(said([2, 'Hi, I left you a message yesterday.']), said([0, 'Hello?'], [5, 'Yes, I got it.'])), false);
  assert.equal(reachedVoicemail([], []), false);
});
