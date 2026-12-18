// What lies on the pages, and the 「메모·펜」 mode (mockup S6, S7, S9, S26):
// its tool strip, marks on selected text, notes, text boxes and shapes,
// picking an annotation to move, stretch, recolor or delete it, and the form
// fields. Annotations are drawn into the page pictures by mupdf; over each
// page lie only boxes that take the clicks. Every change goes through Edits,
// which has the pages it changed read again here.
import { NOTE_SIZE, type Annot, type Change, type Color, type MarkKind, type Point, type Rect, type ShapeKind } from '../shared/protocol.ts';
import { whenLabel } from '../shared/recent.ts';
import { icon, isTyping } from './dom.ts';
import type { Edits } from './edits.ts';
import { showFields } from './forms.ts';
import { place, placeAt, points, type PageView } from './pages.ts';
import type { TextSelection } from './select.ts';
import type { PdfWorker } from './worker-client.ts';

type TextTool = 'hl' | 'ul' | 'st';
type Tool = TextTool | 'note' | 'text' | 'shape';

/** The colors of the strip, as in the mockup; the bar of a picked annotation shows the first four. */
const SWATCHES = [
  ['노랑', '#ffd60a'],
  ['초록', '#34c759'],
  ['빨강', '#ff6b6b'],
  ['파랑', '#0a84ff'],
  ['검정', '#1d1d1f'],
] as const;
const COLORS = SWATCHES.map(([, hex]) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Color);
/** The swatch each tool starts with: yellow highlights and notes, red lines on text, blue text boxes and shapes. */
const FIRST: Record<Tool, number> = { hl: 0, ul: 2, st: 2, note: 0, text: 3, shape: 3 };
const MARKS: Record<TextTool, MarkKind> = { hl: 'Highlight', ul: 'Underline', st: 'StrikeOut' };

/** The kinds of annotation the viewer edits, as its bar names them. */
const NAMES: Record<string, string> = {
  Text: '메모',
  FreeText: '글 상자',
  Highlight: '강조',
  Underline: '밑줄',
  StrikeOut: '취소선',
  Squiggly: '물결 밑줄',
  Square: '사각형',
  Circle: '원',
  Line: '선',
  Ink: '펜 판서',
  Polygon: '다각형',
  PolyLine: '꺾은선',
};

/** Font size of a new text box, in points. */
const TEXT_SIZE = 12;
/** Room added around the text of a new text box, in points, so mupdf breaks its lines where the browser did. */
const ROOM = 2;
/** Smallest shape a drag draws, in points; smaller ones are taken for a slip. */
const SMALLEST = 3;
/** CSS pixels a press moves before it counts as a drag. */
const SLOP = 3;

type Parts = { strip: HTMLElement; shapes: HTMLElement };

export class Markup {
  private readonly view: PageView;
  private readonly worker: PdfWorker;
  private readonly edits: Edits;
  private readonly selection: TextSelection;
  private readonly parts: Parts;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  /** Whether the 「메모·펜」 mode is on. */
  private on = false;
  private tool: Tool = 'hl';
  /** The swatch each tool uses. */
  private readonly colors = { ...FIRST };
  private shape: ShapeKind = 'Square';
  /** The annotations of each page whose layers were made, as last read. */
  private readonly annots = new Map<number, Annot[]>();
  private picked: { page: number; annot: Annot; frame: HTMLElement; bar: HTMLElement } | null = null;
  /** Closes the note or text box being typed in, keeping what it holds; null when none is open. */
  private editor: (() => void) | null = null;
  /** The bar over selected text (S6). */
  private textBar: HTMLElement | null = null;

  constructor(view: PageView, worker: PdfWorker, edits: Edits, selection: TextSelection, scroller: HTMLElement, parts: Parts) {
    this.view = view;
    this.worker = worker;
    this.edits = edits;
    this.selection = selection;
    this.parts = parts;
    parts.strip.querySelector('.grow')!.before(...COLORS.map((_, i) => swatch(i)));
    parts.strip.addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button');
      if (button?.dataset.tool) this.setTool(button.dataset.tool as Tool);
      else if (button?.dataset.color) this.setColor(Number(button.dataset.color));
    });
    parts.shapes.addEventListener('click', (event) => {
      const item = (event.target as Element).closest<HTMLElement>('[data-shape]');
      if (!item) return;
      this.shape = item.dataset.shape as ShapeKind;
      for (const el of parts.shapes.querySelectorAll('[data-shape]')) el.setAttribute('aria-checked', String(el === item));
      parts.shapes.hidePopover();
    });
    scroller.addEventListener('pointerdown', (event) => this.down(event));
    document.addEventListener('keydown', (event) => this.key(event));
    this.setTool('hl');
  }

  show(doc: number): void {
    this.clear();
    this.doc = doc;
  }

  clear(): void {
    this.editor = null; // its box goes with the pages
    this.unpick();
    this.doc = 0;
    this.annots.clear();
  }

  /** Turns the 「메모·펜」 mode on or off. */
  setOn(on: boolean): void {
    this.closeEditor();
    this.unpick();
    this.on = on;
    this.parts.strip.hidden = !on;
    this.textChanged();
  }

  /** Reads the annotations and fields of a page drawn for the first time. */
  load(page: number): void {
    this.annots.set(page, []);
    void this.read(page);
  }

  /** Reads again the pages a change, an undo or a redo changed, of those drawn so far. */
  reload(pages: number[]): void {
    for (const page of pages) if (this.annots.has(page)) void this.read(page);
  }

  /** Shows the bar over selected text in this mode, or takes it away. */
  textChanged(): void {
    this.textBar?.remove();
    this.textBar = null;
    const selected = this.on ? this.selection.current : null;
    if (!selected) return;
    const { page, rects } = selected;
    const bar = this.float(page, 'minibar', bounds(rects), true);
    for (const tool of ['hl', 'ul', 'st'] as const) {
      const kind = MARKS[tool];
      const button = iconButton(tool, NAMES[kind]);
      button.setAttribute('aria-pressed', String(tool === this.tool));
      button.addEventListener('click', () => {
        void this.change({ op: 'mark', page, kind, rects, color: this.colorOf(tool) });
        this.selection.clear();
      });
      bar.append(button);
    }
    const note = iconButton('note', '메모 달기');
    note.addEventListener('click', () => {
      const [, y0, x1] = rects.at(-1)!;
      this.selection.clear();
      this.openNote(page, null, [Math.min(x1, this.view.sizeOf(page).width - NOTE_SIZE), y0]);
    });
    const copy = iconButton('outline', '복사');
    copy.addEventListener('click', () => document.execCommand('copy'));
    bar.append(separator(), note, copy);
    this.textBar = bar;
  }

  // ---------- tools ----------

  private setTool(tool: Tool): void {
    this.tool = tool;
    document.body.dataset.markupTool = tool;
    for (const button of this.parts.strip.querySelectorAll<HTMLElement>('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    this.setColor(this.colors[tool]);
    this.textChanged();
  }

  private setColor(index: number): void {
    this.colors[this.tool] = index;
    for (const button of this.parts.strip.querySelectorAll<HTMLElement>('.sw')) button.setAttribute('aria-pressed', String(Number(button.dataset.color) === index));
  }

  private colorOf(tool: Tool): Color {
    return COLORS[this.colors[tool]];
  }

  /** Makes `change`. One the worker refuses leaves the document as it was, and the page is read again to show it so. */
  private async change(change: Change): Promise<void> {
    const doc = this.doc;
    if (!(await this.edits.change(change)) && doc === this.doc) void this.read(change.page);
  }

  // ---------- what lies on a page ----------

  /** Reads the annotations and form fields of `page` and puts their boxes over it. */
  private async read(page: number): Promise<void> {
    const doc = this.doc;
    const overlay = await this.worker.request('overlay', doc, { page }).catch(() => null);
    if (!overlay || doc !== this.doc) return;
    const { annots, fields } = overlay;
    this.annots.set(page, annots);
    this.view.layer(page, 'annots').replaceChildren();
    // a note opens in any mode; the others are picked in this mode only, and only when the viewer edits them
    for (const annot of annots.filter((a) => a.editable || a.kind === 'Text')) {
      for (const area of annot.areas) {
        const hit = this.view.mark(page, 'annots', area);
        hit.className = `hit${annot.kind === 'Text' ? ' note' : ''}${annot.editable ? ' edit' : ''}`;
        hit.dataset.ref = String(annot.ref);
      }
    }
    // shown whatever the document allows; CSS hides them when it does not let them be filled
    showFields(this.view.layer(page, 'fields'), page, fields, this.view.sizeOf(page), (change) => void this.change(change));
    // a picked annotation follows its change, or goes with it
    if (this.picked?.page === page) {
      const annot = annots.find((a) => a.ref === this.picked!.annot.ref);
      if (annot) this.pick(page, annot);
      else this.unpick();
    }
  }

  /**
   * A box over page `page` beside `rect`: under it, or over it when `above`;
   * from its left edge, or from its right edge when it lies in the right half
   * of the page, so it stays on the page.
   */
  private float(page: number, className: string, [x0, y0, x1, y1]: Rect, above = false): HTMLElement {
    const size = this.view.sizeOf(page);
    const el = Object.assign(document.createElement('div'), { className: `${className} ui float` });
    const end = x0 + x1 > size.width;
    el.classList.toggle('end', end);
    el.classList.toggle('up', above);
    placeAt(el, [end ? x1 : x0, above ? y0 : y1], size);
    this.view.layer(page, 'boxes').append(el);
    return el;
  }

  // ---------- pressing on a page ----------

  private down(event: PointerEvent): void {
    if (event.button !== 0 || !this.doc) return;
    const target = event.target as Element;
    if (target.closest('.ui')) return; // the viewer's own boxes take their own clicks
    this.closeEditor();
    const page = this.view.pageOf(target);
    const ref = Number(target.closest<HTMLElement>('.hit')?.dataset.ref);
    const annot = this.annots.get(page)?.find((a) => a.ref === ref);
    if (annot) {
      this.selection.clear();
      const again = this.picked?.annot.ref === ref;
      if (this.on && annot.editable) this.pick(page, annot);
      else this.unpick();
      this.grab(event, page, annot, -1, again);
      return;
    }
    this.unpick();
    if (!this.on || page < 0 || this.tool in MARKS) return; // the text tools select text
    event.preventDefault();
    this.selection.clear();
    const from = this.view.pointOn(page, event.clientX, event.clientY);
    if (this.tool === 'shape') return this.drawShape(event, page, from);
    // the box opens when the press ends, after the browser has moved the focus for it
    this.track(event, page, () => {}, () => {
      if (this.tool === 'note') this.openNote(page, null, [from[0] - NOTE_SIZE / 2, from[1] - NOTE_SIZE / 2]);
      else this.openTextBox(page, null, from);
    });
  }

  /** Follows a press on page `page` until it ends: `move` gets every place it moves to, `up` where it ended and whether it moved. */
  private track(event: PointerEvent, page: number, move: (at: Point) => void, up: (at: Point, moved: boolean) => void): void {
    const box = (event.target as Element).closest('.page')!;
    const doc = this.doc;
    const [x, y] = [event.clientX, event.clientY];
    let moved = false;
    const at = (e: PointerEvent) => this.view.pointOn(page, e.clientX, e.clientY);
    const onMove = (e: PointerEvent) => {
      moved ||= Math.abs(e.clientX - x) + Math.abs(e.clientY - y) > SLOP;
      if (moved) move(at(e));
    };
    const onUp = (e: PointerEvent) => {
      box.removeEventListener('pointermove', onMove);
      box.removeEventListener('pointerup', onUp);
      box.removeEventListener('pointercancel', onUp);
      if (doc === this.doc) up(at(e), moved);
    };
    box.setPointerCapture(event.pointerId);
    box.addEventListener('pointermove', onMove);
    box.addEventListener('pointerup', onUp);
    box.addEventListener('pointercancel', onUp);
  }

  private drawShape(event: PointerEvent, page: number, from: Point): void {
    const { width, height } = this.view.sizeOf(page);
    const kind = this.shape;
    const color = this.colorOf('shape');
    // drawn in points over the whole page, so it follows the zoom
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'preview');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('stroke', css(color));
    svg.append(path);
    this.view.layer(page, 'boxes').append(svg);
    this.track(
      event,
      page,
      (to) => path.setAttribute('d', outline(kind, from, to)),
      async (to, moved) => {
        if (moved && Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])) >= SMALLEST) await this.change({ op: 'shape', page, kind, from, to, color });
        svg.remove(); // once the worker made the shape; the page is then drawn again with it
      },
    );
  }

  // ---------- a picked annotation (S9) ----------

  private pick(page: number, annot: Annot): void {
    this.unpick();
    const frame = this.view.mark(page, 'boxes', annot.rect);
    frame.className = annot.drag === 'none' ? 'selbox still ui' : 'selbox ui';
    if (annot.drag === 'stretch') {
      for (const corner of [0, 1, 2, 3]) {
        const handle = Object.assign(document.createElement('i'), { title: '크기 바꾸기' });
        handle.dataset.corner = String(corner);
        frame.append(handle);
      }
    }
    frame.addEventListener('pointerdown', (event) => {
      const corner = (event.target as HTMLElement).dataset.corner;
      if (event.button === 0) this.grab(event, page, annot, corner ? Number(corner) : -1, true);
    });
    // a note opens under its icon, so its bar goes above
    const bar = this.float(page, 'minibar', annot.rect, annot.kind === 'Text');
    const name = Object.assign(document.createElement('span'), { className: 'what', textContent: NAMES[annot.kind] });
    const near = COLORS.findIndex((color) => annot.color && color.every((v, i) => Math.abs(v - annot.color![i]) < 0.05));
    const swatches = COLORS.slice(0, 4).map((color, i) => {
      const button = swatch(i);
      button.setAttribute('aria-pressed', String(i === near));
      button.addEventListener('click', () => void this.change({ op: 'color', page, ref: annot.ref, color }));
      return button;
    });
    const trash = iconButton('trash', '지우기');
    trash.addEventListener('click', () => this.remove());
    bar.append(name, ...swatches, separator(), trash);
    this.picked = { page, annot, frame, bar };
  }

  private unpick(): void {
    this.picked?.frame.remove();
    this.picked?.bar.remove();
    this.picked = null;
  }

  private remove(): void {
    if (!this.picked) return;
    const { page, annot } = this.picked;
    this.unpick();
    void this.change({ op: 'delete', page, ref: annot.ref });
  }

  /**
   * A press on an annotation. A drag moves a picked one, or stretches it from
   * `corner` (0 to 3: top left, top right, bottom left, bottom right). A click
   * opens a note, and edits a text box picked `again`.
   */
  private grab(event: PointerEvent, page: number, annot: Annot, corner: number, again: boolean): void {
    event.preventDefault(); // so no text selection starts
    const picked = this.picked?.annot.ref === annot.ref ? this.picked : null;
    const start = this.view.pointOn(page, event.clientX, event.clientY);
    let rect = annot.rect;
    this.track(
      event,
      page,
      (at) => {
        if (!picked || annot.drag === 'none') return;
        rect = corner < 0 ? shift(annot.rect, at[0] - start[0], at[1] - start[1]) : stretch(annot.rect, corner, at);
        place(picked.frame, rect, this.view.sizeOf(page));
        picked.bar.hidden = true;
      },
      (_, moved) => {
        if (picked) picked.bar.hidden = false;
        if (moved) {
          if (rect !== annot.rect) void this.change({ op: 'move', page, ref: annot.ref, rect });
        } else if (annot.kind === 'Text') {
          this.openNote(page, annot);
        } else if (again && annot.kind === 'FreeText') {
          this.openTextBox(page, annot);
        }
      },
    );
  }

  // ---------- notes and text boxes ----------

  /**
   * A note's card under its icon (S7): a new note at `at`, or `annot`, which
   * can be changed in this mode only. A new note is made once it has text.
   */
  private openNote(page: number, annot: Annot | null, at: Point = [0, 0]): void {
    this.closeEditor();
    const editable = this.on && (annot?.editable ?? true);
    const rect: Rect = annot?.rect ?? [at[0], at[1], at[0] + NOTE_SIZE, at[1] + NOTE_SIZE];
    const parts: HTMLElement[] = [];
    if (!annot) {
      // the icon of the note to be, until the page shows the real one
      const pin = this.view.mark(page, 'boxes', rect);
      pin.className = 'note-pin';
      pin.append(icon('note', 'sm'));
      parts.push(pin);
    }
    const card = this.float(page, 'note-pop', rect);
    const head = Object.assign(document.createElement('b'), { textContent: annot?.modified ? `메모 · ${when(annot.modified)}` : '메모' });
    const text = Object.assign(document.createElement('textarea'), { value: annot?.contents ?? '', readOnly: !editable });
    text.setAttribute('aria-label', '메모 내용');
    card.append(head, text);
    this.edit(card, parts, () => {
      const contents = text.value;
      if (!editable) return;
      if (annot) {
        if (contents !== annot.contents) void this.change({ op: 'contents', page, ref: annot.ref, contents });
      } else if (contents.trim()) {
        void this.change({ op: 'note', page, at, color: this.colorOf('note'), contents });
      }
    });
    if (editable) text.focus();
  }

  /**
   * A text box typed straight on the page: a new one at `at`, or `annot`,
   * whose width stays. A text box left empty is deleted.
   */
  private openTextBox(page: number, annot: Annot | null, at: Point = [0, 0]): void {
    this.closeEditor();
    const pageSize = this.view.sizeOf(page);
    const [x0, y0, x1] = annot?.rect ?? [...at, 0];
    const size = annot?.size || TEXT_SIZE;
    const color = annot?.color ?? this.colorOf('text');
    const box = Object.assign(document.createElement('div'), { className: annot ? 'tbox fixed ui' : 'tbox ui', textContent: annot?.contents ?? '' });
    box.contentEditable = 'plaintext-only';
    box.setAttribute('aria-label', '글 상자');
    placeAt(box, [x0, y0], pageSize);
    box.style.fontSize = points(size);
    box.style.color = css(color);
    if (annot) box.style.width = `${((x1 - x0) / pageSize.width) * 100}%`;
    this.view.layer(page, 'boxes').append(box);
    this.edit(box, [], () => {
      const contents = box.innerText.replace(/\n$/, '');
      const [l, t, r, b] = this.textRect(page, box);
      if (annot) {
        const rect: Rect = [x0, y0, x1, b + ROOM];
        if (!contents.trim()) void this.change({ op: 'delete', page, ref: annot.ref });
        else if (contents !== annot.contents || rect[3] !== annot.rect[3]) void this.change({ op: 'contents', page, ref: annot.ref, contents, rect });
      } else if (contents.trim()) {
        // a little wider than the browser's text, as mupdf's letters may run a little wider
        void this.change({ op: 'text', page, rect: [l, t, l + (r - l) * 1.06 + ROOM, b + ROOM], color, size, contents });
      }
    });
    box.focus();
    getSelection()?.selectAllChildren(box);
    getSelection()?.collapseToEnd();
  }

  /** Where the text of `box` lies on page `page`: its content box, inside the padding and border. */
  private textRect(page: number, box: HTMLElement): Rect {
    const r = box.getBoundingClientRect();
    const style = getComputedStyle(box);
    const inset = (side: string) => parseFloat(style.getPropertyValue(`border-${side}-width`)) + parseFloat(style.getPropertyValue(`padding-${side}`));
    return [
      ...this.view.pointOn(page, r.left + inset('left'), r.top + inset('top')),
      ...this.view.pointOn(page, r.right - inset('right'), r.bottom - inset('bottom')),
    ] as Rect;
  }

  /**
   * Makes `el`, typed in, the open editor, with `others` that go with it;
   * `keep` saves what it holds when it closes, which leaving it does.
   */
  private edit(el: HTMLElement, others: HTMLElement[], keep: () => void): void {
    const close = () => {
      keep(); // reads the boxes, so before they go
      el.remove();
      for (const other of others) other.remove();
    };
    el.addEventListener('focusout', (event) => {
      if (!el.contains(event.relatedTarget as Node | null) && this.editor === close) this.closeEditor();
    });
    this.editor = close;
  }

  /** Closes the open note or text box, keeping what it holds. */
  private closeEditor(): void {
    const close = this.editor;
    this.editor = null; // first, as taking the box away moves the focus out of it again
    close?.();
  }

  // ---------- keys ----------

  /** Escape closes the open note or text box, or lets go of the picked annotation; Delete deletes it. */
  private key(event: KeyboardEvent): void {
    if (!this.doc) return;
    if (event.key === 'Escape') {
      if (this.editor) this.closeEditor();
      else this.unpick();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && this.picked && !isTyping(event.target)) {
      event.preventDefault();
      this.remove();
    }
  }
}

function iconButton(name: string, label: string): HTMLButtonElement {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'ibtn', title: label });
  button.setAttribute('aria-label', label);
  button.append(icon(name));
  return button;
}

function swatch(index: number): HTMLButtonElement {
  const [name, hex] = SWATCHES[index];
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'sw', title: name });
  button.setAttribute('aria-label', name);
  button.style.background = hex;
  button.dataset.color = String(index);
  return button;
}

const separator = () => Object.assign(document.createElement('span'), { className: 'tsep' });

const css = ([r, g, b]: Color) => `rgb(${r * 255} ${g * 255} ${b * 255})`;

/** When a note was last changed, as its card says it: 오늘 14:20. */
function when(time: number): string {
  const date = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${whenLabel(time, Date.now())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

function bounds(rects: Rect[]): Rect {
  return [Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1])), Math.max(...rects.map((r) => r[2])), Math.max(...rects.map((r) => r[3]))];
}

function shift([x0, y0, x1, y1]: Rect, dx: number, dy: number): Rect {
  return [x0 + dx, y0 + dy, x1 + dx, y1 + dy];
}

/** `rect` with `corner` dragged to `at`; the corner across stays, and the box keeps some size. */
function stretch([x0, y0, x1, y1]: Rect, corner: number, [x, y]: Point): Rect {
  const [fx, fy] = [corner % 2 ? x0 : x1, corner < 2 ? y1 : y0];
  const [w, h] = [Math.max(SMALLEST, Math.abs(x - fx)), Math.max(SMALLEST, Math.abs(y - fy))];
  const [left, top] = [x < fx ? fx - w : fx, y < fy ? fy - h : fy];
  return [left, top, left + w, top + h];
}

/** The SVG path of a shape drawn from `a` to `b`: a box, an ellipse in it, or an arrow. */
function outline(kind: ShapeKind, [ax, ay]: Point, [bx, by]: Point): string {
  if (kind === 'Line') {
    const angle = Math.atan2(by - ay, bx - ax);
    const head = [-0.5, 0.5].map((turn) => `M${bx - 9 * Math.cos(angle + turn)} ${by - 9 * Math.sin(angle + turn)}L${bx} ${by}`);
    return `M${ax} ${ay}L${bx} ${by}${head.join('')}`;
  }
  const [x0, y0, x1, y1] = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
  if (kind === 'Square') return `M${x0} ${y0}H${x1}V${y1}H${x0}Z`;
  const [rx, ry, cy] = [(x1 - x0) / 2, (y1 - y0) / 2, (y0 + y1) / 2];
  return `M${x0} ${cy}A${rx} ${ry} 0 1 0 ${x1} ${cy}A${rx} ${ry} 0 1 0 ${x0} ${cy}Z`;
}
