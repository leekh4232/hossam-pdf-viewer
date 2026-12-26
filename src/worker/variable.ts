// Variable fonts of this computer: one file holds every weight, and Chrome
// hands over that same file for each style of it. A PDF cannot hold such a
// font, so mupdf would put in the outlines the file starts from (Thin in Noto
// Sans KR), whatever the style. HarfBuzz makes a font of the one style first.
import { faceOf, namesOf } from './engine.ts';

/** hb-subset.h: writes CFF2 outlines, which PDF does not know, as CFF. */
const DOWNGRADE_CFF2 = 0x4000;
/** The memory section of harfbuzz-subset.wasm, which holds it to 1040 pages of 64KB (68MB), and the same with 8192 (512MB). */
const MEMORY = [5, 6, 1, 1, 0x90, 0x08, 0x90, 0x08];
const MORE_MEMORY = [5, 6, 1, 1, 0x80, 0x40, 0x80, 0x40];

/**
 * Font `name` (PostScript) alone, as a font file of its own, from the variable
 * font file `data`; null when the file is not variable, and can be used as it
 * is. `wasm` gives HarfBuzz's harfbuzz-subset.wasm, asked for only when needed.
 */
export async function oneStyle(name: string, data: ArrayBuffer, wasm: () => Promise<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null> {
  const bytes = new Uint8Array(data);
  const face = faceOf(bytes, name);
  const fvar = face?.tables.get('fvar');
  if (!face || fvar === undefined) return null;
  const places = styleOf(bytes, fvar, face.tables.get('name'), name);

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
 * Where the style named `name` (PostScript) lies on each axis of the variable
 * font `bytes`, whose fvar and name tables are at `fvar` and `names`; none for
 * a name of no style, which is the font as it starts. A style may have its
 * PostScript name in the file; without one the system makes it of the
 * family's name and the style's, as in NotoSansKR-Bold or
 * Skia-Regular_Black-Condensed, so the longest style name it ends with counts.
 */
function styleOf(bytes: Uint8Array, fvar: number, names: number | undefined, name: string): { axis: number; value: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [axesAt, , axisCount, axisSize, styleCount, styleSize] = Array.from({ length: 6 }, (_, i) => view.getUint16(fvar + 4 + 2 * i));
  const axes = fvar + axesAt;
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
  let best = { length: 0, at: -1 };
  for (let i = 0; i < styleCount; i++) {
    const at = axes + axisCount * axisSize + i * styleSize;
    const own = at + 4 + 4 * axisCount;
    if (styleSize >= own + 2 - at && namesOf(bytes, names, view.getUint16(own)).includes(name)) {
      best = { length: Infinity, at };
      break;
    }
    for (const style of namesOf(bytes, names, view.getUint16(at)).map(plain)) {
      if (style.length > best.length && plain(name).endsWith(style)) best = { length: style.length, at };
    }
  }
  if (best.at < 0) return [];
  // values are 16.16 fixed point
  return Array.from({ length: axisCount }, (_, i) => ({ axis: view.getUint32(axes + i * axisSize), value: view.getInt32(best.at + 4 + 4 * i) / 0x10000 }));
}
