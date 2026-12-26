// Find in the document (mockup S21). The box takes the find button's place in
// the toolbar, the matches fill the sidebar with the words around them, and
// each gets a mark on its page. Pages are searched one at a time from the
// page being read, so the nearest match shows first.
import type { FindHit, Rect } from '../shared/protocol.ts';
import type { PageView } from './pages.ts';
import type { PdfWorker } from './worker-client.ts';

/** Typing has to pause this long before a search starts. */
const WAIT_MS = 250;
/** A search stops after this many matches; a longer list is of no use. */
const MAX_HITS = 1000;

type Hit = { page: number; rect: Rect; mark: HTMLElement; row: HTMLLIElement };
type FindParts = {
  button: HTMLElement;
  box: HTMLElement;
  input: HTMLInputElement;
  status: HTMLElement;
  list: HTMLElement;
  matchCase: HTMLElement;
  wholeWord: HTMLElement;
};

export class Find {
  private readonly view: PageView;
  private readonly worker: PdfWorker;
  private readonly parts: FindParts;
  private readonly onToggle: (open: boolean) => void;
  /** The matches in page order. */
  private hits: Hit[] = [];
  private current: Hit | null = null;
  /** Bumped by every search and by closing, so an older search stops. */
  private searches = 0;
  /** A search waiting for typing to pause, 0 for none. */
  private timer: ReturnType<typeof setTimeout> | 0 = 0;

  constructor(view: PageView, worker: PdfWorker, parts: FindParts, onToggle: (open: boolean) => void) {
    this.view = view;
    this.worker = worker;
    this.parts = parts;
    this.onToggle = onToggle;
    parts.button.addEventListener('click', () => this.open());
    parts.input.addEventListener('input', () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.search(), WAIT_MS);
    });
    parts.input.addEventListener('keydown', (event) => this.key(event));
    parts.list.addEventListener('click', (event) => {
      const row = (event.target as Element).closest('li');
      const hit = this.hits.find((h) => h.row === row);
      if (hit) this.go(hit);
    });
    for (const option of [parts.matchCase, parts.wholeWord]) {
      option.addEventListener('click', () => {
        const on = !isOn(option);
        option.setAttribute('aria-pressed', String(on));
        option.lastElementChild!.textContent = on ? '켬' : '끔';
        void this.search();
      });
    }
  }

  get isOpen(): boolean {
    return !this.parts.box.hidden;
  }

  open(): void {
    const { button, box, input } = this.parts;
    if (!this.isOpen) {
      button.hidden = true;
      box.hidden = false;
      this.onToggle(true);
      if (input.value) void this.search();
    }
    input.focus();
    input.select();
  }

  close(): void {
    if (!this.isOpen) return;
    this.parts.box.hidden = true;
    this.parts.button.hidden = false;
    this.reset();
    this.parts.status.textContent = '';
    this.onToggle(false);
  }

  private key(event: KeyboardEvent): void {
    if (event.isComposing) return; // the key ends a Korean letter being put together
    if (event.key === 'Escape') {
      event.preventDefault(); // a search box would empty itself
      this.close();
      this.parts.button.focus();
    } else if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (this.timer) void this.search();
      else this.step(event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey) ? -1 : 1);
    }
  }

  private async search(): Promise<void> {
    const run = this.reset();
    const { input, status } = this.parts;
    const needle = input.value;
    const label = `“${needle}”`;
    if (!needle.trim()) {
      status.textContent = '';
      return;
    }
    const { doc, count } = this.view;
    const start = this.view.page;
    const options = { matchCase: isOn(this.parts.matchCase), wholeWord: isOn(this.parts.wholeWord) };
    let searched = 0;
    for (; searched < count && this.hits.length < MAX_HITS; searched++) {
      status.textContent = `${label} 찾는 중 · ${this.hits.length}곳`;
      const page = (start + searched) % count;
      // a page whose text cannot be read is passed over
      const found = await this.worker.request('find', doc, { page, needle, options }).catch((): FindHit[] => []);
      if (run !== this.searches) return;
      this.add(page, found);
    }
    const n = this.hits.length;
    status.textContent = searched < count ? `${label} ${n}곳에서 멈춤(너무 많음)` : n ? `${label} ${n}곳 찾음` : `${label} 찾은 곳 없음`;
  }

  /** Adds a page's matches to the list and the page, keeping the list in page order. */
  private add(page: number, found: FindHit[]): void {
    if (!found.length) return;
    const added = found.map(({ rect, before, match, after }): Hit => {
      const mark = this.view.mark(page, 'finds', rect);
      mark.className = 'findhit';
      const words = document.createElement('small');
      words.append(before, Object.assign(document.createElement('b'), { textContent: match }), after);
      const go = Object.assign(document.createElement('button'), { type: 'button', className: 'two', textContent: `${page + 1}쪽` });
      go.append(words);
      const row = document.createElement('li');
      row.append(go);
      return { page, rect, mark, row };
    });
    const at = this.hits.findIndex((hit) => hit.page > page);
    const next = at < 0 ? null : this.hits[at].row;
    for (const hit of added) this.parts.list.insertBefore(hit.row, next);
    this.hits.splice(at < 0 ? this.hits.length : at, 0, ...added);
    if (!this.current) this.go(added[0]);
  }

  /** Stops the search under way and takes its matches away; gives the number of the next search. */
  private reset(): number {
    clearTimeout(this.timer);
    this.timer = 0;
    for (const hit of this.hits) hit.mark.remove();
    this.hits = [];
    this.current = null;
    this.parts.list.replaceChildren();
    return ++this.searches;
  }

  private go(hit: Hit): void {
    this.current?.mark.classList.remove('cur');
    this.current?.row.classList.remove('on');
    this.current = hit;
    hit.mark.classList.add('cur');
    hit.row.classList.add('on');
    hit.row.scrollIntoView({ block: 'nearest' });
    this.view.reveal(hit.page, hit.rect);
  }

  /** The next match (`dir` 1) or the one before, going round at the ends. */
  private step(dir: 1 | -1): void {
    if (!this.current) return;
    const n = this.hits.length;
    this.go(this.hits[(this.hits.indexOf(this.current) + dir + n) % n]);
  }
}

const isOn = (option: HTMLElement) => option.getAttribute('aria-pressed') === 'true';
