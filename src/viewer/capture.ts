// 영역 캡처: a rectangle dragged on a page goes to the clipboard as a PNG
// picture of that part of the page with its notes and pen lines, drawn by the
// worker in the document's own colors. The viewer lets it be done only when
// the document allows copying its text (DESIGN 「영역 캡처」).
import type { Rect } from '../shared/protocol.ts';
import { follow, pngOf, showToast } from './dom.ts';
import { PX_PER_PT } from './geometry.ts';
import { place, type PageView } from './pages.ts';
import { printScale } from './print.ts';
import type { PdfWorker } from './worker-client.ts';

/** The fewest dots per inch a capture is drawn at, about what a page at 100% shows on a Retina screen; a page zoomed in further is drawn as sharp as it shows. */
const DPI = 200;
/** The smallest rectangle taken, in points; a smaller one is taken for a slip, and the capture waits on. */
const SMALLEST = 3;

export class Capture {
  private readonly view: PageView;
  private readonly worker: PdfWorker;
  private on = false;

  constructor(view: PageView, worker: PdfWorker, scroller: HTMLElement) {
    this.view = view;
    this.worker = worker;
    // in the capture phase, before the selection of text and the tools of the 메모·펜 mode hear of the press
    scroller.addEventListener('pointerdown', (event) => this.down(event), { capture: true });
    document.addEventListener('keydown', (event) => {
      if (!this.on || event.key !== 'Escape' || event.defaultPrevented) return;
      // it takes the press, so the press does not also leave the mode (단축키)
      event.preventDefault();
      this.stop();
    });
  }

  /** Waits for a rectangle to be dragged on a page. */
  start(): void {
    this.on = true;
    document.body.toggleAttribute('data-capture', true);
    showToast('복사할 곳을 끌어서 고르세요. Esc를 누르면 그만둡니다');
  }

  stop(): void {
    this.on = false;
    document.body.removeAttribute('data-capture');
  }

  private down(event: PointerEvent): void {
    if (!this.on || event.button !== 0) return;
    // the press is the capture's alone: it selects no text and draws nothing
    event.preventDefault();
    event.stopPropagation();
    const target = event.target as Element;
    const page = this.view.pageOf(target);
    if (page < 0) return;
    const at = (e: PointerEvent) => this.view.pointOn(page, e.clientX, e.clientY);
    const from = at(event);
    let rect: Rect = [...from, ...from];
    const frame = this.view.mark(page, 'capture', rect);
    follow(
      event,
      target.closest<HTMLElement>('.page')!,
      (e) => {
        const to = at(e);
        rect = [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.max(from[0], to[0]), Math.max(from[1], to[1])];
        place(frame, rect, this.view.sizeOf(page));
      },
      () => {
        if (rect[2] - rect[0] < SMALLEST || rect[3] - rect[1] < SMALLEST) return frame.remove();
        this.stop();
        void this.copy(page, rect).finally(() => frame.remove());
      },
      () => frame.remove(),
    );
  }

  /** Puts `rect` of page `page` on the clipboard as a PNG picture. */
  private async copy(page: number, rect: Rect): Promise<void> {
    const [x0, y0, x1, y1] = rect;
    // the dots per inch the page shows at on this screen
    const shown = this.view.zoom * PX_PER_PT * devicePixelRatio * 72;
    const scale = printScale(x1 - x0, y1 - y0, Math.max(DPI, shown));
    // the picture is promised at once, while the press still counts as the user's, which writing to the clipboard may need
    const picture = this.worker.request('render', this.view.doc, { page, scale, clip: rect }).then(pngOf);
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })]);
      showToast('고른 곳을 그림으로 복사했습니다');
    } catch {
      showToast('그림을 복사하지 못했습니다');
    }
  }
}
