// Signatures drawn once and put in any document (mockup S25), kept in this
// browser's IndexedDB only. A signature is its lines, moved so that the box
// around them starts at 0, 0, in the units of the pad it was drawn on.
import { read, write } from '../shared/db.ts';
import { bounds } from '../shared/ink.ts';
import type { Point } from '../shared/protocol.ts';

export type Signature = { id: string; strokes: Point[][]; width: number; height: number; savedAt: number };

/** The saved signatures, the newest first. */
export async function signatures(): Promise<Signature[]> {
  const all: Signature[] = await read('signatures', (saved) => saved.getAll());
  return all.sort((a, b) => b.savedAt - a.savedAt);
}

export async function saveSignature(strokes: Point[][]): Promise<Signature> {
  const [x0, y0, x1, y1] = bounds(strokes.flat());
  const signature: Signature = {
    id: crypto.randomUUID(),
    strokes: strokes.map((stroke) => stroke.map(([x, y]): Point => [x - x0, y - y0])),
    // a signature that is one dot or one straight line still has some size
    width: Math.max(1, x1 - x0),
    height: Math.max(1, y1 - y0),
    savedAt: Date.now(),
  };
  await write('signatures', (saved) => saved.put(signature));
  return signature;
}

export async function deleteSignature(id: string): Promise<void> {
  await write('signatures', (saved) => saved.delete(id));
}
