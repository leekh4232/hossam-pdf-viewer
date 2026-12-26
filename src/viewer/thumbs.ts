// Small pictures of the pages in the sidebar (mockup S1), and in the grid of
// the 「쪽」 mode (S10). Only those in or
// near the shown part of the list are drawn, one at a time, so the pages of
// the main view never wait long behind them in the worker's queue; pictures
// that scroll far away are dropped again.
import type { PageSize } from '../shared/protocol.ts';
import { drawBitmap, freeCanvas, onEmptied } from './dom.ts';
import type { PdfWorker } from './worker-client.ts';

/** Width of a small page in the sidebar in CSS pixels, as in the mockup. */
const WIDTH = 84;

export class Thumbs {
  private readonly list: HTMLElement;
  private readonly worker: PdfWorker;
  private readonly watcher: IntersectionObserver;
  /** Width of a small page in CSS pixels. */
  private readonly width: number;
  private doc = 0;
  private sizes: PageSize[] = [];
  private items: HTMLElement[] = [];
  /** Pages in or near the shown part of the list, in the order they came near. */
  private readonly near = new Set<number>();
  /** Pages drawn, or tried and failed, since they came near. */
  private readonly drawn = new Set<number>();
  private drawing = false;
  private current = -1;
  /** How many times each page changed, so a picture asked for before a change is drawn again. */
  private edits: number[] = [];
  /** The pages with a bookmark, which show a ribbon (S1, S10); they stay through clear(), as the bookmarks set them. */
  private bookmarked = new Set<number>();

  constructor(list: HTMLElement, worker: PdfWorker, go: (page: number, event: MouseEvent) => void, width = WIDTH) {
    this.list = list;
    this.worker = worker;
    this.width = width;
    this.watcher = new IntersectionObserver((entries) => this.seen(entries), { root: list, rootMargin: '300px 0px' });
    // the list changes size when it shows again, after the marked page may have changed
    new ResizeObserver(() => this.follow()).observe(list);
    onEmptied(list, (canvas) => this.refresh([Number(canvas.closest<HTMLElement>('.thumb')!.dataset.page)]));
    list.addEventListener('click', (event) => {
      const item = (event.target as Element).closest<HTMLElement>('.thumb');
      if (item) go(Number(item.dataset.page), event);
    });
  }

  show(doc: number, sizes: PageSize[]): void {
    this.clear();
    this.doc = doc;
    this.sizes = sizes;
    this.items = sizes.map(({ width, height }, i) => {
      const item = Object.assign(document.createElement('button'), { type: 'button', className: 'thumb' });
      item.classList.toggle('marked', this.bookmarked.has(i));
      item.dataset.page = String(i);
      item.setAttribute('aria-label', `${i + 1}쪽`);
      const mini = Object.assign(document.createElement('span'), { className: 'mini' });
      mini.style.width = `${this.width}px`;
      mini.style.height = `${Math.round((this.width * height) / width)}px`;
      item.append(mini, String(i + 1));
      this.watcher.observe(item);
      return item;
    });
    this.list.replaceChildren(...this.items);
  }

  clear(): void {
    this.watcher.disconnect();
    this.list.replaceChildren();
    this.items = [];
    this.near.clear();
    this.drawn.clear();
    this.edits = [];
    this.doc = 0;
    this.current = -1;
  }

  /** Draws pages again after they changed. */
  refresh(pages: number[]): void {
    for (const page of pages) {
      this.edits[page] = (this.edits[page] ?? 0) + 1;
      this.drawn.delete(page);
    }
    this.drawNext();
  }

  /** Puts a ribbon on the pages with a bookmark. */
  setBookmarks(pages: number[]): void {
    this.bookmarked = new Set(pages);
    for (const [i, item] of this.items.entries()) item.classList.toggle('marked', this.bookmarked.has(i));
  }

  /** Marks the page being read. */
  mark(page: number): void {
    if (page === this.current) return;
    this.items[this.current]?.removeAttribute('aria-current');
    this.items[page]?.setAttribute('aria-current', 'page');
    this.current = page;
    this.follow();
  }

  /** Scrolls the list to the marked page, when the list is shown. */
  private follow(): void {
    if (this.list.checkVisibility()) this.items[this.current]?.scrollIntoView({ block: 'nearest' });
  }

  private seen(entries: IntersectionObserverEntry[]): void {
    for (const { target, isIntersecting } of entries) {
      const i = Number((target as HTMLElement).dataset.page);
      if (isIntersecting) {
        this.near.add(i);
      } else {
        this.near.delete(i);
        this.drawn.delete(i);
        const canvas = target.querySelector('canvas');
        if (canvas) freeCanvas(canvas);
      }
    }
    this.drawNext();
  }

  private drawNext(): void {
    if (this.drawing) return;
    const page = [...this.near].find((i) => !this.drawn.has(i));
    if (page === undefined) return;
    const doc = this.doc;
    const edits = this.edits[page];
    this.drawing = true;
    this.drawn.add(page);
    this.worker
      .request('render', doc, { page, scale: (this.width * devicePixelRatio) / this.sizes[page].width })
      .then(
        (bitmap) => {
          if (doc !== this.doc || !this.near.has(page)) return bitmap.close();
          const canvas = document.createElement('canvas');
          drawBitmap(canvas, bitmap);
          this.items[page].firstElementChild!.replaceChildren(canvas);
          // again, in case it went away and came back meanwhile; a page changed meanwhile is drawn once more
          if (edits === this.edits[page]) this.drawn.add(page);
        },
        () => {}, // a page that cannot be drawn keeps a blank picture
      )
      .finally(() => {
        this.drawing = false;
        this.drawNext();
      });
  }
}
