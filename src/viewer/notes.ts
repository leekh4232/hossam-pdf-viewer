// 주석 목록 (mockup S5): the annotations of the whole document by page, each
// with what its note says or the text it marks. The chips leave only one
// color; a row goes to its annotation. The list is read again when it shows
// after the document changed.
import type { Listed } from '../shared/protocol.ts';
import { SWATCHES } from '../shared/settings.ts';
import { css, NAMES, swatchOf } from './markup.ts';
import type { PdfWorker } from './worker-client.ts';

/** The swatches a chip leaves, as in the mockup: all but black. */
const CHIPS = 4;

type Parts = { chips: HTMLElement; list: HTMLElement; none: HTMLElement };

export class Notes {
  private readonly worker: PdfWorker;
  private readonly parts: Parts;
  private readonly go: (page: number, item: Listed) => void;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  /** Each page's annotations as last read; null until read, or after a change. */
  private items: Listed[][] | null = null;
  private shown = false;
  /** The swatch whose color is left, -1 for all. */
  private color = -1;
  private picked: HTMLElement | null = null;

  /** `go` takes the reader to an annotation picked in the list. */
  constructor(worker: PdfWorker, parts: Parts, go: (page: number, item: Listed) => void) {
    this.worker = worker;
    this.parts = parts;
    this.go = go;
    const chip = (index: number, label: string, background: string) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', title: label });
      button.setAttribute('aria-label', label);
      button.style.background = background;
      button.addEventListener('click', () => {
        this.color = index;
        this.paint();
      });
      return button;
    };
    parts.chips.append(chip(-1, '모든 색', 'var(--fill)'), ...SWATCHES.slice(0, CHIPS).map(([name, hex], i) => chip(i, name, hex)));
  }

  show(doc: number): void {
    Object.assign(this, { doc, items: null });
    this.load();
  }

  clear(): void {
    Object.assign(this, { doc: 0, items: [] });
    this.paint();
  }

  /** Whether the list shows; it is read when it does. */
  setShown(shown: boolean): void {
    this.shown = shown;
    this.load();
  }

  /** After a change to the annotations or the pages: the list is read again when it shows. */
  changed(): void {
    this.items = null;
    this.load();
  }

  private async load(): Promise<void> {
    if (!this.shown || this.items || !this.doc) return;
    const doc = this.doc;
    this.items = [];
    const items = await this.worker.request('list', doc, {}).catch(() => []);
    if (doc !== this.doc) return;
    this.items = items;
    this.paint();
  }

  private paint(): void {
    for (const [i, button] of [...this.parts.chips.children].entries()) button.setAttribute('aria-pressed', String(i - 1 === this.color));
    const all = this.color < 0;
    const groups = (this.items ?? []).flatMap((items, page) => {
      const kept = all ? items : items.filter((item) => swatchOf(item.color) === this.color);
      if (!kept.length) return [];
      const ul = Object.assign(document.createElement('ul'), { className: 'slist' });
      ul.append(...kept.map((item) => this.row(page, item)));
      return [Object.assign(document.createElement('h4'), { textContent: `${page + 1}쪽 · ${kept.length}개` }), ul];
    });
    this.parts.list.replaceChildren(...groups);
    this.parts.none.hidden = groups.length > 0 || this.items === null;
    this.parts.none.textContent = all ? '이 문서에는 주석이 없습니다.' : '이 색의 주석이 없습니다.';
    this.picked = null;
  }

  private row(page: number, item: Listed): HTMLElement {
    const li = document.createElement('li');
    const go = Object.assign(document.createElement('button'), { type: 'button', className: 'go' });
    const dot = Object.assign(document.createElement('span'), { className: 'mk' });
    if (item.color) dot.style.background = css(item.color);
    const ink = item.kind === 'Ink';
    const two = Object.assign(document.createElement('span'), { className: 'two' });
    two.append(NAMES[item.kind] ?? (ink ? '펜 판서' : '주석'), Object.assign(document.createElement('small'), { textContent: ink ? `획 ${item.strokes}개` : item.text }));
    go.append(dot, two);
    go.addEventListener('click', () => {
      this.picked?.classList.remove('on');
      li.classList.add('on');
      this.picked = li;
      this.go(page, item);
    });
    li.append(go);
    return li;
  }
}
