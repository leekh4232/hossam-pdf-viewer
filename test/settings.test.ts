import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, KEY_ACTIONS, keyName, MAX_COLORS, SHORTCUT_KEYS, withAllActions } from '../src/shared/settings.ts';

test('the keys start as P, H, T, Esc, ] ↓ → Page Down, [ ↑ ← Page Up, F, L, W Insert and 1 to 9 and 0, each a key a shortcut can be and on one action only', () => {
  assert.deepEqual(
    KEY_ACTIONS.map(([action]) => DEFAULTS.shortcuts[action].map(keyName).join(' ')),
    ['P', 'H', 'T', 'Esc', '] ↓ → Page Down', '[ ↑ ← Page Up', 'F', 'L', 'W Insert', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  );
  const keys = Object.values(DEFAULTS.shortcuts).flat();
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.every((key) => SHORTCUT_KEYS.test(key)));
  assert.ok(['Tab', 'Backspace', 'Delete', 'ShiftLeft', 'Space', 'Enter', 'F5', 'Home', 'End', 'Minus'].every((key) => !SHORTCUT_KEYS.test(key)));
});

test('the color lists start with the mockup colors, and there is a key for each of the most colors a list holds', () => {
  assert.deepEqual(DEFAULTS.penColors, ['#ffd60a', '#34c759', '#ff6b6b', '#0a84ff', '#1d1d1f']);
  assert.deepEqual(DEFAULTS.markerColors, ['#ffd60a', '#34c759', '#ff6b6b', '#0a84ff']);
  assert.equal(KEY_ACTIONS.filter(([action]) => action.startsWith('color')).length, MAX_COLORS);
});

test('keys kept before an action was added give it its first keys, those no other action took', () => {
  const before = Object.fromEntries(Object.entries(DEFAULTS.shortcuts).filter(([action]) => action !== 'fade' && action !== 'board'));
  assert.deepEqual(withAllActions(before), DEFAULTS.shortcuts);
  // W given to the pen before: 빈 칠판 쪽 starts with Insert only, and the pen keeps W
  const kept = withAllActions({ ...before, pen: ['KeyW'] });
  assert.deepEqual([kept.pen, kept.board, kept.fade], [['KeyW'], ['Insert'], ['KeyL']]);
  // keys taken away stay away
  assert.deepEqual(withAllActions({ ...DEFAULTS.shortcuts, present: [] }).present, []);
});
