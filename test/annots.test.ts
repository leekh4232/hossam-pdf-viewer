// Annotations, form fields and the undo history: what the engine makes, how
// the page then looks, and what it refuses. Places are in points from the top
// left of the page, as the viewer gives them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import type { Annot, Change, Color, Rect } from '../src/shared/protocol.ts';
import * as engine from '../src/worker/engine.ts';
import { annotatedPdf, bookletPdf, formPdf, lockedPdf } from './fixtures.ts';

// as the worker does
engine.useKoreanFont(readFileSync(new URL('../static/fonts/NanumGothic-Regular.ttf', import.meta.url)));
after(() => engine.close());

const YELLOW: Color = [1, 0.84, 0.04];
const BLUE: Color = [0.04, 0.52, 1];
const RED: Color = [1, 0.42, 0.42];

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

  engine.change({ op: 'shape', page: 0, kind: 'Square', from: [300, 500], to: [200, 450], color: BLUE });
  engine.change({ op: 'shape', page: 0, kind: 'Line', from: [100, 700], to: [250, 760], color: RED });
  assert.ok(near(only('Square').rect, [200, 450, 300, 500], 2), `square ${only('Square').rect}`);
  assert.equal(only('Square').drag, 'stretch');
  const line = only('Line');
  assert.ok(line.rect[0] <= 100 && line.rect[2] >= 250 && line.rect[1] <= 700 && line.rect[3] >= 760, `line ${line.rect}`);
});

test('an annotation moves, changes color and text, and goes', () => {
  engine.open(bookletPdf(3));
  engine.change({ op: 'shape', page: 0, kind: 'Square', from: [100, 400], to: [200, 450], color: BLUE });
  const { ref, rect: before } = only('Square');
  // twice as wide, 50 points lower
  const to: Rect = [before[0], before[1] + 50, before[0] + (before[2] - before[0]) * 2, before[3] + 50];
  engine.change({ op: 'move', page: 0, ref, rect: to });
  assert.ok(near(only('Square').rect, to, 1.5), `${only('Square').rect} vs ${to}`);
  engine.change({ op: 'color', page: 0, ref, color: RED });
  assert.ok(near(only('Square').color!, RED, 0.01));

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

  engine.change({ op: 'field', page: 0, ref: fields().plot.ref, value: 'B-12' });
  assert.equal(fields().plot.value, 'B-12');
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
  assert.equal(fields().plot.value, 'A-1');
  assert.equal(fields()['Applicant name'].value, '김예시');
});

test('a document that denies annotating refuses marks until the owner password lifts it', () => {
  engine.open(lockedPdf());
  engine.password('user');
  const mark: Change = { op: 'mark', page: 0, kind: 'Underline', rects: [[72, 140, 300, 152]], color: RED };
  assert.throws(() => engine.change(mark), /not allowed/);
  assert.equal(annots().length, 0);
  engine.unlock('owner');
  engine.change(mark);
  assert.equal(only('Underline').kind, 'Underline');
});
