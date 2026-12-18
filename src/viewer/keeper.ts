// Keeps the changes not saved yet in this browser (임시 보관, DESIGN 「저장 전
// 변경의 임시 보관」): a while after the last change, and when the window is
// hidden, the worker saves a copy with the file's passwords, which goes into
// IndexedDB under the fingerprint of the file the document was opened from.
// Opening that file again offers to bring the changes back. A document with
// nothing to save has nothing kept.
import { dropDraft, keepDraft, type Draft } from '../shared/kept.ts';
import { showSheet } from './dom.ts';
import { ago } from './save.ts';
import type { PdfWorker } from './worker-client.ts';

/** How long after the last change the document is kept, in milliseconds. */
const AFTER = 10_000;

export class Keeper {
  private readonly worker: PdfWorker;
  /** Whether changes are kept at all (환경 설정 S31). */
  private readonly on: () => boolean;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  /** The fingerprint of its file, and its name. */
  private id = '';
  private name = '';
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | 0 = 0;
  /** When the document was last kept, 0 for not since it was last saved. */
  keptAt = 0;

  constructor(worker: PdfWorker, on: () => boolean) {
    this.worker = worker;
    this.on = on;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.timer) void this.keep();
    });
  }

  /** `keptAt` for a document brought back from what was kept. */
  show(doc: number, id: string, name: string, keptAt = 0): void {
    this.clear();
    Object.assign(this, { doc, id, name, keptAt });
  }

  clear(): void {
    this.stop();
    Object.assign(this, { doc: 0, id: '', dirty: false, keptAt: 0 });
  }

  /** After a save the document now goes by: what was kept for its old file goes, and later changes are kept for the new one. */
  moved(id: string, name: string): void {
    if (id !== this.id) this.forget();
    Object.assign(this, { id, name });
  }

  /** Hears of every new history: a document with changes is kept a while after the last one, and one without loses what was kept. */
  changed(dirty: boolean): void {
    if (!this.doc) return;
    this.dirty = dirty;
    this.stop();
    if (!dirty) this.forget();
    else if (this.on()) this.timer = setTimeout(() => void this.keep(), AFTER);
  }

  /** Lets go of what was kept, as when the changes are thrown away. */
  drop(): void {
    this.stop();
    this.forget();
  }

  private async keep(): Promise<void> {
    this.stop();
    const { doc, id, name } = this;
    const data = await this.worker.request('snapshot', doc, {}).catch(() => null);
    if (!data || doc !== this.doc || id !== this.id) return;
    const keptAt = Date.now();
    await keepDraft({ id, name, keptAt, size: data.byteLength, data: data.buffer }).catch(() => {});
    if (doc !== this.doc || id !== this.id) return;
    this.keptAt = keptAt;
    // saved or undone meanwhile: what was just kept is not wanted
    if (!this.dirty) this.drop();
  }

  private stop(): void {
    clearTimeout(this.timer);
    this.timer = 0;
  }

  /** Deletes what was kept for the document's file. */
  private forget(): void {
    if (this.keptAt) void dropDraft(this.id).catch(() => {});
    this.keptAt = 0;
  }
}

/**
 * Asks whether to bring back the changes kept for a file being opened, a
 * sheet the mockup leaves out, in the look of S18. Settles 'restore', 'drop'
 * once they are thrown away, or null for opening nothing, which keeps them.
 */
export function askRestore(name: string, draft: Draft): Promise<'restore' | 'drop' | null> {
  return new Promise((resolve) =>
    showSheet({
      icon: 'save',
      title: '저장하지 않은 변경이 남아 있습니다',
      text: `「${name}」를 고친 내용이 이 브라우저에 임시로 보관돼 있습니다(${ago(draft.keptAt, Date.now())}). 되살릴까요?`,
      actions: [
        { label: '되살리기', main: true, run: () => resolve('restore') },
        {
          label: '버리기',
          look: 'danger',
          run: () => {
            void dropDraft(draft.id).catch(() => {});
            resolve('drop');
          },
        },
        { label: '취소', run: () => resolve(null) },
      ],
    }),
  );
}
