import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, giveF4, giveInsert, KEY_ACTIONS, keyName, known, MAX_COLORS, SHORTCUT_KEYS, turnLists, withAllActions } from '../src/shared/settings.ts';

test('the keys start as P, H, D, T, Esc, ] ↓ → Page Down, [ ↑ ← Page Up, F F4, L, W, Insert and 1 to 9 and 0, each a key a shortcut can be and on one action only', () => {
  assert.deepEqual(
    KEY_ACTIONS.map(([action]) => DEFAULTS.shortcuts[action].map(keyName).join(' ')),
    ['P', 'H', 'D', 'T', 'Esc', '] ↓ → Page Down', '[ ↑ ← Page Up', 'F F4', 'L', 'W', 'Insert', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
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
  const before = Object.fromEntries(Object.entries(DEFAULTS.shortcuts).filter(([action]) => !['present', 'fade', 'board', 'blank'].includes(action)));
  assert.deepEqual(withAllActions(before), DEFAULTS.shortcuts);
  // F4 and W given to the pen before: 발표 모드 starts with F only, 빈 칠판 쪽 with none, and the pen keeps both
  const kept = withAllActions({ ...before, pen: ['F4', 'KeyW'] });
  assert.deepEqual([kept.pen, kept.present, kept.board, kept.blank, kept.fade], [['F4', 'KeyW'], ['KeyF'], [], ['Insert'], ['KeyL']]);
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

test('keys kept before 0.1.2 give 빈 쪽 추가 the Insert of 빈 칠판 쪽, unless another action has it', () => {
  const { blank, ...rest } = DEFAULTS.shortcuts;
  assert.deepEqual(giveInsert({ keySet: 2, shortcuts: { ...rest, board: ['KeyW', 'Insert'] } }), { keySet: 3, shortcuts: DEFAULTS.shortcuts });
  // Insert given to the pen stays the pen's
  assert.deepEqual(giveInsert({ keySet: 2, shortcuts: { ...rest, pen: ['Insert'] } }), { keySet: 3 });
  // nothing kept: only the mark that it is done
  assert.deepEqual(giveInsert({ keySet: 2 }), { keySet: 3 });
});

test('settings that are damaged or written another way go to their defaults, and the others stay', () => {
  const tools = { colors: { pen: 1 }, shape: 'Square', pens: { pen: { width: 2, opacity: 1 } }, part: false, free: false };
  const good = { fileRedirect: false, layout: 'two', side: 'none', tools, saveTo: 'pick', penColors: ['#000000'], fadeSeconds: 5, palette: 2, keySet: 3 };
  assert.deepEqual(known(good), good);
  assert.deepEqual(known({ fileRedirect: 'yes', layout: 'three', side: null, tools: { colors: {} }, penColors: null, markerColors: ['red'], fadeSeconds: '3', shortcuts: null, gone: 1 }), {});
  assert.deepEqual(known({ tools: { ...tools, pens: { pen: null } }, penColors: [], shortcuts: [] }), {});
  // the keys of one action damaged leave those of the others
  assert.deepEqual(known({ shortcuts: { pen: ['KeyB'], marker: 'KeyH', eraser: [7], text: ['Tab'] } }), { shortcuts: { pen: ['KeyB'] } });
});
