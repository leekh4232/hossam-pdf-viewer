// Text selection on the pages. A drag selects the text between its ends, a
// double click a word and a triple click a line; ⌘C copies it. The pages have
// no text in the DOM, so every move asks the worker what text lies between
// the two points, at most one request at a time.
import type { Point, Rect, SelectMode, Selection } from '../shared/protocol.ts';
import type { PageView } from './pages.ts';
import type { PdfWorker } from './worker-client.ts';

export class TextSelection {
  private readonly view: PageView;
  private readonly worker: PdfWorker;
  /** The page the selection is on, -1 for none. */
  private page = -1;
  private from: Point = [0, 0];
  private to: Point = [0, 0];
  private mode: SelectMode = 'chars';
  /** From the press until the text up to where it ended is selected. */
  private dragging = false;
  /** While the mouse is down. */
  private following = false;
  /** Bumped by every new selection, so a late answer about an older one is dropped. */
  private serial = 0;
  private asking = false;
  private askAgain = false;
  /** The layer the selection is drawn in. */
  private marks: HTMLElement | null = null;
  private rects: Rect[] = [];
  private text = '';
  private readonly onChange: () => void;

  /**
   * `mayCopy` answers whether the document lets its text be copied, and says
   * why not when it does not; `onChange` hears of every change of the selection.
   */
  constructor(view: PageView, worker: PdfWorker, scroller: HTMLElement, mayCopy: () => boolean, onChange: () => void) {
    this.view = view;
    this.worker = worker;
    this.onChange = onChange;
    // Mouse events, not pointer events: only mousedown counts the clicks of a double or triple click.
    scroller.addEventListener('mousedown', (event) => this.start(event));
    addEventListener('mousemove', (event) => {
      if (!this.following) return;
      this.to = view.pointOn(this.page, event.clientX, event.clientY);
      void this.ask();
    });
    addEventListener('mouseup', () => {
      if (!this.following) return;
      this.following = false;
      // the worker may still be looking up the last moves of a fast drag
      if (!this.asking) this.finish();
    });
    scroller.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      // taking a selection away takes the press, so it does not also leave the mode (단축키)
      if (this.rects.length) event.preventDefault();
      this.clear();
    });
    document.addEventListener('copy', (event) => {
      // text chosen in a text box is copied by the browser as usual
      if (!this.text || document.activeElement?.matches('input, textarea')) return;
      event.preventDefault();
      if (mayCopy()) event.clipboardData?.setData('text/plain', this.text);
    });
  }

  private finish(): void {
    this.dragging = false;
    this.onChange();
  }

  /** Where the selected text is, and the text, once the mouse is up; null for none. */
  get current(): { page: number; rects: Rect[]; text: string } | null {
    return this.dragging || !this.rects.length ? null : { page: this.page, rects: this.rects, text: this.text };
  }

  clear(): void {
    this.serial++;
    this.page = -1;
    this.dragging = this.following = false;
    this.marks?.replaceChildren();
    this.marks = null;
    this.rects = [];
    this.text = '';
    this.onChange();
  }

  private start(event: MouseEvent): void {
    if (event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest('a, .ui')) return; // a link is followed, and the viewer's own boxes on a page take their clicks
    this.clear();
    const page = this.view.pageOf(target);
    if (page < 0) return;
    this.page = page;
    this.from = this.to = this.view.pointOn(page, event.clientX, event.clientY);
    this.mode = event.detail >= 3 ? 'lines' : event.detail === 2 ? 'words' : 'chars';
    this.dragging = this.following = true;
    if (this.mode !== 'chars') void this.ask();
  }

  private async ask(): Promise<void> {
    if (this.page < 0) return;
    if (this.asking) {
      this.askAgain = true;
      return;
    }
    this.asking = true;
    const { serial, page } = this;
    try {
      const selection = await this.worker.request('select', this.view.doc, { page, from: this.from, to: this.to, mode: this.mode });
      if (serial === this.serial) this.draw(selection);
    } catch {
      // the document was replaced, and the selection with it
    }
    this.asking = false;
    if (this.askAgain) {
      this.askAgain = false;
      void this.ask();
    } else if (this.dragging && !this.following) {
      this.finish();
    }
  }

  private draw({ rects, text }: Selection): void {
    this.marks ??= this.view.layer(this.page, 'sel');
    this.marks.replaceChildren();
    for (const rect of rects) this.view.mark(this.page, 'sel', rect);
    this.rects = rects;
    this.text = text;
    this.onChange();
  }
}
