// The continuous-scroll page list. Every page gets a box sized from its PDF
// size and the zoom; only the pages near the viewport get a picture from the
// worker, and pictures far away are dropped to keep memory down.
import type { PageSize } from '../shared/protocol.ts';
import { perFrame } from './dom.ts';
import { clampZoom, fitPage, fitWidth, pageAt, PX_PER_PT, renderScale, visibleRange } from './geometry.ts';
import type { PdfWorker } from './worker-client.ts';

/** How the zoom follows the window: fit the widest page, fit a whole page, or stay put. */
export type Fit = 'width' | 'page' | 'none';

type Range = [first: number, last: number];

/** Pages drawn ahead of the visible ones on each side, so scrolling finds them ready. */
const AHEAD = 1;
/** Pages whose pictures are kept beyond the visible ones on each side. */
const KEEP = 3;
/** Most picture pixels kept at once, about 160 MB as RGBA; past it, the farthest pictures go first. */
const KEEP_PIXELS = 40_000_000;
/** Pictures are redrawn once the zoom has held this long, not for every step of a pinch. */
const SETTLE_MS = 120;

type Slot = { box: HTMLDivElement; canvas: HTMLCanvasElement | null; scale: number };

export class PageView {
  zoom = 1;
  fit: Fit = 'width';
  private readonly scroller: HTMLElement;
  private readonly list: HTMLElement;
  private readonly worker: PdfWorker;
  private readonly onPage: (page: number, count: number) => void;
  /** The worker's number for the document shown, 0 for none; pictures of any other are dropped. */
  private doc = 0;
  private sizes: PageSize[] = [];
  private slots: Slot[] = [];
  private tops: number[] = [];
  private heights: number[] = [];
  private rendering = false;
  /** Timer that holds back new pictures while the zoom keeps changing. */
  private settling = 0;
  private readonly queueUpdate = perFrame(() => this.update());

  constructor(scroller: HTMLElement, list: HTMLElement, worker: PdfWorker, onPage: (page: number, count: number) => void) {
    this.scroller = scroller;
    this.list = list;
    this.worker = worker;
    this.onPage = onPage;
    scroller.addEventListener('scroll', this.queueUpdate, { passive: true });
    new ResizeObserver(() => (this.fit === 'none' ? this.queueUpdate() : this.setFit(this.fit))).observe(scroller);
  }

  get hasPages(): boolean {
    return this.slots.length > 0;
  }

  show(doc: number, sizes: PageSize[]): void {
    this.clear();
    this.doc = doc;
    this.sizes = sizes;
    this.slots = sizes.map(() => ({ box: Object.assign(document.createElement('div'), { className: 'page' }), canvas: null, scale: 0 }));
    this.list.append(...this.slots.map((slot) => slot.box));
    this.list.hidden = false;
    this.scroller.scrollTo(0, 0);
    this.setFit(this.fit === 'none' ? 'width' : this.fit);
  }

  clear(): void {
    this.doc = 0;
    clearTimeout(this.settling);
    this.settling = 0;
    this.slots.forEach((_, i) => this.release(i));
    this.list.replaceChildren();
    this.list.hidden = true;
    this.sizes = [];
    this.slots = [];
    this.tops = [];
    this.heights = [];
  }

  /** Zooms to fit, and fits again whenever the window changes size. */
  setFit(fit: 'width' | 'page'): void {
    this.fit = fit;
    if (!this.hasPages) return;
    const style = getComputedStyle(this.list);
    const w = this.scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const h = this.scroller.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const page = this.sizes[this.current()];
    const widest = this.sizes.reduce((max, size) => Math.max(max, size.width), 0);
    this.applyZoom(fit === 'width' ? fitWidth(w, widest) : fitPage(w, h, page.width, page.height));
  }

  /** A zoom of its own (⌘+, ⌘-, pinch, 100%); window size changes no longer refit. */
  setZoom(zoom: number): void {
    this.fit = 'none';
    if (this.hasPages) this.applyZoom(clampZoom(zoom));
  }

  /** The page in the middle of the view. */
  private current(): number {
    return this.tops.length ? pageAt(this.tops, this.scroller.scrollTop + this.scroller.clientHeight / 2) : 0;
  }

  /** Lays the pages out for `zoom`, keeping the same spot of the same page in the middle of the view. */
  private applyZoom(zoom: number): void {
    const s = this.scroller;
    const page = this.current();
    const within = this.tops.length ? (s.scrollTop + s.clientHeight / 2 - this.tops[page]) / this.heights[page] : 0;
    const across = (s.scrollLeft + s.clientWidth / 2) / s.scrollWidth;
    this.zoom = zoom;
    const k = zoom * PX_PER_PT;
    this.slots.forEach(({ box }, i) => {
      box.style.width = `${Math.round(this.sizes[i].width * k)}px`;
      box.style.height = `${Math.round(this.sizes[i].height * k)}px`;
    });
    this.tops = this.slots.map(({ box }) => box.offsetTop);
    this.heights = this.slots.map(({ box }) => box.offsetHeight);
    s.scrollTop = this.tops[page] + within * this.heights[page] - s.clientHeight / 2;
    s.scrollLeft = across * s.scrollWidth - s.clientWidth / 2;
    // Pictures already shown are stretched to the new size meanwhile.
    if (this.slots.some((slot) => slot.canvas)) {
      clearTimeout(this.settling);
      this.settling = setTimeout(() => {
        this.settling = 0;
        this.renderNext();
      }, SETTLE_MS);
    }
    this.update();
  }

  /** Reports the current page, drops pictures that are far or over the budget, and asks for missing ones. */
  private update(): void {
    if (!this.hasPages) return;
    const range = this.visible(); // layout is read before anything below changes the page
    this.onPage(this.current(), this.slots.length);
    this.trim(range);
    this.renderNext(range);
  }

  private visible(): Range {
    const top = this.scroller.scrollTop;
    return visibleRange(this.tops, this.heights, top, top + this.scroller.clientHeight);
  }

  /** How many pages page `i` is away from the visible ones; 0 when visible. */
  private static distance(i: number, [first, last]: Range): number {
    return Math.max(first - i, i - last, 0);
  }

  private trim(range: Range): void {
    const away = (i: number) => PageView.distance(i, range);
    const area = (i: number) => this.slots[i].canvas!.width * this.slots[i].canvas!.height;
    const drawn = this.slots.flatMap((slot, i) => (slot.canvas ? [i] : [])).sort((a, b) => away(b) - away(a));
    let total = drawn.reduce((sum, i) => sum + area(i), 0);
    for (const i of drawn) {
      if (away(i) === 0 || (away(i) <= KEEP && total <= KEEP_PIXELS)) break;
      total -= area(i);
      this.release(i);
    }
  }

  private targetScale(i: number): number {
    return renderScale(this.zoom, devicePixelRatio, this.sizes[i].width, this.sizes[i].height);
  }

  /** Asks the worker for one picture at a time: visible pages first, then the ones just outside. */
  private renderNext([first, last]: Range = this.visible()): void {
    if (this.rendering || this.settling || !this.hasPages) return;
    const order = [...range(first, last), ...range(Math.max(0, first - AHEAD), first - 1), ...range(last + 1, Math.min(this.slots.length - 1, last + AHEAD))];
    const page = order.find((i) => this.slots[i].scale !== this.targetScale(i));
    if (page === undefined) return;
    const doc = this.doc;
    const scale = this.targetScale(page);
    this.rendering = true;
    this.worker
      .request('render', doc, { page, scale })
      .then(
        (bitmap) => {
          if (doc === this.doc && PageView.distance(page, this.visible()) <= KEEP) this.draw(page, scale, bitmap);
          else bitmap.close();
        },
        () => {
          // a page that cannot be drawn stays blank instead of being asked for again and again
          if (doc === this.doc) this.slots[page].scale = scale;
        },
      )
      .finally(() => {
        this.rendering = false;
        this.renderNext();
      });
  }

  private draw(i: number, scale: number, bitmap: ImageBitmap): void {
    const slot = this.slots[i];
    const canvas = slot.canvas ?? slot.box.appendChild(document.createElement('canvas'));
    slot.canvas = canvas;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
    bitmap.close();
    slot.scale = scale;
  }

  private release(i: number): void {
    const slot = this.slots[i];
    if (slot.canvas) {
      slot.canvas.width = 0; // gives the picture's memory back right away
      slot.canvas.remove();
      slot.canvas = null;
    }
    slot.scale = 0;
  }
}

/** The whole numbers from `from` to `to`, both included; empty when `to` < `from`. */
function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, k) => from + k);
}
