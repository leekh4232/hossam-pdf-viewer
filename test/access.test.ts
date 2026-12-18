// Passwords and permissions: the engine's answers, and what mupdf writes when
// a document opened without the owner password is saved with encrypt=keep.
// The DESIGN.md facts about mupdf are printed as test diagnostics.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as mupdf from 'mupdf';
import type { Permission } from '../src/shared/protocol.ts';
import * as engine from '../src/worker/engine.ts';
import { lockedPdf } from './fixtures.ts';

after(() => engine.close());

/** mupdf copies the bytes it opens, so one copy serves every test. */
const LOCKED = lockedPdf();
const DENIED: Permission[] = ['print', 'print-hq', 'copy', 'annotate', 'assemble'];
const LIMITED = { encrypted: true, owner: false, denied: DENIED };
const FIND = { matchCase: false, wholeWord: false };

/** The plain text of page `index`. */
function pageText(doc: mupdf.Document, index: number): string {
  const page = doc.loadPage(index);
  const text = page.toStructuredText('');
  try {
    return text.asText();
  } finally {
    text.destroy();
    page.destroy();
  }
}

test('a wrong password is refused, and the user password opens the document with its limits', () => {
  assert.deepEqual(engine.open(LOCKED), { ok: false, reason: 'password' });
  assert.deepEqual(engine.password('User'), { ok: false, reason: 'password' });
  const opened = engine.password('user');
  assert.ok(opened.ok);
  assert.equal(opened.pages.length, 3);
  assert.deepEqual(opened.access, LIMITED);
  assert.equal(engine.find(0, 'compost', FIND).length, 6);
});

test('the owner password opens a locked document with nothing denied', (t) => {
  engine.open(LOCKED);
  const opened = engine.password('owner');
  assert.ok(opened.ok);
  assert.deepEqual(opened.access, { encrypted: true, owner: true, denied: [] });
  // what mupdf itself answers for the owner, for DESIGN.md
  const doc = mupdf.Document.openDocument(LOCKED, 'application/pdf');
  t.diagnostic(`authenticatePassword('owner') = ${doc.authenticatePassword('owner')}`);
  t.diagnostic(`hasPermission as owner: ${engine.PERMISSIONS.map((p) => `${p}=${doc.hasPermission(p)}`).join(' ')}`);
  t.diagnostic(`/P with permissions=768: ${doc.asPDF()!.getTrailer().get('Encrypt').get('P')}`);
  doc.destroy();
});

test('a document without an open password opens at once, with its limits', () => {
  const opened = engine.open(lockedPdf('aes-256', ''));
  assert.ok(opened.ok);
  assert.deepEqual(opened.access, LIMITED);
});

test('a wrong owner password changes nothing and the text still reads; the right one lifts the limits', () => {
  engine.open(LOCKED);
  engine.password('user');
  assert.deepEqual(engine.unlock('nope'), LIMITED);
  assert.deepEqual(engine.unlock('user'), LIMITED); // the open password is not the owner's
  assert.equal(engine.find(0, 'compost', FIND).length, 6);
  assert.deepEqual(engine.unlock('owner'), { encrypted: true, owner: true, denied: [] });
});

// The question DESIGN.md leaves to this stage: when a document opened with the
// user password (or none) is saved with encrypt=keep, do its passwords and
// permissions stay as they were?
const CASES = [
  { method: 'aes-256', user: 'user' },
  { method: 'aes-128', user: 'user' },
  { method: 'rc4-128', user: 'user' },
  { method: 'aes-256', user: '' },
];
for (const { method, user } of CASES) {
  test(`${method} opened with ${user ? 'the user password' : 'no open password'} keeps its passwords and permissions when saved with encrypt=keep`, (t) => {
    const source = lockedPdf(method, user);
    const original = mupdf.Document.openDocument(source, 'application/pdf').asPDF()!;
    const dict = original.getTrailer().get('Encrypt').toString();
    t.diagnostic(`${method}: encryption = ${original.getMetaData('encryption')}`);
    original.destroy();
    for (const options of ['encrypt=keep', 'incremental,encrypt=keep']) {
      const doc = mupdf.Document.openDocument(source, 'application/pdf').asPDF()!;
      assert.equal(doc.authenticatePassword(user), 2, options);
      const page = doc.loadPage(0) as mupdf.PDFPage;
      const note = page.createAnnotation('Text');
      note.setRect([300, 300, 320, 320]);
      note.setContents('saved without the owner password');
      note.update();
      page.destroy();
      const buffer = doc.saveToBuffer(options);
      const saved = buffer.asUint8Array().slice();
      buffer.destroy();
      doc.destroy();
      if (options.startsWith('incremental')) assert.ok(source.every((byte, i) => saved[i] === byte), 'an incremental save keeps the bytes before it');

      const again = mupdf.Document.openDocument(saved, 'application/pdf').asPDF()!;
      assert.equal(again.getTrailer().get('Encrypt').toString(), dict, `${options}: the encryption dictionary`);
      assert.equal(again.needsPassword(), user !== '', options);
      assert.equal(again.authenticatePassword(user), 2, options);
      assert.deepEqual(engine.PERMISSIONS.filter((p) => !again.hasPermission(p)), DENIED, options);
      assert.match(pageText(again, 0), /Urban Garden Guide/, options);
      const reopened = again.loadPage(0) as mupdf.PDFPage;
      assert.deepEqual(reopened.getAnnotations().map((a) => a.getContents()), ['saved without the owner password'], options);
      reopened.destroy();
      assert.equal(again.authenticatePassword('owner') & 4, 4, `${options}: the owner password`);
      again.destroy();
    }
  });
}
