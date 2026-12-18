import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, KEY_ACTIONS, keyName, MAX_COLORS, SHORTCUT_KEYS } from '../src/shared/settings.ts';

test('the keys start as P, H, T, Esc and 1 to 9 and 0, one action each, each a key a shortcut can be', () => {
  assert.deepEqual(
    KEY_ACTIONS.map(([action]) => keyName(DEFAULTS.keys[action])),
    ['P', 'H', 'T', 'Esc', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  );
  const keys = Object.values(DEFAULTS.keys);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.every((key) => SHORTCUT_KEYS.test(key)));
  assert.ok(['Tab', 'Backspace', 'ShiftLeft', 'Space', 'F5'].every((key) => !SHORTCUT_KEYS.test(key)));
  assert.equal(keyName(''), '없음');
});

test('the color lists start with the mockup colors, and there is a key for each of the most colors a list holds', () => {
  assert.deepEqual(DEFAULTS.penColors, ['#ffd60a', '#34c759', '#ff6b6b', '#0a84ff', '#1d1d1f']);
  assert.deepEqual(DEFAULTS.markerColors, ['#ffd60a', '#34c759', '#ff6b6b', '#0a84ff']);
  assert.equal(KEY_ACTIONS.filter(([action]) => action.startsWith('color')).length, MAX_COLORS);
});
