import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampZoom, fitPage, fitWidth, mostlyLandscape, pageAt, PX_PER_PT, renderScale, stepZoom, visibleRange } from '../src/viewer/geometry.ts';

test('clampZoom keeps the zoom between 10% and 800%', () => {
  assert.equal(clampZoom(0.01), 0.1);
  assert.equal(clampZoom(1.3), 1.3);
  assert.equal(clampZoom(20), 8);
});

test('stepZoom moves to the next level and stops at the ends', () => {
  assert.equal(stepZoom(1, 1), 1.1);
  assert.equal(stepZoom(1, -1), 0.9);
  assert.equal(stepZoom(1.2, 1), 1.25); // between levels: the next one up
  assert.equal(stepZoom(1.2, -1), 1.1);
  assert.equal(stepZoom(8, 1), 8);
  assert.equal(stepZoom(0.25, -1), 0.25);
});

test('a document is on its side when more than half of its pages are wider than tall', () => {
  const [tall, wide, square] = [{ width: 595, height: 842 }, { width: 842, height: 595 }, { width: 600, height: 600 }];
  assert.ok(mostlyLandscape([wide]));
  assert.ok(mostlyLandscape([wide, tall, wide]));
  assert.ok(!mostlyLandscape([wide, tall])); // half is not most
  assert.ok(!mostlyLandscape([tall, tall, wide]));
  assert.ok(!mostlyLandscape([square]));
});

test('fitWidth and fitPage turn points into the zoom that fills the space', () => {
  assert.equal(fitWidth(595 * PX_PER_PT, 595), 1);
  assert.equal(fitWidth(595 * PX_PER_PT * 2, 595), 2);
  // a page twice as tall as the space is limited by its height
  assert.equal(fitPage(1000, 400 * PX_PER_PT, 100, 800), 0.5);
});

test('renderScale follows the zoom and the screen, up to the pixel cap', () => {
  assert.equal(renderScale(1, 2, 595, 842), PX_PER_PT * 2);
  const capped = renderScale(8, 2, 595, 842);
  assert.ok(Math.abs(595 * capped * 842 * capped - 4096 * 4096) < 1);
});

test('pageAt finds the page whose box or the gap below it holds y', () => {
  const tops = [0, 110, 220];
  assert.equal(pageAt(tops, -5), 0);
  assert.equal(pageAt(tops, 0), 0);
  assert.equal(pageAt(tops, 105), 0);
  assert.equal(pageAt(tops, 110), 1);
  assert.equal(pageAt(tops, 999), 2);
});

test('visibleRange skips a page whose bottom is already above the view', () => {
  const tops = [0, 110, 220];
  const heights = [100, 100, 100];
  assert.deepEqual(visibleRange(tops, heights, 0, 150), [0, 1]);
  assert.deepEqual(visibleRange(tops, heights, 105, 150), [1, 1]); // 105 is in the gap below page 0
  assert.deepEqual(visibleRange(tops, heights, 230, 900), [2, 2]);
});

test('pages two to a row share a top, and the row counts as one', () => {
  const tops = [0, 0, 110, 110, 220];
  const heights = [100, 100, 100, 100, 100];
  assert.equal(pageAt(tops, 50), 0); // the first page of the row
  assert.equal(pageAt(tops, 120), 2);
  assert.equal(pageAt(tops, 999), 4);
  assert.deepEqual(visibleRange(tops, heights, 0, 150), [0, 3]); // both pages of the second row
  assert.deepEqual(visibleRange(tops, heights, 105, 230), [2, 4]);
});
