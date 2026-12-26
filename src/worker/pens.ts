// Drawings of the pens of Hossam Viewer for Android: 연필 and 크레용, a picture
// of the grain for each line, and 만년필, the outlines of its nib. Such a
// drawing is an Ink annotation with an appearance of the app's own, which
// mupdf would replace with plain lines when the drawing changes. Here it is
// read before a change and written again after it. What the app keeps for it:
//
//   /HPVPen << /Kind /pencil /Strokes [ << /D (pressure and tilt) /P [pictures] >> … ] >>
//
// Strokes goes with InkList, one for one. The app draws the lines anew from it
// when it edits a drawing whose appearance does not start with MARK, as one
// written here does not.
import * as mupdf from 'mupdf';

const PEN = 'HPVPen';
const MARK = '%HPVPen\n';
const KEPT = '%HPVPenKept\n';

/** What draws one line, in PDF user space: pictures, each with its matrix; the outlines of a nib; or a plain line, for a piece the eraser left. */
type Part = { kind: 'pictures'; pictures: [name: string, at: mupdf.Matrix][] } | { kind: 'nib' | 'plain'; path: string };
export type PenLook = { parts: Part[]; pictures: mupdf.PDFObject };

/** The appearance of `annot` line by line; null for one that is not the app's, or no longer goes with the lines. */
export function lookOf(annot: mupdf.PDFAnnotation, toPdf: mupdf.Matrix): PenLook | null {
  if (!annot.hasInkList()) return null;
  const obj = annot.getObject();
  const strokes = obj.get(PEN, 'Strokes');
  const ap = obj.get('AP', 'N');
  if (!strokes.isArray() || !ap.isStream()) return null;
  const content = ap.readStream().asString();
  const lines = annot.getInkList();
  const parts = content.startsWith(KEPT) ? keptParts(content) : content.startsWith(MARK) ? firstParts(content, strokes, lines, toPdf) : [];
  return parts.length === lines.length ? { parts, pictures: ap.get('Resources', 'XObject') } : null;
}

/** The parts as `keepLook` writes them, each after its place among the lines. */
function keptParts(content: string): Part[] {
  const parts: Part[] = [];
  for (const [, at, kind, text] of content.matchAll(/^%(\d+) (\w+)\n([^%]*)/gm)) {
    parts[Number(at)] = kind === 'pictures' ? { kind, pictures: picturesIn(text) } : { kind: kind as 'nib' | 'plain', path: pathIn(text) };
  }
  return parts;
}

/** The parts of an appearance the app wrote, none when they cannot be told apart. */
function firstParts(content: string, strokes: mupdf.PDFObject, lines: mupdf.Point[][], toPdf: mupdf.Matrix): Part[] {
  const pictures = picturesIn(content);
  if (pictures.length) {
    let taken = 0;
    const parts = lines.map((_, i): Part => ({ kind: 'pictures', pictures: pictures.slice(taken, (taken += strokes.get(i, 'P').length)) }));
    return taken === pictures.length ? parts : [];
  }
  // a line is the print of the nib at its first point, then a ribbon and another print for each run up to a sharp turn or its end
  const shapes = pathIn(content).match(/[^\n]* m\n(?:[^\n]* l\n)*/g) ?? [];
  let next = 0;
  const parts = lines.map((line): Part => {
    const start = next++;
    const end = onto(line.at(-1)!, toPdf);
    if (line.some(([x, y]) => x !== line[0][0] || y !== line[0][1])) {
      do next += 2;
      while (next < shapes.length && !isPrintAt(shapes[next - 1], end));
    }
    return { kind: 'nib', path: shapes.slice(start, next).join('') };
  });
  return next === shapes.length ? parts : [];
}

const picturesIn = (content: string): [string, mupdf.Matrix][] =>
  [...content.matchAll(/^q (.*) cm \/(P\d+) Do Q$/gm)].map(([, matrix, name]) => [name, matrix.split(' ').map(Number) as mupdf.Matrix]);

const pathIn = (content: string) => (content.match(/^\S+ \S+ [ml]\n/gm) ?? []).join('');

const pointsOf = (path: string): mupdf.Point[] => [...path.matchAll(/^(\S+) (\S+) [ml]$/gm)].map(([, x, y]) => [Number(x), Number(y)]);

/** Whether `shape` is the print of a nib that stands at `at`: its corners lie around it. */
function isPrintAt(shape: string, at: mupdf.Point): boolean {
  const corners = pointsOf(shape);
  return at.every((v, axis) => Math.abs(corners.reduce((sum, corner) => sum + corner[axis], 0) / corners.length - v) < 0.05);
}

/** `look` with its lines moved by `m`, a matrix of PDF user space. */
export function movedLook(look: PenLook, m: mupdf.Matrix): PenLook {
  const moved = (part: Part): Part =>
    part.kind === 'pictures'
      ? { ...part, pictures: part.pictures.map(([name, at]) => [name, mupdf.Matrix.concat(at, m)]) }
      : { ...part, path: part.path.replace(/^(\S+) (\S+)/gm, (_, x, y) => written(onto([Number(x), Number(y)], m))) };
  return { ...look, parts: look.parts.map(moved) };
}

/**
 * Has the eraser's `after` in place of the lines `before` in `look`, and in
 * the Strokes of `annot`: a line it did not touch, the same array in both,
 * stays as it was, and a piece it left of one is a plain line.
 */
export function erasedLook(annot: mupdf.PDFAnnotation, look: PenLook, before: mupdf.Point[][], after: mupdf.Point[][], toPdf: mupdf.Matrix): PenLook {
  const pen = annot.getObject().get(PEN);
  const strokes = pen.get('Strokes');
  const from = after.map((line) => before.indexOf(line));
  pen.put('Strokes', from.map((at) => (at < 0 ? {} : strokes.get(at))));
  const plain = (line: mupdf.Point[]): Part => ({ kind: 'plain', path: line.map((p, i) => `${written(onto(p, toPdf))} ${i ? 'l' : 'm'}\n`).join('') });
  return { ...look, parts: after.map((line, i) => (from[i] < 0 ? plain(line) : look.parts[from[i]])) };
}

/** Writes `look` over the plain lines mupdf drew for `annot`, in its color, and fits the annotation's box around it. */
export function keepLook(pdf: mupdf.PDFDocument, annot: mupdf.PDFAnnotation, look: PenLook): void {
  const obj = annot.getObject();
  const ap = obj.get('AP', 'N');
  const color = annot.getColor();
  const paint = color.map((v) => rounded(v)).join(' ');
  const [width, opacity] = [annot.getBorderWidth(), annot.getOpacity()];
  const pictures: Record<string, mupdf.PDFObject> = {};
  const texts: Record<Part['kind'], string> = { pictures: '', nib: '', plain: '' };
  const spots: mupdf.Point[] = [];
  look.parts.forEach((part, i) => {
    texts[part.kind] += `%${i} ${part.kind}\n`;
    if (part.kind === 'pictures') {
      for (const [name, at] of part.pictures) {
        const picture = `P${Object.keys(pictures).length}`;
        pictures[picture] = tinted(pdf, look.pictures.get(name), color);
        texts.pictures += `q ${at.map((v) => rounded(v, 1e6)).join(' ')} cm /${picture} Do Q\n`;
        spots.push(...([[0, 0], [1, 0], [0, 1], [1, 1]] as mupdf.Point[]).map((corner) => onto(corner, at)));
      }
    } else {
      texts[part.kind] += part.path + (part.kind === 'plain' ? 'S\n' : '');
      const margin = part.kind === 'plain' ? width / 2 : 0;
      for (const [x, y] of pointsOf(part.path)) spots.push([x - margin, y - margin], [x + margin, y + margin]);
    }
  });
  // the outlines are filled at once, so that lines that cross do not darken each other
  const nib = texts.nib && `${paint} rg\n${texts.nib}f\n`;
  const plain = texts.plain && `${paint} RG ${rounded(width)} w 1 J 1 j\n${texts.plain}`;
  // the opacity is in the pictures already
  ap.writeStream(`${KEPT}${texts.pictures}/A gs\n${nib}${plain}`);
  const [xs, ys] = [0, 1].map((axis) => spots.map((spot) => spot[axis]));
  const rect = [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1];
  ap.put('Resources', { ExtGState: { A: { ca: opacity, CA: opacity } }, XObject: pictures });
  ap.put('BBox', rect);
  ap.put('Matrix', [1, 0, 0, 1, 0, 0]);
  obj.put('Rect', rect);
  obj.delete('RD'); // the margins of mupdf's plain lines
}

/** A picture of the grain in `color`: it is a mask over one pixel, which has the color. */
function tinted(pdf: mupdf.PDFDocument, picture: mupdf.PDFObject, color: number[]): mupdf.PDFObject {
  const bytes = Uint8Array.from(color, (v) => Math.round(v * 255));
  const was = picture.readStream().asUint8Array();
  if (bytes.every((v, i) => v === was[i])) return picture;
  const dict = { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 };
  // a new one, as a copy of the page may show the same
  return pdf.addStream(bytes, { ...dict, SMask: picture.get('SMask'), HPVAt: picture.get('HPVAt') });
}

/** Where `matrix` takes a point. */
export const onto = ([x, y]: mupdf.Point, [a, b, c, d, e, f]: mupdf.Matrix): mupdf.Point => [x * a + y * c + e, x * b + y * d + f];
const rounded = (v: number, scale = 1000) => Math.round(v * scale) / scale;
const written = ([x, y]: mupdf.Point) => `${rounded(x)} ${rounded(y)}`;
