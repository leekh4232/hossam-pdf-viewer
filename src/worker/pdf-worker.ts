// Module worker that runs mupdf off the page thread and answers the requests
// in shared/protocol.ts. mupdf loads its WASM with a top-level await, so this
// module starts listening only after that; it then says "ready".
import * as mupdf from 'mupdf';
import type { CallName, Calls, WorkerReply, WorkerRequest } from '../shared/protocol.ts';
import * as engine from './engine.ts';

// mupdf reports a damaged or foreign file on the console as an error, but the
// viewer already explains it to the user, so it is logged as a warning.
mupdf.setLog((message) => console.warn(`mupdf: ${message}`));

type Handler<K extends CallName> = (args: Calls[K]['args']) => Calls[K]['result'] | Promise<Calls[K]['result']>;

const handlers: { [K in CallName]: Handler<K> } = {
  open: ({ data }) => engine.open(data),
  password: ({ password }) => engine.password(password),
  unlock: ({ password }) => engine.unlock(password),
  render: ({ page, scale }) => {
    const { width, height, pixels } = engine.render(page, scale);
    return createImageBitmap(new ImageData(pixels, width, height));
  },
  outline: () => engine.outline(),
  links: ({ page }) => engine.links(page),
  find: ({ page, needle, options }) => engine.find(page, needle, options),
  select: ({ page, from, to, mode }) => engine.select(page, from, to, mode),
};

/** The document the viewer opened last. */
let current = 0;

function reply(message: WorkerReply, transfer: Transferable[] = []): void {
  postMessage(message, { transfer });
}

addEventListener('message', async ({ data: request }: MessageEvent<WorkerRequest>) => {
  try {
    if (request.type === 'open') current = request.doc;
    else if (request.doc !== current) throw new Error('the document was replaced');
    const result = await (handlers[request.type] as Handler<CallName>)(request);
    reply({ type: 'reply', id: request.id, result }, result instanceof ImageBitmap ? [result] : []);
  } catch (error) {
    reply({ type: 'reply', id: request.id, error: String(error) });
  }
});

reply({ type: 'ready' });
