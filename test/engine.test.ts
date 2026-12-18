import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as engine from '../src/worker/engine.ts';
import { notPdf, squaresPdf } from './fixtures.ts';

after(() => engine.close());

/** RGBA of the pixel at (x, y), counted from the top left. */
function pixel(picture: { width: number; pixels: Uint8ClampedArray }, x: number, y: number): number[] {
  const at = (y * picture.width + x) * 4;
  return [...picture.pixels.subarray(at, at + 4)];
}

test('open lists every page size in points', () => {
  assert.deepEqual(engine.open(squaresPdf()), {
    ok: true,
    pages: [
      { width: 595, height: 842 },
      { width: 842, height: 595 },
    ],
  });
});

test('open reports the size of a rotated page as it is shown', () => {
  assert.deepEqual(engine.open(squaresPdf([{ width: 595, height: 842, rotate: 90 }])), { ok: true, pages: [{ width: 842, height: 595 }] });
});

test('render draws the page at the asked scale', () => {
  engine.open(squaresPdf());
  const picture = engine.render(0, 1);
  assert.equal(picture.width, 595);
  assert.equal(picture.height, 842);
  assert.equal(picture.pixels.length, 595 * 842 * 4);
  // the square spans 100–300 points from the bottom left, so it covers pixel rows 542–742
  const [r, g, b, a] = pixel(picture, 200, 642);
  assert.ok(r < 30 && g < 30 && b > 220 && a === 255, `square pixel ${[r, g, b, a]}`);
  assert.deepEqual(pixel(picture, 10, 10), [255, 255, 255, 255]);
});

test('render at scale 2 doubles each side', () => {
  engine.open(squaresPdf());
  const picture = engine.render(1, 2);
  assert.equal(picture.width, 842 * 2);
  assert.equal(picture.height, 595 * 2);
});

test('a PDF with an open password is reported, not opened', () => {
  const locked = squaresPdf(undefined, 'encrypt=aes-256,user-password=user,owner-password=owner');
  assert.deepEqual(engine.open(locked), { ok: false, reason: 'password' });
});

test('bytes that are not a PDF are reported as broken', () => {
  assert.deepEqual(engine.open(notPdf()), { ok: false, reason: 'broken' });
});

test('render without an open document throws', () => {
  engine.close();
  assert.throws(() => engine.render(0, 1));
});
