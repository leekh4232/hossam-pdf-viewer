// Changes to the open document and their undo history. Every change the
// viewer makes goes through change(): the worker makes it as one step of
// mupdf's journal, and the pages it touched are drawn and read again. The
// undo and redo buttons, ⌘Z, ⇧⌘Z and Ctrl+Y step through the history, and
// the dot by the document's name shows that it differs from its file, as it
// was opened or last saved.
import type { Change, Edited, History, PageSize } from '../shared/protocol.ts';
import { isTyping, sheetOpen } from './dom.ts';
import type { PdfWorker } from './worker-client.ts';

const NONE: History = { undo: false, redo: false, dirty: false };
/** A document kept in this browser and brought back, which differs from its file before any change. */
const RESTORED: History = { ...NONE, dirty: true };

type Parts = { undo: HTMLButtonElement; redo: HTMLButtonElement; dirty: HTMLElement };

export class Edits {
  private readonly worker: PdfWorker;
  private readonly parts: Parts;
  private readonly onEdited: (pages: number[], sizes?: PageSize[]) => void;
  private readonly onHistory: (history: History) => void;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  private history = NONE;
  /** The changes asked for and not made yet, as a text box waiting for its font. */
  private readonly making = new Set<Promise<unknown>>();
  /** Closes the note, text box or form field being typed in, which asks for its change. */
  finishTyping: () => void = () => {};

  /**
   * `onEdited` hears of the pages a change, an undo or a redo changed, or of
   * every page's size after a change of the pages themselves; `onHistory` of
   * every new history, a save's too.
   */
  constructor(worker: PdfWorker, parts: Parts, onEdited: (pages: number[], sizes?: PageSize[]) => void, onHistory: (history: History) => void) {
    this.worker = worker;
    this.parts = parts;
    this.onEdited = onEdited;
    this.onHistory = onHistory;
    parts.undo.addEventListener('click', () => void this.undo(false));
    parts.redo.addEventListener('click', () => void this.undo(true));
    document.addEventListener('keydown', (event) => this.key(event));
  }

  /** `restored` for a document brought back from this browser, which differs from its file from the start. */
  show(doc: number, restored = false): void {
    this.doc = doc;
    this.set(restored ? RESTORED : NONE);
  }

  clear(): void {
    this.show(0);
  }

  /** Has the worker make `change`, and gives what it did once `onEdited` heard of it; null for one it refused, which left the document as it was. */
  change(change: Change): Promise<Edited | null> {
    return this.track(this.make(change));
  }

  private async make(change: Change): Promise<Edited | null> {
    const doc = this.doc;
    const result = await this.worker.request('change', doc, { change }).catch(() => null);
    if (!result || doc !== this.doc) return null;
    this.edited(result);
    return result;
  }

  async undo(redo: boolean): Promise<void> {
    if (!(redo ? this.history.redo : this.history.undo)) return;
    const doc = this.doc;
    const result = await this.track(this.worker.request('undo', doc, { redo }).catch(() => null));
    if (result && doc === this.doc) this.edited(result);
  }

  /** Counts `change` as one being made until it settles. */
  track<T>(change: Promise<T>): Promise<T> {
    this.making.add(change);
    const done = () => this.making.delete(change);
    change.then(done, done);
    return change;
  }

  /** Whether a change is still being made, which `dirty` does not tell yet. */
  get busy(): boolean {
    return this.making.size > 0;
  }

  /** Finishes what is being typed, and settles once every change asked for is made. */
  async settled(): Promise<void> {
    this.finishTyping();
    while (this.busy) await Promise.allSettled(this.making);
  }

  /** Takes in what a change did, as one of the pages themselves, which the 「쪽」 mode asks the worker for. */
  edited({ pages, history, sizes }: Edited): void {
    this.set(history);
    this.onEdited(pages, sizes);
  }

  /** Whether the document differs from its file. */
  get dirty(): boolean {
    return this.history.dirty;
  }

  /** Takes in the history the worker gave, as after a save or new passwords, which change no page. */
  set(history: History): void {
    this.history = history;
    this.parts.undo.disabled = !history.undo;
    this.parts.redo.disabled = !history.redo;
    this.parts.dirty.hidden = !history.dirty;
    this.onHistory(history);
  }

  /** ⌘Z takes the last change back, and ⇧⌘Z or Ctrl+Y makes it again; in a text box they undo its typing. */
  private key(event: KeyboardEvent): void {
    if (!this.doc || !(event.metaKey || event.ctrlKey) || event.altKey || isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    if (!sheetOpen()) void this.undo(key === 'y' || event.shiftKey);
  }
}
