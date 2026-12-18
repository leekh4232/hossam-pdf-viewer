import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, giveF4, KEY_ACTIONS, keyName, MAX_COLORS, SHORTCUT_KEYS, turnLists, withAllActions } from '../src/shared/settings.ts';

test('the keys start as P, H, T, Esc, ] ↓ → Page Down, [ ↑ ← Page Up, F F4, L, W Insert and 1 to 9 and 0, each a key a shortcut can be and on one action only', () => {
  assert.deepEqual(
    KEY_ACTIONS.map(([action]) => DEFAULTS.shortcuts[action].map(keyName).join(' ')),
    ['P', 'H', 'T', 'Esc', '] ↓ → Page Down', '[ ↑ ← Page Up', 'F F4', 'L', 'W Insert', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  );
  const keys = Object.values(DEFAULTS.shortcuts).flat();
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.every((key) => SHORTCUT_KEYS.test(key)));
  assert.ok(['Tab', 'Backspace', 'Delete', 'ShiftLeft', 'Space', 'Enter', 'F5', 'Home', 'End', 'Minus'].every((key) => !SHORTCUT_KEYS.test(key)));
});

test('the color lists go black, blue, red, green, yellow, the marker\'s brighter and without black, and there is a key for each of the most colors a list holds', () => {
  assert.deepEqual(DEFAULTS.penColors, ['#1d1d1f', '#0a84ff', '#ff6b6b', '#34c759', '#ffd60a']);
  assert.deepEqual(DEFAULTS.markerColors, ['#33ccff', '#ff5c8a', '#66ee55', '#fff200']);
  assert.equal(KEY_ACTIONS.filter(([action]) => action.startsWith('color')).length, MAX_COLORS);
});

test('lists kept as they started before take the new ones, and each tool keeps its color; a list of the user\'s own stays', () => {
  const OLD_PEN = ['#ffd60a', '#34c759', '#ff6b6b', '#0a84ff', '#1d1d1f'];
  const tools = { colors: { pen: 4, note: 0, hl: 0, marker: 1 }, shape: 'Square', pens: {}, part: false, free: false };
  // the pen's list kept as it started, the marker's never kept: black, yellow, yellow and green, as before
  assert.deepEqual(turnLists({ penColors: OLD_PEN, tools }), { palette: 2, penColors: DEFAULTS.penColors, tools: { ...tools, colors: { pen: 0, note: 4, hl: 3, marker: 2 } } });
  // the pen's own list and its places stay; the marker's turn
  const own = ['#000000', '#ffffff'];
  assert.deepEqual(turnLists({ penColors: own, tools }).tools?.colors, { pen: 4, note: 0, hl: 3, marker: 2 });
  assert.equal(turnLists({ penColors: own }).penColors, undefined);
  // nothing kept: only the mark that it is done
  assert.deepEqual(turnLists({}), { palette: 2 });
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

test('keys kept before 묶음 F give 발표 모드 F4 too, unless another action has it', () => {
  const before = { ...DEFAULTS.shortcuts, present: ['KeyF'] };
  assert.deepEqual(giveF4({ shortcuts: before }), { keySet: 2, shortcuts: DEFAULTS.shortcuts });
  // F4 given to the pen stays the pen's
  assert.deepEqual(giveF4({ shortcuts: { ...before, pen: ['F4'] } }), { keySet: 2 });
  // nothing kept: only the mark that it is done
  assert.deepEqual(giveF4({}), { keySet: 2 });
});
