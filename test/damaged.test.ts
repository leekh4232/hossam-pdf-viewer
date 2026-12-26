// Saving a damaged PDF: mupdf repairs one when it first reads an object that
// is not where the file says, which used to drop the changes made until then,
// in the open document or in the copy a save writes. Each way of writing the
// document must hold the changes, or throw.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as mupdf from 'mupdf';
import type { Change, Color, Lock } from '../src/shared/protocol.ts';
import * as engine from '../src/worker/engine.ts';
import { bookletPdf, formPdf, lockedPdf, misplaced } from './fixtures.ts';

after(() => engine.close());

const RED: Color = [1, 0.23, 0.19];
const NOTE: Change = { op: 'note', page: 0, at: [400, 300], color: RED, contents: 'Water twice a week' };
const INK: Change = { op: 'ink', page: 1, strokes: [[[100, 700], [300, 700]]], color: RED, width: 2, opacity: 1 };
const SHAPE: Change = { op: 'shape', page: 2, kind: 'Square', from: [100, 300], to: [300, 400], color: RED };
const LOCK: Lock = { user: 'new', owner: 'boss', allow: ['print'] };
/** What the three changes leave on the pages of the booklet, without the links of its first page. */
const CHANGED = [['Text'], ['Ink'], ['Square']];

const booklet = bookletPdf(3);
const objects = (bytes: Uint8Array) => {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return Array.from({ length: doc.countObjects() - 1 }, (_, i) => i + 1);
  } finally {
    doc.destroy();
  }
};

/** Opens bytes the engine wrote with mupdf alone, and lets go of them after `look`. */
function reopened<T>(bytes: Uint8Array, look: (doc: mupdf.PDFDocument) => T, password = ''): T {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    assert.ok(doc.authenticatePassword(password), 'the password opens it');
    return look(doc);
  } finally {
    doc.destroy();
  }
}

/** The kinds of annotations on each page. */
const kinds = (doc: mupdf.PDFDocument) => Array.from({ length: doc.countPages() }, (_, i) => doc.loadPage(i).getAnnotations().map((annot) => annot.getType()));
/** The first line of each page. */
const titles = (doc: mupdf.PDFDocument) => Array.from({ length: doc.countPages() }, (_, i) => doc.loadPage(i).toStructuredText('').asText().split('\n')[0]);

/** Reads everything the viewer shows, which finds the damage in the open document. */
function lookThrough(pages: number): void {
  for (let i = 0; i < pages; i++) {
    engine.render(i, 0.1);
    engine.links(i);
  }
  engine.outline();
}

test('notes, drawings and shapes stay through every way of writing a damaged file, whichever object is misplaced', () => {
  for (const n of objects(booklet)) {
    assert.ok(engine.open(misplaced(booklet, n)).ok);
    for (const change of [NOTE, INK, SHAPE]) engine.change(change);
    lookThrough(3);
    const label = `object ${n}`;
    assert.deepEqual(engine.list().map((page) => page.map(({ kind }) => kind)), CHANGED, `${label}, the open document`);
    assert.deepEqual(reopened(engine.save(LOCK, false), kinds, 'new'), CHANGED, `${label}, saved with a password`);
    assert.deepEqual(reopened(engine.snapshot(), kinds), CHANGED, `${label}, kept in the browser`);
    assert.deepEqual(reopened(engine.compress(), kinds), CHANGED, `${label}, made smaller`);
    assert.deepEqual(reopened(engine.extract([2, 0]), kinds), [CHANGED[2], CHANGED[0]], `${label}, extracted`);
    assert.deepEqual(reopened(engine.save(null, true), kinds), [[], [], []], `${label}, flattened`);
    const bytes = engine.save(null, false);
    assert.deepEqual(reopened(bytes, kinds), CHANGED, `${label}, saved`);
    // saved again over what was written, and undone
    assert.equal(engine.commit(bytes).history.dirty, false);
    assert.equal(engine.undo(false).history.dirty, true);
    assert.deepEqual(reopened(engine.save(null, false), kinds), [['Text'], ['Ink'], []], `${label}, undone and saved again`);
  }
});

test('a note stays while the damage lies on a page read only after it, by turning to it, by find or by the small pages', () => {
  const file = bookletPdf(30);
  const doc = new mupdf.PDFDocument(file);
  const contents = doc.findPage(24).get('Contents').asIndirect();
  doc.destroy();
  const looks: Record<string, () => void> = {
    turning: () => Array.from({ length: 27 }, (_, i) => engine.render(i, 1)),
    find: () => Array.from({ length: 30 }, (_, i) => engine.find(i, 'soil', { matchCase: false, wholeWord: false })),
    'small pages': () => Array.from({ length: 30 }, (_, i) => engine.render(i, 0.2)),
    nothing: () => {},
  };
  for (const [name, look] of Object.entries(looks)) {
    engine.open(misplaced(file, contents));
    engine.change(NOTE);
    look();
    assert.equal(engine.overlay(0).annots.length, 1, `${name}, the open document`);
    assert.deepEqual(reopened(engine.save(null, false), kinds)[0], ['Text'], `${name}, saved`);
    assert.equal(engine.undo(false).history.undo, false, name);
    assert.equal(engine.overlay(0).annots.length, 0, `${name}, undone`);
  }
});

test('page changes stay in a damaged file, and a damaged file goes whole into another', () => {
  for (const n of objects(booklet)) {
    const file = misplaced(booklet, n);
    engine.open(file);
    engine.assemble({ op: 'move', pages: [2], to: 0 });
    engine.assemble({ op: 'delete', pages: [1] });
    engine.assemble({ op: 'blank', at: 2 });
    engine.assemble({ op: 'rotate', pages: [1] });
    lookThrough(3);
    const moved = ['Watering', 'Soil and compost', ''];
    for (const bytes of [engine.save(null, false), engine.compress()]) {
      reopened(bytes, (doc) => {
        assert.deepEqual(titles(doc), moved, `object ${n}`);
        assert.equal(doc.findPage(1).get('Rotate').asNumber(), 90, `object ${n}`);
      });
    }
    assert.ok(engine.insert(1, file, '').ok);
    assert.deepEqual(reopened(engine.save(null, false), titles), ['Watering', 'Urban Garden Guide', 'Soil and compost', 'Watering', 'Soil and compost', ''], `object ${n}, inserted`);
  }
});

test('form values and text boxes stay in a damaged file', () => {
  const form = formPdf();
  for (const n of objects(form)) {
    engine.open(misplaced(form, n));
    const phone = engine.overlay(0).fields.find((field) => field.label === 'phone');
    assert.ok(phone, `object ${n}`);
    engine.change({ op: 'field', page: 0, ref: phone.ref, value: '010-1234-5678' });
    engine.change({ op: 'text', page: 0, rect: [100, 600, 300, 620], contents: 'Hello', size: 14, color: RED });
    lookThrough(1);
    reopened(engine.save(null, false), (doc) => {
      const page = doc.loadPage(0);
      assert.ok(page.getWidgets().some((widget) => widget.getValue() === '010-1234-5678'), `object ${n}, the value`);
      assert.deepEqual(page.getAnnotations().map((annot) => annot.getContents()), ['Hello'], `object ${n}, the text box`);
    });
  }
});

test('a damaged locked file keeps its changes, passwords and limits', () => {
  for (const method of ['aes-256', 'rc4-128']) {
    const locked = lockedPdf(method);
    for (const n of objects(booklet)) {
      assert.deepEqual(engine.open(misplaced(locked, n)), { ok: false, reason: 'password' });
      assert.ok(engine.password('user').ok);
      assert.ok(engine.unlock('wrong').denied.length > 0);
      engine.unlock('owner');
      engine.change(NOTE);
      lookThrough(3);
      reopened(
        engine.save(null, false),
        (doc) => {
          assert.deepEqual(kinds(doc)[0], ['Text'], `${method}, object ${n}`);
          assert.equal(titles(doc)[0], 'Urban Garden Guide');
          assert.equal(doc.hasPermission('print'), false);
        },
        'user',
      );
    }
  }
});

test('a large file is saved whole, damaged or not', () => {
  const large = bookletPdf(1500);
  for (const file of [large, misplaced(large, 5000)]) {
    engine.open(file);
    engine.change(NOTE);
    engine.change({ ...NOTE, page: 1499 });
    reopened(engine.save(null, false), (doc) => {
      assert.equal(doc.countPages(), 1500);
      for (const index of [0, 1499]) assert.deepEqual(doc.loadPage(index).getAnnotations().map((annot) => annot.getContents()), ['Water twice a week']);
    });
  }
});

test('a sound file keeps an outline and links that lead each to the next, however long', () => {
  const pages = 600;
  const doc = new mupdf.PDFDocument(bookletPdf(pages));
  for (let i = 0; i + 1 < pages; i++) doc.findPage(i).put('Annots', [{ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], Dest: [doc.findPage(i + 1), 'Fit'] }]);
  const file = doc.saveToBuffer('').asUint8Array().slice();
  doc.destroy();
  engine.open(file);
  const outline = engine.outline();
  assert.equal(outline[0].children.length, pages - 1);
  engine.change(NOTE);
  for (const bytes of [engine.save(null, false), engine.compress()]) {
    engine.open(bytes);
    assert.deepEqual(engine.outline(), outline);
    for (const index of [0, 300, pages - 2]) assert.equal(engine.links(index)[0].target?.page, index + 1);
    assert.equal(engine.overlay(0).annots.length, 1);
    engine.open(file);
    engine.change(NOTE);
  }
});

test('a file of ten thousand objects in a chain is made smaller too', () => {
  const doc = new mupdf.PDFDocument(booklet);
  let last: mupdf.PDFObject | null = null;
  for (let i = 0; i < 10_000; i++) last = doc.addObject({ N: i, Next: last });
  doc.getTrailer().get('Root').put('Chain', last!);
  const file = doc.saveToBuffer('').asUint8Array().slice();
  doc.destroy();
  engine.open(file);
  engine.change(NOTE);
  const smaller = engine.compress();
  assert.ok(smaller.length < file.length);
  for (const bytes of [smaller, engine.save(null, false)]) {
    reopened(bytes, (doc) => {
      let count = 0;
      for (let obj = doc.getTrailer().get('Root').get('Chain'); obj.isDictionary(); obj = obj.get('Next')) count++;
      assert.equal(count, 10_000);
      assert.deepEqual(doc.loadPage(0).getAnnotations().map((annot) => annot.getContents()), ['Water twice a week']);
    });
  }
});

test('a file that leads to objects it does not have, or is cut short, keeps its changes', () => {
  const doc = new mupdf.PDFDocument(booklet);
  doc.findPage(0).put('Gone', doc.newIndirect(99999));
  const dangling = doc.saveToBuffer('').asUint8Array().slice();
  doc.destroy();
  assert.match(Buffer.from(dangling).toString('latin1'), /99999 0 R/);
  for (const file of [dangling, booklet.slice(0, booklet.length * 0.8)]) {
    assert.ok(engine.open(file).ok);
    engine.change(NOTE);
    for (const way of [() => engine.save(null, false), engine.snapshot, engine.compress, () => engine.extract([0])]) assert.deepEqual(reopened(way(), kinds)[0], ['Text']);
  }
});

test('bytes without the changes are never handed over, and the changes stay unsaved', (t) => {
  engine.open(booklet);
  engine.change(NOTE);
  /** Has mupdf write `bytes` whatever it is asked to save. */
  const writes = (bytes: Uint8Array) => t.mock.method(mupdf.PDFDocument.prototype, 'saveToBuffer', () => new mupdf.Buffer(bytes));
  const ways = { save: () => engine.save(null, false), lock: () => engine.save(LOCK, false), snapshot: engine.snapshot, compress: engine.compress, extract: () => engine.extract([0]) };
  for (const wrong of [booklet, new Uint8Array(0), booklet.slice(0, 900)]) {
    const mock = writes(wrong);
    for (const [name, way] of Object.entries(ways)) assert.throws(way, name);
    mock.mock.restore();
  }
  assert.throws(() => engine.commit(booklet), 'there is no save to take');
  assert.deepEqual(engine.unsaved(), { steps: ['note 0'], passwords: false, signed: false });
  assert.deepEqual(reopened(engine.save(null, false), kinds)[0], ['Text']);
});
