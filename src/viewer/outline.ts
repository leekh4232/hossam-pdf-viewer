// The document's outline in the sidebar (mockup S3). An entry with entries
// under it opens and closes; the entry for the part being read is marked, or
// its closed parent while it is hidden.
import type { OutlineNode } from '../shared/protocol.ts';
import { icon } from './dom.ts';

type Row = { node: OutlineNode; parent: Row | null; li: HTMLLIElement; toggle: HTMLButtonElement | null; open: boolean };

export class Outline {
  private readonly list: HTMLElement;
  private readonly none: HTMLElement;
  /** Every entry, in document order: a parent comes before its children. */
  private rows: Row[] = [];
  private marked: Row | null = null;
  private page = -1;

  constructor(list: HTMLElement, none: HTMLElement, go: (node: OutlineNode) => void) {
    this.list = list;
    this.none = none;
    list.addEventListener('click', (event) => {
      const target = event.target as Element;
      const li = target.closest('li');
      const row = this.rows.find((r) => r.li === li);
      if (!row) return;
      if (target.closest('.tw')) {
        row.open = !row.open;
        this.refresh();
      } else {
        go(row.node);
      }
    });
  }

  show(nodes: OutlineNode[]): void {
    this.clear();
    const add = (node: OutlineNode, parent: Row | null, depth: number) => {
      const li = document.createElement('li');
      li.style.setProperty('--depth', String(depth));
      if (depth >= 2) li.className = 'deep';
      let toggle: HTMLButtonElement | null = null;
      if (node.children.length) {
        toggle = Object.assign(document.createElement('button'), { type: 'button', className: 'tw' });
        toggle.setAttribute('aria-label', '아래 항목');
        toggle.append(icon('chev', 'sm'));
      }
      const go = Object.assign(document.createElement('button'), { type: 'button', className: 'go' });
      go.append(
        Object.assign(document.createElement('span'), { className: 't', textContent: node.title, title: node.title }),
        Object.assign(document.createElement('span'), { className: 'n', textContent: node.target ? String(node.target.page + 1) : '' }),
      );
      li.append(toggle ?? Object.assign(document.createElement('span'), { className: 'tw' }), go);
      const row: Row = { node, parent, li, toggle, open: node.open };
      this.rows.push(row);
      for (const child of node.children) add(child, row, depth + 1);
    };
    for (const node of nodes) add(node, null, 0);
    this.list.replaceChildren(...this.rows.map((row) => row.li));
    this.none.hidden = this.rows.length > 0;
    this.refresh();
  }

  clear(): void {
    this.rows = [];
    this.marked = null;
    this.list.replaceChildren();
    this.none.hidden = true;
  }

  /** Marks the entry for page `page`, the page being read. */
  mark(page: number): void {
    if (page === this.page) return;
    this.page = page;
    this.paint();
  }

  private refresh(): void {
    for (const row of this.rows) {
      row.li.hidden = row.parent !== null && (!row.parent.open || row.parent.li.hidden);
      row.toggle?.setAttribute('aria-expanded', String(row.open));
    }
    this.paint();
  }

  /** The title of the part page `page` is in, which a new bookmark of it is named after; '' for none. */
  titleAt(page: number): string {
    return this.entryAt(page)?.node.title ?? '';
  }

  /** The last entry that starts at or before page `page`. */
  private entryAt(page: number): Row | undefined {
    return this.rows.findLast((r) => r.node.target !== null && r.node.target.page <= page);
  }

  /** The entry of the page being read, or its closest shown parent. */
  private paint(): void {
    let row = this.entryAt(this.page) ?? null;
    while (row?.li.hidden) row = row.parent;
    if (row === this.marked) return;
    this.marked?.li.classList.remove('on');
    row?.li.classList.add('on');
    this.marked = row;
  }
}
