// Pen lines made smooth, and what the eraser leaves of them. Places are in points.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { erase, smooth } from '../src/shared/ink.ts';
import type { Point } from '../src/shared/protocol.ts';

const distance = ([ax, ay]: Point, [bx, by]: Point) => Math.hypot(bx - ax, by - ay);

test('a line drawn by hand keeps its ends and its course with far fewer points', () => {
  // a quarter circle of radius 100 around (100, 100), with a place every quarter point and a shake of up to 0.05
  const drawn: Point[] = Array.from({ length: 629 }, (_, i) => {
    const angle = (i / 628) * (Math.PI / 2);
    const r = 100 + 0.05 * Math.sin(i * 2.7);
    return [100 + r * Math.cos(angle), 100 + r * Math.sin(angle)];
  });
  const line = smooth(drawn, 1);
  assert.ok(distance(line[0], drawn[0]) < 0.01, `starts at ${line[0]}`);
  assert.ok(distance(line.at(-1)!, drawn.at(-1)!) < 0.01, `ends at ${line.at(-1)}`);
  assert.ok(line.length < drawn.length / 10, `${line.length} points`);
  for (const p of line) assert.ok(Math.abs(distance(p, [100, 100]) - 100) < 0.3, `${p} is off the circle`);
  // and nowhere does it cut the corner by more than a little
  for (let i = 1; i < line.length; i++) {
    const middle: Point = [(line[i - 1][0] + line[i][0]) / 2, (line[i - 1][1] + line[i][1]) / 2];
    assert.ok(100 - distance(middle, [100, 100]) < 0.5, `piece ${i} cuts in`);
  }
});

test('a press that does not move stays a dot', () => {
  assert.deepEqual(smooth([[10, 20], [10, 20]], 1), [[10, 20], [10, 20]]);
});

test('the eraser takes every line it touches, or only the part it passes over', () => {
  const lines: Point[][] = [
    [[0, 100], [100, 100]],
    [[0, 200], [100, 200]],
  ];
  // down through the first line, which it meets between the line's two points
  const path: Point[] = [[50, 90], [50, 110]];
  assert.deepEqual(erase(lines, path, 2, false), [lines[1]]);
  const parts = erase(lines, path, 2, true)!;
  assert.equal(parts.length, 3);
  const [left, right] = parts;
  assert.deepEqual(left[0], [0, 100]);
  assert.ok(left.at(-1)![0] > 46 && left.at(-1)![0] < 48, `left piece ends at ${left.at(-1)}`);
  assert.ok(right[0][0] > 52 && right[0][0] < 54, `right piece starts at ${right[0]}`);
  assert.deepEqual(right.at(-1), [100, 100]);
  assert.deepEqual(parts[2], lines[1]);
  // a straight piece keeps only its ends
  assert.equal(left.length, 2);
  // a touch at one place, and nothing touched at all
  assert.deepEqual(erase(lines, [[100, 201]], 2, false), [lines[0]]);
  assert.equal(erase(lines, [[50, 150]], 2, true), null);
});
