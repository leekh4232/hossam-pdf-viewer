// Annotations, form fields and the undo history: what the engine makes, how
// the page then looks, and what it refuses. Places are in points from the top
// left of the page, as the viewer gives them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import type { Annot, Change, Color, Point, Rect } from '../src/shared/protocol.ts';
import * as engine from '../src/worker/engine.ts';
import { androidPenPdf, annotatedPdf, bookletPdf, choicesPdf, drawnFields, formPdf, grained, inkedPdf, keptValues, lockedPdf, pencilPdf, penStrokes, redOverBluePng, repeatedPdf, squaresPdf, withoutResources } from './fixtures.ts';

// as the worker does
engine.useKoreanFont(readFileSync(new URL('../static/fonts/NanumGothic-Regular.ttf', import.meta.url)));
after(() => engine.close());

const YELLOW: Color = [1, 0.84, 0.04];
const BLUE: Color = [0.04, 0.52, 1];
const RED: Color = [1, 0.42, 0.42];
const GREEN: Color = [0.2, 0.78, 0.35];

/** How many pixels inside `rect` of a page drawn at one pixel per point pass `test`. */
function count(rect: Rect, test: (r: number, g: number, b: number) => boolean, page = 0): number {
  const { width, pixels } = engine.render(page, 1);
  let n = 0;
  for (let y = Math.ceil(rect[1]); y < rect[3]; y++) {
    for (let x = Math.ceil(rect[0]); x < rect[2]; x++) {
      const at = (y * width + x) * 4;
      if (test(pixels[at], pixels[at + 1], pixels[at + 2])) n++;
    }
  }
  return n;
}

const blue = (r: number, g: number, b: number) => b > 150 && b > r + 60;
const yellow = (r: number, g: number, b: number) => r > 200 && g > 160 && b < 120;
const ink = (r: number, g: number, b: number) => r + g + b < 600;
const red = (r: number, g: number, b: number) => r > 200 && g < 150 && b < 150;
const annots = (page = 0) => engine.overlay(page).annots;
const only = (kind: string, page = 0): Annot => {
  const found = annots(page).filter((annot) => annot.kind === kind);
  assert.equal(found.length, 1, `${kind} annotations: ${found.length}`);
  return found[0];
};
const near = (a: number[], b: number[], within = 1) => a.every((v, i) => Math.abs(v - b[i]) <= within);

test('a text mark covers the selected line and is drawn over the text', () => {
  engine.open(bookletPdf(3));
  const { rects } = engine.select(0, [72, 146], [72, 146], 'lines');
  assert.equal(count(rects[0], yellow), 0);
  const edited = engine.change({ op: 'mark', page: 0, kind: 'Highlight', rects, color: YELLOW });
  assert.deepEqual(edited.pages, [0]);
  assert.deepEqual(edited.history, { undo: true, redo: false, dirty: true });
  const mark = only('Highlight');
  assert.ok(mark.editable);
  assert.equal(mark.drag, 'none');
  assert.ok(near(mark.areas[0], rects[0]), `${mark.areas[0]} vs ${rects[0]}`);
  assert.ok(near(mark.color!, YELLOW, 0.01));
  assert.ok(mark.modified > Date.now() - 60_000, `modified ${mark.modified}`);
  const marked = count(rects[0], yellow);
  assert.ok(marked > 200, `yellow pixels ${marked}`);
});

test('a note keeps its Korean text, a text box draws Korean text, and shapes are made', () => {
  engine.open(bookletPdf(3));
  const contents = '베란다 햇빛 시간 재 보기. 오전에만 들면 잎채소 위주로.';
  engine.change({ op: 'note', page: 0, at: [500, 100], color: YELLOW, contents });
  const note = only('Text');
  assert.equal(note.contents, contents);
  assert.ok(near(note.rect, [500, 100, 516, 116]), `note at ${note.rect}`);
  assert.equal(note.drag, 'move');

  const box: Rect = [72, 600, 300, 640];
  assert.equal(count(box, blue), 0);
  // mupdf asks for a Japanese font for 「」, which must not cost the Korean its appearance
  engine.change({ op: 'text', page: 0, rect: box, color: BLUE, size: 12, contents: '「마사토 3 : 상토 7」' });
  const text = only('FreeText');
  assert.equal(text.contents, '「마사토 3 : 상토 7」');
  assert.equal(text.size, 12);
  assert.ok(near(text.color!, BLUE, 0.01));
  const drawn = count(box, blue);
  assert.ok(drawn > 30, `blue text pixels ${drawn}`);
  // the Korean font's own widths close up the digits and spaces, which would end the text past 230 one em apart
  assert.equal(count([205, 600, 300, 640], blue), 0);

  engine.change({ op: 'shape', page: 0, kind: 'Square', from: [300, 500], to: [200, 450], color: BLUE });
  engine.change({ op: 'shape', page: 0, kind: 'Line', from: [100, 700], to: [250, 760], color: RED });
  assert.ok(near(only('Square').rect, [200, 450, 300, 500], 2), `square ${only('Square').rect}`);
  assert.equal(only('Square').drag, 'stretch');
  const line = only('Line');
  assert.ok(line.rect[0] <= 100 && line.rect[2] >= 250 && line.rect[1] <= 700 && line.rect[3] >= 760, `line ${line.rect}`);
});

test('a text box is as wide and as tall as mupdf lays out its Korean text', () => {
  engine.open(bookletPdf(3));
  // mupdf lays out each letter, digit and space here one em wide: 144 points at 12
  engine.change({ op: 'text', page: 0, rect: [72, 650, 172, 666], color: BLUE, size: 12, contents: '마사토 3 : 상토 7' });
  const box = only('FreeText');
  assert.ok(near(box.rect, [72, 650, 217, 666]), `new box ${box.rect}`);
  // an edit keeps the width and grows down to the second line mupdf breaks the text into
  engine.change({ op: 'contents', page: 0, ref: box.ref, contents: '마사토 3 : 상토 7 마사토 3 : 상토 7', rect: box.rect });
  assert.ok(near(only('FreeText').rect, [72, 650, 217, 678.8]), `edited box ${only('FreeText').rect}`);
  const below = count([72, 666, 217, 679], blue);
  assert.ok(below > 20, `blue pixels of the second line ${below}`);
});

test('a text box stretched by a corner keeps the width it is given and grows down to the lines of its text', () => {
  engine.open(bookletPdf(3));
  engine.change({ op: 'text', page: 0, rect: [72, 650, 172, 666], color: BLUE, size: 12, contents: '마사토 3 : 상토 7 마사토 3 : 상토 7' });
  const { ref } = only('FreeText');
  // 78 points wide and too low for one line: mupdf breaks the text into four lines of 14.4 points
  engine.change({ op: 'move', page: 0, ref, rect: [72, 650, 150, 655] });
  assert.ok(near(only('FreeText').rect, [72, 650, 150, 707.6]), `stretched box ${only('FreeText').rect}`);
});

test('an annotation moves, changes color, line width and text, and goes', () => {
  engine.open(bookletPdf(3));
  engine.change({ op: 'shape', page: 0, kind: 'Square', from: [100, 400], to: [200, 450], color: BLUE });
  const { ref, rect: before } = only('Square');
  // twice as wide, 50 points lower
  const to: Rect = [before[0], before[1] + 50, before[0] + (before[2] - before[0]) * 2, before[3] + 50];
  engine.change({ op: 'move', page: 0, ref, rect: to });
  assert.ok(near(only('Square').rect, to, 1.5), `${only('Square').rect} vs ${to}`);
  engine.change({ op: 'color', page: 0, ref, color: RED });
  assert.ok(near(only('Square').color!, RED, 0.01));
  assert.equal(only('Square').width, 2);
  engine.change({ op: 'width', page: 0, ref, width: 5 });
  assert.equal(only('Square').width, 5);

  engine.change({ op: 'text', page: 0, rect: [72, 600, 200, 620], color: BLUE, size: 12, contents: 'Soil' });
  const box = only('FreeText');
  engine.change({ op: 'color', page: 0, ref: box.ref, color: RED });
  engine.change({ op: 'contents', page: 0, ref: box.ref, contents: 'Soil and compost', rect: [72, 600, 260, 620] });
  const text = only('FreeText');
  assert.equal(text.contents, 'Soil and compost');
  assert.ok(near(text.color!, RED, 0.01));
  assert.ok(near(text.rect, [72, 600, 260, 620]), `text box ${text.rect}`);

  engine.change({ op: 'delete', page: 0, ref });
  assert.deepEqual(
    annots().map((annot) => annot.kind),
    ['FreeText'],
  );
});

test('undo and redo step through the changes and name the pages to draw again', () => {
  engine.open(bookletPdf(3));
  const at = (page: number): Change => ({ op: 'note', page, at: [100, 100], color: YELLOW, contents: `page ${page + 1}` });
  engine.change(at(0));
  engine.change(at(1));
  let step = engine.undo(false);
  assert.deepEqual(step.pages, [1]);
  assert.deepEqual(step.history, { undo: true, redo: true, dirty: true });
  assert.equal(annots(1).length, 0);
  assert.equal(annots(0).length, 1);
  step = engine.undo(false);
  assert.deepEqual(step.pages, [0]);
  assert.deepEqual(step.history, { undo: false, redo: true, dirty: false });
  assert.equal(annots(0).length, 0);
  step = engine.undo(true);
  assert.deepEqual(step.pages, [0]);
  assert.equal(only('Text').contents, 'page 1');
  // a change after an undo drops the change that was taken back
  step = engine.change(at(2));
  assert.deepEqual(step.history, { undo: true, redo: false, dirty: true });
  assert.deepEqual(engine.undo(false).pages, [2]);
  assert.deepEqual(engine.undo(false).pages, [0]);
});

test("another program's annotations are listed, and the locked one and the stamp are not changed", () => {
  engine.open(annotatedPdf());
  const listed = annots();
  assert.deepEqual(
    listed.map(({ kind, editable }) => [kind, editable]),
    [
      ['Highlight', true],
      ['Square', false],
      ['Stamp', false],
    ],
  );
  assert.equal(listed[0].contents, 'Check the light first');
  for (const { ref } of listed.slice(1)) {
    assert.throws(() => engine.change({ op: 'delete', page: 0, ref }), /not edited/);
  }
  assert.equal(annots().length, 3);
  engine.change({ op: 'color', page: 0, ref: listed[0].ref, color: BLUE });
  assert.ok(near(only('Highlight').color!, BLUE, 0.01));
});

/** The size before it turns and the turn of the one picture on `page`. */
const placed = (page = 0) => {
  const { width, height, angle } = only('Stamp', page).picture!;
  return [width, height, angle];
};

// the pages of squaresPdf() have their blue square from 542 to 742 points down on the first page, and the pictures stay clear of it
test('a picture goes in, turns, and grows from a corner keeping its sides, and stays a picture in the saved file', () => {
  engine.open(squaresPdf());
  const made = engine.change({ op: 'image', page: 0, rect: [100, 100, 300, 200], angle: 0, data: redOverBluePng() });
  const picture = only('Stamp');
  assert.equal(picture.ref, made.ref);
  assert.deepEqual([picture.editable, picture.drag], [true, 'stretch']);
  assert.ok(near(picture.rect, [100, 100, 300, 200]), `picture at ${picture.rect}`);
  assert.ok(near(placed(), [200, 100, 0], 0.01), `placed ${placed()}`);
  // the first row of the image on top: red over 180 by 30 points, blue under it
  assert.ok(count([110, 110, 290, 140], red) > 4800);
  assert.ok(count([110, 160, 290, 190], blue) > 4800);

  // a quarter turn clockwise about its middle puts its top on the right
  engine.change({ op: 'turn', page: 0, ref: picture.ref, angle: 90 });
  assert.ok(near(only('Stamp').rect, [150, 50, 250, 250]), `turned ${only('Stamp').rect}`);
  assert.ok(near(placed(), [200, 100, 90], 0.01), `placed ${placed()}`);
  assert.ok(count([205, 60, 245, 240], red) > 6400);
  assert.ok(count([155, 60, 195, 240], blue) > 6400);

  // a box half as wide and half as tall makes it half the size, turned as it was
  engine.change({ op: 'move', page: 0, ref: picture.ref, rect: [100, 300, 150, 400] });
  assert.ok(near(only('Stamp').rect, [100, 300, 150, 400]), `moved ${only('Stamp').rect}`);
  assert.ok(near(placed(), [100, 50, 90], 0.01), `placed ${placed()}`);
  engine.undo(false);
  assert.ok(near(only('Stamp').rect, [150, 50, 250, 250]), `undone ${only('Stamp').rect}`);
  engine.undo(true);

  engine.open(engine.save(null, false));
  assert.ok(only('Stamp').editable);
  assert.ok(near(placed(), [100, 50, 90], 0.01), `reopened ${placed()}`);
  assert.ok(count([127, 305, 148, 395], red) > 1700);
});

test('a picture turns with its page', () => {
  engine.open(squaresPdf());
  engine.change({ op: 'image', page: 0, rect: [100, 100, 300, 200], angle: 0, data: redOverBluePng() });
  // turned a quarter clockwise, the A4 page is 842 points wide, and the picture's middle goes from (200, 150) to (842 - 150, 200)
  engine.assemble({ op: 'rotate', pages: [0] });
  assert.ok(near(only('Stamp').rect, [642, 100, 742, 300]), `on the turned page ${only('Stamp').rect}`);
  assert.ok(near(placed(), [200, 100, 90], 0.01), `placed ${placed()}`);
  assert.ok(count([697, 110, 737, 290], red) > 6400);
  engine.undo(false);
  assert.ok(near(placed(), [200, 100, 0], 0.01), `undone ${placed()}`);
});

test('a picture cut and put in again shows the same image; one whose image an undo took is refused, and the same file makes it anew', () => {
  engine.open(squaresPdf());
  engine.change({ op: 'image', page: 0, rect: [100, 100, 300, 200], angle: 30, data: redOverBluePng() });
  const { ref, picture } = only('Stamp');
  const { source } = picture!;
  assert.ok(near(placed(), [200, 100, 30], 0.01), `placed ${placed()}`);
  engine.change({ op: 'delete', page: 0, ref });
  assert.equal(annots().length, 0);
  // the viewer keeps the image's number, its size and its turn, and puts it in on the page it shows
  const again: Change = { op: 'image', page: 1, rect: [500, 100, 700, 200], angle: 30, source };
  engine.change(again);
  assert.equal(only('Stamp', 1).picture!.source, source);
  assert.ok(near(placed(1), [200, 100, 30], 0.01), `put in again ${placed(1)}`);
  // back past the picture's making, its image is out of the document, and the same bytes put in again make a new one
  for (let i = 0; i < 3; i++) engine.undo(false);
  assert.throws(() => engine.change(again), /no image/);
  assert.equal(annots(1).length, 0);
  engine.change({ op: 'image', page: 1, rect: [500, 100, 700, 200], angle: 30, data: redOverBluePng() });
  assert.notEqual(only('Stamp', 1).picture!.source, source);
  // the red half, whose middle the turn of 30° clockwise about (600, 150) puts at (612, 128)
  assert.ok(count([597, 118, 627, 138], red, 1) > 500);
});

/** Draws pen lines on the first page: red and 3 points wide, unless `more` says otherwise. */
const draw = (strokes: Point[][], more: Partial<Extract<Change, { op: 'ink' }>> = {}) =>
  engine.change({ op: 'ink', page: 0, strokes, color: RED, width: 3, opacity: 1, ...more });
/** A pen line from 100 to 300 points from the left at height `y`, bent 20 points down in the middle. */
const bent = (y: number): Point[] => [
  [100, y],
  [200, y + 20],
  [300, y],
];

test('pen lines make a drawing that later lines join, one undo step each, and the marker lets the page through', () => {
  engine.open(bookletPdf(3));
  const made = draw([bent(500)]);
  const drawing = only('Ink');
  assert.equal(made.ref, drawing.ref);
  assert.deepEqual([drawing.strokes, drawing.width, drawing.drag], [1, 3, 'stretch']);
  assert.ok(near(drawing.color!, RED, 0.01));
  const first = count([100, 490, 300, 530], red);
  assert.ok(first > 200, `red pixels ${first}`);

  assert.equal(draw([bent(600)], { ref: drawing.ref }).ref, drawing.ref);
  assert.equal(only('Ink').strokes, 2);
  assert.ok(count([100, 590, 300, 630], red) > 200);
  engine.undo(false);
  assert.equal(only('Ink').strokes, 1);
  assert.equal(count([100, 590, 300, 630], red), 0);

  // under the text, where the page is white: a see-through green, not the swatch's own
  draw([bent(720)], { color: GREEN, width: 12, opacity: 0.35 });
  const light = (r: number, g: number) => g > 220 && r > 150 && r < 215;
  const marked = count([100, 710, 300, 750], light);
  assert.ok(marked > 1000, `light green pixels ${marked}`);
});

test('the eraser takes whole lines or the part it passes over, and a drawing it empties goes', () => {
  engine.open(bookletPdf(3));
  draw([
    [[100, 700], [300, 700]],
    [[100, 740], [300, 740]],
  ]);
  // down through the first line only, taking what it passes over
  engine.change({ op: 'erase', page: 0, path: [[200, 690], [200, 710]], radius: 6, part: true });
  assert.equal(only('Ink').strokes, 3);
  assert.equal(count([196, 695, 204, 705], red), 0);
  assert.ok(count([100, 695, 180, 705], red) > 100);
  // a touch anywhere on the second line takes it whole
  engine.change({ op: 'erase', page: 0, path: [[150, 740]], radius: 2, part: false });
  assert.equal(only('Ink').strokes, 2);
  assert.equal(count([100, 735, 300, 745], red), 0);
  // the rest goes, and the drawing with it
  engine.change({ op: 'erase', page: 0, path: [[100, 700], [300, 700]], radius: 2, part: false });
  assert.equal(annots().length, 0);
  engine.undo(false);
  assert.equal(only('Ink').strokes, 2);
});

test('a drawing another program saved is moved, thickened, added to and erased', () => {
  engine.open(inkedPdf());
  const drawing = only('Ink');
  assert.ok(drawing.editable);
  assert.deepEqual([drawing.strokes, drawing.width], [2, 3]);
  const { ref, rect } = drawing;
  // 150 points to the right
  const to: Rect = [rect[0] + 150, rect[1], rect[2] + 150, rect[3]];
  engine.change({ op: 'move', page: 0, ref, rect: to });
  assert.ok(near(only('Ink').rect, to, 1.5), `${only('Ink').rect} vs ${to}`);
  assert.equal(count([100, 690, 240, 750], red), 0);
  const thin = count([250, 690, 450, 750], red);
  assert.ok(thin > 200, `red pixels ${thin}`);
  engine.change({ op: 'width', page: 0, ref, width: 12 });
  const thick = count([250, 690, 450, 750], red);
  assert.ok(thick > thin * 2, `red pixels ${thick}, before ${thin}`);
  // a line added to it takes its color and width
  draw([[[250, 760], [450, 760]]], { ref, color: BLUE, width: 1 });
  assert.deepEqual([only('Ink').strokes, only('Ink').width], [3, 12]);
  assert.equal(count([250, 750, 450, 770], blue), 0);
  engine.change({ op: 'erase', page: 0, path: [[350, 690], [350, 770]], radius: 2, part: false });
  assert.equal(annots().length, 0);
});

test('a drawing turns about its middle as one undo step and stays turned in the saved file; a text box does not turn', () => {
  engine.open(bookletPdf(3));
  // from the top left to the bottom right of a box 150 by 100 points about (375, 650)
  draw([[[300, 600], [450, 700]]]);
  const { ref, lines } = only('Ink');
  // what lies on the page gives its lines, near which a press in 보기 picks it, and the list of annotations goes without them
  assert.deepEqual(lines, [[[300, 600], [450, 700]]]);
  assert.equal(engine.list()[0][0].lines, undefined);
  // a quarter turn clockwise: from the top right to the bottom left of a box 100 by 150 points about the same middle
  engine.change({ op: 'turn', page: 0, ref, angle: 90 });
  const turned = () => only('Ink').lines!.flat(2);
  assert.ok(near(turned(), [425, 575, 325, 725], 0.5), `turned ${turned()}`);
  assert.ok(count([412, 575, 440, 595], red) > 30);
  assert.equal(count([295, 595, 330, 620], red), 0);
  engine.undo(false);
  assert.ok(near(turned(), [300, 600, 450, 700], 0.5), `undone ${turned()}`);
  engine.undo(true);
  engine.open(engine.save(null, false));
  assert.ok(near(turned(), [425, 575, 325, 725], 0.5), `reopened ${turned()}`);
  engine.change({ op: 'text', page: 0, rect: [72, 300, 200, 320], color: BLUE, size: 12, contents: 'box' });
  assert.throws(() => engine.change({ op: 'turn', page: 0, ref: only('FreeText').ref, angle: 90 }), /not a picture or a drawing/);
});

test('a drawing of 연필 from an earlier version gets its grain again with every change', () => {
  engine.open(pencilPdf());
  const { ref, rect } = only('Ink');
  assert.deepEqual(grained(engine.snapshot()), [false]);
  const changes: Change[] = [
    { op: 'move', page: 0, ref, rect: [rect[0] + 50, rect[1], rect[2] + 50, rect[3]] },
    { op: 'color', page: 0, ref, color: BLUE },
    { op: 'width', page: 0, ref, width: 4 },
    { op: 'turn', page: 0, ref, angle: 30 },
    { op: 'erase', page: 0, path: [[250, 690], [250, 710]], radius: 6, part: true },
  ];
  for (const change of changes) {
    engine.change(change);
    assert.deepEqual(grained(engine.snapshot()), [true], change.op);
  }
  assert.equal(only('Ink').strokes, 2);
});

for (const pen of ['pencil', 'fountain'] as const) {
  test(`a drawing of the ${pen} of Hossam Viewer for Android keeps its look as it changes`, () => {
    engine.open(androidPenPdf(pen));
    const { ref, rect } = only('Ink');
    /** Pixels like `test` around a level line at `y`, from 110 to 190 and `dx` more; plain, 2 points thick, it has 160. */
    const thick = (y: number, dx = 0, test = red) => count([110 + dx, y - 10, 190 + dx, y + 10], test);
    assert.ok(thick(700) > 850 && thick(740) > 850, `as opened ${thick(700)} ${thick(740)}`);

    engine.change({ op: 'move', page: 0, ref, rect: [rect[0] + 200, rect[1] - 40, rect[2] + 200, rect[3] - 40] });
    assert.ok(thick(660, 200) > 850 && thick(700, 200) > 850 && thick(700) === 0, `moved ${thick(660, 200)} ${thick(700, 200)}`);
    engine.change({ op: 'move', page: 0, ref, rect });
    assert.ok(near(only('Ink').rect, rect), `back at ${only('Ink').rect}`);

    engine.change({ op: 'color', page: 0, ref, color: BLUE });
    assert.ok(thick(700, 0, blue) > 850 && thick(740, 0, blue) > 850 && thick(700) === 0, `blue ${thick(700, 0, blue)}`);

    // the part the eraser passed over is gone, the pieces of that line are plain, and the other line is as it was
    engine.change({ op: 'erase', page: 0, path: [[200, 690], [200, 710]], radius: 6, part: true });
    assert.equal(only('Ink').strokes, 3);
    assert.ok(thick(700, 0, blue) > 100 && thick(700, 0, blue) < 300, `pieces ${thick(700, 0, blue)}`);
    assert.ok(thick(740, 0, blue) > 850, `the other line ${thick(740, 0, blue)}`);
    engine.change({ op: 'erase', page: 0, path: [[150, 690], [150, 710]], radius: 6, part: false });
    assert.ok(thick(700, 0, blue) === 0 && thick(740, 0, blue) > 850, `a line left ${thick(740, 0, blue)}`);
    assert.equal(only('Ink').strokes, 2);
    assert.equal(penStrokes(engine.snapshot()), 2);
    for (let i = 0; i < 2; i++) engine.undo(false);
    assert.ok(thick(700, 0, blue) > 850, `taken back ${thick(700, 0, blue)}`);

    engine.change({ op: 'turn', page: 0, ref, angle: 90 });
    const [x0, y0, x1, y1] = only('Ink').rect;
    assert.ok(y1 - y0 > 200 && x1 - x0 < 60, `turned ${x1 - x0}×${y1 - y0}`);
    assert.ok(count([x0, 660, x1, 740], blue) > 1700, `turned ${count([x0, 660, x1, 740], blue)}`);
    // and what is saved opens the same
    engine.open(engine.snapshot().slice() as Uint8Array<ArrayBuffer>);
    assert.ok(count([x0, 660, x1, 740], blue) > 1700);
  });
}

// PDFKit (맥 미리보기) draws the colors of an appearance without resources in gray
test('every annotation the engine draws, new or changed, has resources in its appearance', () => {
  engine.open(bookletPdf(3));
  const { rects } = engine.select(0, [72, 146], [72, 146], 'lines');
  for (const kind of ['Highlight', 'Underline', 'StrikeOut'] as const) engine.change({ op: 'mark', page: 0, kind, rects, color: RED });
  engine.change({ op: 'note', page: 0, at: [500, 100], color: YELLOW, contents: '메모' });
  engine.change({ op: 'text', page: 0, rect: [72, 600, 300, 640], color: BLUE, size: 12, contents: 'XG 상자' });
  for (const kind of ['Square', 'Circle', 'Line'] as const) engine.change({ op: 'shape', page: 0, kind, from: [100, 450], to: [200, 500], color: GREEN });
  const pen = draw([bent(300)]).ref!;
  draw([bent(350)], { opacity: 0.4, width: 12 });
  engine.change({ op: 'image', page: 0, rect: [350, 400, 450, 450], angle: 0, data: redOverBluePng() });
  assert.deepEqual(withoutResources(engine.save(null, false)), []);

  // mupdf draws a changed one anew
  engine.change({ op: 'color', page: 0, ref: only('Square').ref, color: RED });
  engine.change({ op: 'move', page: 0, ref: only('Circle').ref, rect: [100, 520, 200, 570] });
  engine.change({ op: 'contents', page: 0, ref: only('Text').ref, contents: '다시 쓴 메모' });
  engine.change({ op: 'width', page: 0, ref: pen, width: 5 });
  engine.change({ op: 'turn', page: 0, ref: pen, angle: 30 });
  assert.deepEqual(withoutResources(engine.save(null, false)), []);
});

test('form fields are listed, filled in Korean, checked, picked and taken back', () => {
  engine.open(formPdf());
  const fields = () => Object.fromEntries(engine.overlay(0).fields.map((field) => [field.label, field]));
  const before = engine.overlay(0).fields;
  // the read-only field and the signature field are left out
  assert.deepEqual(
    before.map(({ kind, label }) => [kind, label]),
    [
      ['text', 'Applicant name'],
      ['text', 'phone'],
      ['combobox', 'plot'],
      ['checkbox', 'agree'],
      ['radiobutton', 'size'],
      ['radiobutton', 'size'],
    ],
  );
  const name = fields()['Applicant name'];
  assert.equal(name.value, 'Kim');
  assert.equal(name.size, 12);
  assert.equal(fields().phone.maxLength, 13);
  assert.deepEqual(fields().plot.options, ['A-1', 'B-12', 'C-3']);

  // find cannot tell whether the field was drawn again, as mupdf's page text leaves fields out
  const inked = () => count(name.rect, ink);
  const kim = inked();
  engine.change({ op: 'field', page: 0, ref: name.ref, value: '김예시' });
  assert.equal(fields()['Applicant name'].value, '김예시');
  const korean = inked();
  assert.ok(korean > kim, `field ink ${korean}, with "Kim" ${kim}`);

  engine.change({ op: 'field', page: 0, ref: fields().plot.ref, value: [1] });
  assert.deepEqual(fields().plot.picked, [1]);
  engine.change({ op: 'toggle', page: 0, ref: fields().agree.ref });
  assert.ok(fields().agree.on);

  const [small, large] = before.filter((field) => field.kind === 'radiobutton');
  const radios = () => engine.overlay(0).fields.filter((field) => field.kind === 'radiobutton').map((field) => field.on);
  engine.change({ op: 'toggle', page: 0, ref: small.ref });
  assert.deepEqual(radios(), [true, false]);
  engine.change({ op: 'toggle', page: 0, ref: large.ref });
  assert.deepEqual(radios(), [false, true]);

  engine.undo(false);
  assert.deepEqual(radios(), [true, false]);
  // back past the first radio button, the check box and the plot; the name stays
  engine.undo(false);
  engine.undo(false);
  engine.undo(false);
  assert.ok(!fields().agree.on);
  assert.deepEqual(fields().plot.picked, [0]);
  assert.equal(fields()['Applicant name'].value, '김예시');

  // the Korean font's widths close up the digits and spaces among Korean in a field too
  engine.change({ op: 'field', page: 0, ref: name.ref, value: '마사토 3 : 상토 7' });
  assert.ok(inked() > kim);
  assert.equal(count([195, name.rect[1], name.rect[2], name.rect[3]], ink), 0);
});

test('a document that denies annotating refuses marks until the owner password lifts it', () => {
  engine.open(lockedPdf());
  engine.password('user');
  const mark: Change = { op: 'mark', page: 0, kind: 'Underline', rects: [[72, 140, 300, 152]], color: RED };
  assert.throws(() => engine.change(mark), /not allowed/);
  assert.throws(() => engine.change({ op: 'turn', page: 0, ref: 1, angle: 90 }), /not allowed/);
  assert.equal(annots().length, 0);
  engine.unlock('owner');
  engine.change(mark);
  assert.equal(only('Underline').kind, 'Underline');
});

test('a list keeps the value of the option picked, not what it shows, and takes several where it lets', () => {
  engine.open(choicesPdf());
  const fields = () => Object.fromEntries(engine.overlay(0).fields.map((field) => [field.label, field]));
  const { city, crop, days, bed } = fields();
  assert.deepEqual([city.options, city.picked, city.multiple], [['Seoul', 'Busan', 'Daegu'], [0], false]);
  // earlier versions kept what the option shows
  assert.deepEqual([crop.picked, crop.multiple], [[1], false]);
  assert.deepEqual([days.picked, days.multiple], [[0, 2], true]);

  const picked = (r: number, g: number, b: number) => b > r + 40 && b > 200 && g > 170;
  const rows = () => [0, 1, 2].map((row) => count([112, 40 + row * 15, 198, 54 + row * 15], picked) > 400);
  engine.change({ op: 'field', page: 0, ref: city.ref, value: [1] });
  engine.change({ op: 'field', page: 0, ref: days.ref, value: [1, 2] });
  engine.change({ op: 'field', page: 0, ref: bed.ref, value: [2] });
  assert.deepEqual(rows(), [false, true, true]);
  // the field is on the second page too
  assert.equal(engine.overlay(1).fields[0].picked[0], 1);
  assert.throws(() => engine.change({ op: 'field', page: 0, ref: city.ref, value: [0, 1] }));
  assert.throws(() => engine.change({ op: 'field', page: 0, ref: city.ref, value: [3] }));

  const file = engine.save(null, false);
  assert.deepEqual(keptValues(file), { city: '(b)', crop: '(Lettuce)', days: '[(tue)(wed)]', bed: '(3)' });
  // what the page draws is what the option shows, on every page the field is on
  assert.deepEqual(drawnFields(file, 'city'), ['Busan', 'Busan']);
  engine.open(file);
  assert.deepEqual([fields().city.picked, fields().days.picked, fields().bed.picked], [[1], [1, 2], [2]]);
  engine.change({ op: 'field', page: 0, ref: fields().days.ref, value: [] });
  assert.deepEqual(fields().days.picked, []);
  assert.deepEqual(rows(), [false, false, false]);
  engine.undo(false);
  assert.deepEqual(fields().days.picked, [1, 2]);
});

test('a field on several pages is filled in and drawn on each of them, and taken back there too', () => {
  engine.open(repeatedPdf());
  const [name] = engine.overlay(0).fields;
  assert.deepEqual(engine.change({ op: 'field', page: 0, ref: name.ref, value: 'Lee' }).pages, [0, 2]);
  assert.deepEqual(drawnFields(engine.save(null, false), 'name'), ['Lee', 'Lee']);
  assert.deepEqual(engine.undo(false).pages, [0, 2]);
  assert.deepEqual(engine.overlay(2).fields[0].value, 'Kim');
});
