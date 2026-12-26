// The page list. Every page gets a box sized from its PDF size and the zoom;
// only the pages near the viewport get a picture from the worker, and pictures
// far away are dropped to keep memory down. Pages run one under another, two
// to a row, or one at a time. Links, find marks, the text selection,
// annotations and form fields sit on layers over a page, placed in percent so
// they follow the zoom by themselves; text on them is sized from --k, the CSS
// pixels of one point at the current zoom.
import type { PageLink, PageSize, Point, Rect, Target } from '../shared/protocol.ts';
import { drawBitmap, freeCanvas, onEmptied, perFrame } from './dom.ts';
import { clampZoom, fitPage, fitWidth, mostlyLandscape, pageAt, PX_PER_PT, renderScale, visibleRange } from './geometry.ts';
import type { PdfWorker } from './worker-client.ts';

/** How the zoom follows the window: fit the widest page, fit a whole page, or stay put. */
export type Fit = 'width' | 'page' | 'none';
export type Layout = 'single' | 'continuous' | 'two';
/** A spot on a page: the page, and how far down it, from 0 at its top to 1 at its bottom. */
export type Spot = { page: number; within: number };

type Range = [first: number, last: number];

/** Pages whose pictures are kept beyond the visible ones on each side. */
const KEEP = 3;
/** Most picture pixels kept at once, about 160 MB as RGBA; past it, the farthest pictures go first. */
const KEEP_PIXELS = 40_000_000;
/** Pictures are redrawn once the zoom has held this long, not for every step of a pinch. */
const SETTLE_MS = 120;
/**
 * Space left above a page the view jumps to: the padding above the first
 * page and the gap between pages in app.css, so that a page fitted whole has
 * as much room under it as above it, and the next page does not show there.
 */
const MARGIN = 22;
/** Space left above the height a link leads to. */
const LEAD = 40;
/** Wheel events closer together than this belong to one wheel gesture. */
const GESTURE_MS = 300;

/**
 * `layered` once the page's layers were asked for, at its first picture;
 * `edits` counts the changes of the page, so a picture asked for before one
 * is drawn again.
 */
type Slot = { box: HTMLDivElement; canvas: HTMLCanvasElement | null; scale: number; layered: boolean; edits: number };

/** Puts the top left corner of `el` at `point` of a page, in percent of the page. */
export function placeAt(el: HTMLElement, [x, y]: Point, { width, height }: PageSize): void {
  el.style.left = `${(x / width) * 100}%`;
  el.style.top = `${(y / height) * 100}%`;
}

/** Puts `el` over `rect` of a page, in percent of the page. */
export function place(el: HTMLElement, [x0, y0, x1, y1]: Rect, size: PageSize): void {
  placeAt(el, [x0, y0], size);
  el.style.width = `${((x1 - x0) / size.width) * 100}%`;
  el.style.height = `${((y1 - y0) / size.height) * 100}%`;
}

/** A CSS length of `n` points at the current zoom, as for the size of text on a page. */
export const points = (n: number) => `calc(var(--k) * ${n}px)`;

export class PageView {
  zoom = 1;
  fit: Fit = 'width';
  layout: Layout = 'continuous';
  /** Hears of every change of the zoom, which the bar of the text tool follows. */
  onZoom: () => void = () => {};
  /** The worker's number for the document shown, 0 for none; pictures of any other are dropped. */
  doc = 0;
  private readonly scroller: HTMLElement;
  private readonly list: HTMLElement;
  private readonly worker: PdfWorker;
  private readonly onPage: (page: number, count: number) => void;
  private readonly onDrawn: (page: number) => void;
  private sizes: PageSize[] = [];
  private slots: Slot[] = [];
  private tops: number[] = [];
  private heights: number[] = [];
  /** The page on screen in the single layout. */
  private single = 0;
  private rendering = false;
  /** Timer that holds back new pictures while the zoom keeps changing. */
  private settling: ReturnType<typeof setTimeout> | 0 = 0;
  private lastWheel = -GESTURE_MS;
  private readonly queueUpdate = perFrame(() => this.update());

  /** `onPage` hears of the page being read; `onDrawn` of a page drawn for the first time, which can get its layers then. */
  constructor(scroller: HTMLElement, list: HTMLElement, worker: PdfWorker, onPage: (page: number, count: number) => void, onDrawn: (page: number) => void) {
    this.scroller = scroller;
    this.list = list;
    this.worker = worker;
    this.onPage = onPage;
    this.onDrawn = onDrawn;
    scroller.addEventListener('scroll', this.queueUpdate, { passive: true });
    scroller.addEventListener('wheel', (event) => this.wheel(event), { passive: false });
    new ResizeObserver(() => this.refit()).observe(scroller);
    onEmptied(list, (canvas) => this.refresh([this.pageOf(canvas)]));
  }

  get count(): number {
    return this.slots.length;
  }

  get hasPages(): boolean {
    return this.slots.length > 0;
  }

  /** The page in the middle of the view; in a row of two, the first of the row. */
  get page(): number {
    if (this.layout === 'single') return this.single;
    return this.tops.length ? pageAt(this.tops, this.scroller.scrollTop + this.scroller.clientHeight / 2) : 0;
  }

  /** The spot in the middle of the view. */
  get spot(): Spot {
    const page = this.page;
    const s = this.scroller;
    return { page, within: this.tops.length ? (s.scrollTop + s.clientHeight / 2 - this.tops[page]) / this.heights[page] : 0 };
  }

  show(doc: number, sizes: PageSize[]): void {
    this.clear();
    this.doc = doc;
    this.sizes = sizes;
    this.slots = sizes.map(() => ({ box: Object.assign(document.createElement('div'), { className: 'page' }), canvas: null, scale: 0, layered: false, edits: 0 }));
    this.list.append(...this.slots.map((slot) => slot.box));
    this.list.hidden = false;
    this.single = 0;
    this.slots[0].box.classList.add('shown');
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

  /** Zooms to fit, and fits again whenever the window changes size. A whole page fits the row of `page`. */
  setFit(fit: 'width' | 'page', page = this.page): void {
    this.fit = fit;
    if (!this.hasPages) return;
    const { w, h } = this.room();
    const perRow = this.perRow;
    const gaps = (perRow - 1) * parseFloat(getComputedStyle(this.list).columnGap);
    if (fit === 'width') {
      const widest = this.sizes.reduce((max, size) => Math.max(max, size.width), 0);
      this.applyZoom(fitWidth(w - gaps, widest * perRow));
    } else {
      const first = page - (page % perRow);
      const row = this.sizes.slice(first, first + perRow);
      const width = row.reduce((sum, size) => sum + size.width, 0);
      const height = row.reduce((max, size) => Math.max(max, size.height), 0);
      this.applyZoom(fitPage(w - gaps, h, width, height));
    }
  }

  /**
   * Whether pages of `sizes` are a wide document, as slides are: most of them
   * lie on their side, and the widest is wider at 100% than the room for one
   * page. An upright document is not, however narrow the window (주인 결정
   * 2026-12-26).
   */
  isWide(sizes: PageSize[]): boolean {
    const { w } = this.room();
    return mostlyLandscape(sizes) && sizes.some((size) => size.width * PX_PER_PT > w);
  }

  /** A zoom of its own (⌘+, ⌘-, pinch, 100%); window size changes no longer refit. */
  setZoom(zoom: number): void {
    this.fit = 'none';
    if (this.hasPages) this.applyZoom(clampZoom(zoom));
  }

  setLayout(layout: Layout): void {
    const page = this.page;
    this.layout = layout;
    this.list.classList.toggle('single', layout === 'single');
    this.list.classList.toggle('two', layout === 'two');
    if (!this.hasPages) return;
    if (layout === 'single') this.showSingle(page);
    else this.measure();
    this.refit(page);
    this.goTo({ page, y: null });
  }

  /** Scrolls to a place: the top of a page, or a height on it. */
  goTo({ page, y }: Target): void {
    if (!this.hasPages) return;
    const i = Math.max(0, Math.min(this.slots.length - 1, page));
    if (this.layout === 'single' && i !== this.single) this.showSingle(i);
    const s = this.scroller;
    if (y !== null) s.scrollTop = this.tops[i] + y * this.zoom * PX_PER_PT - LEAD;
    else s.scrollTop = this.layout === 'single' || i === 0 ? 0 : this.tops[i] - MARGIN;
    this.update();
  }

  /** Scrolls a spot, as `spot` gives it, to the middle of the view. */
  goToSpot({ page, within }: Spot): void {
    if (!this.hasPages) return;
    const i = Math.max(0, Math.min(this.slots.length - 1, page));
    if (this.layout === 'single' && i !== this.single) this.showSingle(i);
    this.scroller.scrollTop = this.tops[i] + within * this.heights[i] - this.scroller.clientHeight / 2;
    this.update();
  }

  /**
   * Shows the top of the next page (`dir` 1) or of the one before, a row of
   * two at a time in the two-page layout. A page the view is partway down
   * goes back to its own top first. Says whether there was such a page.
   */
  step(dir: 1 | -1): boolean {
    if (!this.hasPages) return false;
    let page = this.single + dir;
    if (this.layout !== 'single') {
      // goTo leaves MARGIN above a page; within a pixel of that the view is at its top
      const top = this.scroller.scrollTop + MARGIN;
      const at = pageAt(this.tops, top + 1);
      page = dir < 0 && this.tops[at] < top - 1 ? at : at + dir * this.perRow;
    }
    if (page < 0 || page >= this.slots.length) return false;
    this.goTo({ page, y: null });
    return true;
  }

  /** Scrolls just enough to show a rectangle of page `i`, as for a find match. */
  reveal(i: number, [x0, y0, x1, y1]: Rect): void {
    if (this.layout === 'single' && i !== this.single) this.showSingle(i);
    const s = this.scroller;
    const box = this.slots[i].box;
    const k = this.zoom * PX_PER_PT;
    const [top, bottom] = [box.offsetTop + y0 * k, box.offsetTop + y1 * k];
    const [left, right] = [box.offsetLeft + x0 * k, box.offsetLeft + x1 * k];
    if (top < s.scrollTop || bottom > s.scrollTop + s.clientHeight) s.scrollTop = (top + bottom - s.clientHeight) / 2;
    if (left < s.scrollLeft || right > s.scrollLeft + s.clientWidth) s.scrollLeft = (left + right - s.clientWidth) / 2;
    this.update();
  }

  /** The index of the page `el` is on, or -1. */
  pageOf(el: Element): number {
    const box = el.closest('.page');
    return this.slots.findIndex((slot) => slot.box === box);
  }

  /** A pointer position as a place on page `i`, kept inside the page. */
  pointOn(i: number, clientX: number, clientY: number): Point {
    return this.pointsOn(i)(clientX, clientY);
  }

  /** Turns pointer positions into places on page `i`, as pointOn, measuring the page once for all of them, as for the moves of one pen event. */
  pointsOn(i: number): (clientX: number, clientY: number) => Point {
    const r = this.slots[i].box.getBoundingClientRect();
    const { width, height } = this.sizes[i];
    const within = (v: number, max: number) => Math.max(0, Math.min(max, v));
    return (clientX, clientY) => [within(((clientX - r.left) / r.width) * width, width), within(((clientY - r.top) / r.height) * height, height)];
  }

  /** The layer called `name` over page `i`, made on first use. */
  layer(i: number, name: string): HTMLElement {
    const box = this.slots[i].box;
    let layer = box.querySelector<HTMLElement>(`:scope > .layer.${name}`);
    if (!layer) {
      layer = Object.assign(document.createElement('div'), { className: `layer ${name}` });
      box.append(layer);
    }
    return layer;
  }

  sizeOf(i: number): PageSize {
    return this.sizes[i];
  }

  /** Draws pages again after they changed; the old pictures stay until the new ones come. */
  refresh(pages: number[]): void {
    for (const i of pages) {
      const slot = this.slots[i];
      if (!slot) continue;
      slot.scale = 0;
      slot.edits++;
    }
    this.renderNext();
  }

  /** Settles once page `i` shows a picture with all its changes, so what stood in for one can go. */
  drawn(i: number): Promise<void> {
    return new Promise((resolve) => this.slots[i].box.addEventListener('drawn', () => resolve(), { once: true }));
  }

  /** Puts a mark over `rect` of page `i`, in the page's layer called `name`. */
  mark(i: number, name: string, rect: Rect): HTMLSpanElement {
    const mark = document.createElement('span');
    place(mark, rect, this.sizes[i]);
    this.layer(i, name).append(mark);
    return mark;
  }

  /** The room for the pages: the view without the padding around them, the same above and below (app.css). */
  private room(): { w: number; h: number } {
    const style = getComputedStyle(this.list);
    return {
      w: this.scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      h: this.scroller.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
    };
  }

  /** Pages side by side in a row. */
  private get perRow(): number {
    return this.layout === 'two' ? 2 : 1;
  }

  /** Fits the zoom to the window again; a zoom of its own stays, and only the pictures follow. */
  private refit(page?: number): void {
    if (this.fit === 'none') this.queueUpdate();
    else this.setFit(this.fit, page);
  }

  private showSingle(i: number): void {
    const was = this.sizes[this.single];
    this.slots[this.single]?.box.classList.remove('shown');
    this.single = i;
    this.slots[i].box.classList.add('shown');
    this.measure();
    // a whole page fits by its own size, which a page of another size needs anew
    if (this.fit === 'page' && (was?.width !== this.sizes[i].width || was.height !== this.sizes[i].height)) this.setFit('page', i);
  }

  private measure(): void {
    this.tops = this.slots.map(({ box }) => box.offsetTop);
    this.heights = this.slots.map(({ box }) => box.offsetHeight);
  }

  /** Lays the pages out for `zoom`, keeping the same spot of the same page in the middle of the view. */
  private applyZoom(zoom: number): void {
    if (!this.hasPages) return;
    const s = this.scroller;
    const { page, within } = this.spot;
    const across = (s.scrollLeft + s.clientWidth / 2) / s.scrollWidth;
    this.zoom = zoom;
    const k = zoom * PX_PER_PT;
    this.list.style.setProperty('--k', String(k));
    this.onZoom();
    this.slots.forEach(({ box }, i) => {
      box.style.width = `${Math.round(this.sizes[i].width * k)}px`;
      box.style.height = `${Math.round(this.sizes[i].height * k)}px`;
    });
    this.measure();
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

  // ---------- turning pages in the single layout ----------

  /** The wheel at the end of a page turns it, once per wheel gesture, so a long scroll does not run through pages. */
  private wheel(event: WheelEvent): void {
    const starts = event.timeStamp - this.lastWheel > GESTURE_MS;
    this.lastWheel = event.timeStamp;
    if (starts && !event.ctrlKey && event.deltaY && this.turn(event.deltaY > 0 ? 1 : -1)) event.preventDefault();
  }

  /**
   * In the single layout, when the view is at that end of the page, shows the
   * next page (`dir` 1) or the end of the one before. Says whether it turned.
   */
  private turn(dir: 1 | -1): boolean {
    const s = this.scroller;
    if (this.layout !== 'single' || (dir > 0 ? s.scrollTop + s.clientHeight < s.scrollHeight - 1 : s.scrollTop > 0)) return false;
    if (!this.step(dir)) return false;
    if (dir < 0) s.scrollTop = s.scrollHeight;
    return true;
  }

  // ---------- pictures ----------

  /** Reports the current page, drops pictures that are far or over the budget, and asks for missing ones. */
  private update(): void {
    if (!this.hasPages) return;
    const range = this.visible(); // layout is read before anything below changes the page
    this.onPage(this.page, this.slots.length);
    this.trim(range);
    this.renderNext(range);
  }

  private visible(): Range {
    if (this.layout === 'single') return [this.single, this.single];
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
    const ahead = this.perRow;
    const order = [...range(first, last), ...range(Math.max(0, first - ahead), first - 1), ...range(last + 1, Math.min(this.slots.length - 1, last + ahead))];
    const page = order.find((i) => this.slots[i].scale !== this.targetScale(i));
    if (page === undefined) return;
    const doc = this.doc;
    const { edits } = this.slots[page];
    const scale = this.targetScale(page);
    this.rendering = true;
    this.worker
      .request('render', doc, { page, scale })
      .then(
        (bitmap) => {
          // a picture of the page before a change shows until the next one comes
          if (doc === this.doc && PageView.distance(page, this.visible()) <= KEEP) this.draw(page, edits === this.slots[page].edits ? scale : 0, bitmap);
          else bitmap.close();
        },
        () => {
          // a page that cannot be drawn stays blank instead of being asked for again and again; one deleted meanwhile is gone
          if (doc === this.doc && page < this.slots.length) this.slots[page].scale = scale;
        },
      )
      .finally(() => {
        this.rendering = false;
        this.renderNext();
      });
  }

  private draw(i: number, scale: number, bitmap: ImageBitmap): void {
    const slot = this.slots[i];
    slot.canvas ??= slot.box.appendChild(document.createElement('canvas'));
    drawBitmap(slot.canvas, bitmap);
    slot.scale = scale;
    if (scale) slot.box.dispatchEvent(new Event('drawn')); // 0 for a picture from before a change
    if (slot.layered) return;
    slot.layered = true;
    this.addLinks(i);
    this.onDrawn(i);
  }

  private release(i: number): void {
    const slot = this.slots[i];
    if (slot.canvas) freeCanvas(slot.canvas);
    slot.canvas = null;
    slot.scale = 0;
  }

  // ---------- links ----------

  /** Puts the page's links over it when it is first drawn. */
  private addLinks(i: number): void {
    const doc = this.doc;
    this.worker.request('links', doc, { page: i }).then(
      (links) => {
        if (doc === this.doc && links.length) this.layer(i, 'links').append(...links.map((link) => this.anchor(i, link)));
      },
      () => {}, // a page whose links cannot be read just has none
    );
  }

  /** A web link opens in a new tab; a link inside the document scrolls to its place. */
  private anchor(i: number, { rect, target, uri }: PageLink): HTMLAnchorElement {
    const a = document.createElement('a');
    place(a, rect, this.sizes[i]);
    if (uri) {
      Object.assign(a, { href: uri, target: '_blank', rel: 'noopener noreferrer', title: uri });
    } else if (target) {
      Object.assign(a, { href: '#', title: `${target.page + 1}쪽으로 가기` });
      a.addEventListener('click', (event) => {
        event.preventDefault();
        this.goTo(target);
      });
    }
    return a;
  }
}

/** The whole numbers from `from` to `to`, both included; empty when `to` < `from`. */
function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, k) => from + k);
}
