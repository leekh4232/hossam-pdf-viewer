// Variable fonts of this computer: one file holds every weight, and Chrome
// hands over that same file for each style of it. A PDF cannot hold such a
// font, so mupdf would put in the outlines the file starts from (Thin in Noto
// Sans KR), whatever the style. HarfBuzz makes a font of the one style first.
import { faceOf, namesOf } from './engine.ts';

/** hb-subset.h: writes CFF2 outlines, which PDF does not know, as CFF. */
const DOWNGRADE_CFF2 = 0x4000;
/** The tag of the weight axis, wght, and the normal weight on it. */
const WEIGHT = 0x77676874;
const NORMAL = 400;
/** The memory section of harfbuzz-subset.wasm, which holds it to 1040 pages of 64KB (68MB), and the same with 8192 (512MB). */
const MEMORY = [5, 6, 1, 1, 0x90, 0x08, 0x90, 0x08];
const MORE_MEMORY = [5, 6, 1, 1, 0x80, 0x40, 0x80, 0x40];

/**
 * Font `name` (PostScript) alone, of `style` in its family, as a font file of
 * its own, from the variable font file `data`; null when the file is not
 * variable, and can be used as it is. `wasm` gives HarfBuzz's
 * harfbuzz-subset.wasm, asked for only when needed.
 */
export async function oneStyle(name: string, style: string, data: ArrayBuffer, wasm: () => Promise<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null> {
  const bytes = new Uint8Array(data);
  const face = faceOf(bytes, name);
  const fvar = face?.tables.get('fvar');
  if (!face || fvar === undefined) return null;
  const places = styleOf(bytes, fvar, face.tables.get('name'), name, style);

  // an instance of its own for each font: its memory goes with it, so nothing is freed by hand
  const { instance } = await WebAssembly.instantiate(withMoreMemory(await wasm()));
  const hb = instance.exports as Record<string, (...args: number[]) => number>;
  const memory = instance.exports.memory as WebAssembly.Memory;
  hb._initialize();
  const at = hb.malloc(bytes.length);
  new Uint8Array(memory.buffer).set(bytes, at);
  const source = hb.hb_face_create(hb.hb_blob_create(at, bytes.length, 1 /* read only */, 0, 0), face.index);
  const input = hb.hb_subset_input_create_or_fail();
  hb.hb_subset_input_keep_everything(input);
  hb.hb_subset_input_set_flags(input, hb.hb_subset_input_get_flags(input) | DOWNGRADE_CFF2);
  hb.hb_subset_input_pin_all_axes_to_default(input, source);
  for (const { axis, value } of places) hb.hb_subset_input_pin_axis_location(input, source, axis, value);
  const made = hb.hb_subset_or_fail(source, input);
  if (!made) throw new Error(`no font of the style ${name} could be made`);
  const blob = hb.hb_face_reference_blob(made);
  const start = hb.hb_blob_get_data(blob, 0);
  const file = new Uint8Array(memory.buffer.slice(start, start + hb.hb_blob_get_length(blob)));
  // HarfBuzz leaves out a table it has no memory for, and says nothing
  const { tables } = faceOf(file, name)!;
  if (!tables.has('glyf') && !tables.has('CFF ')) throw new Error(`the font of the style ${name} has no outlines`);
  return file;
}

/**
 * `wasm` with room for the largest fonts: in the memory it comes with, a font
 * of 25MB, as Noto Serif SC, loses its outlines. The system gives memory only
 * as it is used.
 */
function withMoreMemory(wasm: ArrayBuffer): ArrayBuffer {
  const code = new Uint8Array(wasm);
  const at = code.findIndex((_, i) => MEMORY.every((byte, j) => code[i + j] === byte));
  if (at < 0) throw new Error('harfbuzz-subset.wasm is not the one known here');
  code.set(MORE_MEMORY, at);
  return wasm;
}

/**
 * Where the style `style`, whose font is named `name` (PostScript), lies on
 * each axis of the variable font `bytes`, whose fvar and name tables are at
 * `fvar` and `names`; an axis left out stays where the font starts. The font's
 * own PostScript name for a style tells first, then the style's name, which
 * Windows gives without its Regular (Display for Display Regular) and may
 * give in another order (Display Bold for Bold Display), then the longest
 * style name `name` ends with, as in Skia-Regular_Black-Condensed. A font none
 * of them tells is of normal weight: the one it starts from may be Thin.
 */
export function styleOf(bytes: Uint8Array, fvar: number, names: number | undefined, name: string, style: string): { axis: number; value: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [axesAt, , axisCount, axisSize, styleCount, styleSize] = Array.from({ length: 6 }, (_, i) => view.getUint16(fvar + 4 + 2 * i));
  // values are 16.16 fixed point
  const fixed = (at: number) => view.getInt32(at) / 0x10000;
  const axes = Array.from({ length: axisCount }, (_, i) => fvar + axesAt + i * axisSize).map((at) => ({ axis: view.getUint32(at), min: fixed(at + 4), max: fixed(at + 12) }));
  const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
  const styles = Array.from({ length: styleCount }, (_, i) => {
    const at = fvar + axesAt + axisCount * axisSize + i * styleSize;
    const values = at + 4;
    const own = values + 4 * axisCount;
    return {
      values,
      // a name in Korean has no letters to go by
      names: namesOf(bytes, names, view.getUint16(at)).filter(letters),
      postScript: styleSize >= own + 2 - at ? namesOf(bytes, names, view.getUint16(own)) : [],
    };
  });
  const words = (text: string) => text.split(/[^a-z0-9]+/i).map(letters).filter((word) => word && word !== 'regular');
  const inOrder = words(style).join('');
  const sorted = words(style).sort().join(' ');
  const ends = (own: string) => letters(name).endsWith(letters(own));
  const ending = Math.max(0, ...styles.flatMap((s) => s.names).filter(ends).map((own) => letters(own).length));
  const found =
    styles.find((s) => s.postScript.includes(name)) ??
    (letters(style) ? styles.find((s) => s.names.some((own) => words(own).join('') === inOrder || words(own).sort().join(' ') === sorted)) : undefined) ??
    styles.find((s) => s.names.some((own) => ends(own) && letters(own).length === ending));
  if (found) return axes.map(({ axis }, i) => ({ axis, value: fixed(found.values + 4 * i) }));
  // a weight axis on a scale of its own, as Skia's from 0.48 to 3.2, has no 400
  return axes.filter(({ axis, min, max }) => axis === WEIGHT && min <= NORMAL && NORMAL <= max).map(({ axis }) => ({ axis, value: NORMAL }));
}
