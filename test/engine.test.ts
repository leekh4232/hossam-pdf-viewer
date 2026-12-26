import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as engine from '../src/worker/engine.ts';
import { apartPdf, bookletPdf, LINKS, notPdf, scanPdf, squaresPdf } from './fixtures.ts';

after(() => engine.close());

/** RGBA of the pixel at (x, y), counted from the top left. */
function pixel(picture: { width: number; pixels: Uint8ClampedArray }, x: number, y: number): number[] {
  const at = (y * picture.width + x) * 4;
  return [...picture.pixels.subarray(at, at + 4)];
}

/** What a document without passwords allows: everything. */
const OPEN = { encrypted: false, owner: false, denied: [] };

test('open lists every page size in points', () => {
  assert.deepEqual(engine.open(squaresPdf()), {
    ok: true,
    pages: [
      { width: 595, height: 842 },
      { width: 842, height: 595 },
    ],
    access: OPEN,
  });
});

test('open reports the size of a rotated page as it is shown', () => {
  assert.deepEqual(engine.open(squaresPdf([{ width: 595, height: 842, rotate: 90 }])), { ok: true, pages: [{ width: 842, height: 595 }], access: OPEN });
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

test('outline gives the entries with their pages, heights and nesting', () => {
  engine.open(bookletPdf(3));
  const leaf = (title: string, page: number) => ({ title, open: false, children: [], target: { page, y: 72 }, uri: null });
  assert.deepEqual(engine.outline(), [
    { title: 'Urban Garden Guide', open: true, children: [leaf('Soil and compost', 1), leaf('Watering', 2)], target: { page: 0, y: 72 }, uri: null },
  ]);
});

test('a PDF without an outline gives an empty one', () => {
  engine.open(squaresPdf());
  assert.deepEqual(engine.outline(), []);
});

test('links lead to a page or a web address, and a javascript: link is dropped', () => {
  engine.open(bookletPdf(3));
  const [toPage, toWeb] = LINKS(3);
  const links = engine.links(0);
  assert.equal(links.length, 2);
  assert.deepEqual([links[0].rect, links[0].target?.page, links[0].uri], [toPage[0], 2, null]);
  assert.deepEqual(links[1], { rect: toWeb[0], target: null, uri: 'https://www.example.org/' });
  assert.deepEqual(engine.links(1), []);
});

test('find gives each match with the words around it', () => {
  engine.open(bookletPdf(3));
  const hits = engine.find(0, 'COMPOST', { matchCase: false, wholeWord: false });
  assert.equal(hits.length, 6); // the compost sentence is on every sixth of the 34 lines
  assert.deepEqual([hits[0].before, hits[0].match, hits[0].after], ['…the soil as ', 'compost', '.']);
  const [x0, y0, x1, y1] = hits[0].rect;
  assert.ok(x0 > 72 && x1 > x0 && y1 > y0 && y0 > 150, `rect ${hits[0].rect}`);
  assert.equal(engine.find(0, 'COMPOST', { matchCase: true, wholeWord: false }).length, 0);
});

test('find finds Korean written as whole letters in a page that has them taken apart, and a letter only whole', () => {
  engine.open(apartPdf());
  const find = (needle: string) => engine.find(0, needle, { matchCase: true, wholeWord: false });
  assert.deepEqual(find('한글').map(({ match }) => match.normalize('NFC')), ['한글']);
  assert.equal(find('각도'.normalize('NFD')).length, 1);
  assert.equal(find('각').length, 1);
  assert.equal(find('가').length, 0);
});

test('find by whole word skips a match inside a longer word', () => {
  engine.open(bookletPdf(3));
  // 「Growing」 in the line under the title, and 「grow」 on five of the lines
  assert.equal(engine.find(0, 'grow', { matchCase: false, wholeWord: false }).length, 6);
  assert.equal(engine.find(0, 'grow', { matchCase: false, wholeWord: true }).length, 5);
});

test('select gives the text and boxes between two points, or the word or line under one', () => {
  engine.open(bookletPdf(3));
  // the first body line has its baseline 150 points from the top and starts at x 72
  const line = 'A single planter box on a balcony is enough to start a small vegetable garden.';
  const drag = engine.select(0, [72, 146], [200, 146], 'chars');
  assert.equal(drag.rects.length, 1);
  assert.ok(drag.text.startsWith('A single planter') && line.startsWith(drag.text), drag.text);
  assert.equal(engine.select(0, [95, 146], [95, 146], 'words').text, 'single');
  assert.equal(engine.select(0, [95, 146], [95, 146], 'lines').text.trim(), line);
});

test('hasText tells a page with text from one drawn only, as a scanned page is', () => {
  engine.open(bookletPdf(1));
  assert.equal(engine.hasText(0), true);
  engine.open(scanPdf());
  assert.equal(engine.hasText(0), false);
});

test('render without an open document throws', () => {
  engine.close();
  assert.throws(() => engine.render(0, 1));
});
