// 인쇄 (mockup S23): which pages, and whether their notes and pen lines go
// too. The worker then draws the pages as pictures, which go into a part of
// the page that only printing shows, one to a sheet of paper the size of the
// first page, and the browser's print window opens. A document that allows
// printing at low resolution only is drawn at LOW_DPI (DESIGN 「인쇄」).
import type { PageSize } from '../shared/protocol.ts';
import { errorLine, formRow, icon, isOn, pngOf, recheck, sayError, showSheet, showToast, textBox, toggle } from './dom.ts';
import type { PdfWorker } from './worker-client.ts';

/** Pixels per inch the pages are drawn at for printing; and for a document that allows low resolution only, Acrobat's low resolution. */
const DPI = 300;
const LOW_DPI = 150;
/** The most pixels one page is drawn with, 100 MB of RGBA: A3 fits at 300 dpi, and a page that would not, such as A2, is drawn at fewer dots per inch. */
const MAX_PIXELS = 25_000_000;
const RANGES = [
  ['all', '전체'],
  ['page', '지금 쪽'],
  ['picked', '고른 쪽'],
] as const;

export class Printer {
  private readonly worker: PdfWorker;
  /** Where the pictures of the pages go, which only printing shows. */
  private readonly out: HTMLElement;
  private readonly sizeOf: (page: number) => PageSize;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  /** What the print being made ready is up to, and whether it was called off; null while there is none. */
  private making: { done: number; count: number; stopped: boolean } | null = null;

  /** `sizeOf` gives the size of a page in points. */
  constructor(worker: PdfWorker, out: HTMLElement, sizeOf: (page: number) => PageSize) {
    this.worker = worker;
    this.out = out;
    this.sizeOf = sizeOf;
  }

  show(doc: number): void {
    this.doc = doc;
  }

  /**
   * The print sheet. `page` is the page being read, and `picked` the pages
   * picked in the 「쪽」 mode, which 「고른 쪽」 starts with; `low` is for a
   * document that allows low resolution only.
   */
  ask(count: number, page: number, picked: number[], low: boolean): void {
    if (this.making) return this.tell();
    let range: (typeof RANGES)[number][0] = 'all';
    const seg = Object.assign(document.createElement('div'), { className: 'seg' });
    seg.setAttribute('role', 'group');
    const [pagesBox, pagesInput] = textBox('text', rangeText(picked.length ? picked : [page]), '예: 1-3, 5');
    const pagesRow = formRow('쪽 번호', pagesBox);
    pagesRow.hidden = true;
    const pages = () => (range === 'all' ? Array.from({ length: count }, (_, i) => i) : range === 'page' ? [page] : pageRange(pagesInput.value, count));
    const problem = () => (pages()?.length ? '' : `1부터 ${count}까지의 쪽 번호를 넣어 주세요. 예: 1-3, 5`);
    const error = errorLine();
    const again = recheck(error, problem, pagesInput);
    seg.append(
      ...RANGES.map(([value, label]) => {
        const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
        button.setAttribute('aria-pressed', String(value === range));
        button.addEventListener('click', () => {
          range = value;
          for (const other of seg.children) other.setAttribute('aria-pressed', String(other === button));
          pagesRow.hidden = value !== 'picked';
          if (value === 'picked') pagesInput.select();
          again();
        });
        return button;
      }),
    );
    const annots = toggle(true, '메모·판서');
    const content = [formRow('범위', seg), pagesRow, formRow('메모·판서', annots, Object.assign(document.createElement('span'), { className: 'sub', textContent: '함께 인쇄' }))];
    if (low) {
      const info = Object.assign(document.createElement('div'), { className: 'lrow box' });
      info.append(icon('info'), Object.assign(document.createElement('span'), { className: 'l', textContent: '이 문서는 저해상도 인쇄만 허용됩니다.' }));
      content.push(info);
    }
    showSheet({
      title: '인쇄',
      content: [...content, error],
      actions: [
        { label: '취소' },
        {
          label: '인쇄 창 열기',
          main: true,
          run: () => {
            const chosen = pages();
            if (!chosen?.length) {
              sayError(error, problem());
              return Promise.resolve(false);
            }
            void this.print(chosen, isOn(annots), low ? LOW_DPI : DPI);
          },
        },
      ],
    });
  }

  /** Says how far the print being made ready is, and offers to call it off. */
  private tell(): void {
    const making = this.making!;
    showToast(`인쇄할 쪽을 준비하는 중 · ${making.done} / ${making.count}`, { label: '취소', run: () => (making.stopped = true) });
  }

  private async print(pages: number[], annots: boolean, dpi: number): Promise<void> {
    const making = (this.making = { done: 0, count: pages.length, stopped: false });
    const doc = this.doc;
    const urls: string[] = [];
    const first = this.sizeOf(pages[0]);
    this.out.append(Object.assign(document.createElement('style'), { textContent: `@page{size:${first.width}pt ${first.height}pt;margin:0}` }));
    try {
      // one page at a time: drawn, turned into a PNG, and its pixels let go of before the next
      for (const page of pages) {
        making.done++;
        this.tell();
        const { width, height } = this.sizeOf(page);
        const blob = await pngOf(await this.worker.request('render', doc, { page, scale: printScale(width, height, dpi), annots }));
        if (doc !== this.doc) return;
        if (making.stopped) return showToast('인쇄를 취소했습니다');
        const url = URL.createObjectURL(blob);
        urls.push(url);
        const picture = new Image();
        // the page's own size on paper: by its pixels alone (a CSS pixel is 1/96 inch), a page drawn at 300 dpi would print at 300/96 of it
        Object.assign(picture.style, { width: `${width}pt`, height: `${height}pt` });
        // loading is waited for, as pdf.js does; decode() would unpack every page's pixels ahead of printing
        await new Promise((resolve, reject) => Object.assign(picture, { onload: resolve, onerror: reject, src: url, alt: '' }));
        const sheet = document.createElement('div');
        sheet.append(picture);
        this.out.append(sheet);
      }
      document.body.classList.add('printing');
      window.print(); // returns once the print window closes
    } catch {
      if (doc === this.doc) showToast('인쇄할 쪽을 만들지 못했습니다');
    } finally {
      document.body.classList.remove('printing');
      this.out.replaceChildren();
      for (const url of urls) URL.revokeObjectURL(url);
      this.making = null;
    }
  }
}

/** Device pixels per point to draw a page of `width` by `height` points for printing at `dpi`, fewer for a page past MAX_PIXELS. */
export function printScale(width: number, height: number, dpi: number): number {
  return Math.min(dpi / 72, Math.sqrt(MAX_PIXELS / (width * height)));
}

/** Pages, counted from 0, from text such as 「1-3, 5」 or 「2~4」 counted from 1, in order and once each; null for anything else or a page the document lacks. */
export function pageRange(text: string, count: number): number[] | null {
  const pages = new Set<number>();
  for (const part of text.replace(/\s*[-~]\s*/g, '-').split(/[\s,]+/).filter(Boolean)) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!match) return null;
    const from = Number(match[1]);
    const to = Number(match[2] ?? match[1]);
    if (from < 1 || from > to || to > count) return null;
    for (let p = from; p <= to; p++) pages.add(p - 1);
  }
  return [...pages].sort((a, b) => a - b);
}

/** Pages in order, counted from 0, as text such as 「1-3, 5」. */
export function rangeText(pages: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (pages[j + 1] === pages[j] + 1) j++;
    parts.push(i === j ? `${pages[i] + 1}` : `${pages[i] + 1}-${pages[j] + 1}`);
    i = j + 1;
  }
  return parts.join(', ');
}
