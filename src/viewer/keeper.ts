// Keeps the changes not saved yet in this browser (임시 보관, DESIGN 「저장 전
// 변경의 임시 보관」): a while after the last change, and when the window is
// hidden, the worker saves a copy with the file's passwords, which goes into
// IndexedDB under the fingerprint of the file the document was opened from,
// apart from what another window with the same file keeps.
// Opening that file again offers to bring the changes back. A document with
// nothing to save has nothing kept.
import { dropDraft, keepDraft, type Draft, type DraftPages } from '../shared/kept.ts';
import { showSheet, showToast } from './dom.ts';
import { ago, type Target } from './save.ts';
import type { PdfWorker } from './worker-client.ts';

/** How long after the last change the document is kept, in milliseconds. */
const AFTER = 10_000;
/** How long changes made one after another wait to be kept at the most. */
const LATEST = 60_000;
/** This window, in the ids of what it keeps. */
const WINDOW = crypto.randomUUID();
// held as long as the window is open, which tells what it keeps from what a closed one left
void navigator.locks.request(WINDOW, () => new Promise(() => {}));
/** The document's file, as what is kept tells it. */
type Filed = Pick<Target, 'id' | 'name' | 'url' | 'handle'>;

export class Keeper {
  private readonly worker: PdfWorker;
  /** Whether changes are kept at all (환경 설정 S31). */
  private readonly on: () => boolean;
  /** Settles once what is being typed is a change of the document. */
  private readonly settled: () => Promise<void>;
  /** How the document's pages, by their object numbers, go with those of its file. */
  private readonly pagesOf: (refs: number[]) => DraftPages;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  private file: Filed | null = null;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | 0 = 0;
  /** When the changes waiting to be kept are at the latest, 0 for none waiting. */
  private due = 0;
  /** What was kept of the document, by this window or by the one it was brought back from; null for nothing since it was last saved. */
  private kept: Pick<Draft, 'id' | 'keptAt'> | null = null;
  /** Whether keeping it failed, which is said once. */
  private failed = false;

  constructor(worker: PdfWorker, on: () => boolean, settled: () => Promise<void>, pagesOf: (refs: number[]) => DraftPages) {
    this.worker = worker;
    this.on = on;
    this.settled = settled;
    this.pagesOf = pagesOf;
    document.addEventListener('visibilitychange', async () => {
      if (!document.hidden) return;
      await this.settled();
      if (this.timer) void this.keep();
    });
  }

  /** `kept` for a document brought back from what was kept. */
  show(doc: number, file: Filed, kept: Keeper['kept'] = null): void {
    this.clear();
    Object.assign(this, { doc, file: { ...file }, kept });
  }

  /** When the document was last kept, 0 for not since it was last saved. */
  get keptAt(): number {
    return this.kept?.keptAt ?? 0;
  }

  clear(): void {
    this.stop();
    Object.assign(this, { doc: 0, file: null, dirty: false, kept: null, failed: false });
  }

  /** After a save the document now goes by: what was kept for its old file goes, and later changes are kept for the new one. */
  moved(file: Filed): void {
    if (file.id !== this.file?.id) this.forget();
    this.file = { ...file };
  }

  /** Hears of every new history: a document with changes is kept a while after the last one, or after LATEST while they go on, and one without loses what was kept. */
  changed(dirty: boolean): void {
    if (!this.doc) return;
    this.dirty = dirty;
    if (!dirty) return this.drop();
    clearTimeout(this.timer);
    if (!this.on()) return this.stop();
    this.due ||= Date.now() + LATEST;
    this.timer = setTimeout(() => void this.keep(), Math.min(AFTER, this.due - Date.now()));
  }

  /** Lets go of what was kept, as when the changes are thrown away. */
  drop(): void {
    this.stop();
    this.forget();
  }

  private async keep(): Promise<void> {
    this.stop();
    const { doc, file } = this;
    if (!file) return;
    const { id, name, url, handle } = file;
    // asked for together, so that no change comes between them
    const [data, refs] = await Promise.all([this.worker.request('snapshot', doc, {}), this.worker.request('pageRefs', doc, {})]).catch(() => []);
    if (!data || !refs || doc !== this.doc || id !== this.file?.id) return;
    const kept = { id: `${id} ${WINDOW}`, keptAt: Date.now() };
    try {
      await keepDraft({ ...kept, name, url: url ?? undefined, handle: handle ?? undefined, size: data.byteLength, data: data.buffer, pages: this.pagesOf(refs) });
    } catch {
      // as when the disk is full
      if (doc === this.doc && !this.failed) showToast('변경을 이 브라우저에 임시로 보관하지 못했습니다. 문서를 저장해 주세요');
      this.failed = true;
      return;
    }
    if (doc !== this.doc || id !== this.file?.id) return;
    // what the document was brought back from is in what was just kept
    if (this.kept && this.kept.id !== kept.id) this.forget();
    this.kept = kept;
    // saved or undone meanwhile: what was just kept is not wanted
    if (!this.dirty) this.drop();
  }

  private stop(): void {
    clearTimeout(this.timer);
    this.timer = this.due = 0;
  }

  /** Deletes what was kept for the document's file. */
  private forget(): void {
    if (this.kept) void dropDraft(this.kept.id, this.kept.keptAt).catch(() => {});
    this.kept = null;
  }
}

/**
 * Asks whether to bring back the changes kept for a file being opened, a
 * sheet the mockup leaves out, in the look of S18. `changed` for a file that
 * holds something else since they were made. Settles 'restore', 'file' for
 * opening the file as it is, once they are thrown away or, for a changed file,
 * with them still kept, or null for opening nothing, which keeps them.
 */
export function askRestore(draft: Draft, changed: boolean): Promise<'restore' | 'file' | null> {
  const kept = `「${draft.name}」 파일을 고친 내용이 이 브라우저에 임시로 보관돼 있습니다(${ago(draft.keptAt, Date.now())}).`;
  return new Promise((resolve) =>
    showSheet({
      icon: 'save',
      title: '저장하지 않은 변경이 남아 있습니다',
      text: changed ? `${kept} 그 뒤에 파일의 내용이 바뀌어, 되살린 문서에는 파일에 새로 저장된 내용이 없습니다. 되살린 뒤 다른 이름으로 저장하면 둘 다 남습니다.` : `${kept} 되살릴까요?`,
      actions: [
        { label: '되살리기', main: true, run: () => resolve('restore') },
        ...(changed ? [{ label: '보관해 두고 지금 파일 열기', run: () => resolve('file') }] : []),
        {
          label: '버리기',
          look: 'danger' as const,
          run: () => {
            void dropDraft(draft.id, draft.keptAt).catch(() => {});
            resolve('file');
          },
        },
        { label: '취소', run: () => resolve(null) },
      ],
    }),
  );
}
