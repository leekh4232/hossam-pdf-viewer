// The mupdf side of the viewer: one open document, its page sizes and page
// pictures. It knows nothing about worker messages, so Node tests can call it.
import * as mupdf from 'mupdf';
import type { OpenResult, PageSize } from '../shared/protocol.ts';

let doc: mupdf.Document | null = null;

/** Opens a PDF in place of the current one. A locked PDF stays open, waiting for its password. */
export function open(data: ArrayBuffer | Uint8Array): OpenResult {
  close();
  try {
    doc = mupdf.Document.openDocument(data, 'application/pdf');
    if (doc.needsPassword()) return { ok: false, reason: 'password' };
    const pages = pageSizes(doc);
    if (pages.length > 0) return { ok: true, pages };
  } catch {
    // a file or a page tree that mupdf cannot read counts as broken
  }
  close();
  return { ok: false, reason: 'broken' };
}

function pageSizes(d: mupdf.Document): PageSize[] {
  return Array.from({ length: d.countPages() }, (_, i) => {
    const page = d.loadPage(i);
    const [x0, y0, x1, y1] = page.getBounds();
    page.destroy();
    return { width: x1 - x0, height: y1 - y0 };
  });
}

/** Draws page `index` at `scale` device pixels per point, with its annotations, as opaque RGBA. */
export function render(index: number, scale: number): { width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> } {
  if (!doc) throw new Error('no open document');
  const page = doc.loadPage(index);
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
    page.destroy();
  }
}

/** Frees the open document. Garbage collection alone would leave its WASM memory in use. */
export function close(): void {
  doc?.destroy();
  doc = null;
}
