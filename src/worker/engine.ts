// The mupdf side of the viewer: one open document, its page pictures, outline,
// links, text search, text selection, annotations, form fields, the pages
// themselves and the undo history of changes. It knows nothing about worker
// messages, so Node tests can call it. Places it gives and takes are relative
// to the top left corner of each page (mupdf's page box may start elsewhere).
import * as mupdf from 'mupdf';
import { erase, GRAIN_BITS, GRAIN_SIZE, grainSpecks } from '../shared/ink.ts';
import { erasedLook, keepLook, lookOf, movedLook, onto, type PenLook } from './pens.ts';
import {
  allows,
  type Access,
  type Annot,
  type Change,
  type Color,
  type Committed,
  type Destination,
  type Edited,
  type Field,
  type FileLock,
  type FindHit,
  type FindOptions,
  type Font,
  type FontCheck,
  type FontNotice,
  type Grant,
  GRANTS,
  type History,
  type Inserted,
  type Listed,
  type Locks,
  NOTE_SIZE,
  type OpenResult,
  type OutlineNode,
  type Overlay,
  type PageEdit,
  type PageLink,
  type PageSize,
  type Permission,
  type Point,
  type Rect,
  type Security,
  type SelectMode,
  type Selection,
  type Unsaved,
} from '../shared/protocol.ts';

let doc: mupdf.PDFDocument | null = null;
/**
 * The password the document was opened with, '' for none, kept while it is
 * open: a wrong owner password leaves mupdf's decryption key wrong until the
 * document is unlocked with it again.
 */
let opening = '';
/** The file the document was opened from or last saved to, which saves and extract() copy it into. */
let original: ArrayBuffer | Uint8Array | null = null;
/** Whether the owner password was given, which lifts every permission. */
let owner = false;
/** The journal position the file was saved at: 0 as opened, -1 once no undo or redo leads back to it. */
let savedAt = 0;
/** The passwords the next save puts on, set with secure(); null keeps the file's own. */
let pending: Exclude<Security, 'keep'> | null = null;
/** The last save that was not flattened, until commit(): the journal position it saved, the passwords it put on, and those that waited for it. */
let saving: { position: number; security: Security; waited: Exclude<Security, 'keep'> | null } | null = null;
/** What a file without passwords is: open to everything. */
const UNLOCKED: FileLock = { encrypted: false, open: false, allow: GRANTS };
/** The file's passwords, without the passwords themselves. */
let lock = UNLOCKED;
export const PERMISSIONS: Permission[] = ['print', 'print-hq', 'copy', 'annotate', 'form', 'assemble'];
/** Each page's box in mupdf's page space. */
let boxes: mupdf.Rect[] = [];
/** The text of the pages used last, kept for selection and find; the oldest is first. */
const texts = new Map<number, mupdf.StructuredText>();
const KEEP_TEXTS = 4;
/** Each page's plain text once find or hasText has read it, kept while the document is open. */
let plain: (string | undefined)[] = [];
/** Characters of the line shown before and after a match in the find results. */
const BEFORE = 12;
const AFTER = 40;

/** How mupdf names the scripts it asks a CJK font for. */
const CJK = new Set(['KR', 'JP', 'SC', 'TC']);
/** How wide the Korean font draws U+0020 to U+007E, in thousandths of an em (see addKoreanWidths). */
let koreanWidths: number[] = [];

/**
 * How a text box in a font of this computer (글꼴) names the font in its DS:
 * its PostScript name after this, as one of mupdf's own names, Helvetica say,
 * would never reach the font hook.
 */
const FONT_PREFIX = 'hpv-';
/** The key of such a text box that keeps the font's name as shown, which only this viewer reads. */
const FONT_LABEL = 'HPVFont';
/** The fonts of this computer the viewer gave, by PostScript name; one goes into a PDF cut to the letters its text boxes use, unless `whole`. */
const fonts = new Map<string, { font: mupdf.Font; whole: boolean }>();
/** Whether the font hook gives mupdf the fonts of this computer: only while it draws text boxes in a scratch document (drawApart). */
let lending = false;
/** What the text box of the change being made had to do without, which change() tells. */
let notice: FontNotice | undefined;

/**
 * Gives mupdf the Korean font, as mupdf.js carries no CJK font: without one a
 * text box or a form field holding Hangul gets no new appearance, and a PDF
 * that leaves its Korean font out of the file shows no Korean. It goes for
 * every CJK script, since mupdf asks for Japanese or Chinese when Hanja or CJK
 * punctuation such as 「」 comes without a language, and one letter without a
 * font fails the whole appearance. The PDF only names the font (Batang for
 * Korean), so saved files do not grow.
 *
 * Letters a text box's font of this computer lacks, which mupdf asks for
 * without a name, get a copy of the font of their own: once mupdf stands the
 * first in for a font a PDF only names, it keeps it out of every file
 * (pdf-device.c), and these go in, cut to the letters used (drawApart).
 */
export function useKoreanFont(data: ArrayBuffer | Uint8Array): void {
  const font = new mupdf.Font('NanumGothic', data);
  const filler = new mupdf.Font('NanumGothic', data);
  mupdf.installLoadFontFunction((name, script) => {
    if (name.startsWith(FONT_PREFIX)) return lending ? (fonts.get(name.slice(FONT_PREFIX.length))?.font ?? null) : null;
    if (!CJK.has(script)) return null;
    return name === 'undefined' ? filler : font; // mupdf.js names no font so (wasm-mupdf.c)
  });
  koreanWidths = Array.from({ length: 95 }, (_, i) => Math.round(font.advanceGlyph(font.encodeCharacter(0x20 + i)) * 1000));
}

/** fsType bits (OpenType OS/2) of a font whose maker keeps it out of documents, or lets in only its bitmaps: mupdf then cannot draw a text box in it (font.c). */
const KEPT_OUT = 0x0002 | 0x0200;
/** The fsType bit of a font whose maker lets it into a document only whole. */
const WHOLE_ONLY = 0x0100;
export const isWholeOnly = ({ fsType }: { fsType: number }) => (fsType & WHOLE_ONLY) !== 0;

/**
 * Takes font `name` (PostScript) of this computer from its file `data`, or
 * from a collection holding it with others, for text boxes to be written in.
 * A font its maker keeps out of documents is refused.
 */
export function useFont(name: string, data: ArrayBuffer | Uint8Array): FontCheck {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  try {
    const face = faceOf(bytes, name);
    if (!face) return { ok: false, reason: 'broken' };
    if (face.fsType & KEPT_OUT) return { ok: false, reason: 'restricted' };
    const whole = isWholeOnly(face);
    fonts.set(name, { font: new mupdf.Font(name, bytes, face.index), whole });
    return { ok: true, whole };
  } catch {
    return { ok: false, reason: 'broken' }; // a file cut short, or one mupdf cannot read
  }
}

/** Lets go of the fonts of this computer given so far, as a worker started anew has none. */
export function forgetFonts(): void {
  for (const { font } of fonts.values()) font.destroy();
  fonts.clear();
}

/**
 * Where font `name` lies in font file `bytes`, a collection (.ttc) or a font
 * alone, where its tables start, and its fsType, the embedding its maker
 * allows; null when a collection holds no font of that name.
 */
export function faceOf(bytes: Uint8Array, name: string): { index: number; tables: Map<string, number>; fsType: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  const starts = tag(0) === 'ttcf' ? Array.from({ length: view.getUint32(8) }, (_, i) => view.getUint32(12 + 4 * i)) : [0];
  for (const [index, start] of starts.entries()) {
    const tables = new Map<string, number>();
    for (let i = 0; i < view.getUint16(start + 4); i++) tables.set(tag(start + 12 + 16 * i), view.getUint32(start + 20 + 16 * i));
    if (starts.length > 1 && namesOf(bytes, tables.get('name'), 6)[0] !== name) continue;
    const os2 = tables.get('OS/2');
    return { index, tables, fsType: os2 === undefined ? 0 : view.getUint16(os2 + 8) };
  }
  return null;
}

/** The names of name ID `id`, 6 for the PostScript name, in the name table at `at` of a font file, one for each language it has. */
export function namesOf(bytes: Uint8Array, at: number | undefined, id: number): string[] {
  if (at === undefined) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const strings = at + view.getUint16(at + 4);
  const names: string[] = [];
  for (let i = 0; i < view.getUint16(at + 2); i++) {
    const record = at + 6 + 12 * i;
    if (view.getUint16(record + 6) !== id) continue;
    const text = bytes.subarray(strings + view.getUint16(record + 10), strings + view.getUint16(record + 10) + view.getUint16(record + 8));
    // a Macintosh name has a byte a letter, the others two (UTF-16)
    names.push(view.getUint16(record) === 1 ? String.fromCharCode(...text) : String.fromCharCode(...Array.from({ length: text.length / 2 }, (_, j) => (text[2 * j] << 8) | text[2 * j + 1])));
  }
  return names;
}

/**
 * Opens a PDF in place of the current one. A locked PDF stays open, waiting
 * for password(); a file mupdf reads as something other than a PDF is broken.
 * `base` is the file a document kept in this browser was saved from: later
 * saves start from it, and the document differs from it from the start.
 */
export function open(data: ArrayBuffer | Uint8Array, base?: ArrayBuffer | Uint8Array): OpenResult {
  close();
  try {
    const file = mupdf.Document.openDocument(data, 'application/pdf');
    doc = file.asPDF();
    original = base ?? data;
    savedAt = base ? -1 : 0;
    if (!doc) file.destroy();
    else if (doc.needsPassword()) return { ok: false, reason: 'password' };
    else return password(''); // a document without an open password lets '' in
  } catch {
    // a file that mupdf cannot read counts as broken
  }
  return broken();
}

/** Tries a password on the document open() left locked; one that does not fit leaves it locked. */
export function password(text: string): OpenResult {
  const level = opened().authenticatePassword(text);
  return level ? unlocked(text, level) : { ok: false, reason: 'password' };
}

/**
 * Reads the pages of the document `password` opened. `level` is what
 * authenticatePassword answered: 1 no password, 2 the user password, 4 or 6
 * the owner password.
 */
function unlocked(password: string, level: number): OpenResult {
  opening = password;
  owner = (level & 4) !== 0;
  try {
    repairNow(opened());
    // every change from now on is a step of the undo history; a change made
    // outside an operation then throws, so each one runs in change()
    opened().enableJournal();
    boxes = readBoxes();
    lock = readLock();
    if (boxes.length) return { ok: true, pages: sizes(), access: access() };
  } catch {
    // a page tree that mupdf cannot read counts as broken
  }
  return broken();
}

/**
 * Has mupdf repair a damaged `pdf` now, before anything changes. It reads an
 * object only when something needs it, and at the first one that is not where
 * the file says, it builds the document anew from the file, dropping every
 * change made until then. It does so once at most.
 */
function repairNow(pdf: mupdf.PDFDocument): void {
  const count = pdf.countObjects();
  for (let n = 1; n < count && !pdf.wasRepaired(); n++) {
    const obj = pdf.newIndirect(n);
    obj.isDictionary(); // reads the object
    obj.destroy();
  }
}

function broken(): OpenResult {
  close();
  return { ok: false, reason: 'broken' };
}

/** Lifts every permission when `password` is the owner password; any other changes nothing. */
export function unlock(password: string): Access {
  const pdf = opened();
  if (pdf.authenticatePassword(password) & 4) owner = true;
  else pdf.authenticatePassword(opening); // puts the decryption key back
  return access();
}

/** What the open document allows; nothing is denied to the owner. */
function access(): Access {
  const pdf = opened();
  const method = pdf.getMetaData('encryption');
  return {
    encrypted: method !== undefined && method !== 'None',
    owner,
    denied: owner ? [] : PERMISSIONS.filter((p) => !pdf.hasPermission(p)),
  };
}

/** Frees the open document and forgets its password. Garbage collection alone would leave its WASM memory in use. */
export function close(): void {
  for (const text of texts.values()) text.destroy();
  texts.clear();
  plain = [];
  doc?.destroy();
  doc = null;
  boxes = [];
  opening = '';
  original = null;
  owner = false;
  savedAt = 0;
  pending = null;
  saving = null;
  lock = UNLOCKED;
}

function opened(): mupdf.PDFDocument {
  if (!doc) throw new Error('no open document');
  return doc;
}

/** Runs `use` on page `index` and frees the page, and the annotations read from it, after. */
function withPage<T>(index: number, use: (page: mupdf.PDFPage) => T): T {
  const page = opened().loadPage(index);
  try {
    return use(page);
  } finally {
    for (const annot of [...(page._annots ?? []), ...(page._widgets ?? [])]) annot.destroy();
    page.destroy();
  }
}

/**
 * Draws page `index`, or only `clip` of it, at `scale` device pixels per
 * point, with its annotations unless `annots` is false, as opaque RGBA.
 */
export function render(index: number, scale: number, annots = true, clip?: Rect): { width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> } {
  return withPage(index, (page) => {
    const matrix = mupdf.Matrix.scale(scale, scale);
    let pixmap: mupdf.Pixmap | undefined;
    let device: mupdf.DrawDevice | undefined;
    try {
      // toPixmap() draws on white too, but without an alpha channel; with one,
      // the pixels are already the RGBA that ImageData takes.
      // the pixmap covers the part drawn; the page drawn over it leaves the rest out
      const bounds = clip ? absoluteRect(index, clip) : page.getBounds();
      pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, mupdf.Rect.transform(bounds, matrix), true);
      pixmap.clear(255);
      device = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
      if (annots) {
        page.run(device, matrix);
      } else {
        page.runPageContents(device, matrix);
        page.runPageWidgets(device, matrix);
      }
      device.close();
      // getPixels() is a view into WASM memory, so it is copied before the pixmap goes
      return { width: pixmap.getWidth(), height: pixmap.getHeight(), pixels: pixmap.getPixels().slice() };
    } finally {
      device?.destroy();
      pixmap?.destroy();
    }
  });
}

/** The document's outline, or an empty list when it has none. */
export function outline(): OutlineNode[] {
  const nodes = (items: NonNullable<ReturnType<mupdf.Document['loadOutline']>>): OutlineNode[] =>
    items.map((item) => ({ title: item.title ?? '', open: item.open, children: nodes(item.down ?? []), ...destination(item.uri) }));
  return nodes(opened().loadOutline() ?? []);
}

/** The links on page `index` that lead somewhere this viewer can go. */
export function links(index: number): PageLink[] {
  return withPage(index, (page) =>
    page.getLinks().flatMap((link) => {
      try {
        const place = destination(link.getURI());
        return place.target || place.uri ? [{ rect: relative(index, link.getBounds()), ...place }] : [];
      } finally {
        link.destroy();
      }
    }),
  );
}

const NOWHERE: Destination = { target: null, uri: null };

/**
 * Where a link address leads. Addresses inside the document ("#page=3",
 * named places) become a page and height; of the others only web and mail
 * addresses are kept, so a PDF cannot hand the viewer a javascript: link.
 */
function destination(uri: string | undefined): Destination {
  if (!uri) return NOWHERE;
  if (URL.canParse(uri)) return { target: null, uri: ['http:', 'https:', 'mailto:'].includes(new URL(uri).protocol) ? uri : null };
  try {
    const { page, y } = opened().resolveLinkDestination(uri);
    if (page >= 0 && page < boxes.length) return { target: { page, y: Number.isFinite(y) ? y - boxes[page][1] : null }, uri: null };
  } catch {
    // a damaged destination leads nowhere
  }
  return NOWHERE;
}

/** The structured text of page `index`, from the cache when it was used lately. */
function text(index: number): mupdf.StructuredText {
  let found = texts.get(index);
  if (found) texts.delete(index); // put back below as the newest
  else found = withPage(index, (page) => page.toStructuredText(''));
  texts.set(index, found);
  for (const [old, oldText] of texts) {
    if (texts.size <= KEEP_TEXTS) break;
    oldText.destroy();
    texts.delete(old);
  }
  return found;
}

/** Drops what is kept of the text of page `index`, which a text box or a field may have changed. */
function forget(index: number): void {
  texts.get(index)?.destroy();
  texts.delete(index);
  plain[index] = undefined;
}

type Glyph = { c: string; quad: mupdf.Quad };

/** The page's text as lines of characters with their places. */
function lines(page: mupdf.StructuredText): Glyph[][] {
  const all: Glyph[][] = [];
  page.walk({
    beginLine: () => void all.push([]),
    onChar: (c, _origin, font, _size, quad) => {
      font.destroy(); // walk() makes a font object for every character
      all.at(-1)?.push({ c, quad });
    },
  });
  return all;
}

/** What goes on the letter before it once letters are taken apart: the vowels and final consonants of Korean, accents, and the voicing marks of Japanese. */
const JOINS = /[\u1160-\u11ff\u0300-\u036f\u3099\u309a]/;
const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);

/**
 * Every match of `needle` on page `index`. A match does not run from one line
 * into the next; mupdf's own search does, but it gives no words around a match.
 * Letters are compared taken apart, as a PDF made on a Mac may hold Korean.
 */
export function find(index: number, needle: string, { matchCase, wholeWord }: FindOptions): FindHit[] {
  const fold = (s: string) => (matchCase ? s : s.toLowerCase()).normalize('NFD');
  const wanted = fold(needle);
  if (!wanted) return [];
  // The plain text, folded character by character as the lines are below, tells
  // cheaply whether the page can match at all; walking its characters costs far more.
  const all = (plain[index] ??= text(index).asText());
  if (!Array.from(all, fold).join('').includes(wanted)) return [];
  const hits: FindHit[] = [];
  for (const line of lines(text(index))) {
    // the folded line, and for each of its code units the character it came from
    let folded = '';
    const charAt: number[] = [];
    line.forEach((glyph, i) => {
      const f = fold(glyph.c);
      folded += f;
      for (let k = 0; k < f.length; k++) charAt.push(i);
    });
    for (let at = folded.indexOf(wanted); at >= 0; at = folded.indexOf(wanted, at + wanted.length)) {
      if (JOINS.test(folded[at + wanted.length] ?? '')) continue; // 가 is not in 각
      const first = charAt[at];
      const last = charAt[at + wanted.length - 1];
      if (wholeWord && (isWordChar(line[first - 1]?.c) || isWordChar(line[last + 1]?.c))) continue;
      const join = (from: number, to: number) => line.slice(Math.max(0, from), to).map((g) => g.c).join('');
      hits.push({
        rect: relative(index, bounds(line.slice(first, last + 1).map((g) => g.quad))),
        before: (first > BEFORE ? '…' : '') + join(first - BEFORE, first).trimStart(),
        match: join(first, last + 1),
        after: join(last + 1, last + 1 + AFTER) + (line.length > last + 1 + AFTER ? '…' : ''),
      });
    }
  }
  return hits;
}

/** Whether page `index` has text to select and mark, unlike a page scanned as a picture. */
export function hasText(index: number): boolean {
  return (plain[index] ??= text(index).asText()).trim() !== '';
}

/**
 * The text between two points on page `index`: its rectangles and the text
 * itself. With `words` or `lines` the selection grows to whole words or lines.
 */
export function select(index: number, from: Point, to: Point, mode: SelectMode): Selection {
  const page = text(index);
  const [ox, oy] = boxes[index];
  let a: mupdf.Point = [from[0] + ox, from[1] + oy];
  let b: mupdf.Point = [to[0] + ox, to[1] + oy];
  if (mode !== 'chars') {
    // snap() answers with the selection's handles: its start edge in the
    // upper and lower left corners, its end edge in the right ones
    const q = page.snap(a, b, mode);
    a = [(q[0] + q[4]) / 2, (q[1] + q[5]) / 2];
    b = [(q[2] + q[6]) / 2, (q[3] + q[7]) / 2];
  }
  return { rects: page.highlight(a, b, 500).map((q) => relative(index, bounds([q]))), text: page.copy(a, b) };
}

/** The smallest upright rectangle around some quads. */
function bounds(quads: mupdf.Quad[]): mupdf.Rect {
  const xs = quads.flatMap((q) => [q[0], q[2], q[4], q[6]]);
  const ys = quads.flatMap((q) => [q[1], q[3], q[5], q[7]]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function relative(index: number, [x0, y0, x1, y1]: mupdf.Rect): Rect {
  const [ox, oy] = boxes[index];
  return [x0 - ox, y0 - oy, x1 - ox, y1 - oy];
}

/** A place on page `index` in mupdf's page space. */
function absolute(index: number, [x, y]: Point): mupdf.Point {
  const [ox, oy] = boxes[index];
  return [x + ox, y + oy];
}

function absoluteRect(index: number, [x0, y0, x1, y1]: Rect): mupdf.Rect {
  return [...absolute(index, [x0, y0]), ...absolute(index, [x1, y1])];
}

// ---------- the pages themselves ----------

/** What the journal names a step of the pages, which an undo or a redo reads every page again after: "pages move". */
const PAGES = 'pages';
/** What a page takes from the page tree when it has none of its own. */
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

/** Each page's box in mupdf's page space. */
function readBoxes(): mupdf.Rect[] {
  return Array.from({ length: opened().countPages() }, (_, i) => withPage(i, (page) => page.getBounds()));
}

function sizes(): PageSize[] {
  return boxes.map(([x0, y0, x1, y1]) => ({ width: x1 - x0, height: y1 - y0 }));
}

/**
 * Adds a blank page, deletes, turns or moves pages, as one step of the undo
 * history. Refused when the document's permissions do not allow assembling,
 * and deleting every page is refused.
 */
export function assemble(edit: PageEdit): Edited {
  mayAssemble(edit.op);
  switch (edit.op) {
    case 'blank': {
      const { at } = edit;
      return pageStep('blank', (pdf) => {
        // the size the page before it shows; first in the document, the size of the page after it
        const [x0, y0, x1, y1] = boxes[Math.max(at - 1, 0)];
        const page = pdf.addPage([0, 0, x1 - x0, y1 - y0], 0, {}, '');
        pdf.insertPage(at, page);
        page.destroy();
      });
    }
    case 'delete': {
      const pages = unique(edit.pages);
      // refused before the step begins, which would drop the steps an undo took back
      if (pages.length >= boxes.length) throw new Error('a document keeps at least one page');
      return pageStep('delete', (pdf) => {
        unlink(pdf, pages);
        dropFields(pdf, annotsOf(pages.map((index) => pdf.findPage(index))));
        for (const index of pages.reverse()) pdf.deletePage(index);
      });
    }
    case 'rotate': {
      const pages = unique(edit.pages);
      return pageStep('rotate', (pdf) => {
        for (const index of pages) {
          const page = pdf.findPage(index);
          const turns = Math.round(page.getInheritable('Rotate').asNumber() / 90) + 1;
          page.put('Rotate', (((turns % 4) + 4) % 4) * 90);
          page.destroy();
        }
      });
    }
    case 'move':
      return move(unique(edit.pages), edit.to);
  }
}

/** Puts `pages` at the place `to`, counted before they move. A move that leaves every page where it was makes no step. */
function move(pages: number[], to: number): Edited {
  // the place counted again without the pages that move
  const at = to - pages.filter((index) => index < to).length;
  if (pages.every((index, k) => index === at + k)) return edited([]);
  return pageStep('move', (pdf) => {
    const moving = pages.map((index) => pdf.findPage(index));
    // a page keeps what it takes from its parent in the page tree, which may be another one after the move
    for (const page of moving) {
      for (const key of INHERITED) {
        const value = page.getInheritable(key);
        if (page.get(key).isNull() && !value.isNull()) page.put(key, value);
      }
    }
    for (const index of [...pages].reverse()) pdf.deletePage(index);
    moving.forEach((page, k) => pdf.insertPage(at + k, page));
    moving.forEach((page) => page.destroy());
  });
}

/**
 * Makes the outline entries, and the links on the other pages, that lead to
 * `pages` lead nowhere. Done before the pages go: mupdf takes a destination
 * whose page is gone for the first page.
 */
function unlink(pdf: mupdf.PDFDocument, pages: number[]): void {
  const gone = new Set(pages.map((index) => pdf.findPage(index).asIndirect()));
  const leadsAway = (dest: mupdf.PDFObject): boolean => {
    if (dest.isArray()) return gone.has(dest.get(0).asIndirect());
    if (!dest.isString() && !dest.isName()) return false;
    const name = dest.isString() ? dest.asString() : dest.asName();
    return pages.includes(destination(`#nameddest=${encodeURIComponent(name)}`).target?.page ?? -1);
  };
  const strip = (item: mupdf.PDFObject): void => {
    // paths from the item itself, as get() on a missing object throws
    const goTo = item.get('A', 'S').asName() === 'GoTo';
    if (!leadsAway(goTo ? item.get('A', 'D') : item.get('Dest'))) return;
    item.delete('Dest');
    item.delete('A');
  };
  // the outline, an entry once each, as a damaged file may loop
  const seen = new Set<number>();
  const stack = [pdf.getTrailer().get('Root', 'Outlines', 'First')];
  while (stack.length) {
    const item = stack.pop()!;
    if (!item.isDictionary() || seen.has(item.asIndirect())) continue;
    seen.add(item.asIndirect());
    strip(item);
    stack.push(item.get('Next'), item.get('First'));
  }
  boxes.forEach((_, index) => {
    if (pages.includes(index)) return;
    pdf.findPage(index).get('Annots').forEach((annot) => {
      if (annot.get('Subtype').asName() === 'Link') strip(annot);
    });
  });
}

/** The annotations of `pages` that have a number of their own. */
const annotsOf = (pages: mupdf.PDFObject[]): mupdf.PDFObject[] =>
  pages.flatMap((page) => {
    const annots: mupdf.PDFObject[] = [];
    page.get('Annots').forEach((annot) => {
      if (annot.isIndirect()) annots.push(annot);
    });
    return annots;
  });

/** Takes the form fields among `annots`, those of pages that go, out of the form, which would keep them and what they hold; a field shown on a page that stays stays too. */
function dropFields(pdf: mupdf.PDFDocument, annots: mupdf.PDFObject[]): void {
  const form = pdf.getTrailer().get('Root', 'AcroForm');
  if (!form.isDictionary()) return;
  /** Takes `ref` out of the list `key` of `holder`, and gives how many are left. */
  const takeOut = (holder: mupdf.PDFObject, key: string, ref: number): number => {
    const kept: mupdf.PDFObject[] = [];
    const list = holder.get(key);
    list.forEach((item) => {
      if (item.asIndirect() !== ref) kept.push(item);
    });
    if (kept.length < list.length) holder.put(key, kept);
    return kept.length;
  };
  for (const annot of annots) {
    if (annot.get('Subtype').asName() !== 'Widget') continue;
    let field = annot;
    // a field goes with the last place it is shown at, and what groups fields with the last of them
    while (field.get('Parent').isDictionary() && !takeOut(field.get('Parent'), 'Kids', field.asIndirect())) field = field.get('Parent');
    if (!field.get('Parent').isDictionary()) takeOut(form, 'Fields', field.asIndirect());
    takeOut(form, 'CO', field.asIndirect());
  }
}

/** Page numbers once each, in order. */
function unique(pages: number[]): number[] {
  return [...new Set(pages)].sort((a, b) => a - b);
}

/**
 * Puts every page of another PDF in at the place `at`, as one step of the
 * undo history. `password` opens a locked one; one that does not allow
 * copying needs its owner password (DESIGN 「쪽 관리」).
 */
export function insert(at: number, data: ArrayBuffer | Uint8Array, password: string): Inserted {
  mayAssemble('insert');
  let source: mupdf.PDFDocument | null = null;
  try {
    const file = mupdf.Document.openDocument(data, 'application/pdf');
    source = file.asPDF();
    if (!source) file.destroy();
  } catch {
    // a file that mupdf cannot read counts as broken
  }
  if (!source) return { ok: false, reason: 'broken' };
  const from = source;
  try {
    let level = from.authenticatePassword(password);
    // a wrong owner password of a file anyone can open leaves its key wrong, which its empty password puts back
    if (!level && !from.needsPassword()) level = from.authenticatePassword('');
    if (!level) return { ok: false, reason: 'password' };
    if (!(level & 4) && !from.hasPermission('copy')) return { ok: false, reason: 'denied' };
    repairNow(from);
    let count = 0;
    try {
      count = from.countPages();
    } catch {
      // a page tree that mupdf cannot read counts as broken
    }
    if (!count) return { ok: false, reason: 'broken' };
    let whole = true;
    const edited = pageStep('insert', (pdf) => {
      // the map copies what the pages share, as fonts, only once
      const map = pdf.newGraftMap();
      try {
        for (let k = 0; k < count; k++) {
          map.graftPage(at + k, from, k);
          if (!bringAnnots(map, from.findPage(k), pdf.findPage(at + k))) whole = false;
        }
      } finally {
        map.destroy();
      }
    });
    return { ok: true, count, whole, ...edited };
  } finally {
    from.destroy();
  }
}

/** Keys not taken along from another PDF: they lead to its pages, which would come whole, to its scripts or to its structure tree. */
const STAYS = new Set(['P', 'Popup', 'IRT', 'Parent', 'A', 'AA', 'Dest', 'Next', 'StructParent']);

/**
 * Puts the annotations of page `from` of another PDF, which `graftPage`
 * leaves out, on its copy `to`, and tells whether all came. Form fields stay
 * behind, as they need the form of their document, and so do links other
 * than those to the web.
 */
function bringAnnots(map: mupdf.PDFGraftMap, from: mupdf.PDFObject, to: mupdf.PDFObject): boolean {
  const pdf = opened();
  const take = (source: mupdf.PDFObject): mupdf.PDFObject => {
    const copy = pdf.newDictionary();
    source.forEach((value, key) => {
      if (!STAYS.has(String(key))) copy.put(key, map.graftObject(value));
    });
    return copy;
  };
  let whole = true;
  const taken: { annot: mupdf.PDFObject; copy: mupdf.PDFObject }[] = [];
  from.get('Annots').forEach((annot) => {
    if (!annot.isDictionary()) return;
    const kind = annot.get('Subtype').asName();
    if (kind === 'Widget' || (kind === 'Link' && annot.get('A', 'S').asName() !== 'URI')) {
      whole = false;
      return;
    }
    const copy = pdf.addObject(take(annot));
    copy.put('P', to);
    if (kind === 'Link') copy.put('A', take(annot.get('A')));
    taken.push({ annot, copy });
  });
  if (!taken.length) return whole;
  // a note and its popup, and an answer and its note, lead to each other's copies
  const copies = new Map(taken.map(({ annot, copy }) => [annot.asIndirect(), copy]));
  for (const { annot, copy } of taken) {
    for (const key of ['Popup', 'IRT', 'Parent']) {
      const other = annot.get(key);
      const target = other.isIndirect() && copies.get(other.asIndirect());
      if (target) copy.put(key, target);
    }
  }
  to.put('Annots', taken.map(({ copy }) => copy));
  return whole;
}

/**
 * A new PDF of `pages`, in that order, with the passwords and permissions of
 * the document (DESIGN 「쪽 관리」): a copy of the document as it is now loses
 * its other pages, and saving it with garbage collection leaves their
 * content out of the file. The open document and its history stay as they are.
 */
export function extract(pages: number[]): Uint8Array<ArrayBuffer> {
  mayAssemble('extract');
  return saveCopy('keep', (copy) => copy.rearrangePages(pages));
}

/** Refuses a change of the pages when the document's permissions do not allow assembling. */
function mayAssemble(name: string): void {
  if (!allows(access().denied, 'assemble')) throw new Error(`${name} is not allowed`);
}

/** Runs `run` as one step of the undo history. */
function pageStep(name: string, run: (pdf: mupdf.PDFDocument) => void): Edited {
  journaled(`${PAGES} ${name}`, run);
  return repaged();
}

/** Runs `run` as one step of the undo history named `name`, which leaves no step when it changes nothing. */
function journaled<T>(name: string, run: (pdf: mupdf.PDFDocument) => T): T {
  const pdf = opened();
  // only a step after an undo drops steps, so the journal, which reads every step's name, is read only then
  const before = pdf.canRedo() ? pdf.getJournal().position : -1;
  pdf.beginOperation(name);
  let result: T;
  try {
    result = run(pdf);
  } catch (error) {
    pdf.abandonOperation();
    dropSaves(before);
    throw error;
  }
  pdf.endOperation();
  dropSaves(before);
  return result;
}

/** Reads every page's box again after the pages changed, and forgets their text. */
function repaged(): Edited {
  const pdf = opened();
  // mupdf keeps a map of the page tree, which an undo is not known to drop, so it is made anew
  pdf.setPageTreeCache(false);
  pdf.setPageTreeCache(true);
  for (const text of texts.values()) text.destroy();
  texts.clear();
  plain = [];
  boxes = readBoxes();
  return { ...edited([]), sizes: sizes() };
}

// ---------- saving ----------

/** The bit of each grant in a file's permissions (/P). */
const BITS: Record<Grant, number> = { print: 4, edit: 8, copy: 16, annotate: 32, form: 256, assemble: 1024, 'print-hq': 2048 };
/** Reading the text out loud, which a new lock always grants. */
const ACCESSIBILITY = 512;

/** The passwords of the open file, read from its encryption dictionary. */
function readLock(): FileLock {
  if (!access().encrypted) return UNLOCKED;
  const bits = opened().getTrailer().get('Encrypt', 'P').asNumber();
  // a file that asks for no password to open is opened with ''
  return { encrypted: true, open: opening !== '', allow: GRANTS.filter((grant) => bits & BITS[grant]) };
}

/** The file's passwords after a save that does `security` to them. */
function lockAfter(security: Security): FileLock {
  if (security === 'keep') return lock;
  if (security === 'none') return UNLOCKED;
  return { encrypted: true, open: security.user !== '', allow: security.allow };
}

/** The save options that do `security` to the file's passwords. */
function encryption(security: Security): string {
  if (security === 'keep' || security === 'none') return `encrypt=${security}`;
  const { user, owner, allow } = security;
  // an empty owner password would let anyone lift the limits, and a comma ends an option
  if (!owner || `${user}${owner}`.includes(',')) throw new Error('the passwords cannot be put on');
  const bits = allow.reduce((sum, grant) => sum | BITS[grant], ACCESSIBILITY);
  return `encrypt=aes-256,user-password=${user},owner-password=${owner},permissions=${bits}`;
}

/** Refuses to change the passwords of a locked file to anyone but its owner. */
function mayLock(security: Security): void {
  if (security !== 'keep' && !locks().changeable) throw new Error('only the owner changes the passwords');
}

/**
 * Saves the document as it is now into a copy of the file it came from, the
 * whole file anew with `security` done to its passwords, once `ready` readied
 * the copy. Saving the open document itself would change it in place and leave
 * its undo unable to take back the steps before the save (DESIGN 「저장」); the
 * open document and its history stay as they are. Throws when the bytes do not
 * hold what the copy did.
 */
function saveCopy(security: Security, ready: (copy: mupdf.PDFDocument) => void): Uint8Array<ArrayBuffer> {
  const options = encryption(security);
  const copy = reopened(original!, opening);
  let bytes: Uint8Array<ArrayBuffer>;
  let held: string[];
  try {
    repairNow(copy);
    const root = transplant(opened().getTrailer().get('Root'), opened(), copy);
    // the trailer is asked for after the root is there: the copy's first change gives it a new one
    copy.getTrailer().put('Root', root);
    ready(copy);
    sweep(copy);
    if (emptyGonePages(copy)) sweep(copy);
    held = holdings(copy, true);
    bytes = written(copy, options);
  } finally {
    copy.destroy();
  }
  // read only now, as a large file and its copy take much memory together
  verify(bytes, security, held, true);
  return bytes;
}

/** A document of its own of `bytes`, which `password` opens. */
function reopened(bytes: ArrayBuffer | Uint8Array, password: string): mupdf.PDFDocument {
  const pdf = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF()!;
  if (pdf.authenticatePassword(password)) return pdf;
  pdf.destroy();
  throw new Error('the password does not open the file');
}

/** The bytes mupdf writes for `pdf` with save options `options`. */
function written(pdf: mupdf.PDFDocument, options: string): Uint8Array<ArrayBuffer> {
  const buffer = pdf.saveToBuffer(options);
  try {
    return buffer.asUint8Array().slice();
  } finally {
    buffer.destroy();
  }
}

/** Takes out of `pdf` every object its trailer does not lead to. mupdf's own garbage collection follows each object into the next, and has no room for a chain of thousands. */
function sweep(pdf: mupdf.PDFDocument): void {
  const count = pdf.countObjects();
  const used = new Set<number>();
  const look = (obj: mupdf.PDFObject) => {
    for (const [, n] of obj.toString().matchAll(/(\d+) \d+ R\b/g)) used.add(Number(n));
  };
  look(pdf.getTrailer());
  // the set grows as the objects lead to others, which the loop reaches too
  for (const n of used) if (n < count) look(pdf.newIndirect(n).resolve());
  for (let n = 1; n < count; n++) if (!used.has(n)) pdf.deleteObject(n);
}

/**
 * Empties the pages `pdf` still has objects for but no longer shows, and what
 * tells of them: form fields, places in the structure tree, an opening at
 * one. Whatever leads to a deleted page would keep its text and pictures in
 * the file. What the pages that stay use too is left. Says whether there were any.
 */
function emptyGonePages(pdf: mupdf.PDFDocument): boolean {
  const shown = new Set(pageRefsOf(pdf));
  const gone = new Map<number, mupdf.PDFObject>();
  for (let n = 1; n < pdf.countObjects(); n++) {
    if (shown.has(n)) continue;
    const obj = pdf.newIndirect(n);
    if (obj.isDictionary() && !obj.isStream() && obj.get('Type').asName() === 'Page') gone.set(n, obj);
    else obj.destroy();
  }
  if (!gone.size) return false;
  const root = pdf.getTrailer().get('Root');
  const stay = new Set(annotsOf([...shown].map((n) => pdf.newIndirect(n))).map((annot) => annot.asIndirect()));
  const annots = annotsOf([...gone.values()]).filter((annot) => !stay.has(annot.asIndirect()));
  dropFields(pdf, annots);
  for (const annot of annots) gone.set(annot.asIndirect(), annot);
  const opens = root.get('OpenAction');
  if (gone.has((opens.isArray() ? opens : opens.get('D')).get(0).asIndirect())) root.delete('OpenAction');
  const tree = root.get('StructTreeRoot');
  if (tree.isDictionary()) prune(tree, gone, 0, new Set());
  // an empty object, as the references to it stay
  for (const obj of gone.values()) obj.writeObject(pdf.newNull());
  return true;
}

/** Texts an element of the structure tree gives for all that is under it. */
const ELEMENT_TEXTS = ['ActualText', 'Alt', 'E', 'T'];

/**
 * Takes what lies on the pages and annotations of `gone` out of the element
 * `element` of the structure tree, whose content lies on page `page` when it
 * names none. Gives what is left: all of it, some or nothing; an element with
 * nothing left joins `gone`.
 */
function prune(element: mupdf.PDFObject, gone: Map<number, mupdf.PDFObject>, page: number, seen: Set<number>): 'all' | 'some' | 'nothing' {
  const own = element.get('Pg').asIndirect() || page;
  const list = element.get('K');
  const kids: mupdf.PDFObject[] = [];
  if (list.isArray()) list.forEach((kid) => void kids.push(kid));
  else if (!list.isNull()) kids.push(list);
  let left: 'all' | 'some' | 'nothing' = 'all';
  const kept = kids.filter((kid) => {
    if (!kid.isDictionary()) return !gone.has(own);
    const kind = kid.get('Type').asName();
    if (kind === 'MCR' || kind === 'OBJR') return !gone.has(kid.get('Pg').asIndirect() || own) && !gone.has(kid.get('Obj').asIndirect());
    // a damaged tree may loop
    if (seen.has(kid.asIndirect())) return true;
    if (kid.isIndirect()) seen.add(kid.asIndirect());
    const under = prune(kid, gone, own, seen);
    if (under !== 'all') left = 'some';
    return under !== 'nothing';
  });
  if (kept.length < kids.length || (!kids.length && gone.has(own))) left = kept.length ? 'some' : 'nothing';
  if (left === 'all') return left;
  if (left === 'nothing' && element.isIndirect() && element.get('S').isName()) gone.set(element.asIndirect(), element);
  else element.put('K', kept);
  for (const key of ELEMENT_TEXTS) element.delete(key);
  if (gone.has(own)) element.delete('Pg');
  return left;
}

/**
 * Puts a copy of `root`, an object of `from`, and of all it leads to in `to`.
 * mupdf's graftObject follows each object into the next, and gives up some
 * 250 deep, as in a long outline or pages that link each to the next: it then
 * throws, or leaves objects out without a word. It also throws at a reference
 * past the last object, which is null in PDF.
 */
function transplant(root: mupdf.PDFObject, from: mupdf.PDFDocument, to: mupdf.PDFDocument): mupdf.PDFObject {
  const count = from.countObjects();
  const copies = new Map<number, mupdf.PDFObject>();
  const copyOf = (obj: mupdf.PDFObject): mupdf.PDFObject => {
    if (obj.isIndirect()) {
      const n = obj.asIndirect();
      if (n >= count) return to.newNull();
      if (!copies.has(n)) copies.set(n, to.createObject());
      return copies.get(n)!;
    }
    // a value that leads nowhere is copied whole; one that only looks so, as a text of 「1 0 R」, piece by piece
    if (!/\d R\b/.test(obj.toString(true))) return to.graftObject(obj);
    const copy = obj.isArray() ? to.newArray() : to.newDictionary();
    if (obj.isArray()) obj.forEach((value) => copy.push(copyOf(value)));
    else if (obj.isDictionary()) obj.forEach((value, key) => copy.put(key, copyOf(value)));
    else return to.graftObject(obj);
    return copy;
  };
  const moved = copyOf(root);
  // the map grows as the objects copied lead to others, which the loop reaches too
  for (const [n, copy] of copies) {
    const obj = from.newIndirect(n);
    copy.writeObject(copyOf(obj.resolve()));
    if (obj.isStream()) {
      const data = obj.readRawStream();
      copy.writeRawStream(data);
      data.destroy();
    }
    obj.destroy();
  }
  return moved;
}

/**
 * What a save must hold, a line for each page: its turn and its annotations
 * and form fields with their texts and values. `numbered` tells pages and
 * annotations by their object numbers too, which sets apart pages that look alike.
 */
function holdings(pdf: mupdf.PDFDocument, numbered: boolean): string[] {
  const id = (obj: mupdf.PDFObject) => (numbered ? obj.asIndirect() : 0);
  return Array.from({ length: pdf.countPages() }, (_, index) => {
    const page = pdf.findPage(index);
    const line: (string | number)[] = [id(page), page.getInheritable('Rotate').asNumber()];
    page.get('Annots').forEach((annot) => {
      if (!annot.isDictionary()) return; // one that leads nowhere, which a save may leave out
      const value = annot.getInheritable('V');
      line.push(id(annot), annot.get('Subtype').asName(), annot.get('Contents').asString(), value.asString(), value.asName(), annot.get('AS').asName());
    });
    page.destroy();
    return JSON.stringify(line);
  });
}

/** Throws unless `bytes`, saved with `security` done to the passwords, open again and hold what `held` tells. */
function verify(bytes: Uint8Array, security: Security, held: string[], numbered: boolean): void {
  const file = reopened(bytes, security === 'keep' ? opening : security === 'none' ? '' : security.user);
  try {
    const found = holdings(file, numbered);
    if (found.length !== held.length || found.some((line, index) => line !== held[index])) throw new Error('the saved file lacks changes');
  } finally {
    file.destroy();
  }
}

/** Saves the document with `security` done to its passwords; `flatten` draws the annotations into the pages. */
function saveAs(security: Security, flatten: boolean): Uint8Array<ArrayBuffer> {
  return saveCopy(security, (copy) => {
    dropDeadDests(copy);
    if (flatten) copy.bake(true, false);
  });
}

/**
 * Takes out the named destinations that lead to a page the document no longer
 * has: while one leads there, the deleted page stays in the file (DESIGN
 * 「목차와 지운 쪽」).
 */
function dropDeadDests(copy: mupdf.PDFDocument): void {
  const pages = new Set(pageRefsOf(copy));
  const dead = (dest: mupdf.PDFObject): boolean => {
    const page = (dest.isDictionary() ? dest.get('D') : dest).get(0);
    return page.isIndirect() && !pages.has(page.asIndirect());
  };
  // the dictionary of names of PDF 1.1
  const dests = copy.getTrailer().get('Root', 'Dests');
  const gone: (string | number)[] = [];
  dests.forEach((dest, name) => dead(dest) && gone.push(name));
  for (const name of gone) dests.delete(name);
  // the name tree, a node once each, as a damaged file may loop
  const seen = new Set<number>();
  const stack = [copy.getTrailer().get('Root', 'Names', 'Dests')];
  while (stack.length) {
    const node = stack.pop()!;
    if (!node.isDictionary() || seen.has(node.asIndirect())) continue;
    if (node.isIndirect()) seen.add(node.asIndirect());
    node.get('Kids').forEach((kid) => stack.push(kid));
    const names = node.get('Names');
    const kept: mupdf.PDFObject[] = [];
    for (let i = 0; i + 1 < names.length; i += 2) if (!dead(names.get(i + 1))) kept.push(names.get(i), names.get(i + 1));
    if (kept.length < names.length) node.put('Names', kept);
  }
}

/**
 * The bytes of the document as it is now. `security` null puts on the
 * passwords set with secure(), else keeps the file's. `flatten` draws the
 * annotations into the pages, for a copy only: commit() then has nothing to take.
 */
export function save(security: Security | null, flatten: boolean): Uint8Array<ArrayBuffer> {
  const chosen = security ?? pending ?? 'keep';
  mayLock(chosen);
  if (flatten && !allows(access().denied, 'annotate')) throw new Error('flattening is not allowed');
  const bytes = saveAs(chosen, flatten);
  saving = flatten ? null : { position: opened().getJournal().position, security: chosen, waited: pending };
  return bytes;
}

/**
 * The save options of 파일 크기 줄이기, lossless only: objects nothing uses
 * go, objects and streams of the same bytes become one, every stream kept
 * unfiltered is deflated as hard as it goes (a picture of one bit per pixel
 * with CCITT G4), and the other objects are packed into object streams.
 * Streams filtered already, as JPEG pictures, are copied as they are.
 */
const PACKED = 'compress,compression-effort=100,objstms';
const SMALLER = `garbage=4,${PACKED}`;

/**
 * A smaller copy of the document as it is now, with the passwords the next
 * save puts on (파일 크기 줄이기). Like a flattened copy, it is not taken as
 * the file: later saves start from the file, as the document goes by it.
 */
export function compress(): Uint8Array<ArrayBuffer> {
  const security = pending ?? 'keep';
  // packed from a file saved whole: mupdf loses streams when it packs a document changed since it was read
  const file = snapshot();
  const pack = (write: string): Uint8Array<ArrayBuffer> => {
    const whole = reopened(file, opening);
    let bytes: Uint8Array<ArrayBuffer>;
    let held: string[];
    try {
      held = holdings(whole, false);
      bytes = written(whole, `${write},${encryption(security)}`);
    } finally {
      whole.destroy();
    }
    verify(bytes, security, held, false);
    return bytes;
  };
  try {
    return pack(SMALLER);
  } catch {
    // garbage has no room for a chain of thousands of objects (see sweep); the copy is a little larger without it
    return pack(PACKED);
  }
}

/**
 * Takes the bytes of the last save, once written, as the file: later saves
 * start from them, the history counts from the step they saved, and the
 * passwords they put on are the file's.
 */
export function commit(data: ArrayBuffer | Uint8Array): Committed {
  if (!saving) throw new Error('nothing was saved');
  const { position, security, waited } = saving;
  saving = null;
  original = data;
  savedAt = position;
  if (pending === waited) pending = null; // others set while the save was written wait for the next
  lock = lockAfter(security);
  if (security === 'none') opening = '';
  if (typeof security === 'object') {
    opening = security.user;
    owner = true; // who put the passwords on knows the owner password
  }
  return { history: history(), lock };
}

/** Sets the passwords the next save puts on; 'keep' keeps the file's own. */
export function secure(security: Security): History {
  mayLock(security);
  encryption(security); // refuses passwords the save could not put on
  pending = security === 'keep' ? null : security;
  return history();
}

export function locks(): Locks {
  return { file: lock, next: pending && lockAfter(pending), changeable: !lock.encrypted || owner };
}

/** The document as it is now with the file's passwords, to keep in this browser until it is saved. */
export function snapshot(): Uint8Array<ArrayBuffer> {
  return saveAs('keep', false);
}

/** The steps since the last save, when none of them was undone past it, and whether new passwords wait for the next save. */
export function unsaved(): Unsaved {
  const { position, steps } = opened().getJournal();
  return { steps: savedAt >= 0 && savedAt <= position ? steps.slice(savedAt, position) : null, passwords: pending !== null, signed: signed() };
}

/** Whether a signature field of the document holds a signature. */
function signed(): boolean {
  const seen = new Set<number>();
  const fields = [opened().getTrailer().get('Root', 'AcroForm', 'Fields')];
  while (fields.length) {
    const list = fields.pop()!;
    for (let i = 0; i < list.length; i++) {
      const field = list.get(i);
      // a damaged form may loop
      if (!field.isDictionary() || seen.has(field.asIndirect())) continue;
      if (field.isIndirect()) seen.add(field.asIndirect());
      if (field.getInheritable('FT').asName() === 'Sig' && field.getInheritable('V').isDictionary()) return true;
      if (field.get('Kids').isArray()) fields.push(field.get('Kids'));
    }
  }
  return false;
}

/**
 * After a change begun at journal position `before`, -1 when there was
 * nothing to redo: a change after an undo drops the steps the undo took back,
 * and a save among them can no longer be gone back to.
 */
function dropSaves(before: number): void {
  if (before < 0) return;
  const { position, steps } = opened().getJournal();
  if (position === before && steps.length > before) return; // the steps after are still there
  if (savedAt > before) savedAt = -1;
  if (saving && saving.position > before) saving.position = -1;
}

function history(): History {
  const pdf = opened();
  return { undo: pdf.canUndo(), redo: pdf.canRedo(), dirty: pdf.getJournal().position !== savedAt || pending !== null };
}

// ---------- annotations and form fields ----------

/** Annotation kinds the viewer edits; the others, as stamps and attached files, it only shows. */
const EDITABLE = new Set(['Text', 'FreeText', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Square', 'Circle', 'Line', 'Ink', 'Polygon', 'PolyLine']);
const { IS_HIDDEN, IS_NO_VIEW, IS_READ_ONLY, IS_LOCKED, IS_LOCKED_CONTENTS } = mupdf.PDFAnnotation;
const UNSEEN = IS_HIDDEN | IS_NO_VIEW;
/** An annotation with one of these flags is not changed (DESIGN 「이미 있는 주석 고치기」). */
const LOCKED = IS_READ_ONLY | IS_LOCKED | IS_LOCKED_CONTENTS;
/** Fields the viewer fills in; push buttons and signature fields it leaves alone. */
const FIELDS: ReadonlySet<string> = new Set<Field['kind']>(['text', 'checkbox', 'radiobutton', 'combobox', 'listbox']);
const isField = (kind: string): kind is Field['kind'] => FIELDS.has(kind);
/** Line width of a new shape, in points. */
const SHAPE_WIDTH = 2;
/** The key that marks a drawing of 연필, a pen of earlier versions that only this viewer reads, and the one of the catalog that keeps the document's grain of 연필. */
const PENCIL = 'HPVPencil';
const GRAIN = 'HPVPencilGrain';
/**
 * The key of a picture put in by the viewer (그림 넣기), a stamp, which only
 * this viewer reads: its image and the matrix that puts the image's unit
 * square on the page in PDF user space.
 */
const PICTURE = 'HPVImage';
/** A picture's stamp name: mupdf draws a stamp of one of its standard names anew upright when it changes, and keeps the appearance of any other. */
const PICTURE_NAME = 'Image';

/** The annotations and fillable form fields of page `index`. */
export function overlay(index: number): Overlay {
  return withPage(index, (page) => ({
    annots: page.getAnnotations().flatMap((annot) => annotOf(index, page, annot, true)),
    fields: page.getWidgets().flatMap((widget) => fieldOf(index, widget)),
  }));
}

/** The annotations of every page for the list of annotations, each with its note or the text it marks. */
export function list(): Listed[][] {
  return boxes.map((_, index) =>
    withPage(index, (page) =>
      page.getAnnotations().flatMap((annot) =>
        annotOf(index, page, annot).map((item) => ({ ...item, text: item.contents || (annot.hasQuadPoints() ? marked(index, annot.getQuadPoints()) : '') })),
      ),
    ),
  );
}

/** The text under a mark, its lines joined with spaces: each quad read from the middle of its left edge to the middle of its right. */
function marked(index: number, quads: mupdf.Quad[]): string {
  const page = text(index);
  return quads
    .map((q) => page.copy([(q[0] + q[4]) / 2, (q[1] + q[5]) / 2], [(q[2] + q[6]) / 2, (q[3] + q[7]) / 2]).trim())
    .filter(Boolean)
    .join(' ');
}

/** The object number of each page, which stays with the page when pages move, for the bookmarks. */
export function pageRefs(): number[] {
  return pageRefsOf(opened());
}

function pageRefsOf(pdf: mupdf.PDFDocument): number[] {
  return Array.from({ length: pdf.countPages() }, (_, index) => {
    const page = pdf.findPage(index);
    try {
      return page.asIndirect();
    } finally {
      page.destroy();
    }
  });
}

/** What the viewer knows of `annot`, with the lines of a drawing it edits when `lines`, which only the boxes over a page need. */
function annotOf(index: number, page: mupdf.PDFPage, annot: mupdf.PDFAnnotation, lines = false): Annot[] {
  const kind = annot.getType();
  // a note's popup is the viewer's own, and links have their layer
  if (kind === 'Popup' || kind === 'Link' || annot.getFlags() & UNSEEN) return [];
  const ref = refOf(annot);
  const rect = relative(index, annot.getBounds());
  // a text box keeps its color with its font
  const text = kind === 'FreeText' ? annot.getDefaultAppearance() : null;
  const onText = annot.hasQuadPoints();
  const picture = pictureOf(page, annot);
  const item: Annot = {
    ref,
    kind,
    rect,
    areas: onText ? annot.getQuadPoints().map((quad) => relative(index, bounds([quad]))) : [rect],
    color: rgb(text?.color ?? annot.getColor()),
    contents: annot.getContents(),
    size: text?.size ?? 0,
    modified: annot.getModificationDate().getTime(),
    // an annotation written straight into the page's list has no number to name it by
    editable: ref > 0 && editable(annot),
    // a picture, a stamp, has the icon of its name but grows from its corners
    drag: onText ? 'none' : annot.hasIcon() && !picture ? 'move' : 'stretch',
    width: annot.hasBorder() ? annot.getBorderWidth() : 0,
    strokes: annot.hasInkList() ? lineCount(annot) : 0,
  };
  if (picture) {
    const { image, at } = picture;
    item.picture = { source: image.asIndirect(), width: at.width, height: at.height, angle: at.angle };
  }
  const font = kind === 'FreeText' ? fontOf(annot) : null;
  if (font) item.font = font;
  if (lines && item.editable && annot.hasInkList()) {
    const [ox, oy] = boxes[index];
    item.lines = annot.getInkList().map((stroke) => stroke.map(([x, y]): Point => [x - ox, y - oy]));
  }
  return [item];
}

/** How many lines a drawing has, read without its points, which getInkList would read one by one. */
function lineCount(annot: mupdf.PDFAnnotation): number {
  const obj = annot.getObject();
  try {
    return obj.get('InkList').length;
  } finally {
    obj.destroy();
  }
}

/** Whether the viewer changes `annot`: a kind it edits, or a picture it put in, that its maker did not lock. */
function editable(annot: mupdf.PDFAnnotation): boolean {
  return (EDITABLE.has(annot.getType()) || isPicture(annot)) && !(annot.getFlags() & LOCKED);
}

function isPicture(annot: mupdf.PDFAnnotation): boolean {
  if (annot.getType() !== 'Stamp') return false;
  const obj = annot.getObject();
  try {
    return obj.get(PICTURE).isDictionary();
  } finally {
    obj.destroy();
  }
}

/** Where a picture is on its page, in page space: its size before it turns, how far it turns clockwise in degrees, and its middle. */
type Placed = { width: number; height: number; angle: number; center: mupdf.Point };

/** A picture's image and where it is; null for an annotation that is not a picture. */
function pictureOf(page: mupdf.PDFPage, annot: mupdf.PDFAnnotation): { image: mupdf.PDFObject; at: Placed } | null {
  if (annot.getType() !== 'Stamp') return null;
  const obj = annot.getObject();
  try {
    const image = obj.get(PICTURE, 'Image');
    const kept = obj.get(PICTURE, 'Matrix');
    if (!image.isStream() || kept.length !== 6) return null;
    // the unit square in page space: its sides are the picture's, the first turned as the picture
    const m = mupdf.Matrix.concat(Array.from({ length: 6 }, (_, i) => kept.get(i).asNumber()) as mupdf.Matrix, page.getTransform());
    return {
      image,
      at: {
        width: Math.hypot(m[0], m[1]),
        height: Math.hypot(m[2], m[3]),
        angle: (Math.atan2(m[1], m[0]) * 180) / Math.PI,
        center: [m[4] + (m[0] + m[2]) / 2, m[5] + (m[1] + m[3]) / 2],
      },
    };
  } finally {
    obj.destroy();
  }
}

/** The matrix that puts an image's unit square, its first row on top, where `at` places a picture in page space. */
function onPage({ width, height, angle, center }: Placed): mupdf.Matrix {
  const upright: mupdf.Matrix = [width, 0, 0, -height, -width / 2, height / 2];
  return mupdf.Matrix.concat(mupdf.Matrix.concat(upright, mupdf.Matrix.rotate(angle)), mupdf.Matrix.translate(...center));
}

/**
 * Draws `image`, placed as `at`, as the appearance of the picture `annot`,
 * and fits its rectangle around it. The appearance shows a form that shows
 * the image: mupdf takes an appearance that shows an image alone for one of
 * its own image stamps, and draws that anew upright when it changes.
 */
function paint(page: mupdf.PDFPage, annot: mupdf.PDFAnnotation, image: mupdf.PDFObject, at: Placed): void {
  const pdf = opened();
  // rounded, as a content stream has no numbers like 1e-17
  const m = mupdf.Matrix.concat(onPage(at), mupdf.Matrix.invert(page.getTransform())).map((v) => Math.round(v * 1e4) / 1e4 || 0) as mupdf.Matrix;
  const box = mupdf.Rect.transform([0, 0, 1, 1], m);
  const form = (content: string, name: string, shown: mupdf.PDFObject) =>
    pdf.addStream(content, { Type: 'XObject', Subtype: 'Form', BBox: box, Resources: { XObject: { [name]: shown } } });
  const obj = annot.getObject();
  try {
    // in user space, as the appearance's box is
    obj.put('Rect', box);
    obj.put('AP', { N: form('/P Do', 'P', form(`q ${m.join(' ')} cm /I Do Q`, 'I', image)) });
    obj.put(PICTURE, { Image: image, Matrix: m });
  } finally {
    obj.destroy();
  }
}

/** The image object of a new picture: the one numbered `source`, which a picture cut before showed, or one made of the bytes of a JPEG or PNG file. */
function imageFor({ source, data }: { source?: number; data?: ArrayBuffer }): mupdf.PDFObject {
  const pdf = opened();
  let image: mupdf.PDFObject;
  if (source) {
    image = pdf.newIndirect(source);
  } else {
    const decoded = new mupdf.Image(data!);
    try {
      image = pdf.addImage(decoded);
      // mupdf gives back the image it made of the same bytes before, even one an undo has taken out since
      if (!isImage(image)) image = imageAnew(decoded);
    } finally {
      decoded.destroy();
    }
  }
  // an undo may have taken away the image of a picture cut before
  if (!isImage(image)) throw new Error('no image to put in');
  return image;
}

const isImage = (obj: mupdf.PDFObject) => obj.isStream() && obj.get('Subtype').asName() === 'Image';

/** `image` as a new object of the open document: made in an empty document, apart from the images mupdf keeps to give back, and copied over. */
function imageAnew(image: mupdf.Image): mupdf.PDFObject {
  const scratch = new mupdf.PDFDocument();
  try {
    return opened().graftObject(scratch.addImage(image));
  } finally {
    scratch.destroy();
  }
}

/** The PDF object number of an annotation or a widget; 0 for one written straight into the page's list. */
function refOf(annot: mupdf.PDFAnnotation): number {
  const obj = annot.getObject();
  try {
    return obj.asIndirect();
  } finally {
    obj.destroy(); // a hold of its own on the object, which garbage collection alone lets go of late
  }
}

function fieldOf(index: number, widget: mupdf.PDFWidget): Field[] {
  const kind = widget.getFieldType();
  const obj = widget.getObject();
  try {
    const ref = obj.asIndirect();
    if (!isField(kind) || !ref || widget.isReadOnly() || widget.getFlags() & UNSEEN) return [];
    const state = obj.get('AS');
    return [
      {
        ref,
        kind,
        rect: relative(index, widget.getBounds()),
        label: widget.getLabel(),
        value: widget.getValue(),
        on: state.isName() && state.asName() !== 'Off',
        options: widget.isChoice() ? widget.getOptions() : [],
        picked: widget.isChoice() ? pickedIn(widget) : [],
        multiple: isMultiple(widget),
        multiline: widget.isMultiline(),
        password: widget.isPassword(),
        maxLength: kind === 'text' ? widget.getMaxLen() : 0,
        size: kind === 'text' ? widget.getDefaultAppearance().size : 0,
      },
    ];
  } finally {
    obj.destroy();
  }
}

const isMultiple = (widget: mupdf.PDFWidget) => widget.isListBox() && (widget.getFieldFlags() & mupdf.PDFWidget.CH_FIELD_IS_MULTI_SELECT) !== 0;

/** The options picked in the list `widget`: those whose value it keeps, or that show what it keeps, as versions before 0.1.8 wrote. */
function pickedIn(widget: mupdf.PDFWidget): number[] {
  const obj = widget.getObject();
  try {
    const kept = obj.getInheritable('V');
    const chosen = kept.isArray() ? Array.from({ length: kept.length }, (_, i) => kept.get(i)) : [kept];
    const values = widget.getOptions(true);
    const labels = widget.getOptions();
    const places = chosen.filter((value) => value.isString()).map((value) => {
      const text = value.asString();
      const at = values.indexOf(text);
      return at < 0 ? labels.indexOf(text) : at;
    });
    return places.filter((at) => at >= 0).sort((a, b) => a - b);
  } finally {
    obj.destroy();
  }
}

/**
 * Picks the options at `picked` in the list `widget`. mupdf keeps and draws
 * one text, so it is given what the first option shows, and the values the
 * PDF keeps for the options go in after it drew that.
 */
function pickOptions(page: mupdf.PDFPage, widget: mupdf.PDFWidget, picked: number[], others: number[]): void {
  const labels = widget.getOptions();
  const values = widget.getOptions(true);
  if (picked.some((at) => !(at in labels)) || (picked.length > 1 && !isMultiple(widget))) throw new Error(`no options ${picked} in the list`);
  widget.setChoiceValue(picked.length ? labels[picked[0]] : '');
  redrawField(page, others);
  const obj = widget.getObject();
  try {
    const field = fieldHolding(obj, 'V');
    const texts = picked.map((at) => opened().newString(values[at]));
    field.put('V', texts.length === 1 ? texts[0] : texts);
    field.put('I', picked);
    if (!widget.isListBox()) return;
    const kids = field.get('Kids');
    if (kids.length) kids.forEach((kid) => showPicked(kid, picked));
    else showPicked(obj, picked);
  } finally {
    obj.destroy();
  }
}

/** The field `obj` or the one above it that holds `key`. */
function fieldHolding(obj: mupdf.PDFObject, key: string): mupdf.PDFObject {
  let at = obj;
  while (at.get(key).isNull() && at.get('Parent').isDictionary()) at = at.get('Parent');
  return at;
}

/** Colors the rows at `picked` of the list `obj` as mupdf drew it, which shows every row alike. */
function showPicked(obj: mupdf.PDFObject, picked: number[]): void {
  const ap = obj.get('AP', 'N');
  if (!ap.isStream()) return;
  const content = ap.readStream().asString();
  // the box the rows are clipped to, the top they start from, and the step from one down to the next (pdf-appearance.c)
  const found = /^(\S+) \S+ (\S+) \S+ re\nW\nn\n[^]*?^\S+ (\S+) Td\n0 -(\S+) Td$/m.exec(content);
  if (!found) return;
  const [x, width, top, step] = found.slice(1).map(Number);
  const rows = picked.map((at) => `${x} ${(top - step * (at + 1.25)).toFixed(2)} ${width} ${step} re f\n`).join('');
  ap.writeStream(content.replace(/^W\nn\n/m, (clip) => `${clip}q ${PICKED_COLOR} rg\n${rows}Q\n`));
}

/** The color other PDF programs show a picked row of a list in. */
const PICKED_COLOR = '0.6 0.757 0.855';

/** A PDF color as red, green and blue; null for none. */
function rgb(color: mupdf.AnnotColor): Color | null {
  if (color.length === 1) return [color[0], color[0], color[0]];
  if (color.length === 3) return color;
  if (color.length === 4) {
    const [c, m, y, k] = color;
    return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
  }
  return null;
}

/**
 * Makes `change` as one step of the undo history. A change the document's
 * permissions do not allow, or one to an annotation the viewer does not edit,
 * is refused and leaves the document as it was.
 */
export function change(change: Change): Edited {
  if (!allows(access().denied, change.op === 'field' || change.op === 'toggle' ? 'form' : 'annotate')) throw new Error(`${change.op} is not allowed`);
  notice = undefined;
  // a form field may be on other pages too
  const pages = change.op === 'field' || change.op === 'toggle' ? [change.page, ...otherPagesOf(change.ref, change.page)] : [change.page];
  // the step is named with its pages, which an undo or a redo draws again: "note 3", and a mark by its kind: "Underline 3";
  // a change that changes nothing leaves no step, and one after an undo drops the steps it undid
  const ref = journaled(`${change.op === 'mark' ? change.kind : change.op} ${pages.join(' ')}`, () =>
    withPage(change.page, (page) => {
      const result = apply(page, change, pages.slice(1));
      addKoreanWidths(page);
      return result;
    }),
  );
  const result = edited(pages, ref);
  if (notice) result.notice = notice;
  return result;
}

/** Takes the last change back, or with `redo` makes the last change taken back again. */
export function undo(redo: boolean): Edited {
  const pdf = opened();
  const { position, steps } = pdf.getJournal();
  const step = steps[redo ? position : position - 1];
  if (redo) pdf.redo();
  else pdf.undo();
  if (step?.startsWith(`${PAGES} `)) return repaged();
  return edited(step ? step.split(' ').slice(1).map(Number) : []);
}

function edited(pages: number[], ref?: number): Edited {
  pages.forEach(forget);
  const result: Edited = { pages, history: history() };
  if (ref) result.ref = ref;
  return result;
}

/** The pages other than `index` that show the form field whose widget is numbered `ref`. */
function otherPagesOf(ref: number, index: number): number[] {
  const pdf = opened();
  const kids = pdf.newIndirect(ref).get('Parent', 'Kids');
  if (kids.length < 2) return [];
  const refs = new Set(Array.from({ length: kids.length }, (_, i) => kids.get(i).asIndirect()));
  return pageRefsOf(pdf).flatMap((page, i) => {
    if (i === index) return [];
    const annots = pdf.newIndirect(page).get('Annots');
    return Array.from({ length: annots.length }, (_, k) => annots.get(k).asIndirect()).some((annot) => refs.has(annot)) ? [i] : [];
  });
}

/** Has mupdf draw the form field just changed wherever it shows: on `page`, and on the pages `others`. */
function redrawField(page: mupdf.PDFPage, others: number[]): void {
  page.update(); // the other radio buttons of the field turn off too
  for (const index of others) {
    withPage(index, (other) => {
      other.update();
      addKoreanWidths(other);
    });
  }
}

/** Makes one change on `page`, and gives the number of the annotation it made or added lines to; a changed form field is on the pages `others` too. */
function apply(page: mupdf.PDFPage, change: Change, others: number[]): number | undefined {
  const index = change.page;
  switch (change.op) {
    case 'mark': {
      const annot = page.createAnnotation(change.kind);
      annot.setColor(change.color);
      annot.setQuadPoints(change.rects.map((rect) => quad(absoluteRect(index, rect))));
      return made(annot);
    }
    case 'note': {
      const [x, y] = absolute(index, change.at);
      const annot = page.createAnnotation('Text');
      annot.setRect([x, y, x + NOTE_SIZE, y + NOTE_SIZE]);
      // where other PDF programs open the note
      annot.setPopup([x + NOTE_SIZE, y, x + NOTE_SIZE + 200, y + 100]);
      annot.setColor(change.color);
      annot.setContents(change.contents);
      return made(annot);
    }
    case 'text': {
      const annot = page.createAnnotation('FreeText');
      annot.setContents(change.contents);
      restyle(annot, { font: 'Helv', size: change.size, color: change.color }, usable(change.font ?? null));
      annot.setRect(fitText(annot, absoluteRect(index, change.rect), false));
      return made(annot);
    }
    case 'shape': {
      const annot = page.createAnnotation(change.kind);
      if (change.kind === 'Line') {
        annot.setLine(absolute(index, change.from), absolute(index, change.to));
        annot.setLineEndingStyles('None', 'OpenArrow');
      } else {
        annot.setRect(absoluteRect(index, around(change.from, change.to)));
      }
      annot.setColor(change.color);
      annot.setBorderWidth(SHAPE_WIDTH);
      return made(annot);
    }
    case 'ink': {
      const strokes = change.strokes.map((stroke) => stroke.map((p) => absolute(index, p)));
      if (change.ref) {
        const annot = byRef(page.getAnnotations(), change.ref);
        if (!annot.hasInkList() || !editable(annot)) throw new Error(`annotation ${change.ref} is not a drawing the viewer edits`);
        // added after the lines it has, which are not read and written again
        for (const stroke of strokes) {
          annot.addInkListStroke();
          for (const p of stroke) annot.addInkListStrokeVertex(p);
        }
        redraw(annot);
        return change.ref;
      }
      const annot = page.createAnnotation('Ink');
      annot.setInkList(strokes);
      annot.setColor(change.color);
      annot.setBorderWidth(change.width);
      annot.setOpacity(change.opacity);
      return made(annot);
    }
    case 'erase': {
      const path = change.path.map((p) => absolute(index, p));
      // a copy, as deleting an annotation takes it out of the page's list
      for (const annot of [...page.getAnnotations()]) {
        if (!annot.hasInkList() || !editable(annot) || annot.getFlags() & UNSEEN) continue;
        // a line is touched where the eraser meets its edge, not its middle
        const before = annot.getInkList();
        const strokes = erase(before, path, change.radius + annot.getBorderWidth() / 2, change.part);
        if (!strokes) continue;
        if (strokes.length) {
          const toPdf = mupdf.Matrix.invert(page.getTransform());
          const look = lookOf(annot, toPdf);
          annot.setInkList(strokes);
          redraw(annot, look && erasedLook(annot, look, before, strokes, toPdf));
        } else {
          remove(page, annot);
        }
      }
      return;
    }
    case 'image': {
      const image = imageFor(change);
      const annot = page.createAnnotation('Stamp');
      annot.setIcon(PICTURE_NAME);
      annot.setColor([]); // a new stamp is red
      const [x0, y0, x1, y1] = absoluteRect(index, change.rect);
      paint(page, annot, image, { width: x1 - x0, height: y1 - y0, angle: change.angle, center: [(x0 + x1) / 2, (y0 + y1) / 2] });
      return made(annot);
    }
    case 'turn': {
      const annot = byRef(page.getAnnotations(), change.ref);
      const picture = editable(annot) && pictureOf(page, annot);
      let look: PenLook | null = null;
      if (picture) paint(page, annot, picture.image, { ...picture.at, angle: change.angle });
      else if (editable(annot) && annot.hasInkList()) look = moveLines(page, annot, turned(annot.getBounds(), change.angle));
      else throw new Error(`annotation ${change.ref} is not a picture or a drawing the viewer turns`);
      redraw(annot, look);
      return;
    }
    case 'field':
    case 'toggle': {
      const widget = byRef(page.getWidgets(), change.ref);
      if (widget.isReadOnly()) throw new Error(`field ${change.ref} is read-only`);
      if (change.op === 'field' && typeof change.value !== 'string') {
        pickOptions(page, widget, change.value, others);
        return;
      }
      if (change.op === 'toggle') widget.toggle();
      else widget.setTextValue(change.value as string);
      redrawField(page, others);
      return;
    }
    case 'move':
    case 'color':
    case 'width':
    case 'contents':
    case 'delete': {
      const annot = byRef(page.getAnnotations(), change.ref);
      if (!editable(annot)) throw new Error(`annotation ${change.ref} is not edited`);
      if (change.op === 'delete') {
        remove(page, annot);
        return;
      }
      const to = change.op === 'move' ? absoluteRect(index, change.rect) : null;
      // a width of its own takes the lines of the Android app's pens drawn anew, which only it can
      let look = to || change.op === 'width' ? null : lookOf(annot, mupdf.Matrix.invert(page.getTransform()));
      if (annot.getType() === 'FreeText') {
        if (to && sameSize(annot.getRect(), to)) {
          // moved only, it keeps what it looks like, whether or not this computer has its font
          annot.setRect(to);
          annot.setModificationDate(new Date());
          return;
        }
        // its color is the color of its text; drawn again in a font this computer lacks, it goes to the default font
        const look = annot.getDefaultAppearance();
        const edit = change.op === 'contents' ? change : null;
        restyle(
          annot,
          { ...look, size: edit?.size || look.size, color: change.op === 'color' ? change.color : look.color },
          usable(edit?.font === undefined ? fontOf(annot) : edit.font),
        );
      } else if (change.op === 'color') {
        annot.setColor(change.color);
      }
      if (to) {
        const picture = pictureOf(page, annot);
        if (picture) refit(page, annot, picture, to);
        else if (annot.hasInkList()) look = moveLines(page, annot, stretched(annot.getBounds(), to));
        else fit(annot, to);
      } else if (change.op === 'width') {
        annot.setBorderWidth(change.width);
      } else if (change.op === 'contents') {
        annot.setContents(change.contents);
        if (change.rect) annot.setRect(fitText(annot, absoluteRect(index, change.rect), true));
      }
      redraw(annot, look);
    }
  }
}

/** Dates and draws again an annotation that changed, a drawing of the Android app's pens in its `look`. */
function redraw(annot: mupdf.PDFAnnotation, look: PenLook | null = null): void {
  annot.setModificationDate(new Date());
  draw(annot);
  if (look) keepLook(opened(), annot, look);
}

/**
 * Has mupdf draw `annot`, then gives what it drew a resource dictionary and,
 * a drawing of 연필, its grain. mupdf leaves the dictionary out of an
 * appearance that needs no resources, and PDFKit (맥 미리보기, Quick Look)
 * draws the colors of such an appearance in gray: it takes only the last
 * number of RG and rg.
 */
function draw(annot: mupdf.PDFAnnotation): void {
  if (annot.getType() === 'FreeText') drawText(annot);
  else annot.update();
  const obj = annot.getObject();
  try {
    const ap = obj.get('AP', 'N');
    if (!ap.isStream()) return;
    if (!ap.get('Resources').isDictionary()) ap.put('Resources', {});
    if (obj.get(PENCIL).asBoolean()) shade(ap);
  } finally {
    obj.destroy();
  }
}

/**
 * Gives a drawing of 연필 its grain once mupdf drew its appearance `ap`: its
 * lines are stroked with the grain in their color, in place of the color
 * alone. Every change of the drawing has mupdf draw it again, plain, and the
 * grain goes on again, so one saved before 연필 was taken out of the tools
 * keeps its look.
 */
function shade(ap: mupdf.PDFObject): void {
  const content = ap.readStream().asString();
  // mupdf strokes the lines in the color it sets with RG (pdf-appearance.c)
  const grained = content.replace(/^(\S+ \S+ \S+) RG$/m, '/GrainCS CS $1 /Grain SCN');
  if (grained === content) return;
  const pdf = opened();
  const resources = ap.get('Resources');
  resources.put('ColorSpace', { GrainCS: ['Pattern', 'DeviceRGB'] });
  resources.put('Pattern', { Grain: grainOf(pdf) });
  ap.writeStream(grained);
}

/**
 * The grain of 연필 of `pdf`: a tiling pattern of specks without a color of
 * its own, made once and kept in the catalog, so that an undo that takes it
 * away takes away the drawings that use it too.
 */
function grainOf(pdf: mupdf.PDFDocument): mupdf.PDFObject {
  const root = pdf.getTrailer().get('Root');
  const kept = root.get(GRAIN);
  if (kept.isStream()) return kept;
  // a mask paints where its bit is 0
  const bits = new Uint8Array((GRAIN_BITS * GRAIN_BITS) / 8);
  grainSpecks().forEach((lead, i) => {
    if (!lead) bits[i >> 3] |= 0x80 >> (i & 7);
  });
  const specks = pdf.addStream(bits, { Type: 'XObject', Subtype: 'Image', Width: GRAIN_BITS, Height: GRAIN_BITS, ImageMask: true, BitsPerComponent: 1 });
  const grain = pdf.addStream(`q ${GRAIN_SIZE} 0 0 ${GRAIN_SIZE} 0 0 cm /S Do Q`, {
    Type: 'Pattern',
    PatternType: 1,
    PaintType: 2, // the color comes with the lines
    TilingType: 1,
    BBox: [0, 0, GRAIN_SIZE, GRAIN_SIZE],
    XStep: GRAIN_SIZE,
    YStep: GRAIN_SIZE,
    Resources: { XObject: { S: specks } },
  });
  root.put(GRAIN, grain);
  return grain;
}

/** Deletes `annot` from `page` and lets go of it, as the page no longer lists it for withPage to let go of. */
function remove(page: mupdf.PDFPage, annot: mupdf.PDFAnnotation): void {
  page.deleteAnnotation(annot);
  annot.destroy();
}

/** Dates and draws a new annotation, and gives its number. mupdf leaves the dates out. */
function made(annot: mupdf.PDFAnnotation): number {
  try {
    const now = new Date();
    annot.setCreationDate(now);
    annot.setModificationDate(now);
    draw(annot);
    return refOf(annot);
  } finally {
    annot.destroy();
  }
}

function byRef<T extends mupdf.PDFAnnotation>(annots: T[], ref: number): T {
  const found = annots.find((annot) => refOf(annot) === ref);
  if (!found) throw new Error(`no annotation ${ref} on the page`);
  return found;
}

/** Moves and stretches an annotation's shape from where it is to `to`; a text box then grows down to the lines of its text, as an edited one does. */
function fit(annot: mupdf.PDFAnnotation, to: mupdf.Rect): void {
  const matrix = stretched(annot.getBounds(), to);
  const map = (p: mupdf.Point) => onto(p, matrix);
  if (annot.hasLine()) {
    const [a, b] = annot.getLine();
    annot.setLine(map(a), map(b));
  } else if (annot.hasVertices()) {
    annot.setVertices(annot.getVertices().map(map));
  } else if (annot.hasRect()) {
    const [r0, r1, r2, r3] = annot.getRect();
    annot.setRect([...map([r0, r1]), ...map([r2, r3])]);
  }
  if (annot.getType() === 'FreeText') annot.setRect(fitText(annot, annot.getRect(), true));
}

/**
 * Moves a picture to the box `to` around it as it turns, which grows as the
 * picture does: it keeps its angle and the ratio of its sides.
 */
function refit(page: mupdf.PDFPage, annot: mupdf.PDFAnnotation, { image, at }: { image: mupdf.PDFObject; at: Placed }, [x0, y0, x1, y1]: mupdf.Rect): void {
  const [a0, b0, a1, b1] = annot.getBounds();
  const scale = Math.sqrt(((x1 - x0) / (a1 - a0)) * ((y1 - y0) / (b1 - b0)));
  paint(page, annot, image, { width: at.width * scale, height: at.height * scale, angle: at.angle, center: [(x0 + x1) / 2, (y0 + y1) / 2] });
}

/** The matrix that takes one box to another. */
function stretched([a0, b0, a1, b1]: mupdf.Rect, [x0, y0, x1, y1]: mupdf.Rect): mupdf.Matrix {
  const sx = a1 > a0 ? (x1 - x0) / (a1 - a0) : 1;
  const sy = b1 > b0 ? (y1 - y0) / (b1 - b0) : 1;
  return [sx, 0, 0, sy, x0 - a0 * sx, y0 - b0 * sy];
}

/** The matrix that turns `angle` degrees clockwise about the middle of a box; page space runs down the page, as the page shows. */
function turned([x0, y0, x1, y1]: mupdf.Rect, angle: number): mupdf.Matrix {
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  return [cos, sin, -sin, cos, cx - cx * cos + cy * sin, cy - cx * sin - cy * cos];
}

/** Moves the lines of the drawing `annot` by `matrix`, one of page space, and gives the look they have there, if it has its own. */
function moveLines(page: mupdf.PDFPage, annot: mupdf.PDFAnnotation, matrix: mupdf.Matrix): PenLook | null {
  const toPage = page.getTransform();
  const toPdf = mupdf.Matrix.invert(toPage);
  const look = lookOf(annot, toPdf);
  annot.setInkList(annot.getInkList().map((stroke) => stroke.map((p) => onto(p, matrix))));
  return look && movedLook(look, mupdf.Matrix.concat(mupdf.Matrix.concat(toPage, matrix), toPdf));
}

/**
 * Writes how wide the Korean font draws U+0020 to U+007E into the Korean
 * font entries of the appearances on `page`. mupdf names the font (Batang)
 * without any widths, which leaves digits, spaces and signs among Korean text
 * one em wide and far apart; the font itself still stays out of the file.
 */
function addKoreanWidths(page: mupdf.PDFPage): void {
  for (const annot of [...page.getAnnotations(), ...page.getWidgets()]) {
    const obj = annot.getObject();
    try {
      obj.get('AP', 'N', 'Resources', 'Font').forEach((font) => {
        if (font.get('BaseFont').asName() !== 'Batang' || font.get('Encoding').asName() !== 'UniKS-UTF16-H') return;
        const cid = font.get('DescendantFonts', 0);
        // this encoding gives U+0020 to U+007E the characters 1 to 95
        if (cid.get('W').isNull()) cid.put('W', [1, koreanWidths]);
      });
    } finally {
      obj.destroy();
    }
  }
}

// ---------- text boxes and the fonts of this computer (글꼴) ----------

/** What a text box looks like: the font, size and color of its DA. */
type Look = { font: string; size: number; color: mupdf.AnnotColor };

/** The font of this computer the DS of text box `annot` names, with the name it is shown by; null for none. */
function fontOf(annot: mupdf.PDFAnnotation): Font | null {
  const obj = annot.getObject();
  try {
    const name = fontNameOf(obj);
    const label = obj.get(FONT_LABEL);
    return name ? { name, label: label.isString() ? label.asString() : name } : null;
  } finally {
    obj.destroy();
  }
}

/** How a DS names a font of this computer: its PostScript name, after FONT_PREFIX. */
const DS_FONT = new RegExp(`font-family:\\s*${FONT_PREFIX}([^;]+)`);

/** The font of this computer (its PostScript name) the DS of text box `obj` names; null for none. */
function fontNameOf(obj: mupdf.PDFObject): string | null {
  const ds = obj.get('DS');
  return ds.isString() ? (DS_FONT.exec(ds.asString())?.[1].trim() ?? null) : null;
}

/**
 * Gives text box `annot` the look of its DA and, for mupdf to lay it out in
 * `font` of this computer, a DS of the same size and color naming the font;
 * without a font, the DS of one goes, and the box takes the default font.
 */
function restyle(annot: mupdf.PDFAnnotation, look: Look, font: Font | null): void {
  annot.setDefaultAppearance(look.font, look.size, look.color);
  const obj = annot.getObject();
  try {
    if (font) {
      const color = rgb(look.color) ?? [0, 0, 0];
      const hex = color.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
      obj.put('DS', opened().newString(`font-family:${FONT_PREFIX}${font.name};font-size:${look.size}pt;color:#${hex}`));
      obj.put(FONT_LABEL, opened().newString(font.label));
    } else if (fontNameOf(obj)) {
      obj.delete('DS');
      obj.delete(FONT_LABEL);
    }
  } finally {
    obj.destroy();
  }
}

/** `font` when this computer has it; else null, for the default font, and the change tells it went. */
function usable(font: Font | null): Font | null {
  if (!font || fonts.has(font.name)) return font;
  notice = { lost: font.label };
  return null;
}

/** Whether two rectangles are the same size, within rounding. */
function sameSize([a0, b0, a1, b1]: mupdf.Rect, [x0, y0, x1, y1]: mupdf.Rect): boolean {
  return Math.abs(a1 - a0 - (x1 - x0)) < 0.01 && Math.abs(b1 - b0 - (y1 - y0)) < 0.01;
}

/**
 * Draws text box `annot` apart, in a scratch document, with the others in its
 * font of this computer: they share the font, cut to the letters of them all,
 * so the file grows by the letters a new text box adds. It tells how many
 * letters of `annot` the font lacks, which another font drew.
 */
function drawText(annot: mupdf.PDFAnnotation): void {
  const obj = annot.getObject();
  const name = fontNameOf(obj);
  const boxes = name ? writtenIn(name) : [obj];
  try {
    drawApart(boxes, name);
    if (!name) return;
    const { font } = fonts.get(name)!;
    const missing = [...annot.getContents()].filter((c) => c.trim() && !font.encodeCharacter(c.codePointAt(0)!)).length;
    if (missing) notice = { missing };
  } finally {
    obj.destroy();
    if (name) for (const box of boxes) box.destroy();
  }
}

/** The text boxes of the document whose DS names font `name` of this computer. */
function writtenIn(name: string): mupdf.PDFObject[] {
  const pdf = opened();
  const found: mupdf.PDFObject[] = [];
  for (let i = 0; i < pdf.countPages(); i++) {
    pdf.findPage(i).get('Annots').forEach((annot) => {
      if (annot.get('Subtype').asName() === 'FreeText' && fontNameOf(annot) === name) found.push(annot);
    });
  }
  return found;
}

/** Keys of an annotation not taken into a scratch document: the page and the annotations it points to, which would take their pages along, and its old appearance. */
const LEFT_OUT = new Set(['P', 'Popup', 'IRT', 'Parent', 'AP']);

/**
 * A document to draw text boxes of the PDF apart in, in the language of the
 * PDF, by which mupdf picks the fonts of Hanja and CJK signs in a text box
 * without a language of its own (pdf-annot.c, pdf_annot_language).
 */
function newScratch(): mupdf.PDFDocument {
  const scratch = new mupdf.PDFDocument();
  const lang = opened().getTrailer().get('Root', 'Lang');
  if (lang.isString()) scratch.getTrailer().get('Root').put('Lang', scratch.newString(lang.asString()));
  return scratch;
}

/**
 * The page of a scratch document a text box is drawn on: any size does, as
 * mupdf draws a text box by its own Rect and Rotate, not by its page's
 * (pdf-appearance.c), and a text box need not name its page.
 */
const SCRATCH_PAGE: mupdf.Rect = [0, 0, 612, 792];

/**
 * A copy of annotation `obj` on a new last page of `scratch`, with a box of
 * `media`, without an appearance, for mupdf to draw it there; the page is let
 * go of with it, as it holds the scratch document, its fonts too, until then.
 */
function copyInto(scratch: mupdf.PDFDocument, obj: mupdf.PDFObject, media: mupdf.Rect): { page: mupdf.PDFPage; annot: mupdf.PDFAnnotation } {
  const dict = scratch.addPage(media, 0, {}, '');
  const copy = scratch.newDictionary();
  obj.forEach((value, key) => {
    if (!LEFT_OUT.has(String(key))) copy.put(key, scratch.graftObject(value));
  });
  copy.put('P', dict);
  dict.put('Annots', [scratch.addObject(copy)]);
  scratch.insertPage(-1, dict);
  const page = scratch.loadPage(scratch.countPages() - 1);
  const annot = page.getAnnotations()[0];
  // mupdf draws an annotation it loaded without an appearance for the screen alone, outside the
  // document (pdf-annot.c, pdf_load_annots), and into the document one changed through it
  annot.setFlags(annot.getFlags());
  return { page, annot };
}

/** Lets go of the copies `copyInto` made, and of their scratch document. */
function letGo(scratch: mupdf.PDFDocument, copies: { page: mupdf.PDFPage; annot: mupdf.PDFAnnotation }[]): void {
  for (const { page, annot } of copies) {
    annot.destroy();
    page.destroy();
  }
  scratch.destroy();
}

/** Runs `run` with the fonts of this computer lent to mupdf. */
function lent<T>(run: () => T): T {
  lending = true;
  try {
    return run();
  } finally {
    lending = false;
  }
}

/**
 * Has mupdf draw the text boxes `objs` in a scratch document, cuts the fonts
 * it put in to the letters drawn, and puts what it drew on the boxes, their
 * fonts once for them all. A font of this computer its maker lets in only
 * whole, `name`'s, stays whole, and the fonts beside it too. Drawing in the
 * document itself would put the whole font into it: mupdf cuts fonts only
 * for a whole document, the fonts of the PDF too.
 */
function drawApart(objs: mupdf.PDFObject[], name: string | null): void {
  const pdf = opened();
  const scratch = newScratch();
  const copies: { page: mupdf.PDFPage; annot: mupdf.PDFAnnotation }[] = [];
  try {
    for (const obj of objs) {
      const copy = copyInto(scratch, obj, SCRATCH_PAGE);
      copies.push(copy);
      lent(() => copy.annot.update());
    }
    if (!name || !fonts.get(name)!.whole) scratch.subsetFonts();
    const graft = pdf.newGraftMap();
    copies.forEach(({ annot }, i) => {
      const from = annot.getObject();
      objs[i].put('AP', { N: graft.graftObject(from.get('AP', 'N')) });
      // mupdf moves a box with a callout line to take the line in
      for (const key of ['Rect', 'RD']) if (!from.get(key).isNull()) objs[i].put(key, graft.graftObject(from.get(key)));
    });
  } finally {
    letGo(scratch, copies);
  }
}

/**
 * How mupdf lays out the text of text box `annot`, in a box `width` points
 * wide: the widest line, with the room left of it, and how many lines, the
 * empty ones too. Its DS names a font of this computer, which the HTML layout
 * of mupdf breaks lines in, unlike the default font's (lineWidths).
 */
function laidOut(annot: mupdf.PDFAnnotation, width: number): { widest: number; lines: number } {
  const size = annot.getDefaultAppearance().size || 12;
  const tall = 100_000; // room for every line
  const scratch = newScratch();
  const obj = annot.getObject();
  const copy = copyInto(scratch, obj, [0, 0, width, tall]);
  try {
    copy.annot.getObject().put('Rect', [0, 0, width, tall]);
    lent(() => copy.annot.update());
    const list = copy.annot.toDisplayList();
    const text = list.toStructuredText('');
    list.destroy();
    let widest = 0;
    const baselines: number[] = [];
    text.walk({
      onChar(_c, [, y], _font, _size, quad) {
        widest = Math.max(widest, quad[2], quad[6]);
        baselines.push(y);
      },
    });
    text.destroy();
    const lines = baselines.length ? Math.round((Math.max(...baselines) - Math.min(...baselines)) / (LEADING * size)) + 1 : 0;
    return { widest, lines };
  } finally {
    obj.destroy();
    letGo(scratch, [copy]);
  }
}

/** Line height in a text box, in ems: mupdf's, and the viewer's editor's. */
const LEADING = 1.2;
/** Points added to a text box widened for its text, so that rounding does not wrap it after all. */
const SLACK = 1;
/** Letters mupdf writes in a Korean, Japanese or Chinese font and lays out one em wide. */
const CJK_LETTER = /[\p{sc=Hangul}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Bopomofo}\p{sc=Han}]/u;
/** CJK punctuation and full-width forms, which mupdf counts as Chinese letters. */
const CJK_SIGN = /[\u3000-\u303f\uff01-\uffee]/u;
/** Characters of no script, as digits, spaces and signs, which go with the letters before them. */
const NO_SCRIPT = /[\p{sc=Common}\p{sc=Inherited}]/u;
/** The font mupdf measures the other letters of a text box with. */
let helvetica: mupdf.Font | undefined;

/**
 * Fits `rect`, for the text box `annot`, to how mupdf lays out its text, which
 * runs wider than the viewer's editor showed it: one em for each Korean letter
 * and each digit, space or sign among them, and a new line only at a space.
 * The box widens until no word runs past its edge, or with `wrap` false until
 * no line wraps, and grows down until its last line shows.
 */
function fitText(annot: mupdf.PDFAnnotation, [x0, y0, x1, y1]: mupdf.Rect, wrap: boolean): mupdf.Rect {
  const text = annot.getContents();
  const size = annot.getDefaultAppearance().size || 12; // mupdf's size for a text box without one
  const pad = 2 * annot.getBorderWidth(); // mupdf keeps the text this far in from the edges
  if (fontOf(annot)) {
    // in a font of this computer: as mupdf lays the text out, its room on the left counted in;
    // it keeps twice that room on the right (pdf-appearance.c, write_rich_content)
    let laid = laidOut(annot, wrap ? x1 - x0 : UNWRAPPED);
    if (laid.widest > x1 - x0 - 2 * pad) {
      x1 = x0 + laid.widest + 2 * pad + SLACK;
      laid = laidOut(annot, x1 - x0);
    }
    return [x0, y0, x1, Math.max(y1, y0 + laid.lines * LEADING * size + 2 * pad)];
  }
  const widest = Math.max(0, ...lineWidths(text, size, wrap ? x1 - x0 - 2 * pad : Infinity));
  if (widest > x1 - x0 - 2 * pad) x1 = x0 + widest + 2 * pad + SLACK;
  const lines = lineWidths(text, size, x1 - x0 - 2 * pad).length;
  return [x0, y0, x1, Math.max(y1, y0 + lines * LEADING * size + 2 * pad)];
}

/** A box width no line of a text box wraps in, in points. */
const UNWRAPPED = 100_000;

/** How wide each line is that mupdf breaks `text` into in `maxw` points (pdf-appearance.c, break_string). */
function lineWidths(text: string, size: number, maxw: number): number[] {
  const chars = [...text];
  const widths: number[] = [];
  for (let at = 0; at < chars.length; ) {
    // a line starts in the script of its first character that has one, looking on to the end of the text
    let cjk = CJK_LETTER.test(chars.slice(at).find((c) => !NO_SCRIPT.test(c)) ?? '');
    let x = 0;
    let space = 0; // where the next line starts if this one breaks: after its last space
    let spaceX = 0;
    let end = chars.length;
    for (let i = at; i < chars.length; i++) {
      const c = chars[i];
      if (c === '\n' || c === '\r') {
        end = i + 1;
        break;
      }
      if (CJK_SIGN.test(c) || CJK_LETTER.test(c)) cjk = true;
      else if (!NO_SCRIPT.test(c)) cjk = false;
      if (c === ' ') [space, spaceX] = [i + 1, x];
      x += (cjk ? 1 : advance(c)) * size;
      // the first word stays on its line however long it is
      if (space && x > maxw) {
        [end, x] = [space, spaceX];
        break;
      }
    }
    widths.push(x);
    at = end;
  }
  return widths;
}

/** How wide Helvetica draws `c`, in ems. */
function advance(c: string): number {
  helvetica ??= new mupdf.Font('Helvetica');
  return helvetica.advanceGlyph(helvetica.encodeCharacter(c.codePointAt(0)!));
}

/** The quad of an upright rectangle: upper left, upper right, lower left, lower right. */
function quad([x0, y0, x1, y1]: mupdf.Rect): mupdf.Quad {
  return [x0, y0, x1, y0, x0, y1, x1, y1];
}

/** The rectangle with corners `a` and `b`. */
function around([ax, ay]: Point, [bx, by]: Point): Rect {
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}
