import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPhone } from './phone.js';

test('an extension can be typed as e, like x and ext', () => {
  for (const ext of ['e900', ' e900', ' E900', ' e 900', ' e. 900', ' x900', ' ext900', ' ext. 900', ' × 900']) {
    const c = checkPhone(`+1 613-222-0328${ext}`);
    assert.equal(c.value, '+16132220328ext900', ext);
    assert.equal(c.display, '+1 613-222-0328 ext900', ext);
  }
  assert.equal(checkPhone('(613) 222-0328 e9').value, '+16132220328ext9');
  assert.equal(checkPhone('+44 20 7946 0958 e12').value, '+442079460958ext12');
});

test('an e that is not an extension changes nothing', () => {
  assert.equal(checkPhone('1-800-FLOWERS').value, '+18003569377');
  assert.equal(checkPhone('613-222-0328').value, '+16132220328');
  assert.equal(checkPhone('613-222 e900').valid, false);
  assert.equal(checkPhone('613-222-0328 e').extension, null);
});

test('the length limit applies after normalizing extension spacing', () => {
  const spaces = ' '.repeat(80);
  for (const marker of ['e:', '×', '✕', '✖']) {
    const input = `${spaces}+1 613-222-0328${spaces}${marker}${spaces}900${spaces}`;
    const phone = checkPhone(input);
    assert.equal(phone.value, '+16132220328ext900', marker);
    assert.equal(phone.input, input);
  }
  assert.equal(checkPhone(`+1${spaces}613-222-0328`).reason, 'the number is too long');
});
