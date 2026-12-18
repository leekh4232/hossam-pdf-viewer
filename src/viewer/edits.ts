// Changes to the open document and their undo history. Every change the
// viewer makes goes through change(): the worker makes it as one step of
// mupdf's journal, and the pages it touched are drawn and read again. The
// undo and redo buttons, ⌘Z, ⇧⌘Z and Ctrl+Y step through the history, and
// the dot by the document's name shows that it differs from the file.
import type { Change, Edited, History, PageSize } from '../shared/protocol.ts';
import { isTyping } from './dom.ts';
import type { PdfWorker } from './worker-client.ts';

const NONE: History = { undo: false, redo: false, dirty: false };

type Parts = { undo: HTMLButtonElement; redo: HTMLButtonElement; dirty: HTMLElement };

export class Edits {
  private readonly worker: PdfWorker;
  private readonly parts: Parts;
  private readonly onEdited: (pages: number[], sizes?: PageSize[]) => void;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  private history = NONE;

  /** `onEdited` hears of the pages a change, an undo or a redo changed, or of every page's size after a change of the pages themselves. */
  constructor(worker: PdfWorker, parts: Parts, onEdited: (pages: number[], sizes?: PageSize[]) => void) {
    this.worker = worker;
    this.parts = parts;
    this.onEdited = onEdited;
    parts.undo.addEventListener('click', () => void this.undo(false));
    parts.redo.addEventListener('click', () => void this.undo(true));
    document.addEventListener('keydown', (event) => this.key(event));
  }

  show(doc: number): void {
    this.doc = doc;
    this.set(NONE);
  }

  clear(): void {
    this.show(0);
  }

  /** Has the worker make `change`, and gives what it did once `onEdited` heard of it; null for one it refused, which left the document as it was. */
  async change(change: Change): Promise<Edited | null> {
    const doc = this.doc;
    const result = await this.worker.request('change', doc, { change }).catch(() => null);
    if (!result || doc !== this.doc) return null;
    this.edited(result);
    return result;
  }

  async undo(redo: boolean): Promise<void> {
    if (!(redo ? this.history.redo : this.history.undo)) return;
    const doc = this.doc;
    const result = await this.worker.request('undo', doc, { redo }).catch(() => null);
    if (result && doc === this.doc) this.edited(result);
  }

  /** Takes in what a change did, as one of the pages themselves, which the 「쪽」 mode asks the worker for. */
  edited({ pages, history, sizes }: Edited): void {
    this.set(history);
    this.onEdited(pages, sizes);
  }

  private set(history: History): void {
    this.history = history;
    this.parts.undo.disabled = !history.undo;
    this.parts.redo.disabled = !history.redo;
    this.parts.dirty.hidden = !history.dirty;
  }

  /** ⌘Z takes the last change back, and ⇧⌘Z or Ctrl+Y makes it again; in a text box they undo its typing. */
  private key(event: KeyboardEvent): void {
    if (!this.doc || !(event.metaKey || event.ctrlKey) || event.altKey || isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    void this.undo(key === 'y' || event.shiftKey);
  }
}
