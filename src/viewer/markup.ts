// What lies on the pages, and the 「메모·펜」 mode (mockup S6–S9, S25, S26):
// its tool strip, marks on selected text, notes, text boxes, shapes, pen
// lines, the marker on text or drawn freely, the eraser and signatures, the
// colors and tools the keys pick (단축키), 지워지는 펜 of 발표 모드, pictures
// (그림 넣기), picking an annotation to move, stretch, recolor, thicken or
// delete it, a picture or a drawing to turn, or a picture to cut and paste,
// and the form fields. In 보기 a drawing, a text box or a picture is picked too.
// Annotations are drawn into the page pictures by mupdf; over each page lie
// only boxes that take the clicks, and a sketch of a line or a shape being
// drawn until the picture shows it. Every change goes through Edits, which
// has the pages it changed read again here.
import { smooth } from '../shared/ink.ts';
import { NOTE_SIZE, type Annot, type Change, type Color, type Edited, type Font, type MarkKind, type Picture, type Point, type Rect, type ShapeKind } from '../shared/protocol.ts';
import { whenLabel } from '../shared/recent.ts';
import { DEFAULTS, MARKER_SWATCHES, MARKER_TOOLS, SWATCHES, type Tools } from '../shared/settings.ts';
import { eraserCursor, textCursor, TOOL_CURSORS } from './cursors.ts';
import { closeSheet, follow, icon, isTyping, sheetOpen, showSheet, showToast } from './dom.ts';
import type { Edits } from './edits.ts';
import { cssFamily, FontPicker, LocalFonts, type FontParts } from './fonts.ts';
import { showFields } from './forms.ts';
import { PX_PER_PT } from './geometry.ts';
import { place, placeAt, points, type PageView } from './pages.ts';
import type { TextSelection } from './select.ts';
import { deleteSignature, saveSignature, signatureOf, signatures, type Signature } from './signatures.ts';
import type { PdfWorker } from './worker-client.ts';

type TextTool = 'hl' | 'ul' | 'st';
/** 'fade' is 지워지는 펜 of 발표 모드: its lines leave nothing in the document. */
type PenTool = 'pen' | 'marker' | 'eraser' | 'fade';
type Tool = TextTool | 'note' | 'text' | 'shape' | PenTool;

/** A color written #rrggbb. */
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Color;
/** Which of `colors` `color` is, each part within 0.05 of it; -1 for none. */
const indexIn = (colors: Color[], color: Color | null) => (color ? colors.findIndex((c) => c.every((v, i) => Math.abs(v - color[i]) < 0.05)) : -1);
/** The colors of the mockup and those the marker's list starts with, by name. */
const NAMED = [...SWATCHES, ...MARKER_SWATCHES];
const NAMED_RGB = NAMED.map(([, hex]) => rgb(hex));
/** The name of a color of the mockup or of the marker's first list, as the chips of the 주석 list go by; null for any other. */
export const colorName = (color: Color | null): string | null => NAMED[indexIn(NAMED_RGB, color)]?.[0] ?? null;
/** Signatures go in black. */
const BLACK = rgb(SWATCHES[0][1]);

/**
 * The place in its list of the color each tool starts with: yellow highlights
 * and notes, red lines on text and red pen lines, blue text boxes and shapes,
 * and a green marker, as in the mockup; 지워지는 펜 is red like the pen. The
 * eraser has no color. The pen's list goes black, blue, red, green, yellow,
 * and the marker's blue, red, green, yellow.
 */
const FIRST: Record<Tool, number> = { hl: 3, ul: 2, st: 2, note: 4, text: 1, shape: 1, pen: 2, marker: 2, eraser: 0, fade: 2 };
/** The tools that take the marker's colors (환경 설정); the others take the pen's. */
const MARKING = new Set(MARKER_TOOLS);
const MARKS: Record<TextTool, MarkKind> = { hl: 'Highlight', ul: 'Underline', st: 'StrikeOut' };

/**
 * The pen tools as the strip names them, the line width in points and the
 * opacity each starts with, the min, max and step of its width slider, and
 * the widths and opacities in percent it is often set to, as buttons beside
 * the sliders. The eraser's width is how wide it erases.
 */
const PENS: Record<PenTool, { name: string; width: number; opacity: number; range: [number, number, number]; widths: number[]; opacities: number[] }> = {
  pen: { name: '펜', width: 2, opacity: 1, range: [0.5, 8, 0.5], widths: [1, 2, 4, 6], opacities: [25, 50, 75, 100] },
  marker: { name: '형광펜', width: 12, opacity: 0.35, range: [4, 24, 1], widths: [8, 12, 16, 20], opacities: [20, 35, 50, 75] },
  eraser: { name: '지우개', width: 12, opacity: 1, range: [4, 40, 1], widths: [8, 12, 20, 32], opacities: [] },
  // a little wider than the pen, to be seen from the back of a room
  fade: { name: '지워지는 펜', width: 3, opacity: 1, range: [0.5, 8, 0.5], widths: [2, 3, 5, 8], opacities: [25, 50, 75, 100] },
};
const isPen = (tool: Tool): tool is PenTool => tool in PENS;
/** How long the lines of 지워지는 펜 take to fade away, in milliseconds, as the CSS of .gone does. */
const FADE_OUT = 500;

/** The kinds of annotation the viewer edits, as its bar and the 주석 list name them; a pen drawing they name by its lines (획 3개). */
export const NAMES: Record<string, string> = {
  Text: '메모',
  FreeText: '글 상자',
  Highlight: '강조',
  Underline: '밑줄',
  StrikeOut: '취소선',
  Squiggly: '물결 밑줄',
  Square: '사각형',
  Circle: '원',
  Line: '선',
  Polygon: '다각형',
  PolyLine: '꺾은선',
};
/** The kinds whose line width the bar of a picked one changes (S9), and the widths in points it is often set to there. */
const LINED = new Set(['Ink', 'Square', 'Circle', 'Line', 'Polygon', 'PolyLine']);
const LINE_WIDTHS = [1, 2, 4, 8, 12];

/** Font size of a new text box, in points. */
const TEXT_SIZE = 12;
/** Line height of a text box, in ems, as .tbox has it and mupdf (LEADING in engine.ts). */
const LEADING = 1.2;
/** The CSS font family the editor of a text box shows its text in: its font of this computer, then for the letters that font lacks the default font's, as .tbox has it. */
const fontFamily = (font: Font | null) => (font ? `${cssFamily(font)}, Helvetica, Arial, var(--font)` : '');
/** Room added around the text of a new text box, in points, so mupdf breaks its lines where the browser did. */
const ROOM = 2;
/** Smallest shape a drag draws, in points; smaller ones are taken for a slip. */
const SMALLEST = 3;
/** CSS pixels a hand shakes by while drawing; smoothing a line takes out what is smaller. */
const JITTER = 1.5;
/** Most room a signature takes on a page, in points: about the line it is signed on. */
const SIGN_BOX = [150, 50];
/** The signature pad in its own units, which are about CSS pixels as the pad is this high (S25), and the width of its lines, kept by a signature put in. */
const PAD = [360, 110];
const PAD_LINE = 2.4;
/** The image files 그림 넣기 takes: a JPEG or a PNG goes in as it is, the others as a PNG. */
const PICTURE_TYPES = [
  { description: '그림', accept: { 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/gif': ['.gif'], 'image/webp': ['.webp'], 'image/bmp': ['.bmp'], 'image/avif': ['.avif'] } },
];
/** The degrees a picture or a drawing turns by while Shift is held. */
const TURN_STEP = 15;
/** CSS pixels on each side of a drawing's lines where a press in 보기 picks it. */
const NEAR = 6;
const SVG = 'http://www.w3.org/2000/svg';

type Parts = { strip: HTMLElement; shapes: HTMLElement; sizes: HTMLElement; penPop: HTMLElement; widthPop: HTMLElement; font: FontParts };

export class Markup {
  private readonly view: PageView;
  private readonly worker: PdfWorker;
  private readonly edits: Edits;
  private readonly selection: TextSelection;
  private readonly scroller: HTMLElement;
  private readonly parts: Parts;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  /** Whether the 「메모·펜」 mode is on. */
  private on = false;
  private tool: Tool = 'hl';
  /** The place of the color each tool uses in its list. */
  private readonly colors = { ...FIRST };
  /** The colors of the pen's list and of the marker's, as 환경 설정 has them. */
  private penColors = DEFAULTS.penColors.map(rgb);
  private markerColors = DEFAULTS.markerColors.map(rgb);
  private shape: ShapeKind = 'Square';
  /** The font size of a new text box, in points, as last picked. */
  private textSize = TEXT_SIZE;
  /** Sets the size of the text box being typed in; null when none is open. */
  private resizeText: ((size: number) => void) | null = null;
  /** The font of this computer a new text box is written in, as last picked; null for the default font. */
  private textFont: Font | null = null;
  /** Sets the font of the text box being typed in; null when none is open. */
  private refont: ((font: Font | null) => void) | null = null;
  /** The fonts of this computer read, and the menu of the text box tool that picks one (글꼴). */
  private readonly fonts: LocalFonts;
  private readonly fontPicker: FontPicker;
  /**
   * Where the typing was in the open note or text box when the font menu, or
   * Chrome asking whether the viewer may see the fonts, took the focus from
   * it: the element, and the caret in a text box, given back as the menu closes.
   */
  private typing: { at: HTMLElement; caret: Range | null } | null = null;
  /** The width and opacity of each pen tool, as last set. */
  private readonly pens = structuredClone(PENS);
  /** Whether the eraser takes only what it passes over, not whole lines. */
  private part = false;
  /** Whether the marker draws freely, rather than marking the text a drag selects. */
  private free = false;
  /** A press of the marker on text is on: the text its drag selects is marked when it ends. */
  private marking = false;
  /** The drawing the last pen line made or joined; the next line of the same `pen` joins it while nothing else changed. */
  private drawing: { page: number; ref: number; pen: string } | null = null;
  /** The pen lines and eraser strokes being made, one after another. */
  private inking = Promise.resolve();
  /** The lines of 지워지는 펜 on the pages, and the wait after the last one before they fade away. */
  private fadeLines: Element[] = [];
  private fadeTimer: ReturnType<typeof setTimeout> | 0 = 0;
  /** How long the lines of 지워지는 펜 stay after the last one ends, in seconds (환경 설정). */
  fadeSeconds = DEFAULTS.fadeSeconds;
  /** An annotation to pick once its page is read again: a signature just put in, to be moved into place. */
  private toPick: { page: number; ref: number } | null = null;
  /** The picture cut last (⌘X), which ⌘V puts in again; its image stays in the document while it is open. */
  private clip: Picture | null = null;
  /** The annotations of each page whose layers were made, as last read. */
  private readonly annots = new Map<number, Annot[]>();
  private picked: { page: number; annot: Annot; frame: HTMLElement; bar: HTMLElement } | null = null;
  /** Closes the note or text box being typed in, keeping what it holds; null when none is open. */
  private editor: (() => void) | null = null;
  /** The bar over selected text (S6). */
  private textBar: HTMLElement | null = null;
  /** The ring the page draws where the pointer is for an eraser too wide for a pointer of its own (eraserCursor); CSS shows it over a page. */
  private readonly ring = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'ring' }));
  /** Hears of every change of the tools' colors, widths, shape or eraser, which 환경 설정 may keep (S31). */
  onTools: () => void = () => {};

  constructor(view: PageView, worker: PdfWorker, edits: Edits, selection: TextSelection, scroller: HTMLElement, parts: Parts) {
    this.view = view;
    this.worker = worker;
    this.edits = edits;
    this.selection = selection;
    this.scroller = scroller;
    this.parts = parts;
    const pens = parts.strip.querySelector<HTMLElement>('#pens')!;
    parts.strip.addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button');
      const tool = button?.dataset.tool as Tool | undefined;
      if (tool) {
        // a pen's card opens when its button is pressed again, not when it is picked; the marker on text has none
        if (isPen(tool) && (tool !== this.tool || this.markingText)) event.preventDefault();
        if (tool !== this.tool) this.setTool(tool);
      } else if (button?.dataset.color) {
        this.setColor(Number(button.dataset.color));
      } else if (button?.dataset.free) {
        this.setFree(button.dataset.free === 'true');
        this.onTools();
      } else if (button?.id === 'sign-btn') {
        void this.openSignature();
      } else if (button?.id === 'image-btn') {
        void this.openPicture();
      }
    });
    parts.shapes.addEventListener('click', (event) => {
      const item = (event.target as Element).closest<HTMLElement>('[data-shape]');
      if (!item) return;
      this.setShape(item.dataset.shape as ShapeKind);
      parts.shapes.hidePopover();
      this.onTools();
    });
    // the size menu leaves the focus in the text box being typed in, which takes the size picked
    for (const el of [parts.strip.querySelector('#size-btn')!, parts.sizes]) el.addEventListener('mousedown', (event) => event.preventDefault());
    parts.sizes.addEventListener('click', (event) => {
      const item = (event.target as Element).closest<HTMLElement>('[data-size]');
      if (!item) return;
      this.setTextSize(Number(item.dataset.size));
      parts.sizes.hidePopover();
      this.onTools();
    });
    this.fonts = new LocalFonts((name, style, data) => worker.request('font', this.doc, { name, style, data }, [data]).catch(() => null));
    this.fontPicker = new FontPicker(this.fonts, parts.font);
    this.fontPicker.onPick = (font) => {
      this.setTextFont(font);
      this.onTools();
    };
    this.fontPicker.onClose = () => this.backToTyping();
    // so does the font menu, but for its search
    for (const el of [parts.font.button, parts.font.menu]) {
      el.addEventListener('mousedown', (event) => {
        if (event.target !== parts.font.search) event.preventDefault();
      });
    }
    // the sliders of the strip and of a pen's card (S8) set the same width and opacity, as do the values beside them
    for (const el of [pens, parts.penPop]) {
      el.addEventListener('input', (event) => {
        const input = event.target as HTMLInputElement;
        this.setPen(input.name, input.valueAsNumber);
      });
      el.addEventListener('click', (event) => {
        const button = presetOf(event);
        if (button) this.setPen(button.parentElement!.dataset.for!, Number(button.value));
      });
    }
    parts.penPop.addEventListener('click', (event) => {
      const choice = (event.target as Element).closest<HTMLElement>('[data-part]');
      if (!choice) return;
      this.setPart(choice.dataset.part === 'true');
      this.onTools();
    });
    const width = parts.widthPop.querySelector('input')!;
    const setWidth = () => {
      const picked = this.picked;
      if (picked && width.valueAsNumber !== picked.annot.width) void this.change({ op: 'width', page: picked.page, ref: picked.annot.ref, width: width.valueAsNumber });
    };
    showPresets(parts.widthPop.querySelector('.presets')!, LINE_WIDTHS);
    width.addEventListener('input', () => setSlider(width, width.valueAsNumber));
    width.addEventListener('change', setWidth);
    parts.widthPop.addEventListener('click', (event) => {
      const button = presetOf(event);
      if (!button) return;
      setSlider(width, Number(button.value));
      setWidth();
    });
    scroller.addEventListener('pointerdown', (event) => this.down(event));
    scroller.addEventListener('pointermove', (event) => this.moveRing(event));
    scroller.addEventListener('pointerleave', () => this.ring.classList.remove('over'));
    document.addEventListener('keydown', (event) => this.key(event));
    for (const [name, value] of Object.entries(TOOL_CURSORS)) document.body.style.setProperty(name, value);
    view.onZoom = () => {
      this.showTextCursor();
      this.showEraser();
    };
    this.setTextSize(TEXT_SIZE);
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
    this.drawing = null;
    this.toPick = null;
    this.clip = null;
    this.unfade(false);
  }

  /** Turns the 「메모·펜」 mode on or off. */
  setOn(on: boolean): void {
    this.closeEditor();
    this.unpick();
    this.on = on;
    this.parts.strip.hidden = !on;
    this.parts.penPop.hidePopover(); // its button goes with the strip
    this.drawing = null;
    this.marking = false;
    this.textChanged();
  }

  /** Reads the annotations and fields of a page drawn for the first time. */
  load(page: number): void {
    this.annots.set(page, []);
    void this.read(page);
  }

  /** Reads again the pages a change, an undo or a redo changed, of those drawn so far. */
  reload(pages: number[]): void {
    this.drawing = null; // something changed, so the next pen line starts a new drawing; a pen line's own change sets it again (addLine)
    for (const page of pages) if (this.annots.has(page)) void this.read(page);
  }

  /** Picks annotation `ref` of page `page` in this mode, once the page is read, as when the 주석 list goes to it (S5). */
  reveal(page: number, ref: number): void {
    if (!this.on) return;
    const annot = this.annots.get(page)?.find((a) => a.ref === ref);
    if (!annot) this.toPick = { page, ref };
    else if (annot.editable) this.pick(page, annot);
  }

  /** Shows the bar over selected text in this mode, or takes it away. */
  textChanged(): void {
    this.textBar?.remove();
    this.textBar = null;
    const selected = this.on ? this.selection.current : null;
    if (!selected) return;
    const { page, rects } = selected;
    if (this.markingText) {
      // the marker marks the text its drag selected at once; text selected before it was picked is left as it is
      if (!this.marking) return;
      this.marking = false;
      void this.change({ op: 'mark', page, kind: 'Highlight', rects, color: this.colorOf('marker') });
      this.selection.clear();
      return;
    }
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

  /** Picks `tool`, as its key does (단축키). */
  pickTool(tool: 'pen' | 'marker' | 'eraser' | 'text' | 'fade'): void {
    if (tool !== this.tool) this.setTool(tool);
  }

  /** Whether 지워지는 펜 is the tool in use in this mode. */
  get fading(): boolean {
    return this.on && this.tool === 'fade';
  }

  /** 발표 모드 ended: the lines of 지워지는 펜 go at once, and the pen takes its place. */
  endFading(): void {
    this.unfade(false);
    if (this.tool === 'fade') this.setTool('pen');
  }

  /** Picks the color at `index` on the strip, as its key does (단축키); false when the tool in use has none there. */
  pickColor(index: number): boolean {
    if (!this.on || this.tool === 'eraser' || index >= this.colorsOf(this.tool).length) return false;
    this.setColor(index);
    return true;
  }

  /** Takes the colors of 환경 설정, the pen's list and the marker's; a tool whose color is gone takes the last one. */
  setColors(pen: string[], marker: string[]): void {
    this.penColors = pen.map(rgb);
    this.markerColors = marker.map(rgb);
    for (const tool of Object.keys(this.colors) as Tool[]) this.colors[tool] = Math.min(this.colors[tool], this.colorsOf(tool).length - 1);
    this.setTool(this.tool);
  }

  private setTool(tool: Tool): void {
    this.tool = tool;
    this.drawing = null; // a pen picked again starts a new drawing
    this.marking = false;
    for (const button of this.parts.strip.querySelectorAll<HTMLElement>('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    // the swatches of the tool's list, before #pens
    for (const old of this.parts.strip.querySelectorAll(':scope > .sw')) old.remove();
    this.parts.strip.querySelector('#pens')!.before(...this.colorsOf(tool).map((color, i) => swatch(i, color)));
    this.setColor(this.colors[tool]);
    this.showPen();
    this.textChanged();
  }

  private setShape(shape: ShapeKind): void {
    this.shape = shape;
    for (const el of this.parts.shapes.querySelectorAll<HTMLElement>('[data-shape]')) el.setAttribute('aria-checked', String(el.dataset.shape === shape));
  }

  private setPart(part: boolean): void {
    this.part = part;
    for (const el of this.parts.penPop.querySelectorAll<HTMLElement>('[data-part]')) el.setAttribute('aria-pressed', String(el.dataset.part === String(part)));
  }

  /** Has the marker draw freely, or mark the text a drag selects. */
  private setFree(free: boolean): void {
    this.free = free;
    for (const el of this.parts.strip.querySelectorAll<HTMLElement>('[data-free]')) el.setAttribute('aria-pressed', String(el.dataset.free === String(free)));
    if (this.markingText) this.parts.penPop.hidePopover(); // its width and opacity are for lines drawn freely
    this.showPen();
  }

  /** Whether the tool in use is the marker on text. */
  private get markingText(): boolean {
    return this.tool === 'marker' && !this.free;
  }

  /** The tools as set now, which 환경 설정 keeps for the next document (S31). */
  get tools(): Tools {
    const pens = Object.fromEntries(Object.entries(this.pens).map(([tool, { width, opacity }]) => [tool, { width, opacity }]));
    return { colors: { ...this.colors }, shape: this.shape, pens, part: this.part, free: this.free, textSize: this.textSize, textFont: this.textFont };
  }

  /** Takes the tools kept from before; a value that does not fit the tool stays as it is. */
  useTools({ colors, shape, pens, part, free, textSize, textFont }: Tools): void {
    for (const tool of Object.keys(this.colors) as Tool[]) if (this.colorsOf(tool)[colors[tool]]) this.colors[tool] = colors[tool];
    for (const tool of Object.keys(this.pens) as PenTool[]) {
      const pen = this.pens[tool];
      const [min, max] = pen.range;
      // a tool kept from an older version may be missing
      const { width, opacity } = pens[tool] ?? { width: NaN, opacity: NaN };
      if (width >= min && width <= max) pen.width = width;
      if (opacity > 0 && opacity <= 1) pen.opacity = opacity;
    }
    if (shape === 'Square' || shape === 'Circle' || shape === 'Line') this.setShape(shape);
    this.setPart(part === true);
    this.setFree(free === true);
    if (this.parts.sizes.querySelector(`[data-size="${textSize}"]`)) this.setTextSize(textSize!);
    // one this computer has no more goes to the default font when a text box is written in it
    if (textFont !== undefined) this.setTextFont(textFont);
    this.setTool(this.tool);
    this.showEraser();
  }

  private setColor(index: number): void {
    const changed = this.colors[this.tool] !== index;
    this.colors[this.tool] = index;
    if (changed) this.onTools();
    for (const button of this.parts.strip.querySelectorAll<HTMLElement>('.sw')) button.setAttribute('aria-pressed', String(Number(button.dataset.color) === index));
  }

  /** The list of colors `tool` takes its color from. */
  private colorsOf(tool: Tool): Color[] {
    return MARKING.has(tool) ? this.markerColors : this.penColors;
  }

  private colorOf(tool: Tool): Color {
    return this.colorsOf(tool)[this.colors[tool]];
  }

  /** Takes the width, or the opacity in percent, a slider or a button of the pen tool in use was set to. */
  private setPen(name: string, value: number): void {
    const pen = this.pens[this.tool as PenTool];
    if (name === 'width') pen.width = value;
    else pen.opacity = value / 100;
    this.onTools();
    this.showPen();
    if (this.tool === 'eraser') this.showEraser();
  }

  /** Shows the width and opacity of the pen tool in use on the strip and in its card (S8), and how the marker marks; the other tools have none. */
  private showPen(): void {
    const tool = this.tool;
    // CSS takes the marker on text for one of the text tools
    document.body.dataset.markupTool = this.markingText ? 'marker-text' : tool;
    this.parts.strip.querySelector<HTMLElement>('#pens')!.hidden = !isPen(tool);
    this.parts.strip.querySelector<HTMLElement>('#texts')!.hidden = tool !== 'text';
    if (!isPen(tool)) return;
    const { name, width, opacity, range, widths, opacities } = this.pens[tool];
    const pop = this.parts.penPop;
    pop.querySelector('#pen-title')!.textContent = name;
    for (const box of [...this.parts.strip.querySelectorAll<HTMLElement>('#pens .presets'), ...pop.querySelectorAll<HTMLElement>('.presets')]) showPresets(box, box.dataset.for === 'width' ? widths : opacities);
    for (const input of [...this.parts.strip.querySelectorAll<HTMLInputElement>('#pens input'), ...pop.querySelectorAll('input')]) {
      if (input.name === 'width') [input.min, input.max, input.step] = range.map(String);
      setSlider(input, input.name === 'width' ? width : opacity * 100);
    }
  }

  /** Takes the size picked for new text boxes, and for the one being typed in. */
  private setTextSize(size: number): void {
    this.textSize = size;
    this.resizeText?.(size);
    this.showTextSize(size);
    this.showTextCursor();
  }

  /** Shows `size` on the strip and in its menu. */
  private showTextSize(size: number): void {
    this.parts.strip.querySelector('#size-value')!.textContent = `${size}pt`;
    for (const item of this.parts.sizes.querySelectorAll<HTMLElement>('[data-size]')) item.setAttribute('aria-checked', String(Number(item.dataset.size) === size));
  }

  /** Takes the font picked for new text boxes, and for the one being typed in. */
  private setTextFont(font: Font | null): void {
    this.textFont = font;
    this.refont?.(font);
    this.fontPicker.show(font);
  }

  /** Has the bar of the text tool as tall as a line of a new text box at the zoom. */
  private showTextCursor(): void {
    document.body.style.setProperty('--text-cursor', textCursor(this.textSize * LEADING * PX_PER_PT * this.view.zoom));
  }

  /** Has the ring of the eraser as wide as it erases at the zoom: the pointer, or the page's own ring when it is too wide for one. */
  private showEraser(): void {
    const across = this.pens.eraser.width * PX_PER_PT * this.view.zoom;
    const cursor = eraserCursor(across);
    document.body.style.setProperty('--eraser-cursor', cursor ?? 'none');
    document.body.toggleAttribute('data-ring', !cursor);
    this.ring.style.width = this.ring.style.height = `${across}px`;
  }

  /** Has the page's own ring of a wide eraser follow the pointer over the pages. */
  private moveRing(event: PointerEvent): void {
    if (this.tool !== 'eraser' || !document.body.hasAttribute('data-ring')) return;
    this.ring.classList.toggle('over', (event.target as Element).closest('.page') !== null);
    this.ring.style.translate = `${event.clientX}px ${event.clientY}px`;
  }

  /** Makes `change` and gives what it did. One the worker refuses leaves the document as it was, and the page is read again to show it so. */
  private change(change: Change): Promise<Edited | null> {
    return this.edits.track(this.make(change));
  }

  private async make(change: Change): Promise<Edited | null> {
    const doc = this.doc;
    // the worker writes a text box in a font of this computer it was given
    const font = this.fontFor(change);
    if (font) await this.fonts.load(font.name);
    if (doc !== this.doc) return null;
    const result = await this.edits.change(change);
    if (!result && doc === this.doc) void this.read(change.page);
    const notice = result?.notice;
    if (notice && 'missing' in notice) showToast(`고른 글꼴에 없는 글자 ${notice.missing}자는 다른 글꼴로 그렸습니다`);
    else if (notice) showToast(`이 컴퓨터에서 ${notice.lost} 글꼴을 쓸 수 없어 기본 글꼴로 바꿨습니다`, { label: '실행 취소', run: () => void this.edits.undo(false) });
    return result;
  }

  /** The font of this computer the worker writes a text box in for `change`: the one picked, or the text box's own; null for none. */
  private fontFor(change: Change): Font | null {
    if (change.op === 'text' || (change.op === 'contents' && change.font !== undefined)) return change.font ?? null;
    if (change.op !== 'contents' && change.op !== 'color' && change.op !== 'move') return null;
    return this.annots.get(change.page)?.find((annot) => annot.ref === change.ref)?.font ?? null;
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
    // a note opens in any mode; the others are picked in this mode, and some in 보기 too (pickedInView), only when the viewer edits them
    for (const annot of annots.filter((a) => a.editable || a.kind === 'Text')) {
      // a picture takes the presses on itself, not on the corners of the box around it as it turns
      const { picture, lines } = annot;
      for (const area of picture ? [upright(annot.rect, picture.width, picture.height)] : annot.areas) {
        const hit = this.view.mark(page, 'annots', area);
        if (picture) hit.style.rotate = `${picture.angle}deg`;
        hit.className = `hit${annot.kind === 'Text' ? ' note' : ''}${annot.editable ? ' edit' : ''}${annot.editable && pickedInView(annot) ? ' view' : ''}`;
        hit.dataset.ref = String(annot.ref);
        hit.dataset.kind = annot.kind;
        // in 보기 a drawing takes the presses near its lines only, and leaves the text and the links between them (app.css)
        if (lines) hit.append(nearLines(area, lines, annot.width));
      }
    }
    // shown whatever the document allows; CSS hides them when it does not let them be filled
    showFields(this.view.layer(page, 'fields'), page, fields, this.view.sizeOf(page), (change) => void this.change(change));
    // a signature just put in is picked; a picked annotation follows its change, or goes with it
    let ref = this.picked?.page === page ? this.picked.annot.ref : 0;
    if (this.toPick?.page === page) [ref, this.toPick] = [this.toPick.ref, null];
    if (!ref) return;
    const annot = annots.find((a) => a.ref === ref);
    if (annot?.editable) this.pick(page, annot);
    else this.unpick();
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
    // under a pen, CSS lets presses through the annotations to the page
    const ref = Number(target.closest<HTMLElement>('.hit')?.dataset.ref);
    const annot = this.annots.get(page)?.find((a) => a.ref === ref);
    if (annot) {
      this.selection.clear();
      const again = this.picked?.annot.ref === ref;
      // the text tool picks text boxes only (주인 요청 2026-12-19), and 보기 some kinds (주인 요청 묶음 G)
      if (annot.editable && (this.on ? this.tool !== 'text' || annot.kind === 'FreeText' : pickedInView(annot))) this.pick(page, annot);
      else this.unpick();
      this.grab(event, page, annot, -1, again);
      return;
    }
    this.unpick();
    if (!this.on || page < 0 || this.tool in MARKS) return; // the text tools select text
    if (this.markingText) {
      // the marker marks the text a drag selects (textChanged)
      this.marking = true;
      void this.checkText(page);
      return;
    }
    event.preventDefault();
    this.selection.clear();
    const from = this.view.pointOn(page, event.clientX, event.clientY);
    if (this.tool === 'shape') return this.drawShape(event, page, from);
    if (isPen(this.tool)) return this.drawLine(event, page, from);
    // the box opens when the press ends, after the browser has moved the focus for it
    const open = () => {
      if (this.tool === 'note') this.openNote(page, null, [from[0] - NOTE_SIZE / 2, from[1] - NOTE_SIZE / 2]);
      else this.openTextBox(page, null, from);
    };
    this.track(event, page, () => {}, open, () => {});
  }

  /** Says so when page `page` has no text to mark, as a page scanned as a picture, and offers to draw freely instead. */
  private async checkText(page: number): Promise<void> {
    const doc = this.doc;
    const has = await this.worker.request('hasText', doc, { page }).catch(() => true);
    if (has || doc !== this.doc) return;
    showToast('이 쪽에는 글자 정보가 없어 글자에 맞춰 칠할 수 없습니다', {
      label: '자유롭게 칠하기',
      run: () => {
        this.setFree(true);
        this.onTools();
      },
    });
  }

  /**
   * Follows a press on page `page` until it ends: `move` hears of every place
   * it moves to, with its event, and `up` of where it ended and whether it
   * moved, or `cancel` of a press the browser took.
   */
  private track(event: PointerEvent, page: number, move: (at: Point, event: PointerEvent) => void, up: (at: Point, moved: boolean) => void, cancel: () => void): void {
    const doc = this.doc;
    const at = (e: PointerEvent) => this.view.pointOn(page, e.clientX, e.clientY);
    follow(
      event,
      (event.target as Element).closest<HTMLElement>('.page')!,
      (e) => move(at(e), e),
      (e, moved) => {
        if (doc === this.doc) up(at(e), moved);
      },
      () => {
        if (doc === this.doc) cancel();
      },
    );
  }

  /** An SVG over page `page` for a line or a shape being drawn, in points so it follows the zoom, and its path. */
  private sketch(page: number): [SVGSVGElement, SVGPathElement] {
    const { width, height } = this.view.sizeOf(page);
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'preview');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    // stretched to the page box in each direction, as pointOn reads a place, so a line lies under the pointer
    svg.setAttribute('preserveAspectRatio', 'none');
    const path = svg.appendChild(document.createElementNS(SVG, 'path'));
    this.view.layer(page, 'boxes').append(svg);
    return [svg, path];
  }

  /** Takes a sketch away once page `page` is drawn with the change it stood for, or at once when no change was `made`. */
  private endSketch(sketch: Element, page: number, made: Edited | null): void {
    if (made) void this.view.drawn(page).then(() => sketch.remove());
    else sketch.remove();
  }

  private drawShape(event: PointerEvent, page: number, from: Point): void {
    const kind = this.shape;
    const color = this.colorOf('shape');
    const [svg, path] = this.sketch(page);
    path.setAttribute('stroke', css(color));
    this.track(
      event,
      page,
      (to) => path.setAttribute('d', outline(kind, from, to)),
      async (to, moved) => {
        const big = moved && Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])) >= SMALLEST;
        this.endSketch(svg, page, big ? await this.change({ op: 'shape', page, kind, from, to, color }) : null);
      },
      () => svg.remove(),
    );
  }

  /** A line of the pen or the marker, or a stroke of the eraser, from `from` (S8); a press that does not move makes a dot. */
  private drawLine(event: PointerEvent, page: number, from: Point): void {
    const tool = this.tool as PenTool;
    const { width, opacity } = this.pens[tool];
    const color = this.colorOf(tool);
    const [svg, path] = this.sketch(page);
    path.style.strokeWidth = String(width);
    if (tool === 'eraser') {
      path.classList.add('erase');
    } else {
      path.setAttribute('stroke', css(color));
      path.setAttribute('stroke-opacity', String(opacity));
    }
    const line = [from];
    // grows by the new moves only, not written out again from the start at every move
    let d = pathOf([from, from]);
    path.setAttribute('d', d);
    // the lines of 지워지는 펜 drawn before wait for this one
    if (tool === 'fade') clearTimeout(this.fadeTimer);
    const end = (moved: boolean) => {
      if (tool === 'fade') return this.fadeLater(svg);
      const change: Change =
        tool === 'eraser'
          ? { op: 'erase', page, path: line, radius: width / 2, part: this.part }
          : { op: 'ink', page, strokes: [moved ? smooth(line, JITTER / (this.view.zoom * PX_PER_PT)) : [from, from]], color, width, opacity };
      // one after another, as a line may join the drawing the line before it made
      this.inking = this.edits.track(this.inking.then(() => this.addLine(change, `${tool} ${color} ${width} ${opacity}`, svg)));
    };
    this.track(
      event,
      page,
      (_, e) => {
        const at = this.view.pointsOn(page);
        const added = coalesced(e).map((c) => at(c.clientX, c.clientY));
        line.push(...added);
        d += lineTo(added);
        path.setAttribute('d', d);
      },
      (_, moved) => end(moved),
      // what was drawn before the browser took the press stays
      () => end(line.length > 1),
    );
  }

  /**
   * Makes a pen line or an eraser stroke. A pen line joins the drawing the
   * line before made with the same `pen` on the same page, unless anything
   * changed in between, so a word written in many lines is one drawing; each
   * line is still a step of its own to undo.
   */
  private async addLine(change: Change, pen: string, sketch: Element): Promise<void> {
    const last = this.drawing;
    if (change.op === 'ink' && last?.page === change.page && last.pen === pen) change.ref = last.ref;
    const result = await this.change(change);
    // set once the change is made, as reload, which it went through, let go of the drawing
    this.drawing = change.op === 'ink' && result?.ref ? { page: change.page, ref: result.ref, pen } : null;
    this.endSketch(sketch, change.page, result);
  }

  /** Keeps a line of 지워지는 펜, which goes into no document, until fadeSeconds after the last one ends; then they all fade away. */
  private fadeLater(line: Element): void {
    this.fadeLines.push(line);
    clearTimeout(this.fadeTimer);
    this.fadeTimer = setTimeout(() => this.unfade(true), this.fadeSeconds * 1000);
  }

  /** Takes the lines of 지워지는 펜 away, fading them out when `slowly`. */
  private unfade(slowly: boolean): void {
    clearTimeout(this.fadeTimer);
    const lines = this.fadeLines.splice(0);
    if (!slowly) return lines.forEach((line) => line.remove());
    for (const line of lines) line.classList.add('gone');
    setTimeout(() => lines.forEach((line) => line.remove()), FADE_OUT);
  }

  // ---------- a picked annotation (S9) ----------

  private pick(page: number, annot: Annot): void {
    this.drop();
    const { picture } = annot;
    // a picture's frame is its own box, turned as it is
    const frame = this.view.mark(page, 'boxes', picture ? upright(annot.rect, picture.width, picture.height) : annot.rect);
    frame.className = annot.drag === 'none' ? 'selbox still ui' : 'selbox ui';
    if (annot.drag === 'stretch') {
      for (const corner of [0, 1, 2, 3]) {
        const handle = Object.assign(document.createElement('i'), { title: '크기 바꾸기' });
        handle.dataset.corner = String(corner);
        frame.append(handle);
      }
    }
    if (picture) frame.style.rotate = `${picture.angle}deg`;
    // a drawing turns too (주인 요청 묶음 G); a text box does not, as a PDF text box has no turn of its own (DESIGN)
    if (picture || annot.kind === 'Ink') frame.append(Object.assign(document.createElement('i'), { className: 'turn', title: '돌리기' }));
    frame.addEventListener('pointerdown', (event) => {
      const handle = event.target as HTMLElement;
      if (event.button !== 0) return;
      if (handle.classList.contains('turn')) this.turn(event, page, annot);
      else this.grab(event, page, annot, handle.dataset.corner ? Number(handle.dataset.corner) : -1, true);
    });
    // a note opens under its icon, so its bar goes above
    const bar = this.float(page, 'minibar', annot.rect, annot.kind === 'Text');
    const name = Object.assign(document.createElement('span'), {
      className: 'what',
      textContent: picture ? '그림' : annot.kind === 'Ink' ? `획 ${annot.strokes}개` : NAMES[annot.kind],
    });
    if (picture) {
      const turn = iconButton('rotate', '90° 돌리기');
      turn.addEventListener('click', () => void this.change({ op: 'turn', page, ref: annot.ref, angle: picture.angle + 90 }));
      bar.append(name, turn, separator());
    } else {
      // the first five of the list of the tool that makes such an annotation, as many as the pen's starts with
      const colors = this.colorsOf(annot.kind === 'Highlight' ? 'hl' : 'pen').slice(0, 5);
      const near = indexIn(colors, annot.color);
      const swatches = colors.map((color, i) => {
        const button = swatch(i, color);
        button.setAttribute('aria-pressed', String(i === near));
        button.addEventListener('click', () => void this.change({ op: 'color', page, ref: annot.ref, color }));
        return button;
      });
      bar.append(name, ...swatches, separator());
    }
    if (LINED.has(annot.kind)) {
      const width = iconButton('pen', '굵기');
      width.classList.add('width');
      width.setAttribute('popovertarget', 'width-pop');
      bar.append(width);
      setSlider(this.parts.widthPop.querySelector('input')!, annot.width);
    }
    const trash = iconButton('trash', '지우기');
    trash.addEventListener('click', () => this.remove());
    bar.append(trash);
    this.picked = { page, annot, frame, bar };
  }

  /** Lets go of the picked annotation. */
  private unpick(): void {
    this.drop();
    this.parts.widthPop.hidePopover();
  }

  /** Takes away the frame and the bar of the picked annotation; its width card stays open for the same one picked again. */
  private drop(): void {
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
   * `corner` (0 to 3: top left, top right, bottom left, bottom right; a
   * picture's before it turns, and it keeps the ratio of its sides). A click
   * opens a note, and in this mode edits a text box picked `again`.
   */
  private grab(event: PointerEvent, page: number, annot: Annot, corner: number, again: boolean): void {
    event.preventDefault(); // so no text selection starts
    const picked = this.picked?.annot.ref === annot.ref ? this.picked : null;
    const start = this.view.pointOn(page, event.clientX, event.clientY);
    const { picture } = annot;
    let rect = annot.rect;
    // a picture grows as the box around it does
    const show = () => {
      const scale = (rect[2] - rect[0]) / (annot.rect[2] - annot.rect[0]);
      place(picked!.frame, picture ? upright(rect, picture.width * scale, picture.height * scale) : rect, this.view.sizeOf(page));
    };
    this.track(
      event,
      page,
      (at) => {
        if (!picked || annot.drag === 'none') return;
        if (corner < 0) rect = shift(annot.rect, at[0] - start[0], at[1] - start[1]);
        else rect = picture ? scaled(annot.rect, picture, corner, at) : stretch(annot.rect, corner, at);
        show();
        picked.bar.hidden = true;
      },
      (_, moved) => {
        if (picked) picked.bar.hidden = false;
        if (moved) {
          if (rect !== annot.rect) void this.change({ op: 'move', page, ref: annot.ref, rect });
        } else if (annot.kind === 'Text') {
          this.openNote(page, annot);
        } else if (again && this.on && annot.kind === 'FreeText') {
          this.openTextBox(page, annot);
        }
      },
      () => {
        if (!picked) return;
        rect = annot.rect;
        show();
        picked.bar.hidden = false;
      },
    );
  }

  /**
   * A drag of a picked picture's or drawing's handle above it, which turns it
   * about its middle toward the pointer; by TURN_STEP degrees while Shift is
   * held. A drawing keeps no angle: it starts upright, and turns by the angle it ends at.
   */
  private turn(event: PointerEvent, page: number, annot: Annot): void {
    event.preventDefault();
    const { frame, bar } = this.picked!;
    const was = annot.picture?.angle ?? 0;
    const [x0, y0, x1, y1] = annot.rect;
    let angle = was;
    this.track(
      event,
      page,
      ([x, y], e) => {
        const toward = (Math.atan2(x - (x0 + x1) / 2, (y0 + y1) / 2 - y) * 180) / Math.PI;
        angle = e.shiftKey ? Math.round(toward / TURN_STEP) * TURN_STEP : toward;
        frame.style.rotate = `${angle}deg`;
        bar.hidden = true;
      },
      () => {
        bar.hidden = false;
        if (angle !== was) void this.change({ op: 'turn', page, ref: annot.ref, angle });
      },
      () => {
        bar.hidden = false;
        frame.style.rotate = `${was}deg`;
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
    // one without a size of its own shows mupdf's
    const was = annot ? annot.size || TEXT_SIZE : this.textSize;
    let size = was;
    const wasFont = annot ? (annot.font ?? null) : this.textFont;
    let font = wasFont;
    const color = annot?.color ?? this.colorOf('text');
    const box = Object.assign(document.createElement('div'), { className: annot ? 'tbox fixed ui' : 'tbox ui', textContent: annot?.contents ?? '' });
    box.contentEditable = 'plaintext-only';
    box.setAttribute('aria-label', '글 상자');
    placeAt(box, [x0, y0], pageSize);
    box.style.fontSize = points(size);
    box.style.fontFamily = fontFamily(font);
    box.style.color = css(color);
    if (annot) box.style.width = `${((x1 - x0) / pageSize.width) * 100}%`;
    this.view.layer(page, 'boxes').append(box);
    // the strip shows the size and the font of the box being typed in, and sets them
    this.showTextSize(size);
    this.fontPicker.show(font);
    this.resizeText = (to) => {
      size = to;
      box.style.fontSize = points(size);
    };
    this.refont = (to) => {
      font = to;
      box.style.fontFamily = fontFamily(font);
    };
    // the editor shows the text in its font once read
    if (font) void this.fonts.load(font.name);
    this.edit(box, [], () => {
      this.resizeText = null;
      this.refont = null;
      this.showTextSize(this.textSize);
      this.fontPicker.show(this.textFont);
      const contents = box.innerText.replace(/\n$/, '');
      const [l, t, r, b] = this.textRect(page, box);
      if (annot) {
        const resized = size !== was;
        const refonted = font?.name !== wasFont?.name;
        if (!contents.trim()) void this.change({ op: 'delete', page, ref: annot.ref });
        // it changes with its text, its size or its font, or grows when the text runs past its bottom; one the worker made taller for mupdf's lines stays
        else if (contents !== annot.contents || resized || refonted || b > annot.rect[3]) {
          void this.change({ op: 'contents', page, ref: annot.ref, contents, rect: [x0, y0, x1, b + ROOM], size: resized ? size : undefined, font: refonted ? font : undefined });
        }
      } else if (contents.trim()) {
        // a little wider than the browser's text, as mupdf's letters may run a little wider
        void this.change({ op: 'text', page, rect: [l, t, l + (r - l) * 1.06 + ROOM, b + ROOM], color, size, contents, font: font ?? undefined });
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
      if (this.editor !== close) return;
      // the font menu, or Chrome asking whether the viewer may see the fonts, takes the focus for a while (backToTyping)
      if (this.parts.font.menu.matches(':popover-open')) this.typing = { at: event.target as HTMLElement, caret: caretIn(event.target as HTMLElement) };
      else if (!el.contains(event.relatedTarget as Node | null)) this.closeEditor();
    });
    // typing on after Chrome gave the focus back, it is where it is now
    for (const type of ['keydown', 'pointerdown']) el.addEventListener(type, () => (this.typing = null));
    this.editor = close;
  }

  /** As the font menu closes, gives the focus back to the open note or text box where the typing was, unless it went on elsewhere, which closes the box. */
  private backToTyping(): void {
    const typing = this.typing;
    this.typing = null;
    if (!typing?.at.isConnected || !this.editor) return;
    const now = document.activeElement;
    if (now && now !== document.body && now !== typing.at) return this.closeEditor();
    typing.at.focus();
    if (typing.caret) getSelection()?.setBaseAndExtent(typing.caret.startContainer, typing.caret.startOffset, typing.caret.endContainer, typing.caret.endOffset);
  }

  /** Closes the note, text box or form field being typed in, keeping what it holds. */
  finishTyping(): void {
    this.closeEditor();
    const typing = document.activeElement;
    if (typing instanceof HTMLElement && typing.matches('.field')) typing.blur();
  }

  /** Closes the open note or text box, keeping what it holds. */
  private closeEditor(): void {
    const close = this.editor;
    this.editor = null; // first, as taking the box away moves the focus out of it again
    close?.();
  }

  // ---------- signatures (S25) ----------

  /** The sheet to draw a signature on, save it and put it in, or to put in or delete one saved before. */
  private async openSignature(): Promise<void> {
    const saved = await signatures();
    const strokes: Point[][] = [];
    const pad = Object.assign(document.createElement('div'), { className: 'pad' });
    pad.style.height = `${PAD[1]}px`;
    const svg = pad.appendChild(document.createElementNS(SVG, 'svg'));
    svg.setAttribute('viewBox', `0 0 ${PAD[0]} ${PAD[1]}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.strokeWidth = String(PAD_LINE);
    const base = svg.appendChild(document.createElementNS(SVG, 'path'));
    base.setAttribute('class', 'base');
    base.setAttribute('d', `M30 90H${PAD[0] - 30}`);
    pad.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const at = (e: PointerEvent): Point => {
        const r = svg.getBoundingClientRect();
        return [((e.clientX - r.left) / r.width) * PAD[0], ((e.clientY - r.top) / r.height) * PAD[1]];
      };
      const line = [at(event)];
      const path = svg.appendChild(document.createElementNS(SVG, 'path'));
      path.setAttribute('d', pathOf([line[0], line[0]]));
      const end = (_: PointerEvent, moved: boolean) => {
        const stroke = moved ? smooth(line, JITTER) : [line[0], line[0]];
        strokes.push(stroke);
        path.setAttribute('d', pathOf(stroke));
      };
      follow(
        event,
        pad,
        (e) => {
          line.push(...coalesced(e).map(at));
          path.setAttribute('d', pathOf(line));
        },
        end,
        end,
      );
    });
    const again = Object.assign(document.createElement('button'), { type: 'button', className: 'btn plain', textContent: '지우고 다시' });
    again.addEventListener('click', () => {
      strokes.length = 0;
      svg.replaceChildren(base);
    });
    const count = Object.assign(document.createElement('span'), { className: 'l' });
    const list = Object.assign(document.createElement('div'), { className: 'sigs' });
    const counted = () => (count.textContent = list.childElementCount ? `저장한 서명 ${list.childElementCount}개` : '저장한 서명 없음');
    for (const signature of saved) {
      const item = Object.assign(document.createElement('span'), { className: 'sig' });
      const use = Object.assign(document.createElement('button'), { type: 'button', className: 'use', title: '이 서명 넣기' });
      use.setAttribute('aria-label', '저장한 서명 넣기');
      use.append(signatureSvg(signature));
      use.addEventListener('click', () => {
        closeSheet();
        void this.putSignature(signature);
      });
      const del = iconButton('x', '이 서명 지우기');
      del.addEventListener('click', async () => {
        try {
          await deleteSignature(signature.id);
        } catch {
          return showToast('서명을 지우지 못했습니다');
        }
        item.remove();
        counted();
      });
      item.append(use, del);
      list.append(item);
    }
    counted();
    const row = Object.assign(document.createElement('div'), { className: 'lrow' });
    row.append(count, again);
    showSheet({
      title: '서명 만들기',
      text: '아래 칸에 마우스나 펜으로 서명을 그려 주세요.',
      content: [pad, row, list],
      actions: [
        { label: '취소' },
        {
          label: '저장하고 넣기',
          main: true,
          run: async () => {
            if (!strokes.length) return false; // nothing drawn yet
            const signature = signatureOf(strokes);
            const kept = await saveSignature(signature).then(() => true, () => false);
            await this.putSignature(signature);
            if (!kept) showToast('서명을 문서에 넣었지만 다음에 쓰도록 저장하지는 못했습니다');
          },
        },
      ],
    });
  }

  /**
   * Puts `signature` in black in the middle of what shows of the page in the
   * middle of the view, made smaller to fit SIGN_BOX, never larger, and picks
   * it so it can be dragged into place.
   */
  private async putSignature({ strokes, width, height }: Signature): Promise<void> {
    const page = this.view.page;
    const scale = Math.min(SIGN_BOX[0] / width, SIGN_BOX[1] / height, 1);
    const [w, h] = [width * scale, height * scale];
    const [x0, y0] = around(this.middleOf(page, w, h), w, h);
    const result = await this.change({
      op: 'ink',
      page,
      strokes: strokes.map((stroke) => stroke.map(([x, y]): Point => [x0 + x * scale, y0 + y * scale])),
      color: BLACK,
      width: PAD_LINE * scale,
      opacity: 1,
    });
    if (result?.ref) this.toPick = { page, ref: result.ref };
  }

  /** The middle of a box of `width` by `height` in the middle of what shows of page `page`, moved onto the page as far as it fits. */
  private middleOf(page: number, width: number, height: number): Point {
    const shown = this.scroller.getBoundingClientRect();
    const [cx, cy] = this.view.pointOn(page, shown.left + shown.width / 2, shown.top + shown.height / 2);
    const size = this.view.sizeOf(page);
    return [Math.max(width / 2, Math.min(cx, size.width - width / 2)), Math.max(height / 2, Math.min(cy, size.height - height / 2))];
  }

  // ---------- pictures (그림 넣기) ----------

  /** Asks for an image file and puts it in, as big as it shows at 100%, made smaller to fit half the page, never larger. */
  private async openPicture(): Promise<void> {
    const [handle] = await window.showOpenFilePicker({ types: PICTURE_TYPES }).catch(() => []);
    if (!handle) return;
    const doc = this.doc;
    const read = await pictureData(await handle.getFile()).catch(() => null);
    if (doc !== this.doc) return;
    if (!read) {
      showToast('그림 파일을 읽지 못했습니다');
      return;
    }
    const { data, width, height } = read;
    const page = this.view.page;
    const size = this.view.sizeOf(page);
    const scale = Math.min(size.width / 2 / width, size.height / 2 / height, 1);
    await this.putPicture(page, { width: width * scale, height: height * scale, angle: 0 }, { data });
  }

  /**
   * Puts a picture of `width` by `height` points, turned `angle` degrees, in
   * the middle of what shows of page `page`, and picks it: of the bytes
   * `data`, or of the image `source` of a picture cut before. Settles false
   * when the worker refused it.
   */
  private async putPicture(page: number, { width, height, angle }: Omit<Picture, 'source'>, from: { data: ArrayBuffer } | { source: number }): Promise<boolean> {
    const [x0, y0, x1, y1] = turned([0, 0], width, height, angle);
    const result = await this.change({ op: 'image', page, rect: around(this.middleOf(page, x1 - x0, y1 - y0), width, height), angle, ...from });
    if (!result) {
      showToast('그림을 넣지 못했습니다');
      return false;
    }
    if (result.ref) this.toPick = { page, ref: result.ref };
    return true;
  }

  /** ⌘X: deletes the picked picture and keeps it for ⌘V. */
  private cut(): void {
    const picture = this.picked?.annot.picture;
    if (!picture) return;
    this.clip = picture;
    this.remove();
  }

  /** ⌘V: puts the picture cut last in the middle of what shows of the page in the middle of the view, as big and as turned as it was. */
  private async paste(): Promise<void> {
    if (!this.clip) return;
    const { source, ...shape } = this.clip;
    // refused when an undo took away the picture's image
    if (!(await this.putPicture(this.view.page, shape, { source }))) this.clip = null;
  }

  // ---------- keys ----------

  /**
   * Escape closes the open note or text box, or lets go of the picked
   * annotation, and goes no further; Delete deletes the picked one. In this
   * mode ⌘X cuts the picked picture, and ⌘V puts the one cut last in again.
   */
  private key(event: KeyboardEvent): void {
    if (!this.doc || event.isComposing) return; // a key that ends a Korean letter being put together is the letter's
    if (event.key === 'Escape') {
      // under a sheet or a menu the press is theirs, which taking it here would keep open
      if ((!this.editor && !this.picked) || document.querySelector('.sheet[open], :popover-open')) return;
      event.preventDefault(); // so the same press does not also leave the mode (단축키)
      if (this.editor) this.closeEditor();
      else this.unpick();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && this.picked && !isTyping(event.target) && !sheetOpen()) {
      event.preventDefault();
      this.remove();
    } else if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && this.on && !isTyping(event.target) && !sheetOpen()) {
      // by the key's place, which a Korean keyboard layout leaves as it is
      if (event.code === 'KeyX' && this.picked?.annot.picture) {
        event.preventDefault();
        this.cut();
      } else if (event.code === 'KeyV' && this.clip) {
        event.preventDefault();
        void this.paste();
      }
    }
  }
}

/** The caret or the selection in `el`, a text box typed in, to give back; null for none, as in a note's text area, which keeps its own. */
function caretIn(el: HTMLElement): Range | null {
  const selection = getSelection();
  return selection?.rangeCount && el.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
}

/** The moves one pointer event stands for: the browser sends one a frame for all the moves in it. */
function coalesced(event: PointerEvent): PointerEvent[] {
  const all = event.getCoalescedEvents();
  return all.length ? all : [event];
}

function iconButton(name: string, label: string): HTMLButtonElement {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'ibtn', title: label });
  button.setAttribute('aria-label', label);
  button.append(icon(name));
  return button;
}

/** The button of the color at `index` of a list; a color of the mockup or of the marker's first list goes by its name. */
function swatch(index: number, color: Color): HTMLButtonElement {
  const name = colorName(color) ?? `색 ${index + 1}`;
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'sw', title: name });
  button.setAttribute('aria-label', name);
  button.style.background = css(color);
  button.dataset.color = String(index);
  return button;
}

/**
 * Sets a slider, --v, how far along its track is filled, the number beside it
 * in a card, a width in points or an opacity in percent, and which of the
 * buttons of values beside it is pressed.
 */
function setSlider(input: HTMLInputElement, value: number): void {
  input.value = String(value);
  const [min, max] = [Number(input.min), Number(input.max)];
  input.style.setProperty('--v', `${((input.valueAsNumber - min) / (max - min)) * 100}%`);
  const output = input.parentElement!.querySelector('output');
  if (output) output.value = input.name === 'width' ? value.toFixed(1) : `${Math.round(value)}%`;
  for (const button of input.closest('#pens, .pop')!.querySelectorAll<HTMLButtonElement>(`.presets[data-for=${input.name}] button`)) {
    button.setAttribute('aria-pressed', String(Math.abs(Number(button.value) - value) < 1e-6));
  }
}

/** Has `box` hold a button for each of `values`, which a slider is often set to; it keeps the buttons it has for the same values, and with them the focus. */
function showPresets(box: HTMLElement, values: number[]): void {
  if (box.dataset.values === String(values)) return;
  box.dataset.values = String(values);
  box.replaceChildren(...values.map((value) => Object.assign(document.createElement('button'), { type: 'button', value: String(value), textContent: String(value) })));
}

/** The button of a value beside a slider that `event` clicked, if any. */
const presetOf = (event: Event) => (event.target as Element).closest<HTMLButtonElement>('.presets button');

/** A saved signature as a picture for its button. */
function signatureSvg({ strokes, width, height }: Signature): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `-2 -2 ${width + 4} ${height + 4}`); // room for the lines' width
  svg.setAttribute('aria-hidden', 'true');
  svg.style.strokeWidth = String(PAD_LINE);
  svg.appendChild(document.createElementNS(SVG, 'path')).setAttribute('d', strokes.map(pathOf).join(''));
  return svg;
}

const separator = () => Object.assign(document.createElement('span'), { className: 'tsep' });

export const css = ([r, g, b]: Color) => `rgb(${r * 255} ${g * 255} ${b * 255})`;

/** The SVG path of a line through `points`. */
const pathOf = (points: Point[]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join('');
/** The SVG path that carries a line on through `points`. */
const lineTo = (points: Point[]) => points.map(([x, y]) => `L${x} ${y}`).join('');

/** Whether a press in 보기 picks `annot` (주인 요청 묶음 G): a drawing near its lines, a text box or a picture. */
const pickedInView = (annot: Annot) => annot.kind === 'Ink' || annot.kind === 'FreeText' || annot.picture !== undefined;

/** Clear lines over the `lines` of a drawing whose box is `rect`, wider than its own by NEAR pixels on each side at any zoom, to take the presses near them. */
function nearLines([x0, y0, x1, y1]: Rect, lines: Point[][], width: number): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const path = svg.appendChild(document.createElementNS(SVG, 'path'));
  path.setAttribute('d', lines.map(pathOf).join(''));
  // in points, as the box is; --k is how many CSS pixels a point is at the zoom (pages.ts)
  path.style.strokeWidth = `calc(${width}px + ${2 * NEAR}px / var(--k))`;
  return svg;
}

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

/** The box `width` by `height` whose middle is `center`. */
function around([cx, cy]: Point, width: number, height: number): Rect {
  return [cx - width / 2, cy - height / 2, cx + width / 2, cy + height / 2];
}

/** The box of a picture of `width` by `height` before it turns, about the middle of `rect`, the box around it as it turns. */
const upright = ([x0, y0, x1, y1]: Rect, width: number, height: number) => around([(x0 + x1) / 2, (y0 + y1) / 2], width, height);

/** The box around a picture of `width` by `height` turned `angle` degrees about `center`. */
function turned(center: Point, width: number, height: number, angle: number): Rect {
  const [cos, sin] = [Math.abs(Math.cos((angle * Math.PI) / 180)), Math.abs(Math.sin((angle * Math.PI) / 180))];
  return around(center, width * cos + height * sin, width * sin + height * cos);
}

/**
 * The box around `picture`, whose box around it as it turns is `rect`, once
 * its `corner` is dragged to `at`: the corner across stays, the picture keeps
 * the ratio of its sides, and its sides keep some size.
 */
function scaled(rect: Rect, { width, height, angle }: Picture, corner: number, [x, y]: Point): Rect {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  const [sx, sy] = [corner % 2 ? 1 : -1, corner < 2 ? -1 : 1];
  // the diagonal from the corner across to the one dragged, turned as the picture
  const [dx, dy] = [sx * width * cos - sy * height * sin, sx * width * sin + sy * height * cos];
  const [fx, fy] = [(rect[0] + rect[2] - dx) / 2, (rect[1] + rect[3] - dy) / 2];
  const scale = Math.max(((x - fx) * dx + (y - fy) * dy) / (width ** 2 + height ** 2), SMALLEST / Math.min(width, height));
  return turned([fx + (dx * scale) / 2, fy + (dy * scale) / 2], width * scale, height * scale, angle);
}

/** `rect` with `corner` dragged to `at`; the corner across stays, and the box keeps some size. */
function stretch([x0, y0, x1, y1]: Rect, corner: number, [x, y]: Point): Rect {
  const [fx, fy] = [corner % 2 ? x0 : x1, corner < 2 ? y1 : y0];
  const [w, h] = [Math.max(SMALLEST, Math.abs(x - fx)), Math.max(SMALLEST, Math.abs(y - fy))];
  const [left, top] = [x < fx ? fx - w : fx, y < fy ? fy - h : fy];
  return [left, top, left + w, top + h];
}

/**
 * The bytes of an image file to put in as a picture, and its size in points
 * as it shows at 100%: a JPEG or a PNG as it is, the others drawn anew as a
 * PNG, and a JPEG a camera marked as turned or mirrored drawn anew upright.
 */
async function pictureData(file: File): Promise<{ data: ArrayBuffer; width: number; height: number }> {
  const data = await file.arrayBuffer();
  const bytes = new Uint8Array(data);
  const bitmap = await createImageBitmap(file); // upright, as the camera marked it
  try {
    const [width, height] = [bitmap.width / PX_PER_PT, bitmap.height / PX_PER_PT];
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    if (png || (jpeg && orientation(bytes) === 1)) return { data, width, height };
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    // kept off the GPU, as in pngOf
    canvas.getContext('2d', { willReadFrequently: true })!.drawImage(bitmap, 0, 0);
    const blob = await canvas.convertToBlob(jpeg ? { type: 'image/jpeg', quality: 0.92 } : { type: 'image/png' });
    return { data: await blob.arrayBuffer(), width, height };
  } finally {
    bitmap.close();
  }
}

/** The orientation a camera wrote into a JPEG's Exif data: 1 upright, 2 to 8 turned or mirrored; 1 when it wrote none. */
function orientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    // the segments before the picture itself, each a marker and its length
    for (let at = 2; view.getUint8(at) === 0xff && view.getUint8(at + 1) !== 0xda; at += 2 + view.getUint16(at + 2)) {
      if (view.getUint8(at + 1) !== 0xe1 || view.getUint32(at + 4) !== 0x45786966) continue; // APP1 of "Exif"
      const tiff = at + 10;
      const little = view.getUint16(tiff) === 0x4949; // "II"
      const ifd = tiff + view.getUint32(tiff + 4, little);
      for (let i = 0; i < view.getUint16(ifd, little); i++) {
        const entry = ifd + 2 + i * 12;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
      }
    }
  } catch {
    // a file cut short is read as far as it goes
  }
  return 1;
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
