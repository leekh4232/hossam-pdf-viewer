// Module worker that runs mupdf off the page thread and answers the requests
// in shared/protocol.ts. mupdf loads its WASM with a top-level await and the
// Korean font is fetched the same way, so this module starts listening only
// after both; it then says "ready".
import * as mupdf from 'mupdf';
import type { CallName, Calls, WorkerReply, WorkerRequest } from '../shared/protocol.ts';
import * as engine from './engine.ts';
import { plainFont } from './variable.ts';

// mupdf reports a damaged or foreign file on the console as an error, but the
// viewer already explains it to the user, so it is logged as a warning.
mupdf.setLog((message) => console.warn(`mupdf: ${message}`));

// the Korean font packed with the extension
const fontFile = await fetch(new URL('fonts/NanumGothic-Regular.ttf', import.meta.url));
engine.useKoreanFont(await fontFile.arrayBuffer());

const harfbuzz = async () => (await fetch(new URL('vendor/harfbuzz/harfbuzz-subset.wasm', import.meta.url))).arrayBuffer();

type Handler<K extends CallName> = (args: Calls[K]['args']) => Calls[K]['result'] | Promise<Calls[K]['result']>;

const handlers: { [K in CallName]: Handler<K> } = {
  open: ({ data, base }) => engine.open(data, base),
  password: ({ password }) => engine.password(password),
  unlock: ({ password }) => engine.unlock(password),
  render: ({ page, scale, annots, clip }) => {
    const { width, height, pixels } = engine.render(page, scale, annots, clip);
    return createImageBitmap(new ImageData(pixels, width, height));
  },
  outline: () => engine.outline(),
  links: ({ page }) => engine.links(page),
  find: ({ page, needle, options }) => engine.find(page, needle, options),
  select: ({ page, from, to, mode }) => engine.select(page, from, to, mode),
  hasText: ({ page }) => engine.hasText(page),
  assemble: ({ edit }) => engine.assemble(edit),
  insert: ({ at, data, password }) => engine.insert(at, data, password),
  extract: ({ pages }) => engine.extract(pages),
  overlay: ({ page }) => engine.overlay(page),
  change: ({ change }) => engine.change(change),
  undo: ({ redo }) => engine.undo(redo),
  font: async ({ name, style, data }) => {
    const made = await plainFont(name, style, data, harfbuzz);
    const check = engine.useFont(name, made ?? data);
    return check.ok && made ? { ...check, made } : check;
  },
  pageRefs: () => engine.pageRefs(),
  list: () => engine.list(),
  save: ({ security, flatten }) => engine.save(security, flatten),
  compress: () => engine.compress(),
  commit: ({ data }) => engine.commit(data),
  secure: ({ security }) => engine.secure(security),
  locks: () => engine.locks(),
  snapshot: () => engine.snapshot(),
  unsaved: () => engine.unsaved(),
};

/** The document the viewer opened last. */
let current = 0;

function reply(message: WorkerReply, transfer: Transferable[] = []): void {
  postMessage(message, { transfer });
}

/** What a result hands over instead of copying: a picture, or the bytes of a file, which the engine made for it alone. */
function handed(result: unknown): Transferable[] {
  if (result instanceof ImageBitmap) return [result];
  if (result instanceof Uint8Array) return [result.buffer];
  return [];
}

addEventListener('message', async ({ data: request }: MessageEvent<WorkerRequest>) => {
  try {
    if (request.type === 'open') current = request.doc;
    else if (request.doc !== current) throw new Error('the document was replaced');
    const result = await (handlers[request.type] as Handler<CallName>)(request);
    reply({ type: 'reply', id: request.id, result }, handed(result));
  } catch (error) {
    reply({ type: 'reply', id: request.id, error: String(error) });
  }
});

reply({ type: 'ready' });
