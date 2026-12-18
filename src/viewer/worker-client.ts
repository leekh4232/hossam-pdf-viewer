// The page's side of pdf-worker.js: waits for its "ready" message, sends each
// request with the number of the document it is about, and settles it with
// the matching reply.
import type { CallName, Calls, OpenResult, WorkerReply } from '../shared/protocol.ts';

type Pending = { resolve: (result: unknown) => void; reject: (error: Error) => void };

export class PdfWorker {
  private readonly worker = new Worker('pdf-worker.js', { type: 'module' });
  /** Settles when mupdf has loaded in the worker; rejects if the worker could not start. */
  private readonly ready: Promise<void>;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private lastDoc = 0;

  constructor() {
    this.ready = new Promise((resolve, reject) => {
      this.worker.addEventListener('message', ({ data: message }: MessageEvent<WorkerReply>) => {
        if (message.type === 'ready') return resolve();
        const call = this.pending.get(message.id);
        this.pending.delete(message.id);
        if ('error' in message) call?.reject(new Error(message.error));
        else call?.resolve(message.result);
      });
      // A worker that fails to load or dies answers nothing more, so every
      // waiting request fails now instead of waiting forever.
      this.worker.addEventListener('error', () => {
        const error = new Error('PDF worker stopped');
        reject(error);
        for (const call of this.pending.values()) call.reject(error);
        this.pending.clear();
      });
    });
    this.ready.catch(() => {}); // every request awaits it and sees the rejection itself
  }

  /**
   * Opens a document in place of the current one, handing the bytes over.
   * Later requests about it go with `doc`. `base` is the file a document kept
   * in this browser was made from.
   */
  async open(data: ArrayBuffer, base?: ArrayBuffer): Promise<{ doc: number; result: OpenResult }> {
    const doc = ++this.lastDoc;
    return { doc, result: await this.send('open', doc, { data, base }, base ? [data, base] : [data]) };
  }

  /** Asks about document `doc`, handing `transfer` over; rejects if the worker has opened another one since. */
  request<K extends Exclude<CallName, 'open'>>(type: K, doc: number, args: Calls[K]['args'], transfer: Transferable[] = []): Promise<Calls[K]['result']> {
    return this.send(type, doc, args, transfer);
  }

  private async send<K extends CallName>(type: K, doc: number, args: Calls[K]['args'], transfer: Transferable[] = []): Promise<Calls[K]['result']> {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.worker.postMessage({ ...args, type, doc, id }, transfer);
    });
  }
}
