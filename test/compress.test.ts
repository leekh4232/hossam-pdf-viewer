// 파일 크기 줄이기 (lossless only): the smaller copy keeps every annotation,
// the outline, the links, the passwords and the permissions, draws every page
// as before and keeps the pictures' pixels, and the document does not go by
// it. Every PDF is made here; the sizes before and after are diagnostics.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import * as mupdf from 'mupdf';
import type { Change, Color, Lock } from '../src/shared/protocol.ts';
import { reduction } from '../src/viewer/compress.ts';
import * as engine from '../src/worker/engine.ts';
import { bookletPdf, grained, lockedPdf, pencilPdf, redOverBluePng, saved } from './fixtures.ts';

// as the worker does, for the Korean text of the notes
engine.useKoreanFont(readFileSync(new URL('../static/fonts/NanumGothic-Regular.ttf', import.meta.url)));
after(() => engine.close());

const YELLOW: Color = [1, 0.84, 0.04];
const RED: Color = [1, 0.23, 0.19];
const BLUE: Color = [0.04, 0.52, 1];

/** Every kind of annotation the viewer makes: a note, text marks, a text box, shapes, pen and highlighter drawings, a signature, which is a drawing too, and a picture. */
const CHANGES: Change[] = [
  { op: 'note', page: 0, at: [400, 300], color: YELLOW, contents: '물은 일주일에 두 번' },
  { op: 'mark', page: 0, kind: 'Highlight', rects: [[72, 140, 300, 152]], color: YELLOW },
  { op: 'mark', page: 0, kind: 'Underline', rects: [[72, 156, 300, 168]], color: BLUE },
  { op: 'mark', page: 0, kind: 'StrikeOut', rects: [[72, 172, 300, 184]], color: RED },
  { op: 'text', page: 1, rect: [72, 600, 300, 640], color: RED, size: 14, contents: '글 상자 Text box' },
  { op: 'shape', page: 1, kind: 'Square', from: [100, 300], to: [300, 400], color: RED },
  { op: 'shape', page: 1, kind: 'Circle', from: [320, 300], to: [500, 400], color: BLUE },
  { op: 'shape', page: 1, kind: 'Line', from: [100, 450], to: [300, 500], color: RED },
  { op: 'ink', page: 2, strokes: [[[100, 700], [200, 720], [300, 700]]], color: RED, width: 3, opacity: 1 },
  { op: 'ink', page: 2, strokes: [[[100, 650], [300, 650]]], color: YELLOW, width: 12, opacity: 0.4 },
  { op: 'ink', page: 2, strokes: [[[350, 740], [380, 720], [410, 750]], [[420, 730], [460, 735]]], color: [0, 0, 0], width: 1.5, opacity: 1 },
  { op: 'image', page: 2, rect: [350, 560, 470, 620], angle: 30, data: redOverBluePng() },
];
const KINDS = [['Text', 'Highlight', 'Underline', 'StrikeOut'], ['FreeText', 'Square', 'Circle', 'Line'], ['Ink', 'Stamp'], []];

const SIDE = 64;
/** A picture SIDE pixels square in RGB. */
const RGB = Uint8Array.from({ length: SIDE * SIDE * 3 }, (_, i) => (i * 5) % 256);
/** A picture SIDE pixels square of one bit per pixel, in stripes. */
const BITS = Uint8Array.from({ length: (SIDE / 8) * SIDE }, (_, i) => (Math.floor(i / 8) % 4 < 2 ? 0x0f : 0xf0));

/**
 * The three-page booklet, its streams not compressed, and a fourth page of
 * pictures: Im1 in RGB kept unfiltered, Im2 the same again as another
 * object, Im3 of one bit per pixel kept unfiltered, and Im4 a JPEG.
 */
function picturesPdf(): Uint8Array<ArrayBuffer> {
  const doc = new mupdf.PDFDocument(bookletPdf(3));
  try {
    const picture = (data: Uint8Array, colors: string, bits: number) =>
      doc.addRawStream(data, { Type: 'XObject', Subtype: 'Image', Width: SIDE, Height: SIDE, ColorSpace: colors, BitsPerComponent: bits });
    const cover = doc.loadPage(0);
    const pixmap = cover.toPixmap(mupdf.Matrix.scale(0.3, 0.3), mupdf.ColorSpace.DeviceRGB);
    const jpeg = doc.addImage(new mupdf.Image(pixmap.asJPEG(80)));
    pixmap.destroy();
    cover.destroy();
    const images = { Im1: picture(RGB, 'DeviceRGB', 8), Im2: picture(RGB, 'DeviceRGB', 8), Im3: picture(BITS, 'DeviceGray', 1), Im4: jpeg };
    const draw = Object.keys(images).map((name, i) => `q 128 0 0 128 ${72 + (i % 2) * 200} ${560 - Math.floor(i / 2) * 200} cm /${name} Do Q`);
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, { XObject: images }, draw.join('\n')));
    return saved(doc);
  } finally {
    doc.destroy();
  }
}

/** Opens bytes with mupdf alone; `password` unlocks a locked one. */
function reopen(bytes: Uint8Array, password = ''): mupdf.PDFDocument {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF();
  assert.ok(doc, 'a PDF');
  if (password) assert.ok(doc.authenticatePassword(password), 'the password opens it');
  return doc;
}

/** What the viewer shows of the open document: its annotations without the object numbers of them and of their pictures, its outline, the first page's links, and every page drawn. */
function shown() {
  const annots = engine.list();
  return {
    annots: annots.map((page) => page.map(({ ref, picture, ...annot }) => ({ ...annot, picture: picture && { ...picture, source: 0 } }))),
    outline: engine.outline(),
    links: engine.links(0),
    pages: annots.map((_, i) => engine.render(i, 1).pixels),
  };
}

/** Says where two documents the viewer shows differ, and how many bytes of each page's picture do. */
function assertSameLook(a: ReturnType<typeof shown>, b: ReturnType<typeof shown>): void {
  assert.deepEqual(b.annots, a.annots);
  assert.deepEqual(b.outline, a.outline);
  assert.deepEqual(b.links, a.links);
  assert.equal(b.pages.length, a.pages.length);
  a.pages.forEach((pixels, i) => assert.equal(differing(pixels, b.pages[i]), 0, `bytes of page ${i + 1} that differ`));
}

/** How many bytes differ between two pictures or streams, with those one has more. */
function differing(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let n = Math.abs(a.length - b.length);
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) n++;
  return n;
}
const same = (a: Uint8Array, b: Uint8Array) => differing(a, b) === 0;
/** The bytes of a mupdf buffer, which is let go of. */
function bytesOf(buffer: mupdf.Buffer): Uint8Array {
  try {
    return buffer.asUint8Array().slice();
  } finally {
    buffer.destroy();
  }
}
/** The pictures of the fourth page, Im1 to Im4. */
const pictures = (doc: mupdf.PDFDocument) => ['Im1', 'Im2', 'Im3', 'Im4'].map((name) => doc.findPage(3).get('Resources', 'XObject', name));
const permissions = (doc: mupdf.PDFDocument) => engine.PERMISSIONS.filter((p) => doc.hasPermission(p));
/** The kinds of annotations on each page, each kind once. */
const kindsOf = (pages: { kind: string }[][]) => pages.map((page) => [...new Set(page.map((annot) => annot.kind))]);

/** Opens `bytes` in the engine as the viewer does, with `password` when it asks for one. */
function openWith(bytes: Uint8Array, password: string): void {
  assert.equal(engine.open(bytes).ok, !password);
  if (password) assert.ok(engine.password(password).ok);
}

test('the smaller copy keeps every annotation, the outline and the links, and draws every page as before', (t) => {
  const original = picturesPdf();
  engine.open(original);
  for (const change of CHANGES) engine.change(change);
  const unsaved = engine.unsaved();
  const plain = engine.save(null, false);
  const small = engine.compress();
  t.diagnostic(`bytes: file ${original.byteLength}, plain save ${plain.byteLength}, smaller copy ${small.byteLength}`);
  assert.ok(small.byteLength < original.byteLength && small.byteLength < plain.byteLength, `${small.byteLength} of ${original.byteLength}`);
  // the document goes on by its own file, its changes still to save
  assert.deepEqual(engine.unsaved(), unsaved);
  engine.open(plain);
  const before = shown();
  engine.open(small);
  const now = shown();
  assert.deepEqual(kindsOf(now.annots), KINDS);
  assertSameLook(before, now);
});

test('the smaller copy keeps the grain of a drawing of 연필 from an earlier version', () => {
  engine.open(pencilPdf());
  const [{ ref, rect }] = engine.overlay(0).annots;
  // drawn again with its grain
  engine.change({ op: 'move', page: 0, ref, rect: [rect[0] + 50, rect[1], rect[2] + 50, rect[3]] });
  const plain = engine.save(null, false);
  const small = engine.compress();
  assert.deepEqual(grained(small), [true]);
  engine.open(plain);
  const before = shown();
  engine.open(small);
  assertSameLook(before, shown());
});

test('a booklet made smaller once comes out just as big made smaller again, which the sheet does not save', (t) => {
  engine.open(bookletPdf(3));
  const once = engine.compress();
  engine.open(once);
  const before = shown();
  const twice = engine.compress();
  t.diagnostic(`bytes: booklet made smaller ${once.byteLength}, made smaller again ${twice.byteLength}`);
  assert.equal(reduction(once.byteLength, twice.byteLength), null);
  engine.open(twice);
  assertSameLook(before, shown());
});

test('the smaller copy keeps the pictures pixel for pixel: an unfiltered one deflated, the same one twice once, a JPEG as it was', (t) => {
  const original = picturesPdf();
  engine.open(original);
  const small = engine.compress();
  t.diagnostic(`bytes: file ${original.byteLength}, smaller copy ${small.byteLength}`);
  const was = reopen(original);
  const now = reopen(small);
  try {
    const [rgb, again, bits, jpeg] = pictures(now);
    const [, , , jpegWas] = pictures(was);
    assert.equal(rgb.get('Filter').toString(), '/FlateDecode');
    assert.ok(same(bytesOf(rgb.readStream()), RGB));
    assert.equal(again.asIndirect(), rgb.asIndirect(), 'the same picture is one object');
    assert.equal(bits.get('Filter').toString(), '/CCITTFaxDecode');
    assert.ok(same(bytesOf(bits.readStream()), BITS));
    assert.equal(jpeg.get('Filter').toString(), '/DCTDecode');
    assert.ok(same(bytesOf(jpeg.readRawStream()), bytesOf(jpegWas.readRawStream())));
  } finally {
    was.destroy();
    now.destroy();
  }
  engine.open(original);
  const before = shown();
  engine.open(small);
  assertSameLook(before, shown());
});

test('a locked file keeps its open and owner passwords, how they are locked, and its permissions', (t) => {
  for (const method of ['aes-256', 'aes-128', 'rc4-128']) {
    for (const user of ['user', '']) {
      const original = lockedPdf(method, user);
      openWith(original, user);
      const before = shown();
      const small = engine.compress();
      t.diagnostic(`bytes, ${method} ${user ? 'with' : 'without'} an open password: file ${original.byteLength}, smaller copy ${small.byteLength}`);
      assert.ok(small.byteLength < original.byteLength);
      const was = reopen(original);
      const now = reopen(small);
      try {
        assert.equal(now.needsPassword(), !!user);
        assert.equal(now.getMetaData('encryption'), was.getMetaData('encryption'));
        if (user) {
          assert.equal(now.authenticatePassword('wrong'), 0);
          assert.equal(now.authenticatePassword(user), 2);
          assert.equal(was.authenticatePassword(user), 2);
        }
        assert.deepEqual(permissions(now), permissions(was));
        assert.deepEqual(permissions(now), ['form']);
        assert.equal(now.authenticatePassword('owner') & 4, 4);
      } finally {
        was.destroy();
        now.destroy();
      }
      openWith(small, user);
      assertSameLook(before, shown());
    }
  }
});

test('opened with the owner password, the smaller copy keeps the notes made and the file\'s passwords', () => {
  openWith(lockedPdf(), 'owner');
  for (const change of CHANGES) engine.change(change);
  const small = engine.compress();
  const doc = reopen(small, 'user');
  try {
    assert.equal(doc.authenticatePassword('user'), 2);
    assert.deepEqual(permissions(doc), ['form']);
    assert.equal(doc.authenticatePassword('owner') & 4, 4);
  } finally {
    doc.destroy();
  }
  openWith(small, 'user');
  assert.deepEqual(kindsOf(engine.list()), KINDS.slice(0, 3));
});

test('passwords set with 암호와 권한 and not saved yet go on the smaller copy, as on the next save', () => {
  openWith(lockedPdf(), 'owner');
  const lock: Lock = { user: 'new', owner: 'boss', allow: ['print', 'copy'] };
  engine.secure(lock);
  const doc = reopen(engine.compress());
  try {
    assert.equal(doc.authenticatePassword('user'), 0, 'the old open password no longer opens it');
    assert.equal(doc.authenticatePassword('new'), 2);
    assert.deepEqual(permissions(doc), ['print', 'copy']);
    assert.equal(doc.authenticatePassword('boss') & 4, 4);
  } finally {
    doc.destroy();
  }
  // still waiting for the next save
  assert.deepEqual(engine.locks().next, { encrypted: true, open: true, allow: ['print', 'copy'] });
});

test('the sheet says how much smaller the copy is, and nothing when it is not smaller', () => {
  assert.equal(reduction(1000, 1000), null);
  assert.equal(reduction(1000, 1500), null);
  assert.equal(reduction(2_400_000, 1_200_000), '2.4MB에서 1.2MB로 50% 줄어듭니다. 글자와 그림의 화질은 그대로이고, 새 파일로 저장합니다.');
  assert.equal(reduction(1_000_000, 998_000), '1.0MB에서 998KB로 1% 미만 줄어듭니다. 글자와 그림의 화질은 그대로이고, 새 파일로 저장합니다.');
});
