// Page changes (stage 6): blank pages, deleting, turning and moving pages,
// putting in the pages of another PDF, and extracting pages to a new PDF.
// What mupdf does with the outline is printed as test diagnostics for DESIGN.md.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as mupdf from 'mupdf';
import type { OutlineNode, PageSize } from '../src/shared/protocol.ts';
import * as engine from '../src/worker/engine.ts';
import { bookletPdf, entangledPdf, everything, keptValues, lockedPdf, notPdf, saved, squaresPdf } from './fixtures.ts';

after(() => engine.close());

const A4: PageSize = { width: 595, height: 842 };
const WIDE: PageSize = { width: 842, height: 595 };
const BOOKLET = ['Urban Garden Guide', 'Soil and compost', 'Watering', 'Crops by season', 'Tools'];
/** A booklet whose maker allows assembling (1024) and accessibility (512) only: copying is denied. */
const ASSEMBLE_ONLY = 'encrypt=aes-256,user-password=user,owner-password=owner,permissions=1536';

/** Opens `data` in the engine and gives its page sizes. */
function open(data: Uint8Array): PageSize[] {
  const opened = engine.open(data);
  assert.ok(opened.ok, 'the document opens');
  return opened.pages;
}

/** The first line of every page's text; a booklet page starts with its title, a squares page with its number. */
function titles(sizes: PageSize[]): string[] {
  return sizes.map(({ width, height }, i) => engine.select(i, [0, 0], [width, height], 'chars').text.split('\n')[0].trim());
}

/** Every outline entry as its title and the page it leads to. */
function entries(nodes: OutlineNode[]): [string, number | null][] {
  return nodes.flatMap((node) => [[node.title, node.target?.page ?? null] as [string, number | null], ...entries(node.children)]);
}

/** Opens bytes the engine made, with mupdf alone; `password` unlocks a locked one. */
function reopen(bytes: Uint8Array, password = ''): mupdf.PDFDocument {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF();
  assert.ok(doc, 'a PDF');
  if (password) assert.ok(doc.authenticatePassword(password), 'the password opens it');
  return doc;
}

function text(doc: mupdf.PDFDocument, index: number): string {
  const page = doc.loadPage(index);
  const structured = page.toStructuredText('');
  try {
    return structured.asText();
  } finally {
    structured.destroy();
    page.destroy();
  }
}

test('a blank page goes in at its place with the size of the page before it', () => {
  open(squaresPdf([A4, WIDE]));
  const edited = engine.assemble({ op: 'blank', at: 2 });
  assert.deepEqual(edited.sizes, [A4, WIDE, WIDE]);
  assert.deepEqual(edited.pages, []);
  assert.deepEqual(edited.history, { undo: true, redo: false, dirty: true });
  // first in the document, it takes the size of the page after it
  assert.deepEqual(engine.assemble({ op: 'blank', at: 0 }).sizes, [A4, A4, WIDE, WIDE]);
  assert.deepEqual(titles([A4, A4, WIDE, WIDE]), ['', 'Page 1', 'Page 2', '']);
  const picture = engine.render(0, 0.25);
  assert.ok(picture.pixels.every((v) => v === 255), 'a blank page draws white');
});

test('a blank page after a turned page takes the size the turned page shows', () => {
  open(squaresPdf([{ ...A4, rotate: 90 }]));
  assert.deepEqual(engine.assemble({ op: 'blank', at: 1 }).sizes, [WIDE, WIDE]);
});

test('deleting pages keeps the others in order, and undo and redo take it back and forth', (t) => {
  open(bookletPdf(5));
  const edited = engine.assemble({ op: 'delete', pages: [1, 3] });
  assert.deepEqual(edited.sizes, [A4, A4, A4]);
  assert.deepEqual(titles(edited.sizes!), ['Urban Garden Guide', 'Watering', 'Tools']);
  const outline = entries(engine.outline());
  t.diagnostic(`outline after deleting pages 2 and 4: ${JSON.stringify(outline)}`);
  for (const [title, page] of [['Urban Garden Guide', 0], ['Watering', 1], ['Tools', 2]] as const) {
    assert.ok(outline.some(([t, p]) => t === title && p === page), `${title} leads to page ${page + 1}`);
  }
  // an entry of a deleted page leads nowhere, if it stays at all
  for (const [title, page] of outline) if (title === BOOKLET[1] || title === BOOKLET[3]) assert.equal(page, null, title);

  const undone = engine.undo(false);
  assert.deepEqual(undone.sizes, [A4, A4, A4, A4, A4]);
  assert.deepEqual(titles(undone.sizes!), BOOKLET);
  assert.deepEqual(entries(engine.outline()), BOOKLET.map((title, page) => [title, page]));
  assert.deepEqual(undone.history, { undo: false, redo: true, dirty: false });
  const redone = engine.undo(true);
  assert.deepEqual(titles(redone.sizes!), ['Urban Garden Guide', 'Watering', 'Tools']);
});

test('a link to a deleted page leads nowhere, and undo takes it back', () => {
  open(bookletPdf(4)); // its first page links to the last page and to a web page
  const targets = () => engine.links(0).map((link) => link.target?.page ?? link.uri);
  assert.deepEqual(targets(), [3, 'https://www.example.org/']);
  engine.assemble({ op: 'delete', pages: [3] });
  assert.deepEqual(targets(), ['https://www.example.org/']);
  engine.undo(false);
  assert.deepEqual(targets(), [3, 'https://www.example.org/']);
});

test('deleting every page is refused and leaves the document as it was', () => {
  open(bookletPdf(3));
  assert.throws(() => engine.assemble({ op: 'delete', pages: [0, 1, 2] }));
  assert.deepEqual(titles([A4, A4, A4]), BOOKLET.slice(0, 3));
  // the refused change left no step: one change, one undo, and nothing more to undo
  engine.assemble({ op: 'rotate', pages: [0] });
  assert.equal(engine.undo(false).history.undo, false);
});

test('turning pages a quarter turn swaps their sides, and four turns bring them back', () => {
  open(squaresPdf([A4, WIDE]));
  assert.deepEqual(engine.assemble({ op: 'rotate', pages: [0, 1] }).sizes, [WIDE, A4]);
  engine.assemble({ op: 'rotate', pages: [0] });
  engine.assemble({ op: 'rotate', pages: [0] });
  assert.deepEqual(engine.assemble({ op: 'rotate', pages: [0] }).sizes, [A4, A4]);
});

test('a page that takes its turn from the page tree turns from there', () => {
  // the turn is on the page tree's root, not on the page
  const doc = reopen(squaresPdf([A4]));
  doc.getTrailer().get('Root', 'Pages').put('Rotate', 90);
  doc.findPage(0).delete('Rotate'); // the page's own turn, 0, would stand over it
  const buffer = doc.saveToBuffer('');
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  doc.destroy();
  assert.deepEqual(open(bytes), [WIDE]);
  assert.deepEqual(engine.assemble({ op: 'rotate', pages: [0] }).sizes, [A4]);
});

test('moving pages puts them, in their order, before the page at the drop place', () => {
  open(bookletPdf(5));
  // pages 4 and 5 before page 2
  const moved = engine.assemble({ op: 'move', pages: [3, 4], to: 1 });
  assert.deepEqual(titles(moved.sizes!), [BOOKLET[0], BOOKLET[3], BOOKLET[4], BOOKLET[1], BOOKLET[2]]);
  // page 1 to the end
  const last = engine.assemble({ op: 'move', pages: [0], to: 5 });
  assert.deepEqual(titles(last.sizes!), [BOOKLET[3], BOOKLET[4], BOOKLET[1], BOOKLET[2], BOOKLET[0]]);
  assert.deepEqual(entries(engine.outline()).find(([title]) => title === BOOKLET[0]), [BOOKLET[0], 4]);
  // a move that leaves every page where it was makes no step
  const steps = engine.undo(false); // back to the first move
  assert.ok(steps.history.undo);
  const same = engine.assemble({ op: 'move', pages: [1, 2], to: 1 });
  assert.deepEqual(same.history, { undo: true, redo: true, dirty: true });
});

test('a moved page takes its notes with it', () => {
  open(bookletPdf(3));
  engine.change({ op: 'note', page: 0, at: [100, 100], color: [1, 0.84, 0.04], contents: 'Check the light first' });
  engine.assemble({ op: 'move', pages: [0], to: 3 });
  assert.deepEqual([0, 1, 2].map((page) => engine.overlay(page).annots.map((annot) => annot.contents)), [[], [], ['Check the light first']]);
  engine.undo(false);
  assert.deepEqual(engine.overlay(0).annots.map((annot) => annot.contents), ['Check the light first']);
});

test('the pages of another PDF go in at the drop place, as one step', () => {
  open(bookletPdf(3));
  const inserted = engine.insert(1, squaresPdf([A4, WIDE]), '');
  assert.ok(inserted.ok);
  assert.equal(inserted.count, 2);
  assert.deepEqual(inserted.sizes, [A4, A4, WIDE, A4, A4]);
  assert.deepEqual(titles(inserted.sizes!), [BOOKLET[0], 'Page 1', 'Page 2', BOOKLET[1], BOOKLET[2]]);
  assert.deepEqual(engine.undo(false).sizes, [A4, A4, A4]);
});

test('the pages of another PDF bring their annotations and web links, not its form fields, inner links or other pages', () => {
  const source = reopen(bookletPdf(2)); // its first page links to its second page and to a web page
  const page = source.loadPage(0);
  const made = (['Ink', 'Highlight', 'FreeText', 'Square', 'Stamp', 'Text', 'Text'] as const).map((kind) => {
    const annot = page.createAnnotation(kind);
    if (kind === 'Ink') annot.setInkList([[[100, 700], [300, 700]]]);
    else if (kind === 'Highlight') annot.setQuadPoints([[72, 138, 300, 138, 72, 152, 300, 152]]);
    else annot.setRect([72, 400, 200, 450]);
    annot.setContents(kind);
    annot.update();
    return annot;
  });
  const [note, answer] = made.slice(-2);
  note.setPopup([200, 400, 400, 500]);
  answer.getObject().put('IRT', note.getObject());
  const first = source.findPage(0);
  first.get('Annots').push(source.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: '(name)', Rect: [72, 700, 300, 722], P: first }));
  const data = saved(source);
  source.destroy();

  open(squaresPdf([A4]));
  const inserted = engine.insert(1, data, '');
  assert.ok(inserted.ok);
  assert.equal(inserted.whole, false);
  assert.deepEqual(engine.overlay(1).annots.map((annot) => annot.contents), ['Ink', 'Highlight', 'FreeText', 'Square', 'Stamp', 'Text', 'Text']);
  assert.deepEqual(engine.links(1).map((link) => link.target?.page ?? link.uri), ['https://www.example.org/']);

  const doc = reopen(engine.save(null, false));
  const annots: mupdf.PDFObject[] = [];
  doc.findPage(1).get('Annots').forEach((annot) => annots.push(annot));
  assert.ok(annots.every((annot) => annot.get('P').asIndirect() === doc.findPage(1).asIndirect()), 'each names its new page');
  const popup = annots.find((annot) => annot.get('Subtype').asName() === 'Popup')!;
  const [newNote, newAnswer] = annots.filter((annot) => annot.get('Subtype').asName() === 'Text');
  assert.equal(newNote.get('Popup').asIndirect(), popup.asIndirect());
  assert.equal(popup.get('Parent').asIndirect(), newNote.asIndirect());
  assert.equal(newAnswer.get('IRT').asIndirect(), newNote.asIndirect());
  // the pages of the source are in the file once each, not again behind an annotation
  let pages = 0;
  for (let n = 1; n < doc.countObjects(); n++) if (doc.newIndirect(n).get('Type').asName() === 'Page') pages++;
  assert.equal(pages, 3);
  doc.destroy();

  assert.deepEqual(engine.undo(false).sizes, [A4]);
  const plain = engine.insert(1, squaresPdf([A4]), '');
  assert.ok(plain.ok && plain.whole);
});

test('a locked PDF to put in needs its open password, its owner password when it denies copying, and a file that is not a PDF is refused', () => {
  open(bookletPdf(1));
  const locked = lockedPdf(); // copying denied
  assert.deepEqual(engine.insert(0, locked, ''), { ok: false, reason: 'password' });
  assert.deepEqual(engine.insert(0, locked, 'User'), { ok: false, reason: 'password' });
  assert.deepEqual(engine.insert(0, locked, 'user'), { ok: false, reason: 'denied' });
  const owner = engine.insert(0, locked, 'owner');
  assert.ok(owner.ok);
  assert.deepEqual(titles(owner.sizes!), [...BOOKLET.slice(0, 3), BOOKLET[0]]);
  // no open password, copying denied: only the owner password lets it in
  assert.deepEqual(engine.insert(0, lockedPdf('aes-256', ''), ''), { ok: false, reason: 'denied' });
  assert.deepEqual(engine.insert(0, lockedPdf('aes-256', ''), 'nope'), { ok: false, reason: 'denied' });
  // a locked PDF that allows copying goes in with its open password
  const copyable = bookletPdf(2, 'encrypt=aes-256,user-password=user,owner-password=owner');
  assert.ok(engine.insert(4, copyable, 'user').ok);
  assert.deepEqual(engine.insert(0, notPdf(), ''), { ok: false, reason: 'broken' });
  assert.equal(engine.assemble({ op: 'rotate', pages: [0] }).sizes?.length, 6);
});

test('extracting gives a new PDF of the chosen pages with nothing of the others in it, and leaves the document as it was', (t) => {
  open(bookletPdf(3));
  engine.assemble({ op: 'rotate', pages: [2] }); // a change before, still undoable after
  const bytes = engine.extract([0, 2]);
  const doc = reopen(bytes);
  assert.equal(doc.countPages(), 2);
  assert.match(text(doc, 0), /^Urban Garden Guide/);
  assert.match(text(doc, 1), /^Watering/);
  // the content of the page left out is gone from the file, not only from the page tree
  for (let n = 1; n < doc.countObjects(); n++) {
    const obj = doc.newIndirect(n);
    if (obj.isStream()) assert.ok(!obj.readStream().asString().includes(BOOKLET[1]), `object ${n}`);
  }
  t.diagnostic(`outline of the extract: ${JSON.stringify((doc.loadOutline() ?? []).map(function walk(item): unknown {
    return [item.title, item.page ?? null, (item.down ?? []).map(walk)];
  }))}`);
  doc.destroy();
  const undone = engine.undo(false);
  assert.deepEqual(undone.sizes, [A4, A4, A4]);
  assert.deepEqual(undone.history, { undo: false, redo: true, dirty: false });
});

test('pages extracted from a locked document keep its passwords and permissions', () => {
  const source = bookletPdf(3, ASSEMBLE_ONLY);
  const original = reopen(source);
  const encrypt = original.getTrailer().get('Encrypt').resolve().toString();
  original.destroy();
  engine.open(source);
  assert.ok(engine.password('user').ok);
  const doc = reopen(engine.extract([1]));
  assert.ok(doc.needsPassword());
  assert.equal(doc.authenticatePassword('user'), 2);
  assert.equal(doc.getTrailer().get('Encrypt').resolve().toString(), encrypt);
  assert.deepEqual(engine.PERMISSIONS.filter((p) => !doc.hasPermission(p)), ['print', 'print-hq', 'copy', 'annotate', 'form']);
  assert.equal(doc.countPages(), 1);
  assert.match(text(doc, 0), /^Soil and compost/);
  assert.equal(doc.authenticatePassword('owner') & 4, 4);
  doc.destroy();
});

test('page changes are refused when the document does not allow assembling, until the owner password lifts it', () => {
  engine.open(lockedPdf());
  assert.ok(engine.password('user').ok); // assembling denied
  assert.throws(() => engine.assemble({ op: 'blank', at: 0 }));
  assert.throws(() => engine.insert(0, squaresPdf(), ''));
  assert.throws(() => engine.extract([0]));
  assert.deepEqual(titles([A4, A4, A4]), BOOKLET.slice(0, 3));
  engine.unlock('owner');
  assert.equal(engine.assemble({ op: 'blank', at: 3 }).sizes?.length, 4);
});

test('nothing only a deleted page had is in any file written after, whatever led there, and what the other pages share stays', () => {
  const source = entangledPdf();
  assert.match(everything(source), /SECRET/);
  open(source);
  const before = engine.render(0, 1).pixels.slice();
  engine.assemble({ op: 'delete', pages: [1] });
  const files = {
    saved: engine.save('none', false),
    flattened: engine.save('none', true),
    smaller: engine.compress(),
    kept: engine.snapshot(),
    extracted: engine.extract([0, 1]),
  };
  for (const [way, bytes] of Object.entries(files)) {
    const held = everything(bytes);
    assert.deepEqual(held.match(/SECRET[^)\n]*/g), null, way);
    assert.match(held, /KEEP picture/, way);
    const doc = reopen(bytes);
    assert.deepEqual([0, 1].map((i) => text(doc, i).trim()), ['KEEP page 1', 'KEEP page 3'], way);
    doc.destroy();
  }
  assert.deepEqual(keptValues(files.saved), { both: '(KEEP both)' });
  assert.match(everything(files.saved), /KEEP paragraph/);
  // the page that stays looks the same in the file
  engine.open(files.saved);
  assert.deepEqual(engine.render(0, 1).pixels.slice(), before);
});

test('an undo of a deleted page brings back its fields, and a save after holds them', () => {
  open(entangledPdf());
  const fields = () => engine.overlay(1).fields.map(({ ref }) => ref);
  const all = fields();
  assert.equal(all.length, 4);
  engine.assemble({ op: 'delete', pages: [1] });
  assert.deepEqual(fields(), []);
  engine.undo(false);
  assert.deepEqual(fields(), all);
  const bytes = engine.save('none', false);
  assert.deepEqual(Object.keys(keptValues(bytes)), ['named', 'loose', 'both', 'group']);
  assert.match(everything(bytes), /SECRET across/);
});
