// Messages between the viewer page and the PDF worker.

/** Page size in PDF points (1/72 inch), after the page's rotation. */
export type PageSize = { width: number; height: number };

export type OpenResult = { ok: true; pages: PageSize[] } | { ok: false; reason: 'password' | 'broken' };

/** Every request the worker answers: what it is sent with and what it answers with. */
export type Calls = {
  open: { args: { data: ArrayBuffer }; result: OpenResult };
  render: { args: { page: number; scale: number }; result: ImageBitmap };
};
export type CallName = keyof Calls;

/**
 * `doc` numbers the documents the viewer opened. A request about any other
 * document than the one the worker opened last is refused, so an answer can
 * never be drawn over the wrong document.
 */
export type WorkerRequest = { [K in CallName]: { id: number; doc: number; type: K } & Calls[K]['args'] }[CallName];

export type WorkerReply =
  | { type: 'ready' }
  | { type: 'reply'; id: number; result: unknown }
  | { type: 'reply'; id: number; error: string };
