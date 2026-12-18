// The 「쪽」 mode (mockup S10, S11, S12): every page as a small picture in a
// grid over the document. A click picks a page, ⌘ or Ctrl with a click adds or
// drops one, and Shift picks the pages between. The picked pages turn, go to
// a new PDF, are deleted, or are dragged to another place. A blank page or
// the pages of another PDF go in after the picked pages, or where a PDF from
// the computer is dropped. Each change is one step of the undo history.
import type { Calls, Inserted, PageEdit, PageSize } from '../shared/protocol.ts';
import { askPassword, PDF_TYPES, showSheet, showToast } from './dom.ts';
import type { Edits } from './edits.ts';
import { Thumbs } from './thumbs.ts';
import type { PdfWorker } from './worker-client.ts';

/** Width of a page in the grid, in CSS pixels, as in the mockup. */
const WIDTH = 100;
/** How long pages put in show as new (S12): as long as the note that offers to undo it. */
const NEW_MS = 6000;
/** What a drag of pages inside the grid carries. */
const PAGES_TYPE = 'application/x-hossam-pdf-pages';
/** The tools that work on the picked pages. */
const ON_PICKED = ['rotate', 'extract', 'delete'];

type Parts = {
  /** What covers the document in this mode. */
  box: HTMLElement;
  grid: HTMLElement;
  /** The tool strip under the toolbar, whose page tools this mode has. */
  strip: HTMLElement;
  /** The bar under the grid while pages are picked. */
  bar: HTMLElement;
  count: HTMLElement;
  /** What a dropped PDF would do. */
  hint: HTMLElement;
};

/** Where a drag would drop: before or after the page `page`. */
type Place = { page: number; after: boolean };

export class Organizer {
  private readonly worker: PdfWorker;
  private readonly edits: Edits;
  private readonly parts: Parts;
  private readonly thumbs: Thumbs;
  /** The name of the document, which an extract is named after. */
  private readonly name: () => string;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  private sizes: PageSize[] = [];
  private readonly picked = new Set<number>();
  /** The page a Shift-click picks from. */
  private anchor = 0;
  private place: Place | null = null;
  /** The line where a drag would drop. */
  private readonly line = Object.assign(document.createElement('span'), { className: 'dropbar' });
  /** The button of the note after a change, which takes it back. */
  private readonly undo = { label: '실행 취소', run: () => void this.edits.undo(false) };

  constructor(worker: PdfWorker, edits: Edits, parts: Parts, name: () => string) {
    this.worker = worker;
    this.edits = edits;
    this.parts = parts;
    this.name = name;
    this.thumbs = new Thumbs(parts.grid, worker, (page, event) => this.click(page, event), WIDTH);
    const act = (event: Event) => this.act((event.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act);
    parts.strip.addEventListener('click', act);
    parts.bar.addEventListener('click', act);
    parts.grid.addEventListener('click', (event) => {
      if (event.target === parts.grid) this.pick([]);
    });
    parts.grid.addEventListener('dragstart', (event) => this.dragStart(event));
    parts.grid.addEventListener('dragend', () => this.showPlace(null));
    // over the whole mode, the bar under the grid too, so no drop there opens the file in place of the document
    parts.box.addEventListener('dragover', (event) => this.dragOver(event));
    parts.box.addEventListener('drop', (event) => this.drop(event));
    parts.box.addEventListener('dragleave', (event) => {
      if (!parts.box.contains(event.relatedTarget as Node | null)) this.showPlace(null);
    });
  }

  show(doc: number, sizes: PageSize[]): void {
    this.doc = doc;
    this.sizes = sizes;
    if (!this.parts.box.hidden) this.fill();
    this.pick([]);
  }

  clear(): void {
    this.doc = 0;
    this.sizes = [];
    this.thumbs.clear();
    this.pick([]);
  }

  /** Shows the grid over the document, or takes it away; the grid holds its pages only while it shows. */
  setOn(on: boolean): void {
    this.parts.box.hidden = !on;
    if (on) this.fill();
    else this.thumbs.clear();
    this.pick([]);
  }

  /** Draws pages again after they changed. */
  refresh(pages: number[]): void {
    this.thumbs.refresh(pages);
  }

  /** Puts a ribbon on the pages with a bookmark, as the sidebar does (S10). */
  setBookmarks(pages: number[]): void {
    this.thumbs.setBookmarks(pages);
  }

  private fill(): void {
    this.thumbs.show(this.doc, this.sizes);
    for (const item of this.items) item.draggable = true;
  }

  private get items(): HTMLElement[] {
    return [...this.parts.grid.children] as HTMLElement[];
  }

  // ---------- picking ----------

  private click(page: number, event: MouseEvent): void {
    if (event.shiftKey) {
      const first = Math.min(this.anchor, page);
      this.pick(Array.from({ length: Math.abs(page - this.anchor) + 1 }, (_, k) => first + k));
      return;
    }
    if (!(event.metaKey || event.ctrlKey)) this.pick([page]);
    else if (this.picked.has(page)) this.pick([...this.picked].filter((p) => p !== page));
    else this.pick([...this.picked, page]);
    this.anchor = page;
  }

  private pick(pages: number[]): void {
    this.picked.clear();
    for (const page of pages) this.picked.add(page);
    this.items.forEach((item, i) => item.setAttribute('aria-pressed', String(this.picked.has(i))));
    const n = this.picked.size;
    this.parts.bar.hidden = !n;
    this.parts.count.textContent = `${n}쪽 고름`;
    for (const button of this.parts.strip.querySelectorAll<HTMLButtonElement>('[data-act]')) {
      if (ON_PICKED.includes(button.dataset.act!)) button.disabled = !n;
    }
  }

  /** The picked pages, in order; the print sheet starts with them (S23). */
  get pages(): number[] {
    return [...this.picked].sort((a, b) => a - b);
  }

  /** Where new pages go: after the last picked page, or at the end. */
  private get after(): number {
    return this.picked.size ? Math.max(...this.picked) + 1 : this.sizes.length;
  }

  // ---------- tools ----------

  private act(name: string | undefined): void {
    const pages = this.pages;
    if (name === 'blank') {
      void this.addBlank(this.after);
    } else if (name === 'insert') {
      void this.pickFile(this.after);
    } else if (name === 'rotate') {
      void this.assemble({ op: 'rotate', pages }, pages);
    } else if (name === 'extract') {
      void this.extract(pages);
    } else if (name === 'delete') {
      if (pages.length === this.sizes.length) return showToast('문서에는 쪽이 하나는 남아 있어야 합니다');
      void this.assemble({ op: 'delete', pages }).then((done) => {
        if (done) showToast(`${pages.length}쪽을 지웠습니다`, this.undo);
      });
    }
  }

  /** Adds a blank page at `at`, the size of the page before it, and picks it; says whether it was added. 빈 칠판 쪽 of 발표 모드 adds its page here too. */
  addBlank(at: number): Promise<boolean> {
    return this.assemble({ op: 'blank', at }, [at]);
  }

  /** Asks the worker for a change of the pages, then picks `then` of the pages it leaves; says whether it was made. */
  private async assemble(edit: PageEdit, then: number[] = []): Promise<boolean> {
    const result = await this.request('assemble', { edit });
    if (!result) return false;
    this.edits.edited(result); // a change of the pages draws every page again, which drops the picks
    this.pick(then);
    return true;
  }

  /** Asks the worker for a change; a document that changed meanwhile drops the answer, and a failure says so. */
  private async request<K extends 'assemble' | 'insert'>(type: K, args: Calls[K]['args']): Promise<Calls[K]['result'] | null> {
    const doc = this.doc;
    const result = await this.worker.request(type, doc, args).catch(() => null);
    if (doc !== this.doc) return null;
    if (!result) showToast('쪽을 바꾸지 못했습니다');
    return result;
  }

  /** Saves the picked pages as a new PDF where the user says (S10 「새 PDF로 추출」). */
  private async extract(pages: number[]): Promise<void> {
    // the picker first, while the click still lets it open
    const stem = this.name().replace(/\.pdf$/i, '');
    const handle = await window.showSaveFilePicker({ suggestedName: `${stem}-추출.pdf`, types: PDF_TYPES }).catch(() => null);
    if (!handle) return;
    const bytes = await this.worker.request('extract', this.doc, { pages }).catch(() => null);
    if (!bytes) return showToast('새 PDF를 만들지 못했습니다');
    try {
      const file = await handle.createWritable();
      await file.write(bytes);
      await file.close();
    } catch {
      return showToast(`「${handle.name}」에 쓰지 못했습니다`);
    }
    showToast(`${pages.length}쪽을 「${handle.name}」에 저장했습니다`);
  }

  // ---------- another PDF ----------

  private async pickFile(at: number): Promise<void> {
    const [handle] = await window.showOpenFilePicker({ types: PDF_TYPES }).catch(() => []);
    if (handle) await this.insertFile(await handle.getFile(), at);
  }

  /** Puts the pages of `file` in at the place `at`, asking for its passwords when it has them. */
  private async insertFile(file: File, at: number): Promise<void> {
    const data = await file.arrayBuffer();
    const put = (password: string) => this.request('insert', { at, data, password });
    const result = await put('');
    if (result) this.inserted(file.name, at, result, put);
  }

  /** Shows what putting in a file did; a locked file asks for the password it needs (DESIGN 「쪽 관리」). */
  private inserted(name: string, at: number, result: Inserted, put: (password: string) => Promise<Inserted | null>): void {
    if (result.ok) {
      this.edits.edited(result);
      this.showNew(at, result.count);
      showToast(`${name}에서 ${result.count}쪽을 넣었습니다`, this.undo);
      return;
    }
    if (result.reason === 'broken') {
      showSheet({ icon: 'warn', title: `「${name}」를 넣을 수 없습니다`, text: '파일이 손상됐거나 PDF가 아닙니다.', actions: [{ label: '닫기' }] });
      return;
    }
    const owner = result.reason === 'denied';
    askPassword({
      icon: 'lock',
      title: owner ? `「${name}」은 글 복사가 막혀 있습니다` : `「${name}」에 암호가 걸려 있습니다`,
      text: owner ? '파일을 만든 사람이 막아 두어 이 파일의 쪽은 넣을 수 없습니다. 이 파일의 소유자 암호를 넣으면 넣을 수 있습니다.' : '이 파일의 쪽을 넣으려면 파일을 열 암호를 넣어 주세요.',
      label: owner ? '소유자 암호' : '열기 암호',
      submit: '넣기',
      check: async (password) => {
        const next = await put(password);
        // the same answer again is a password that does not fit; a file that opens but denies copying asks for its owner password next
        if (next && !next.ok && (next.reason === result.reason || (owner && next.reason === 'password'))) return false;
        if (next) this.inserted(name, at, next, put);
        return true;
      },
    });
  }

  /** Marks the pages just put in for a while (S12). */
  private showNew(at: number, count: number): void {
    const items = this.items.slice(at, at + count);
    for (const item of items) {
      item.classList.add('new');
      // after the picture: Thumbs draws each page into its item's first child
      item.append(Object.assign(document.createElement('span'), { className: 'badge', textContent: '새로 넣음' }));
    }
    setTimeout(() => {
      for (const item of items) {
        item.classList.remove('new');
        item.querySelector('.badge')?.remove();
      }
    }, NEW_MS);
  }

  // ---------- dragging ----------

  private dragStart(event: DragEvent): void {
    const item = (event.target as Element).closest<HTMLElement>('.thumb');
    if (!item || !event.dataTransfer) return;
    const page = Number(item.dataset.page);
    if (!this.picked.has(page)) this.pick([page]);
    event.dataTransfer.setData(PAGES_TYPE, this.pages.join());
    event.dataTransfer.effectAllowed = 'move';
  }

  /** What a drag carries: picked pages of the grid, or a file from the computer. */
  private static carries(event: DragEvent): 'pages' | 'file' | null {
    const types = event.dataTransfer?.types ?? [];
    return types.includes(PAGES_TYPE) ? 'pages' : types.includes('Files') ? 'file' : null;
  }

  private dragOver(event: DragEvent): void {
    const kind = Organizer.carries(event);
    if (!kind || !this.sizes.length) return;
    // the window opens a dropped file in place of the document; here it goes in
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer!.dropEffect = kind === 'pages' ? 'move' : 'copy';
    this.showPlace(this.placeAt(event.clientX, event.clientY), kind === 'file');
  }

  private drop(event: DragEvent): void {
    const kind = Organizer.carries(event);
    const place = this.place;
    this.showPlace(null);
    if (!kind || !place) return;
    event.preventDefault();
    event.stopPropagation();
    const at = place.page + (place.after ? 1 : 0);
    if (kind === 'pages') {
      const pages = this.pages;
      const to = at - pages.filter((page) => page < at).length;
      void this.assemble({ op: 'move', pages, to: at }, pages.map((_, k) => to + k));
      return;
    }
    const files = event.dataTransfer!.files;
    if (files.length > 1) showToast('PDF는 한 번에 하나씩 넣어 주세요');
    else if (files.length) void this.insertFile(files[0], at);
  }

  /** The side of the page nearest to a point of the window: the row first, then the page in it. */
  private placeAt(x: number, y: number): Place {
    let best = { page: 0, after: false, dy: Infinity, dx: Infinity };
    this.items.forEach((item, page) => {
      const r = item.getBoundingClientRect();
      const dy = Math.max(r.top - y, y - r.bottom, 0);
      const dx = Math.max(r.left - x, x - r.right, 0);
      if (dy < best.dy || (dy === best.dy && dx < best.dx)) best = { page, after: x > r.left + r.width / 2, dy, dx };
    });
    return { page: best.page, after: best.after };
  }

  /** Shows the line where a drag would drop, and for a file what it would do (S11); null takes them away. */
  private showPlace(place: Place | null, file = false): void {
    this.place = place;
    const { hint } = this.parts;
    hint.hidden = !place || !file;
    if (!place) return this.line.remove();
    this.line.classList.toggle('after', place.after);
    this.items[place.page].append(this.line);
    const at = place.page + (place.after ? 1 : 0);
    hint.textContent = at ? `${at}쪽 뒤에 넣습니다` : '1쪽 앞에 넣습니다';
  }
}
