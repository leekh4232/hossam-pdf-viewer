// Text boxes in fonts of this computer (글꼴, 묶음 E): which fonts the engine
// takes, how a text box drawn in one looks before a save and after the file is
// opened again, the font shared by the boxes written in it and cut to their
// letters, the PDF's own fonts and other annotations left as they were, and
// the default font a text box goes to where the computer lacks its font.
// Places are in points from the top left of the page, as the viewer gives them.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import * as mupdf from 'mupdf';
import type { Annot, Change, Color, Font, Rect } from '../src/shared/protocol.ts';
import * as engine from '../src/worker/engine.ts';
import { plainFont, styleOf } from '../src/worker/variable.ts';
import { asFamily, isFound, namedApart } from '../src/viewer/fonts.ts';
import { bookletPdf, lockedPdf, saved } from './fixtures.ts';

const NANUM = readFileSync(new URL('../static/fonts/NanumGothic-Regular.ttf', import.meta.url));
// as the worker does
engine.useKoreanFont(NANUM);
after(() => engine.close());

/** A font of this computer, as the viewer gives it: NanumGothic's file under a name of its own. */
const CHOSEN: Font = { name: 'HPVTest-Regular', label: '시험 글꼴' };
const BLUE: Color = [0.04, 0.52, 1];
const RED: Color = [1, 0.42, 0.42];
const BOX: Rect = [72, 600, 300, 640];
const blue = (r: number, g: number, b: number) => b > 150 && b > r + 60;
const red = (r: number, g: number, b: number) => r > 200 && g < 150 && b < 150;

const textIn = (font: Font | undefined, rect: Rect, contents: string, color = BLUE): Change => ({ op: 'text', page: 0, rect, color, size: 12, contents, font });
const boxes = (): Annot[] => engine.overlay(0).annots.filter((annot) => annot.kind === 'FreeText');
const near = (a: number[], b: number[], within = 0.01) => a.every((v, i) => Math.abs(v - b[i]) <= within);
const only = (): Annot => {
  const found = boxes();
  assert.equal(found.length, 1, `text boxes: ${found.length}`);
  return found[0];
};

/** How many pixels inside `rect` of the first page drawn at one pixel per point pass `test`, and the last column and row of them; -1 for none. */
function ink(rect: Rect, test: (r: number, g: number, b: number) => boolean): { count: number; right: number; bottom: number } {
  const { width, pixels } = engine.render(0, 1);
  let count = 0;
  let right = -1;
  let bottom = -1;
  for (let y = Math.ceil(rect[1]); y < rect[3]; y++) {
    for (let x = Math.ceil(rect[0]); x < rect[2]; x++) {
      const at = (y * width + x) * 4;
      if (!test(pixels[at], pixels[at + 1], pixels[at + 2])) continue;
      count++;
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  return { count, right, bottom };
}

/** A copy of font file `bytes` whose maker allows `fsType` (its OS/2 table): 2 keeps it out of documents, 0x200 lets in only its bitmaps, 0x100 lets it in only whole. */
function withFsType(bytes: Uint8Array, fsType: number): Uint8Array {
  // not bytes.slice(): a Buffer's slice shares its bytes, and NANUM would be changed for the tests after
  const copy = new Uint8Array(bytes);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + 16 * i;
    if (String.fromCharCode(...copy.subarray(record, record + 4)) !== 'OS/2') continue;
    view.setUint16(view.getUint32(record + 8) + 8, fsType);
    return copy;
  }
  throw new Error('no OS/2 table');
}

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Reads the PDF `bytes` with mupdf itself, not the engine. */
function inspect<T>(bytes: Uint8Array, read: (doc: mupdf.PDFDocument) => T): T {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return read(doc);
  } finally {
    doc.destroy();
  }
}

/** The fonts the resources `res` of an appearance use, and those of the forms in it: their object numbers and names. */
function fontsIn(res: mupdf.PDFObject, found: { refs: number[]; names: string[] } = { refs: [], names: [] }): { refs: number[]; names: string[] } {
  res.get('Font').forEach((font) => {
    found.refs.push(font.asIndirect());
    found.names.push(font.get('BaseFont').asName());
  });
  res.get('XObject').forEach((form) => fontsIn(form.get('Resources'), found));
  return found;
}

/** The text boxes on the first page of the PDF `bytes`: their text, their DS, and the fonts of their appearances. */
function textBoxes(bytes: Uint8Array): { contents: string; ds: string; refs: number[]; names: string[] }[] {
  return inspect(bytes, (doc) => {
    const found: { contents: string; ds: string; refs: number[]; names: string[] }[] = [];
    doc.findPage(0).get('Annots').forEach((annot) => {
      if (annot.get('Subtype').asName() !== 'FreeText') return;
      const ds = annot.get('DS');
      found.push({ contents: annot.get('Contents').asString(), ds: ds.isString() ? ds.asString() : '', ...fontsIn(annot.get('AP', 'N', 'Resources')) });
    });
    return found;
  });
}

/** The appearance of each annotation on the first page of the PDF `bytes`, unpacked and hashed, by its kind and box. */
function appearances(bytes: Uint8Array): Map<string, string> {
  return inspect(bytes, (doc) => {
    const found = new Map<string, string>();
    doc.findPage(0).get('Annots').forEach((annot) => {
      found.set(`${annot.get('Subtype').asName()} ${annot.get('Rect')}`, hash(annot.get('AP', 'N').readStream().asUint8Array()));
    });
    return found;
  });
}

/** The program of the font the first page of the PDF `bytes` writes its text in (K), unpacked and hashed. */
const ownFont = (bytes: Uint8Array) => inspect(bytes, (doc) => hash(doc.findPage(0).get('Resources', 'Font', 'K', 'DescendantFonts', 0, 'FontDescriptor', 'FontFile2').readStream().asUint8Array()));

/** A page with a line written in a font of its own, put in whole, and a square and a text box another program made. */
function ownFontPdf(): Uint8Array<ArrayBuffer> {
  const doc = new mupdf.PDFDocument();
  try {
    const font = new mupdf.Font('NanumGothic', NANUM);
    const glyphs = [...'봄 텃밭'].map((c) => font.encodeCharacter(c.codePointAt(0)!).toString(16).padStart(4, '0')).join('');
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, { Font: { K: doc.addFont(font) } }, `BT /K 14 Tf 72 760 Td <${glyphs}> Tj ET`));
    const page = doc.loadPage(0);
    const square = page.createAnnotation('Square');
    square.setRect([72, 300, 200, 350]);
    square.update();
    const text = page.createAnnotation('FreeText');
    text.setRect([300, 300, 500, 330]);
    text.setContents('Made elsewhere');
    text.setDefaultAppearance('Helv', 12, [0, 0, 0]);
    text.update();
    page.destroy();
    return saved(doc);
  } finally {
    doc.destroy();
  }
}

test('a font of this computer is taken, whole when its maker wants, and refused when its maker keeps it out or it cannot be read', () => {
  assert.deepEqual(engine.useFont(CHOSEN.name, NANUM), { ok: true, whole: false });
  assert.deepEqual(engine.useFont('Restricted', withFsType(NANUM, 0x0002)), { ok: false, reason: 'restricted' });
  assert.deepEqual(engine.useFont('Bitmaps', withFsType(NANUM, 0x0200)), { ok: false, reason: 'restricted' });
  assert.deepEqual(engine.useFont('Whole', withFsType(NANUM, 0x0100)), { ok: true, whole: true });
  assert.deepEqual(engine.useFont('Broken', new TextEncoder().encode('not a font file')), { ok: false, reason: 'broken' });
});

test('a text box in a font of this computer draws XG 상자 before a save and after the file is opened again', (t) => {
  engine.useFont(CHOSEN.name, NANUM);
  engine.open(bookletPdf(1));
  const before = engine.save(null, false);
  const latin: Rect = [72, 660, 300, 700];
  assert.equal(engine.change(textIn(CHOSEN, BOX, 'XG 상자')).notice, undefined);
  engine.change(textIn(CHOSEN, latin, 'XG'));
  const [made] = boxes();
  assert.deepEqual(made.font, CHOSEN);
  // the Korean letters, beside X and G
  const korean = () => ink(BOX, blue).count - ink(latin, blue).count;
  assert.ok(korean() > 20, `blue pixels of 상자 ${korean()}`);
  const bytes = engine.save(null, false);
  t.diagnostic(`two text boxes in a font of this computer add ${bytes.length - before.length} bytes, its file ${NANUM.length}`);
  assert.ok(bytes.length - before.length < NANUM.length / 4, 'the font cut to their letters');
  // drawn as the file has them, without the font
  engine.forgetFonts();
  engine.open(bytes);
  assert.deepEqual(boxes()[0].font, CHOSEN);
  assert.ok(korean() > 20, `blue pixels of 상자 after it is opened again ${korean()}`);
});

test("the text boxes of a font share it, and the PDF's own font and its other annotations stay as they were", (t) => {
  engine.useFont(CHOSEN.name, NANUM);
  engine.open(ownFontPdf());
  const before = engine.save(null, false);
  engine.change(textIn(CHOSEN, BOX, 'XG 상자'));
  engine.change(textIn(CHOSEN, [72, 660, 300, 700], '마사토 3 : 상토 7'));
  engine.change(textIn(undefined, [72, 720, 300, 760], '기본 글꼴'));
  const bytes = engine.save(null, false);
  t.diagnostic(`file ${before.length} → ${bytes.length} bytes`);
  assert.equal(ownFont(bytes), ownFont(before));
  const now = appearances(bytes);
  for (const [key, drawn] of appearances(before)) assert.equal(now.get(key), drawn, key);
  const all = textBoxes(bytes);
  const chosen = all.filter((box) => box.ds.includes(`hpv-${CHOSEN.name}`));
  assert.equal(chosen.length, 2);
  assert.ok(chosen[0].refs.length > 0);
  assert.deepEqual(chosen[1].refs, chosen[0].refs, 'one font for both');
  const plain = all.find((box) => box.contents === '기본 글꼴')!;
  assert.ok(plain.refs.length > 0 && plain.refs.every((ref) => !chosen[0].refs.includes(ref)), 'the default font apart');
  // the first box drawn again with the letters of the second
  engine.forgetFonts();
  engine.open(bytes);
  for (const rect of [BOX, [72, 660, 300, 700] as Rect]) assert.ok(ink(rect, blue).count > 30, `blue pixels in ${rect}`);
});

test('a text box in a font of this computer is taken back and made again, and goes to the default font where the computer lacks the font', () => {
  engine.useFont(CHOSEN.name, NANUM);
  engine.open(bookletPdf(1));
  engine.change(textIn(CHOSEN, BOX, 'XG 상자'));
  engine.undo(false);
  assert.equal(boxes().length, 0);
  engine.undo(true);
  assert.deepEqual(only().font, CHOSEN);
  const { ref, rect } = only();
  engine.forgetFonts();
  // moved, it keeps its font and its look
  const moved: Rect = [rect[0], rect[1] + 100, rect[2], rect[3] + 100];
  assert.equal(engine.change({ op: 'move', page: 0, ref, rect: moved }).notice, undefined);
  assert.deepEqual(only().font, CHOSEN);
  assert.ok(ink(moved, blue).count > 30, 'drawn where it went');
  // changed, it goes to the default font, which an undo takes back
  assert.deepEqual(engine.change({ op: 'color', page: 0, ref, color: RED }).notice, { lost: CHOSEN.label });
  assert.equal(only().font, undefined);
  assert.ok(ink(only().rect, red).count > 30, 'drawn red in the default font');
  engine.undo(false);
  assert.deepEqual(only().font, CHOSEN);
  assert.deepEqual(engine.change({ op: 'contents', page: 0, ref, contents: 'XG 상자 둘', rect: moved }).notice, { lost: CHOSEN.label });
  engine.undo(false);
  // stretched as well
  assert.deepEqual(engine.change({ op: 'move', page: 0, ref, rect: [moved[0], moved[1], moved[2] + 40, moved[3]] }).notice, { lost: CHOSEN.label });
});

test('the letters a font lacks are counted, and another font draws them', () => {
  const probe = new mupdf.Font('probe', NANUM);
  const thai = 'ก';
  assert.equal(probe.encodeCharacter(thai.codePointAt(0)!), 0, 'NanumGothic has no Thai letters');
  probe.destroy();
  engine.useFont(CHOSEN.name, NANUM);
  engine.open(bookletPdf(1));
  assert.deepEqual(engine.change(textIn(CHOSEN, BOX, `상자 ${thai}${thai}`)).notice, { missing: 2 });
  assert.ok(ink(BOX, blue).count > 30);
});

test('a text box in a font of this computer keeps its letters in a flattened copy, a smaller copy and a file with passwords', () => {
  engine.useFont(CHOSEN.name, NANUM);
  engine.open(lockedPdf());
  assert.ok(engine.password('owner').ok);
  engine.change(textIn(CHOSEN, BOX, 'XG 상자'));
  const copies = { flattened: engine.save(null, true), smaller: engine.compress(), saved: engine.save(null, false) };
  engine.forgetFonts();
  for (const [name, bytes] of Object.entries(copies)) {
    engine.open(bytes);
    assert.ok(engine.password('user').ok, name);
    assert.ok(ink(BOX, blue).count > 30, `blue pixels in the ${name} file`);
  }
});

test('a text box in a font of this computer is as wide and as tall as mupdf lays out its text', () => {
  engine.useFont(CHOSEN.name, NANUM);
  engine.open(bookletPdf(1));
  // a new box keeps its line whole, however narrow it was drawn
  engine.change(textIn(CHOSEN, [72, 650, 100, 666], '마사토 3 : 상토 7'));
  const box = only();
  assert.ok(box.rect[2] > 130 && box.rect[3] - box.rect[1] < 2 * 14.4, `new box ${box.rect}`);
  const line = ink([72, 640, 595, 700], blue);
  assert.ok(line.count > 30 && line.right < box.rect[2], `its line ends at ${line.right}, the box at ${box.rect[2]}`);
  // an edit keeps the width and grows down to the last line mupdf breaks the text into
  engine.change({ op: 'contents', page: 0, ref: box.ref, contents: '마사토 3 : 상토 7 마사토 3 : 상토 7 마사토 3 : 상토 7', rect: box.rect });
  const grown = only();
  assert.ok(near(grown.rect.slice(0, 3), box.rect.slice(0, 3)), `edited box ${grown.rect}`);
  const lines = ink(grown.rect, blue);
  assert.ok(grown.rect[3] - grown.rect[1] > 2 * 14.4 && lines.bottom < grown.rect[3] - 1.5, `its last line ends at ${lines.bottom}, the box at ${grown.rect[3]}`);
  assert.ok(lines.right < grown.rect[2], `its lines end at ${lines.right}, the box at ${grown.rect[2]}`);
});

const SD_GOTHIC = '/System/Library/Fonts/AppleSDGothicNeo.ttc';
const GEORGIA = '/System/Library/Fonts/Supplemental/Georgia.ttf';

test('fonts of a Mac: a face of a collection by its PostScript name, and a font without Korean letters', { skip: existsSync(SD_GOTHIC) && existsSync(GEORGIA) ? false : 'not a Mac with these fonts' }, () => {
  const bold: Font = { name: 'AppleSDGothicNeo-Bold', label: 'Apple SD 산돌고딕 Neo 볼드체' };
  const georgia: Font = { name: 'Georgia', label: 'Georgia' };
  const check = engine.useFont(bold.name, readFileSync(SD_GOTHIC));
  assert.deepEqual(engine.useFont(georgia.name, readFileSync(GEORGIA)), { ok: true, whole: false });
  engine.open(bookletPdf(1));
  if (check.ok) {
    engine.change(textIn(bold, BOX, 'XG 상자'));
    const [box] = textBoxes(engine.save(null, false));
    assert.ok(box.names.some((name) => name.includes(bold.name)), `the fonts of its appearance: ${box.names}`);
    engine.change({ op: 'delete', page: 0, ref: only().ref });
  } else {
    assert.deepEqual(check, { ok: false, reason: 'restricted' });
  }
  // the Korean letters drawn in the default font
  assert.deepEqual(engine.change(textIn(georgia, BOX, 'XG 상자')).notice, { missing: 2 });
  engine.change(textIn(georgia, [72, 660, 300, 700], 'XG'));
  const korean = ink(BOX, blue).count - ink([72, 660, 300, 700], blue).count;
  assert.ok(korean > 20, `blue pixels of 상자 ${korean}`);
});

const SKIA = '/System/Library/Fonts/Supplemental/Skia.ttf';

test('a style of a variable font is drawn in its own weight, and a font that is not variable is used as it is', { skip: existsSync(SKIA) ? false : 'not a Mac with this font' }, async () => {
  const file = (bytes: Uint8Array) => new Uint8Array(bytes).buffer;
  const wasm = async () => file(readFileSync(new URL('../node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm', import.meta.url)));
  assert.equal(await plainFont('NanumGothic', 'Regular', file(NANUM), wasm), null);
  const drawn: number[] = [];
  for (const [name, style] of [['Skia-Regular_Light', 'Light'], ['Skia-Regular', 'Regular'], ['Skia-Regular_Bold', 'Bold'], ['Skia-Regular_Black', 'Black']]) {
    assert.ok(engine.useFont(name, (await plainFont(name, style, file(readFileSync(SKIA)), wasm))!).ok);
    engine.open(bookletPdf(1));
    engine.change({ op: 'text', page: 0, rect: BOX, color: BLUE, size: 24, contents: 'HIHIHI', font: { name, label: name } });
    const bytes = engine.save(null, false);
    // drawn as the file has it, without the font
    engine.forgetFonts();
    engine.open(bytes);
    drawn.push(ink(only().rect, blue).count);
  }
  assert.deepEqual(drawn, [...new Set(drawn)].sort((a, b) => a - b), `blue pixels, from light to black: ${drawn}`);
});

test('a style Windows leaves out of the PostScript name is found by its own name, and one not found is of normal weight, not Thin', { skip: existsSync(SKIA) ? false : 'not a Mac with this font' }, () => {
  const bytes = new Uint8Array(readFileSync(SKIA));
  const { tables } = engine.faceOf(bytes, 'Skia-Regular')!;
  const place = (name: string, style: string) => styleOf(bytes, tables.get('fvar')!, tables.get('name'), name, style);
  assert.deepEqual(place('Windows-Name', 'Bold'), place('Skia-Regular_Bold', 'Bold'));
  assert.notDeepEqual(place('Windows-Name', 'Bold'), place('Windows-Name', 'Regular'));
  // an fvar table of no styles, whose weight goes from 100, where it starts, to 900
  const fvar = new DataView(new ArrayBuffer(36));
  [1, 0, 16, 2, 1, 20, 0, 8].forEach((value, i) => fvar.setUint16(2 * i, value));
  [0x77676874, 100 << 16, 100 << 16, 900 << 16].forEach((value, i) => fvar.setUint32(16 + 4 * i, value));
  assert.deepEqual(styleOf(new Uint8Array(fvar.buffer), 0, undefined, 'Noto-Sans-KR', 'Regular'), [{ axis: 0x77676874, value: 400 }]);
});

/** The fvar and name tables of a variable font of a weight axis from 100 to 900 and a size axis from 5 to 36, both starting at the least, with `styles`, at the places given. */
function stylesFile(styles: [name: string, weight: number, size: number][]): { bytes: Uint8Array; names: number } {
  const names = 56 + 12 * styles.length;
  const strings = 6 + 12 * styles.length;
  const text = styles.map(([name]) => name).join('');
  const view = new DataView(new ArrayBuffer(names + strings + 2 * text.length));
  [1, 0, 16, 2, 2, 20, styles.length, 12].forEach((value, i) => view.setUint16(2 * i, value));
  [['wght', 100, 900], ['opsz', 5, 36]].forEach(([tag, min, max], i) => {
    [...(tag as string)].forEach((c, j) => view.setUint8(16 + 20 * i + j, c.charCodeAt(0)));
    [min, min, max].forEach((value, j) => view.setUint32(20 + 20 * i + 4 * j, (value as number) << 16));
  });
  [0, styles.length, strings].forEach((value, i) => view.setUint16(names + 2 * i, value));
  let at = 0;
  styles.forEach(([name, weight, size], i) => {
    view.setUint16(56 + 12 * i, 256 + i);
    [weight, size].forEach((value, j) => view.setUint32(60 + 12 * i + 4 * j, value << 16));
    [3, 1, 0x409, 256 + i, 2 * name.length, at].forEach((value, j) => view.setUint16(names + 6 + 12 * i + 2 * j, value));
    at += 2 * name.length;
  });
  [...text].forEach((c, i) => view.setUint16(names + strings + 2 * i, c.charCodeAt(0)));
  return { bytes: new Uint8Array(view.buffer), names };
}

test('each style of Segoe UI Variable is found, though Windows gives the words of its name in another order than the file', () => {
  const weights = { Light: 300, Semilight: 350, '': 400, Semibold: 600, Bold: 700 };
  const sizes = { Small: 8, Text: 10, Display: 36 };
  const all = Object.entries(sizes).flatMap(([size, opsz]) => Object.entries(weights).map(([weight, wght]) => ({ size, opsz, weight, wght })));
  // the file has Bold Display, and Regular alone for Text
  const { bytes, names } = stylesFile(all.map(({ size, opsz, weight, wght }) => [weight ? `${weight} ${size}` : size === 'Text' ? 'Regular' : size, wght, opsz]));
  for (const { size, opsz, weight, wght } of all) {
    const style = `${size} ${weight}`.trim();
    const places = styleOf(bytes, 0, names, `Segoe-UI-Variable-${style.replace(' ', '-')}`, style).map(({ value }) => value);
    // Text itself is told by no name: of normal weight, in the size the file starts from
    assert.deepEqual(places, style === 'Text' ? [400] : [wght, opsz], style);
  }
});

test('the styles of a variable font, which share the full name of their file on a Mac, are each named by their own', () => {
  const named = (all: [label: string, style: string][]) => namedApart(all.map(([label, style]) => ({ name: style, label, style }))).map(({ label }) => label);
  assert.deepEqual(named([['Asta Sans Light', 'Light'], ['Asta Sans Light', 'Regular'], ['Asta Sans Light', 'Bold']]), ['Asta Sans Light', 'Asta Sans Regular', 'Asta Sans Bold']);
  assert.deepEqual(named([['Arimo Regular', 'Regular'], ['Arimo Regular', 'Bold'], ['Arimo Italic', 'Italic'], ['Arimo Italic', 'Bold Italic']]), ['Arimo Regular', 'Arimo Bold', 'Arimo Italic', 'Arimo Bold Italic']);
  assert.deepEqual(named([['Skia', 'Regular'], ['Skia', 'Black Condensed']]), ['Skia Regular', 'Skia Black Condensed']);
  // names of their own stay as they are
  assert.deepEqual(named([['나눔고딕', 'Regular'], ['나눔고딕 Bold', 'Bold']]), ['나눔고딕', '나눔고딕 Bold']);
});

test('the families of Windows, which Chrome names in English only, are listed and found by their Korean names, and found by the English ones', () => {
  const malgun = asFamily('Malgun Gothic', [
    { name: 'MalgunGothic', label: 'Malgun Gothic', style: 'Regular' },
    { name: 'MalgunGothicBold', label: 'Malgun Gothic Bold', style: 'Bold' },
  ]);
  assert.equal(malgun.label, '맑은 고딕');
  assert.deepEqual(malgun.faces.map((face) => face.label), ['맑은 고딕', '맑은 고딕 Bold']);
  for (const words of ['맑은', '맑은 고딕 bold', 'malgun', 'malgun gothic bold', '']) assert.ok(isFound(malgun, words), words);
  assert.ok(!isFound(malgun, '굴림'));
  // the name the font itself has, as on a Mac, and a family with no Korean name
  assert.equal(asFamily('NanumGothic', [{ name: 'NanumGothic', label: '나눔고딕', style: 'Regular' }]).label, '나눔고딕');
  assert.equal(asFamily('Arial', [{ name: 'ArialMT', label: 'Arial', style: 'Regular' }]).label, 'Arial');
});

const NOTO_CJK = ['Library/Fonts/NotoSansCJKkr-Regular.otf', 'AppData/Local/Microsoft/Windows/Fonts/NotoSansCJKkr-Regular.otf'].map((path) => join(homedir(), path)).find(existsSync);

test('a font with outlines of many parts, as Noto Sans CJK KR, goes in cut to its letters, drawn as in the whole font', { skip: NOTO_CJK ? false : 'not a computer with this font' }, async () => {
  const font: Font = { name: 'NotoSansCJKkr-Regular', label: 'Noto Sans CJK KR' };
  const file = new Uint8Array(readFileSync(NOTO_CJK!));
  const wasm = async () => new Uint8Array(readFileSync(new URL('../node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm', import.meta.url))).buffer;
  const drawn = [file, (await plainFont(font.name, 'Regular', file.slice().buffer, wasm))!].map((bytes) => {
    assert.ok(engine.useFont(font.name, bytes).ok);
    engine.open(bookletPdf(1));
    engine.change(textIn(font, BOX, '한글 Latin 뷁 漢字 123'));
    const pdf = engine.save(null, false);
    // drawn as the file has it, without the font
    engine.forgetFonts();
    engine.open(pdf);
    return { size: pdf.length, pixels: engine.render(0, 2).pixels, text: engine.list()[0][0].contents };
  });
  assert.ok(drawn[1].size < 1_500_000, `${drawn[1].size} bytes, with the font whole ${drawn[0].size}`);
  assert.deepEqual(drawn[1].pixels, drawn[0].pixels);
  assert.equal(drawn[1].text, '한글 Latin 뷁 漢字 123');
});
