// The mupdf side of the viewer: one open document, its page pictures, outline,
// links, text search, text selection, annotations, form fields and the undo
// history of changes. It knows nothing about worker messages, so Node tests
// can call it. Places it gives and takes are relative to the top left corner
// of each page (mupdf's page box may start elsewhere).
import * as mupdf from 'mupdf';
import {
  allows,
  type Access,
  type Annot,
  type Change,
  type Color,
  type Destination,
  type Edited,
  type Field,
  type FindHit,
  type FindOptions,
  NOTE_SIZE,
  type OpenResult,
  type OutlineNode,
  type Overlay,
  type PageLink,
  type Permission,
  type Point,
  type Rect,
  type SelectMode,
  type Selection,
} from '../shared/protocol.ts';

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
let plain: (string | undefined)[] = [];
/** Characters of the line shown before and after a match in the find results. */
const BEFORE = 12;
const AFTER = 40;

/** How mupdf names the scripts it asks a CJK font for. */
const CJK = new Set(['KR', 'JP', 'SC', 'TC']);

/**
 * Gives mupdf the Korean font, as mupdf.js carries no CJK font: without one a
 * text box or a form field holding Hangul gets no new appearance, and a PDF
 * that leaves its Korean font out of the file shows no Korean. It goes for
 * every CJK script, since mupdf asks for Japanese or Chinese when Hanja or CJK
 * punctuation such as 「」 comes without a language, and one letter without a
 * font fails the whole appearance. The PDF only names the font (Batang for
 * Korean), so saved files do not grow.
 */
export function useKoreanFont(data: ArrayBuffer | Uint8Array): void {
  const font = new mupdf.Font('NanumGothic', data);
  mupdf.installLoadFontFunction((_name, script) => (CJK.has(script) ? font : null));
}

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
    // every change from now on is a step of the undo history; a change made
    // outside an operation then throws, so each one runs in change()
    opened().enableJournal();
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

/** A place on page `index` in mupdf's page space. */
function absolute(index: number, [x, y]: Point): mupdf.Point {
  const [ox, oy] = boxes[index];
  return [x + ox, y + oy];
}

function absoluteRect(index: number, [x0, y0, x1, y1]: Rect): mupdf.Rect {
  return [...absolute(index, [x0, y0]), ...absolute(index, [x1, y1])];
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

/** The annotations and fillable form fields of page `index`. */
export function overlay(index: number): Overlay {
  return withPage(index, (page) => ({
    annots: page.getAnnotations().flatMap((annot) => annotOf(index, annot)),
    fields: page.getWidgets().flatMap((widget) => fieldOf(index, widget)),
  }));
}

function annotOf(index: number, annot: mupdf.PDFAnnotation): Annot[] {
  const kind = annot.getType();
  // a note's popup is the viewer's own, and links have their layer
  if (kind === 'Popup' || kind === 'Link' || annot.getFlags() & UNSEEN) return [];
  const ref = refOf(annot);
  const rect = relative(index, annot.getBounds());
  // a text box keeps its color with its font
  const text = kind === 'FreeText' ? annot.getDefaultAppearance() : null;
  const onText = annot.hasQuadPoints();
  return [
    {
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
      drag: onText ? 'none' : annot.hasIcon() ? 'move' : 'stretch',
    },
  ];
}

/** Whether the viewer changes `annot`: a kind it edits that its maker did not lock. */
function editable(annot: mupdf.PDFAnnotation): boolean {
  return EDITABLE.has(annot.getType()) && !(annot.getFlags() & LOCKED);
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
  const pdf = opened();
  // the step is named with its page, which an undo or a redo draws again: "mark 3";
  // a change that changes nothing leaves no step, and one after an undo drops the steps it undid
  pdf.beginOperation(`${change.op} ${change.page}`);
  try {
    withPage(change.page, (page) => apply(page, change));
  } catch (error) {
    pdf.abandonOperation();
    throw error;
  }
  pdf.endOperation();
  return edited([change.page]);
}

/** Takes the last change back, or with `redo` makes the last change taken back again. */
export function undo(redo: boolean): Edited {
  const pdf = opened();
  const { position, steps } = pdf.getJournal();
  const step = steps[redo ? position : position - 1];
  if (redo) pdf.redo();
  else pdf.undo();
  return edited(step ? [Number(step.split(' ')[1])] : []);
}

function edited(pages: number[]): Edited {
  pages.forEach(forget);
  const pdf = opened();
  return { pages, history: { undo: pdf.canUndo(), redo: pdf.canRedo(), dirty: pdf.getJournal().position > 0 } };
}

/** Makes one change on `page`. */
function apply(page: mupdf.PDFPage, change: Change): void {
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
      annot.setRect(absoluteRect(index, change.rect));
      annot.setDefaultAppearance('Helv', change.size, change.color);
      annot.setContents(change.contents);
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
    case 'field':
    case 'toggle': {
      const widget = byRef(page.getWidgets(), change.ref);
      if (widget.isReadOnly()) throw new Error(`field ${change.ref} is read-only`);
      if (change.op === 'toggle') widget.toggle();
      else if (widget.isChoice()) widget.setChoiceValue(change.value);
      else widget.setTextValue(change.value);
      page.update(); // the other radio buttons of the field turn off
      return;
    }
    case 'move':
    case 'color':
    case 'contents':
    case 'delete': {
      const annot = byRef(page.getAnnotations(), change.ref);
      if (!editable(annot)) throw new Error(`annotation ${change.ref} is not edited`);
      if (change.op === 'delete') {
        page.deleteAnnotation(annot);
        annot.destroy(); // the page no longer lists it, so withPage would not let go of it
        return;
      }
      if (change.op === 'move') fit(annot, absoluteRect(index, change.rect));
      else if (change.op === 'color') recolor(annot, change.color);
      else {
        annot.setContents(change.contents);
        if (change.rect) annot.setRect(absoluteRect(index, change.rect));
      }
      annot.setModificationDate(new Date());
      annot.update();
    }
  }
}

/** Dates and draws a new annotation. mupdf leaves the dates out. */
function made(annot: mupdf.PDFAnnotation): void {
  try {
    const now = new Date();
    annot.setCreationDate(now);
    annot.setModificationDate(now);
    annot.update();
  } finally {
    annot.destroy();
  }
}

function byRef<T extends mupdf.PDFAnnotation>(annots: T[], ref: number): T {
  const found = annots.find((annot) => refOf(annot) === ref);
  if (!found) throw new Error(`no annotation ${ref} on the page`);
  return found;
}

/** Moves and stretches an annotation's shape from where it is to `to`. */
function fit(annot: mupdf.PDFAnnotation, [x0, y0, x1, y1]: mupdf.Rect): void {
  const [a0, b0, a1, b1] = annot.getBounds();
  const sx = a1 > a0 ? (x1 - x0) / (a1 - a0) : 1;
  const sy = b1 > b0 ? (y1 - y0) / (b1 - b0) : 1;
  const map = ([x, y]: mupdf.Point): mupdf.Point => [x0 + (x - a0) * sx, y0 + (y - b0) * sy];
  if (annot.hasInkList()) {
    annot.setInkList(annot.getInkList().map((stroke) => stroke.map(map)));
  } else if (annot.hasLine()) {
    const [a, b] = annot.getLine();
    annot.setLine(map(a), map(b));
  } else if (annot.hasVertices()) {
    annot.setVertices(annot.getVertices().map(map));
  } else if (annot.hasRect()) {
    const [r0, r1, r2, r3] = annot.getRect();
    annot.setRect([...map([r0, r1]), ...map([r2, r3])]);
  }
}

/** A text box's color is the color of its text; the others' is their own. */
function recolor(annot: mupdf.PDFAnnotation, color: Color): void {
  if (annot.getType() === 'FreeText') {
    const { font, size } = annot.getDefaultAppearance();
    annot.setDefaultAppearance(font, size, color);
  } else {
    annot.setColor(color);
  }
}

/** The quad of an upright rectangle: upper left, upper right, lower left, lower right. */
function quad([x0, y0, x1, y1]: mupdf.Rect): mupdf.Quad {
  return [x0, y0, x1, y0, x0, y1, x1, y1];
}

/** The rectangle with corners `a` and `b`. */
function around([ax, ay]: Point, [bx, by]: Point): Rect {
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}
