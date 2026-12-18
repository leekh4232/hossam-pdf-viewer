// The mupdf side of the viewer: one open document, its page pictures, outline,
// links, text search and text selection. It knows nothing about worker
// messages, so Node tests can call it. Places it gives and takes are relative
// to the top left corner of each page (mupdf's page box may start elsewhere).
import * as mupdf from 'mupdf';
import type { Access, Destination, FindHit, FindOptions, OpenResult, OutlineNode, PageLink, Permission, Point, Rect, SelectMode, Selection } from '../shared/protocol.ts';

let doc: mupdf.PDFDocument | null = null;
/**
 * The password the document was opened with, '' for none, kept while it is
 * open: a wrong owner password leaves mupdf's decryption key wrong until the
 * document is unlocked with it again.
 */
let opening = '';
/** Whether the owner password was given, which lifts every permission. */
let owner = false;
export const PERMISSIONS: Permission[] = ['print', 'print-hq', 'copy', 'annotate', 'form', 'assemble'];
/** Each page's box in mupdf's page space. */
let boxes: mupdf.Rect[] = [];
/** The text of the pages used last, kept for selection and find; the oldest is first. */
const texts = new Map<number, mupdf.StructuredText>();
const KEEP_TEXTS = 4;
/** Each page's plain text once find has read it, kept while the document is open. */
let plain: string[] = [];
/** Characters of the line shown before and after a match in the find results. */
const BEFORE = 12;
const AFTER = 40;

/**
 * Opens a PDF in place of the current one. A locked PDF stays open, waiting
 * for password(); a file mupdf reads as something other than a PDF is broken.
 */
export function open(data: ArrayBuffer | Uint8Array): OpenResult {
  close();
  try {
    const file = mupdf.Document.openDocument(data, 'application/pdf');
    doc = file.asPDF();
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
    boxes = Array.from({ length: opened().countPages() }, (_, i) => withPage(i, (page) => page.getBounds()));
    if (boxes.length) return { ok: true, pages: boxes.map(([x0, y0, x1, y1]) => ({ width: x1 - x0, height: y1 - y0 })), access: access() };
  } catch {
    // a page tree that mupdf cannot read counts as broken
  }
  return broken();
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
  owner = false;
}

function opened(): mupdf.PDFDocument {
  if (!doc) throw new Error('no open document');
  return doc;
}

/** Runs `use` on page `index` and frees the page after. */
function withPage<T>(index: number, use: (page: mupdf.Page) => T): T {
  const page = opened().loadPage(index);
  try {
    return use(page);
  } finally {
    page.destroy();
  }
}

/** Draws page `index` at `scale` device pixels per point, with its annotations, as opaque RGBA. */
export function render(index: number, scale: number): { width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> } {
  return withPage(index, (page) => {
    const matrix = mupdf.Matrix.scale(scale, scale);
    let pixmap: mupdf.Pixmap | undefined;
    let device: mupdf.DrawDevice | undefined;
    try {
      // toPixmap() draws on white too, but without an alpha channel; with one,
      // the pixels are already the RGBA that ImageData takes.
      pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, mupdf.Rect.transform(page.getBounds(), matrix), true);
      pixmap.clear(255);
      device = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
      page.run(device, matrix);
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

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);

/**
 * Every match of `needle` on page `index`. A match does not run from one line
 * into the next; mupdf's own search does, but it gives no words around a match.
 */
export function find(index: number, needle: string, { matchCase, wholeWord }: FindOptions): FindHit[] {
  const fold = (s: string) => (matchCase ? s : s.toLowerCase());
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
