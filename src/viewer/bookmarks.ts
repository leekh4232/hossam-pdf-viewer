// 내 북마크 (mockup S4): pages marked in this browser, not in the file, so a
// locked document has them too (DESIGN 「북마크」). A bookmark holds its page's
// object number, so it follows the page when pages move, and hides while its
// page is deleted; it is kept by page number under the fingerprint of the
// file. A double click renames one, and dragging puts the list in order.
import { bookmarksOf, keepBookmarks } from '../shared/kept.ts';
import { icon } from './dom.ts';
import type { PdfWorker } from './worker-client.ts';

type Mark = { ref: number; title: string };

export class Bookmarks {
  private readonly worker: PdfWorker;
  private readonly list: HTMLElement;
  private readonly go: (page: number) => void;
  /** The name a new bookmark of a page gets: its part of the outline, else ''. */
  private readonly titleAt: (page: number) => string;
  /** Hears of the pages bookmarked, for the ribbons on the small pages (S1). */
  private readonly onChange: (pages: number[]) => void;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  /** The fingerprint of the document's file, and its name. */
  private id = '';
  private name = '';
  private marks: Mark[] = [];
  /** Each page's object number, in page order. */
  private refs: number[] = [];
  /** The page being read. */
  private page = 0;
  /** The bookmark being dragged, by its place in `marks`; -1 for none. */
  private dragged = -1;

  constructor(worker: PdfWorker, list: HTMLElement, go: (page: number) => void, titleAt: (page: number) => string, onChange: (pages: number[]) => void) {
    this.worker = worker;
    this.list = list;
    this.go = go;
    this.titleAt = titleAt;
    this.onChange = onChange;
    list.addEventListener('click', (event) => {
      const target = event.target as Element;
      const li = target.closest<HTMLElement>('li');
      if (!li) return;
      if (li.classList.contains('add')) this.add();
      else if (target.closest('.del')) this.remove(Number(li.dataset.i));
      else if (target.closest('.go')) this.go(Number(li.dataset.page));
    });
    list.addEventListener('dblclick', (event) => {
      const li = (event.target as Element).closest<HTMLElement>('li[data-i]');
      if (li && !(event.target as Element).closest('.del')) this.rename(li);
    });
    list.addEventListener('dragstart', (event) => {
      const li = (event.target as Element).closest<HTMLElement>('li[data-i]');
      if (!li || !event.dataTransfer) return;
      this.dragged = Number(li.dataset.i);
      event.dataTransfer.effectAllowed = 'move';
    });
    list.addEventListener('dragover', (event) => {
      if (this.dragged < 0) return;
      event.preventDefault();
      this.over((event.target as Element).closest('li'));
    });
    list.addEventListener('drop', (event) => {
      const li = (event.target as Element).closest<HTMLElement>('li');
      if (this.dragged < 0 || !li) return;
      event.preventDefault();
      // before the row it is dropped on; on 「이 쪽에 북마크 추가」, last
      const target = li.dataset.i === undefined ? undefined : this.marks[Number(li.dataset.i)];
      const [mark] = this.marks.splice(this.dragged, 1);
      const at = target === undefined ? this.marks.length : target === mark ? this.dragged : this.marks.indexOf(target);
      this.marks.splice(at, 0, mark);
      this.changed();
    });
    list.addEventListener('dragend', () => {
      this.dragged = -1;
      this.over(null);
    });
  }

  async show(doc: number, id: string, name: string): Promise<void> {
    this.clear();
    Object.assign(this, { doc, id, name });
    const [refs, saved] = await Promise.all([this.worker.request('pageRefs', doc, {}).catch(() => []), bookmarksOf(id).catch(() => [])]);
    if (doc !== this.doc) return;
    this.refs = refs;
    this.marks = saved.filter(({ page }) => page < refs.length).map(({ page, title }) => ({ ref: refs[page], title }));
    this.paint();
  }

  clear(): void {
    Object.assign(this, { doc: 0, id: '', marks: [], refs: [], page: 0 });
    this.paint();
  }

  /** After a change of the pages, or one taken back: each bookmark goes with its page. */
  async repaged(): Promise<void> {
    const doc = this.doc;
    const refs = await this.worker.request('pageRefs', doc, {}).catch(() => null);
    if (!refs || doc !== this.doc) return;
    this.refs = refs;
    if (this.marks.length) this.changed();
  }

  /** After a save the document now goes by: its bookmarks go with the new file, and leave the old one when it was written over. */
  moved(id: string, name: string, inPlace: boolean): void {
    if (inPlace && id !== this.id) void keepBookmarks(this.id, this.name, []).catch(() => {});
    Object.assign(this, { id, name });
    if (this.marks.length) this.keep();
  }

  /** Marks the bookmarks of the page being read. */
  mark(page: number): void {
    this.page = page;
    for (const li of this.list.querySelectorAll<HTMLElement>('li[data-page]')) li.classList.toggle('on', Number(li.dataset.page) === page);
  }

  /** The bookmarks whose pages the document has, with their place in `marks` and their page. */
  private shown(): { mark: Mark; i: number; page: number }[] {
    return this.marks.flatMap((mark, i) => {
      const page = this.refs.indexOf(mark.ref);
      return page < 0 ? [] : [{ mark, i, page }];
    });
  }

  private paint(): void {
    const shown = this.shown();
    const rows = shown.map(({ mark, i, page }) => {
      const li = Object.assign(document.createElement('li'), { draggable: true });
      li.dataset.i = String(i);
      li.dataset.page = String(page);
      li.classList.toggle('on', page === this.page);
      const go = Object.assign(document.createElement('button'), { type: 'button', className: 'go', title: mark.title });
      const two = Object.assign(document.createElement('span'), { className: 'two' });
      two.append(Object.assign(document.createElement('span'), { className: 't', textContent: mark.title }), Object.assign(document.createElement('small'), { textContent: `${page + 1}쪽` }));
      go.append(icon('bookmark', 'sm'), two);
      const del = Object.assign(document.createElement('button'), { type: 'button', className: 'ibtn del', title: '북마크 지우기' });
      del.setAttribute('aria-label', `「${mark.title}」 북마크 지우기`);
      del.append(icon('x', 'sm'));
      li.append(go, del);
      return li;
    });
    const add = Object.assign(document.createElement('li'), { className: 'add' });
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'go' });
    button.append(icon('plus', 'sm'), Object.assign(document.createElement('span'), { className: 't', textContent: '이 쪽에 북마크 추가' }));
    add.append(button);
    this.list.replaceChildren(...rows, add);
    this.onChange(shown.map(({ page }) => page));
  }

  /** 이 쪽에 북마크 추가: the page being read gets a bookmark, named after its part of the outline; a page has one at most. */
  private add(): void {
    const ref = this.refs[this.page];
    if (ref === undefined || this.marks.some((mark) => mark.ref === ref)) return;
    this.marks.push({ ref, title: this.titleAt(this.page) || `${this.page + 1}쪽` });
    this.changed();
  }

  private remove(i: number): void {
    this.marks.splice(i, 1);
    this.changed();
  }

  /** Puts a box for the name in place of the row; Enter or leaving it keeps the name, Escape keeps the old one. */
  private rename(li: HTMLElement): void {
    const mark = this.marks[Number(li.dataset.i)];
    const input = Object.assign(document.createElement('input'), { className: 'rename', value: mark.title, spellcheck: false });
    input.setAttribute('aria-label', '북마크 이름');
    let keep = true;
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      keep = event.key === 'Enter';
      input.blur();
    });
    input.addEventListener('blur', () => {
      const title = input.value.trim();
      if (keep && title) mark.title = title;
      this.changed();
    });
    li.querySelector('.go')!.replaceWith(input);
    li.draggable = false;
    input.select();
  }

  private changed(): void {
    this.paint();
    this.keep();
  }

  /** Keeps the bookmarks by page number, as object numbers change when the file is saved. */
  private keep(): void {
    const marks = this.shown().map(({ mark, page }) => ({ page, title: mark.title }));
    if (this.id) void keepBookmarks(this.id, this.name, marks).catch(() => {});
  }

  /** Shows where a dragged bookmark would go: before `li`. */
  private over(li: Element | null): void {
    for (const row of this.list.querySelectorAll('.over')) row.classList.remove('over');
    li?.classList.add('over');
  }
}
