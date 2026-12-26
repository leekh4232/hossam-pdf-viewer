// Saving (stage 7): a save is a copy of the file the document came from, the
// history counts from a save once it is written, a file's passwords stay,
// change or come off only as its owner says, and what the save, print and
// bookmark parts of the viewer read from the engine.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as mupdf from 'mupdf';
import { fingerprint, mergeMarks } from '../src/shared/kept.ts';
import { GRANTS, type Change, type Color, type FileLock, type Lock, type Locks } from '../src/shared/protocol.ts';
import { pageRange, printScale, rangeText } from '../src/viewer/print.ts';
import { ago, changesOf, lockChoices, sizeLabel } from '../src/viewer/save.ts';
import * as engine from '../src/worker/engine.ts';
import { bookletPdf, lockedPdf, saved, signedPdf } from './fixtures.ts';

after(() => engine.close());

const YELLOW: Color = [1, 0.84, 0.04];
const RED: Color = [1, 0.23, 0.19];
const NOTE: Change = { op: 'note', page: 0, at: [400, 300], color: YELLOW, contents: 'Water twice a week' };
const SHAPE: Change = { op: 'shape', page: 0, kind: 'Square', from: [100, 300], to: [300, 400], color: RED };
/** Locked with an open password, its maker allowing everything: every permission bit (3900). */
const OPEN_ALL = 'encrypt=aes-256,user-password=user,owner-password=owner,permissions=3900';
/** What lockedPdf() grants without the owner password: filling forms (and accessibility, which no grant names). */
const FORMS_ONLY: FileLock = { encrypted: true, open: true, allow: ['form'] };
const UNLOCKED: FileLock = { encrypted: false, open: false, allow: GRANTS };
const CLEAN = { undo: false, redo: false, dirty: false };

/** Opens bytes the engine saved with mupdf alone; `password` unlocks a locked one. */
function reopen(bytes: Uint8Array, password = ''): mupdf.PDFDocument {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF();
  assert.ok(doc, 'a PDF');
  if (password) assert.ok(doc.authenticatePassword(password), 'the password opens it');
  return doc;
}

/** The kinds of the annotations on page `index`. */
function kinds(doc: mupdf.PDFDocument, index = 0): string[] {
  const page = doc.loadPage(index);
  try {
    const annots = page.getAnnotations();
    const found = annots.map((annot) => annot.getType());
    for (const annot of annots) annot.destroy();
    return found;
  } finally {
    page.destroy();
  }
}

/** How many red pixels the first page has, drawn at one pixel per point. */
function reds(annots = true): number {
  const { pixels } = engine.render(0, 1, annots);
  let n = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 200 && pixels[i + 1] < 120 && pixels[i + 2] < 120) n++;
  return n;
}

/** The booklet with named destinations: 「start」 and 「soil」 in the dictionary of PDF 1.1, 「intro」, 「soil-too」 and 「water」 in a name tree. */
function namedPdf(): Uint8Array<ArrayBuffer> {
  const doc = reopen(bookletPdf(3));
  const page = (index: number) => doc.findPage(index);
  const root = doc.getTrailer().get('Root');
  root.put('Dests', { start: [page(0), 'Fit'], soil: [page(1), 'XYZ', 0, 800, 0] });
  const leaf = doc.addObject({ Names: ['(intro)', [page(0), 'Fit'], '(soil-too)', { D: [page(1), 'Fit'] }, '(water)', [page(2), 'Fit']], Limits: ['(intro)', '(water)'] });
  root.put('Names', { Dests: { Kids: [leaf] } });
  try {
    return saved(doc);
  } finally {
    doc.destroy();
  }
}

test('a save comes from a copy of the file, and once written the history counts from it', () => {
  engine.open(bookletPdf(2));
  assert.deepEqual(engine.change(NOTE).history, { undo: true, redo: false, dirty: true });
  const bytes = engine.save(null, false);
  const doc = reopen(bytes);
  assert.ok(kinds(doc).includes('Text'), 'the note is in the saved file');
  doc.destroy();
  // not written yet: the document still differs from its file
  assert.deepEqual(engine.unsaved(), { steps: ['note 0'], passwords: false, signed: false });
  assert.deepEqual(engine.commit(bytes), { history: { undo: true, redo: false, dirty: false }, lock: UNLOCKED });
  assert.deepEqual(engine.unsaved(), { steps: [], passwords: false, signed: false });
  // the open document itself was not saved, so its undo still takes the note back
  const undone = engine.undo(false);
  assert.deepEqual(undone.history, { undo: false, redo: true, dirty: true });
  assert.ok(!engine.overlay(0).annots.some((annot) => annot.kind === 'Text'));
  assert.deepEqual(engine.undo(true).history, { undo: true, redo: false, dirty: false });
  assert.throws(() => engine.commit(bytes), 'each save is written once');
});

test('a save the document moved on from, or undid, is not where its file is', () => {
  engine.open(bookletPdf(1));
  engine.change(NOTE);
  const first = engine.save(null, false);
  engine.change({ ...NOTE, at: [400, 400] });
  // written now, it holds the first note only
  assert.deepEqual(engine.commit(first).history, { undo: true, redo: false, dirty: true });
  assert.deepEqual(engine.unsaved().steps, ['note 0']);
  assert.equal(engine.undo(false).history.dirty, false, 'one undo leads back to what was written');
  // an undo past the save and a new change: nothing leads back to it
  engine.undo(false);
  assert.equal(engine.change({ ...NOTE, at: [100, 100] }).history.dirty, true);
  assert.deepEqual(engine.unsaved(), { steps: null, passwords: false, signed: false });
  // a save undone before it is written
  const second = engine.save(null, false);
  engine.undo(false);
  engine.change({ ...NOTE, at: [200, 200] });
  assert.equal(engine.commit(second).history.dirty, true);
});

test('a locked file keeps its passwords through a save, and only its owner changes them', () => {
  engine.open(lockedPdf());
  assert.ok(engine.password('user').ok);
  assert.deepEqual(engine.locks(), { file: FORMS_ONLY, next: null, changeable: false });
  assert.throws(() => engine.secure('none'));
  assert.throws(() => engine.save('none', false));
  assert.throws(() => engine.save({ user: '', owner: 'boss', allow: GRANTS }, false));
  assert.throws(() => engine.save(null, true), 'annotating is denied, and so is flattening');
  const doc = reopen(engine.save(null, false), 'user');
  assert.equal(doc.authenticatePassword('user'), 2);
  assert.equal(doc.authenticatePassword('owner') & 4, 4);
  doc.destroy();
  // the owner password lets the passwords change, but not to ones a save could not put on
  engine.unlock('owner');
  assert.equal(engine.locks().changeable, true);
  assert.throws(() => engine.secure({ user: 'new', owner: '', allow: [] }), 'no owner password');
  assert.throws(() => engine.secure({ user: 'a,b', owner: 'boss', allow: [] }), 'a comma');
  assert.equal(engine.locks().next, null, 'nothing refused is set');
});

test('the owner puts new passwords on with the next save, which later saves keep', () => {
  engine.open(lockedPdf());
  assert.ok(engine.password('owner').ok);
  const lock: Lock = { user: 'new', owner: 'boss', allow: ['print', 'copy'] };
  assert.deepEqual(engine.secure(lock), { ...CLEAN, dirty: true });
  assert.deepEqual(engine.locks().next, { encrypted: true, open: true, allow: ['print', 'copy'] });
  assert.deepEqual(engine.unsaved(), { steps: [], passwords: true, signed: false });
  const bytes = engine.save(null, false);
  const doc = reopen(bytes);
  assert.equal(doc.authenticatePassword('user'), 0, 'the old open password no longer opens it');
  assert.equal(doc.authenticatePassword('new'), 2);
  assert.deepEqual(engine.PERMISSIONS.filter((p) => doc.hasPermission(p)), ['print', 'copy']);
  assert.match(doc.getMetaData('encryption') ?? '', /256-bit AES/);
  assert.equal(doc.authenticatePassword('boss') & 4, 4);
  doc.destroy();
  const committed = engine.commit(bytes);
  assert.deepEqual(committed, { history: CLEAN, lock: { encrypted: true, open: true, allow: ['print', 'copy'] } });
  assert.deepEqual(engine.locks(), { file: committed.lock, next: null, changeable: true });
  // the next save starts from the bytes just written, which the new open password opens
  const again = reopen(engine.save(null, false), 'new');
  assert.equal(again.authenticatePassword('boss') & 4, 4);
  again.destroy();
});

test('passwords set while a save is being written wait for the next save', () => {
  engine.open(bookletPdf(1));
  engine.change(NOTE);
  const bytes = engine.save(null, false);
  engine.secure({ user: 'new', owner: 'boss', allow: ['print'] });
  assert.equal(engine.commit(bytes).history.dirty, true);
  assert.deepEqual(engine.unsaved(), { steps: [], passwords: true, signed: false });
  reopen(engine.save(null, false), 'new').destroy();
});

test('bookmarks two windows changed are put together', () => {
  const mark = (page: number, title = `${page}`) => ({ page, title });
  const was = [mark(1), mark(2), mark(3)];
  // added here and there
  assert.deepEqual(mergeMarks(was, [...was, mark(4)], [...was, mark(5)]), [...was, mark(4), mark(5)]);
  // taken away here, and there
  assert.deepEqual(mergeMarks(was, [mark(2), mark(3)], [mark(1), mark(2)]), [mark(2)]);
  // renamed here, there and in both; the order is the one here
  assert.deepEqual(mergeMarks(was, [mark(3), mark(2, 'mine'), mark(1, 'mine')], [mark(1, 'theirs'), mark(2), mark(3, 'theirs')]), [mark(3, 'theirs'), mark(2, 'mine'), mark(1, 'mine')]);
  assert.deepEqual(mergeMarks([], [mark(1)], []), [mark(1)]);
});

test('the owner takes the passwords off with a save', () => {
  engine.open(lockedPdf());
  assert.ok(engine.password('owner').ok);
  assert.deepEqual(engine.secure('none'), { ...CLEAN, dirty: true });
  assert.deepEqual(engine.secure('keep'), CLEAN, 'keeping them again leaves nothing to save');
  engine.secure('none');
  assert.deepEqual(engine.locks().next, UNLOCKED);
  const bytes = engine.save(null, false);
  const doc = reopen(bytes);
  assert.ok(!doc.needsPassword());
  assert.ok(engine.PERMISSIONS.every((p) => doc.hasPermission(p)));
  doc.destroy();
  assert.deepEqual(engine.commit(bytes).lock, UNLOCKED);
  const again = reopen(engine.save(null, false));
  assert.ok(!again.needsPassword(), 'saved without passwords, it stays without them');
  again.destroy();
});

test('flattening draws the annotations into the pages of a copy, which the document does not go by', () => {
  engine.open(bookletPdf(1));
  engine.change(SHAPE);
  const flat = engine.save(null, true);
  assert.throws(() => engine.commit(flat), 'a flattened copy is not the file');
  assert.ok(engine.overlay(0).annots.some((annot) => annot.kind === 'Square'), 'the document keeps its annotation');
  const doc = reopen(flat);
  assert.ok(!kinds(doc).includes('Square'));
  doc.destroy();
  engine.open(flat);
  assert.ok(reds(false) > 100, `red pixels of the page itself: ${reds(false)}`);
});

test('a page drawn without its annotations, as for printing without them, leaves them out', () => {
  engine.open(bookletPdf(1));
  engine.change(SHAPE);
  assert.ok(reds() > 100, `red pixels: ${reds()}`);
  assert.equal(reds(false), 0);
});

test('a save leaves out the named destinations of deleted pages, and with them the pages', () => {
  engine.open(namedPdf());
  engine.assemble({ op: 'delete', pages: [1] });
  const doc = reopen(engine.save(null, false));
  assert.equal(doc.countPages(), 2);
  const root = doc.getTrailer().get('Root');
  const dests: string[] = [];
  root.get('Dests').forEach((_, name) => dests.push(String(name)));
  assert.deepEqual(dests, ['start']);
  const names = root.get('Names', 'Dests', 'Kids', 0, 'Names');
  assert.deepEqual(Array.from({ length: names.length / 2 }, (_, i) => names.get(i * 2).asString()), ['intro', 'water']);
  // nothing leads to the deleted page any more, so its content is gone from the file
  for (let n = 1; n < doc.countObjects(); n++) {
    const obj = doc.newIndirect(n);
    if (obj.isStream()) assert.ok(!obj.readStream().asString().includes('Soil and compost'), `object ${n}`);
  }
  doc.destroy();
});

test('a document kept in this browser comes back with its changes and its file\'s passwords, and saves from its file', () => {
  const file = bookletPdf(2, OPEN_ALL);
  engine.open(file);
  assert.ok(engine.password('user').ok);
  engine.change(NOTE);
  const kept = engine.snapshot();
  const doc = reopen(kept);
  assert.ok(doc.needsPassword(), 'kept with the passwords of its file');
  assert.equal(doc.authenticatePassword('user'), 2);
  doc.destroy();
  assert.deepEqual(engine.open(kept, file), { ok: false, reason: 'password' });
  assert.ok(engine.password('user').ok);
  assert.equal(engine.overlay(0).annots.filter((annot) => annot.kind === 'Text').length, 1);
  // it differs from its file from the start, with no steps to name
  assert.deepEqual(engine.unsaved(), { steps: null, passwords: false, signed: false });
  const bytes = engine.save(null, false);
  assert.deepEqual(engine.commit(bytes), { history: CLEAN, lock: { encrypted: true, open: true, allow: GRANTS } });
});

test('the annotation list gives each page\'s annotations with the text they hold or mark', () => {
  engine.open(bookletPdf(2));
  const { rects } = engine.select(0, [72, 146], [72, 146], 'lines');
  engine.change({ op: 'mark', page: 0, kind: 'Highlight', rects, color: YELLOW });
  engine.change({ ...NOTE, page: 1 });
  const [first, second] = engine.list();
  const marks = first.filter((item) => item.kind === 'Highlight');
  assert.equal(marks.length, 1);
  assert.match(marks[0].text, /^A single planter box on a balcony/);
  assert.deepEqual(second.map((item) => [item.kind, item.text]), [['Text', 'Water twice a week']]);
});

test('each page keeps its object number through moves, deletions and undo, which the bookmarks follow', () => {
  engine.open(bookletPdf(3));
  const [a, b, c] = engine.pageRefs();
  assert.equal(new Set([a, b, c]).size, 3);
  engine.assemble({ op: 'move', pages: [2], to: 0 });
  assert.deepEqual(engine.pageRefs(), [c, a, b]);
  engine.assemble({ op: 'delete', pages: [1] });
  assert.deepEqual(engine.pageRefs(), [c, b]);
  engine.undo(false);
  assert.deepEqual(engine.pageRefs(), [c, a, b]);
});

test('the sheet before closing counts the steps since the last save', () => {
  engine.open(bookletPdf(1));
  engine.change(NOTE);
  engine.change(SHAPE);
  engine.change({ op: 'ink', page: 0, strokes: [[[100, 700], [300, 700]]], color: RED, width: 2, opacity: 1 });
  const { steps, passwords } = engine.unsaved();
  assert.deepEqual(steps, ['note 0', 'shape 0', 'ink 0']);
  assert.equal(changesOf(steps, passwords), '메모 1개, 도형 1개와 펜 판서 1획을');
  assert.equal(changesOf(['note 0', 'text 2', ...Array<string>(5).fill('ink 1')], false), '메모 2개와 펜 판서 5획을');
  engine.change({ op: 'mark', page: 0, kind: 'Underline', rects: [[100, 100, 200, 120]], color: RED });
  assert.equal(changesOf(engine.unsaved().steps!.slice(-1), false), '밑줄 1개를');
  assert.equal(changesOf(['Highlight 0', 'StrikeOut 0'], false), '강조 1개와 취소선 1개를');
  assert.equal(changesOf(['pages delete'], true), '쪽 변경 1번과 암호 변경을');
  assert.equal(changesOf(['image 0', 'turn 0'], false), '그림 1개와 고침 1번을');
  assert.equal(changesOf([], true), '암호 변경을');
  assert.equal(changesOf([], false), '');
  assert.equal(changesOf(null, true), '', 'undone past the save: the sheet says 「고친 내용을」');
});

test('the choices of 암호와 권한 in 다른 이름으로 저장', () => {
  const values = (locks: Locks) => lockChoices(locks).map(([value, label]) => `${value}:${label}`);
  assert.deepEqual(values({ file: FORMS_ONLY, next: null, changeable: false }), ['next:원래대로 유지']);
  assert.deepEqual(values({ file: FORMS_ONLY, next: null, changeable: true }), ['next:원래대로 유지', 'new:새 암호 걸기…', 'none:암호 없애기']);
  assert.deepEqual(values({ file: FORMS_ONLY, next: { ...FORMS_ONLY, allow: ['print'] }, changeable: true }), [
    'next:정한 새 암호 걸기',
    'keep:원래대로 유지',
    'new:새 암호 걸기…',
    'none:암호 없애기',
  ]);
  assert.deepEqual(values({ file: FORMS_ONLY, next: UNLOCKED, changeable: true }), ['next:암호 없애기', 'keep:원래대로 유지', 'new:새 암호 걸기…']);
  assert.deepEqual(values({ file: UNLOCKED, next: null, changeable: true }), ['next:원래대로 유지', 'new:새 암호 걸기…']);
});

test('the times, sizes and page numbers the sheets show', async () => {
  const now = Date.UTC(2026, 11, 18, 12);
  assert.deepEqual([30e3, 3 * 60e3, 2 * 3600e3, 2 * 86400e3].map((before) => ago(now - before, now)), ['방금', '3분 전', '2시간 전', '2일 전']);
  assert.deepEqual([10, 820_000, 2_400_000].map((bytes) => sizeLabel(bytes)), ['1KB', '820KB', '2.4MB']);
  assert.deepEqual(pageRange('1-3, 5', 6), [0, 1, 2, 4]);
  assert.deepEqual(pageRange(' 2 ~ 4 ,2', 5), [1, 2, 3]);
  assert.deepEqual(pageRange('3 1', 3), [0, 2]);
  assert.deepEqual(pageRange('', 3), []);
  for (const wrong of ['0', '4', '3-1', '1-', 'a', '1.5']) assert.equal(pageRange(wrong, 3), null, wrong);
  assert.equal(rangeText([0, 1, 2, 4]), '1-3, 5');
  assert.equal(rangeText([3]), '4');
  assert.equal(rangeText(pageRange('5, 1-2, 4', 5)!), '1-2, 4-5');
  // printing: A4 and A3 at the dots per inch asked for, a larger page within 25 million pixels
  assert.equal(printScale(595, 842, 300), 300 / 72);
  assert.equal(printScale(842, 1191, 300), 300 / 72);
  assert.equal(printScale(595, 842, 150), 150 / 72);
  const a2 = printScale(1191, 1684, 300);
  assert.ok(a2 < 300 / 72 && Math.abs(1191 * 1684 * a2 ** 2 - 25e6) < 1, String(a2));
  // the key the kept changes and bookmarks of a file go by
  assert.equal(await fingerprint(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('a document signed electronically is told apart from one with an empty signature field', () => {
  engine.open(signedPdf());
  assert.equal(engine.unsaved().signed, true);
  engine.assemble({ op: 'delete', pages: [2] }); // with the page it is signed on, the signature goes
  assert.equal(engine.unsaved().signed, false);
  engine.open(signedPdf(false));
  assert.equal(engine.unsaved().signed, false);
});
