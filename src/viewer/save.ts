// Saving (mockup S18–S20, S24): over the file the document came from, as
// another file (다른 이름으로 저장), the passwords the next save puts on (암호와
// 권한), and what to do with changes when the document gives way to another.
// The worker saves a copy of the document and the viewer writes it; once
// written, the worker takes it as the file, so the history counts from it and
// the document goes by that file (DESIGN 「저장 흐름」). File pickers and
// permission requests open before the slow save, while the press that asked
// for them still lets them; the picker of a new file opens once the bytes are
// made, as picking a file that is there empties it at once.
import { fingerprint } from '../shared/kept.ts';
import { andMark, objectMark } from '../shared/korean.ts';
import type { FileLock, Grant, Lock, Locks, Security, Unsaved } from '../shared/protocol.ts';
import type { Settings } from '../shared/settings.ts';
import { decode, sourceKind } from '../shared/source.ts';
import type { Permissions } from './access.ts';
import { choice, errorLine, formRow, icon, isOn, PDF_TYPES, recheck, sayError, showSheet, showToast, textBox, toggle } from './dom.ts';
import type { Edits } from './edits.ts';
import type { PdfWorker } from './worker-client.ts';

/** The document's file: where a save in place goes. */
export type Target = {
  name: string;
  /** The file to write to; null until there is one. */
  handle: FileSystemFileHandle | null;
  /** The address it was opened from. */
  url: string | null;
  /** The size of its file in bytes. */
  size: number;
  /** The fingerprint of its file, as it was opened or last saved. */
  id: string;
};

/** What a save the document now goes by did. `inPlace`: it wrote over the document's own file; `refs`: the object numbers of the pages it wrote. */
export type Saved = Target & { lock: FileLock; inPlace: boolean; refs: number[] };

/** The bytes of a save to be written, and the object numbers of its pages. */
type Made = { bytes: Uint8Array<ArrayBuffer>; refs: number[] };

/** What 다른 이름으로 저장 was filled with, kept while 암호와 권한 opens from it. */
type AsForm = { name: string; place: Settings['saveTo']; flatten: boolean };

/** The copy 파일 크기 줄이기 made, which 다른 이름으로 저장 writes as it is: its bytes, and what the sheet says of it. */
export type Smaller = { bytes: Uint8Array<ArrayBuffer>; text: string };

/** What a new lock grants first (S24): printing at high resolution, notes and forms. */
const FIRST_GRANTS: Grant[] = ['print', 'print-hq', 'annotate', 'form'];
/** What each choice of 인쇄 grants. */
const PRINTS: Record<string, Grant[]> = { hq: ['print', 'print-hq'], low: ['print'], no: [] };
/** The switches of 허용할 기능, in the mockup's order; printing has its own list. */
const SWITCHES: [Grant, string][] = [
  ['copy', '글·그림 복사'],
  ['annotate', '메모·주석 달기'],
  ['form', '양식 채우기'],
  ['assemble', '쪽 추가·삭제·회전'],
  ['edit', '내용 수정'],
];
/** What the steps of the history are called in the sheet before closing (S18), and how they are counted. */
const STEPS: [ops: string[], name: string, unit: string][] = [
  [['note', 'text'], '메모', '개'],
  [['Highlight'], '강조', '개'],
  [['Underline'], '밑줄', '개'],
  [['StrikeOut'], '취소선', '개'],
  [['shape'], '도형', '개'],
  [['ink'], '펜 판서', '획'],
  [['erase'], '지우개', '번'],
  [['image'], '그림', '개'],
  [['move', 'color', 'width', 'contents', 'delete', 'turn'], '고침', '번'],
  [['field', 'toggle'], '양식', '칸'],
  [['pages'], '쪽 변경', '번'],
];

export class Saver {
  private readonly worker: PdfWorker;
  private readonly edits: Edits;
  private readonly permissions: Permissions;
  private readonly target: () => Target | null;
  private readonly onSaved: (saved: Saved) => void;
  private readonly settings: () => Settings;
  /** Reads the file at a file:// address. */
  private readonly readUrl: (url: string) => Promise<ArrayBuffer>;
  /** Settles when the save being written, and those waiting for it, are done. */
  private saves: Promise<unknown> = Promise.resolve();
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  /** The document whose electronic signature the user let go of, or a save here undid already. */
  private unsigned = 0;

  /** `target` gives the document's file; `onSaved` hears of every save the document now goes by. */
  constructor(worker: PdfWorker, edits: Edits, permissions: Permissions, target: () => Target | null, onSaved: (saved: Saved) => void, settings: () => Settings, readUrl: (url: string) => Promise<ArrayBuffer>) {
    this.worker = worker;
    this.edits = edits;
    this.permissions = permissions;
    this.target = target;
    this.onSaved = onSaved;
    this.settings = settings;
    this.readUrl = readUrl;
  }

  show(doc: number): void {
    this.doc = doc;
  }

  /**
   * ⌘S and the 「저장」 button: writes the document over its file, or asks
   * where to when it has none it can write (S19, S20). Settles true once saved.
   */
  async save(): Promise<boolean> {
    const target = this.target();
    if (!target) return false;
    const unsaved = await this.unsaved();
    if (unsaved && !hasChanges(unsaved)) {
      showToast('저장할 변경이 없습니다');
      return false;
    }
    const source = target.url && sourceKind(target.url);
    if ((target.handle || source === 'file') && unsaved?.signed && this.unsigned !== this.doc) return this.askSigned(target.name);
    if (target.handle) return this.overwrite(target.handle, target.url);
    if (target.url && source === 'file') return this.askFile(target, target.url);
    // a document from the web, or dropped without its file, has no file of its own the browser lets the viewer write
    showToast(`${source === 'web' ? '웹에서 연 문서는 원래 자리에 저장할 수 없어' : '브라우저가 이 문서의 원래 파일을 알려 주지 않아'} 사본으로 저장합니다`);
    return this.saveAs();
  }

  /** A document signed electronically: a save writes the whole file anew, and the signature no longer fits it. */
  private askSigned(name: string): Promise<boolean> {
    const { doc } = this;
    return new Promise((resolve) =>
      showSheet({
        title: '전자 서명이 든 문서입니다',
        text: `「${name}」 파일에 저장하면 전자 서명이 깨져 더는 확인되지 않습니다. 다른 이름으로 저장하면 서명된 원본은 그대로 남습니다.`,
        actions: [
          {
            label: '원본에 저장',
            look: 'danger',
            apart: true,
            run: async () => {
              this.unsigned = doc;
              resolve(await this.save());
            },
          },
          { label: '취소', run: () => resolve(false) },
          { label: '다른 이름으로 저장', main: true, run: () => void this.saveAs().then(resolve) },
        ],
      }),
    );
  }

  /** Says the document's own file cannot be written, with the way to a copy. */
  private cannotWrite(name: string): false {
    showToast(`「${name}」에 쓸 수 없어 저장하지 못했습니다. 고친 내용은 그대로 있습니다`, { label: '다른 이름으로 저장', run: () => void this.saveAs() });
    return false;
  }

  /** Runs `save` once the saves before it are done: the worker takes the bytes written as those of the last save it made. */
  private alone<T>(save: () => Promise<T>): Promise<T> {
    const done = this.saves.then(save);
    this.saves = done.catch(() => {});
    return done;
  }

  /**
   * Writes the document over `handle`, asking first to write it when the
   * browser has not let it yet, and what to do when the file is not what the
   * document was opened from, unless `anyway`.
   */
  private async overwrite(handle: FileSystemFileHandle, url: string | null, anyway = false): Promise<boolean> {
    const { doc } = this;
    // a request long after the press that asked for the save throws
    const allowed = async () => (await handle.queryPermission({ mode: 'readwrite' })) === 'granted' || (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
    if (!(await allowed().catch(() => false))) return this.cannotWrite(handle.name);
    const saved = await this.alone(async () => {
      const made = await this.make(doc, null, false);
      if (!made) return false;
      if (!anyway) {
        const now = await contentOf(handle);
        if (!now) return this.cannotWrite(handle.name);
        if ((await fingerprint(now)) !== this.target()?.id) return 'changed';
      }
      if (!(await write(handle, made.bytes))) return this.cannotWrite(handle.name);
      return this.commit(doc, made, { name: handle.name, handle, url, inPlace: true });
    });
    return saved === 'changed' ? this.askChanged(handle, url) : saved;
  }

  /** The file to write over is not what the document was opened from, or last saved to: another program changed it, or another file was picked. */
  private askChanged(handle: FileSystemFileHandle, url: string | null): Promise<boolean> {
    return new Promise((resolve) =>
      showSheet({
        title: `「${handle.name}」의 내용이 문서를 열 때와 다릅니다`,
        text: '문서를 연 뒤에 이 파일이 바뀌었습니다. 다른 프로그램이나 다른 창에서 저장한 것일 수 있습니다. 덮어쓰면 지금 파일에 든 내용은 없어집니다.',
        actions: [
          { label: '덮어쓰기', look: 'danger', apart: true, run: async () => resolve(await this.overwrite(handle, url, true)) },
          { label: '취소', run: () => resolve(false) },
          { label: '다른 이름으로 저장', main: true, run: () => void this.saveAs().then(resolve) },
        ],
      }),
    );
  }

  /** A file opened by its address, which the viewer may write only once the user picks it (S19). */
  private askFile(target: Target, url: string): Promise<boolean> {
    const folder = decode(new URL(url).pathname.split('/').at(-2) ?? '');
    const row = Object.assign(document.createElement('div'), { className: 'lrow box' });
    const label = Object.assign(document.createElement('span'), { className: 'l' });
    label.append(Object.assign(document.createElement('b'), { textContent: target.name }), Object.assign(document.createElement('small'), { textContent: `${folder} 폴더 · ${sizeLabel(target.size)}` }));
    row.append(icon('doc'), label);
    const error = errorLine();
    return new Promise((resolve) =>
      showSheet({
        title: '원본 파일에 저장하려면 한 번 골라 주세요',
        text: '브라우저 보안 때문에, 주소창으로 연 파일에 쓰려면 같은 파일을 한 번 골라야 합니다. 고른 뒤로는 이 파일을 바로 저장합니다.',
        content: [row, error],
        actions: [
          { label: '다른 이름으로 저장', look: 'plain', apart: true, run: () => void this.saveAs().then(resolve) },
          { label: '취소', run: () => resolve(false) },
          {
            label: '파일 고르기',
            main: true,
            run: async () => {
              // not the picker for saving, which empties the file as soon as it is picked
              const [handle] = await window.showOpenFilePicker({ types: PDF_TYPES, startIn: WELL_KNOWN[folder.toLowerCase()] }).catch(() => []);
              if (!handle) return false; // the sheet stays for another try
              const wrong = await this.wrongFile(handle, target, url);
              sayError(error, wrong ? `「${handle.name}」는 지금 연 문서의 파일이 아닙니다. 「${target.name}」를 골라 주세요` : '');
              if (wrong) return false;
              resolve(await this.overwrite(handle, url));
            },
          },
        ],
      }),
    );
  }

  /** Whether `handle` is another file than the one at `url`, which `target` was opened from and another program may have changed since. */
  private async wrongFile(handle: FileSystemFileHandle, target: Target, url: string): Promise<boolean> {
    // a Mac may give the letters of a Korean name apart
    if (handle.name.normalize() !== target.name.normalize()) return true;
    const picked = await contentOf(handle);
    if (!picked) return false; // the save says it cannot be read
    const id = await fingerprint(picked);
    if (id === target.id) return false;
    const now = await this.readUrl(url).catch(() => null);
    return !now || (await fingerprint(now)) !== id;
  }

  /**
   * 다른 이름으로 저장 (S20). Settles true once the document goes by the new
   * file, or a copy it does not go by is written: a flattened one, or
   * `smaller`, whose passwords and notes stay as 파일 크기 줄이기 made them.
   */
  async saveAs(form?: AsForm, smaller?: Smaller): Promise<boolean> {
    const target = this.target();
    const doc = this.doc;
    await this.edits.settled();
    const locks = await this.worker.request('locks', doc, {}).catch(() => null);
    if (!target || !locks || doc !== this.doc) return false;
    // 「-메모」 or 「-압축」 once: a copy saved as one before keeps its name
    const mark = smaller ? '-압축' : '-메모';
    const stem = target.name.replace(/\.pdf$/i, '');
    const [nameBox, name] = textBox('text', form?.name ?? (stem.normalize().endsWith(mark) ? target.name : `${stem}${mark}.pdf`));
    const [placeBox, place] = choice(
      [
        ['downloads', '내려받기'],
        ['pick', '다른 곳 고르기…'],
      ],
      form?.place ?? this.settings().saveTo,
    );
    const [lockBox, security] = choice(lockChoices(locks), 'next');
    security.disabled = !locks.changeable || !!smaller;
    const mayFlatten = this.permissions.allows('annotate') && !smaller;
    const [notesBox, notes] = choice(
      [
        ['keep', '함께 저장'],
        ['flat', '쪽에 굳혀 저장'],
      ],
      form?.flatten && mayFlatten ? 'flat' : 'keep',
    );
    notes.disabled = !mayFlatten;
    const error = errorLine();
    const nameProblem = () => (name.value.trim() ? '' : '파일 이름을 넣어 주세요');
    recheck(error, nameProblem, name);
    // made once for each choice, as a second press may be needed for the picker
    let made: (Made & { choice: string }) | null = smaller ? { bytes: smaller.bytes, refs: [], choice: '' } : null;
    const filled = (): AsForm => ({ name: name.value, place: place.value as AsForm['place'], flatten: notes.value === 'flat' });
    return new Promise((resolve) => {
      // a new lock is set in its own sheet, which comes back here
      security.addEventListener('change', () => {
        if (security.value === 'new') this.secureSheet(() => resolve(this.saveAs(filled())));
      });
      showSheet({
        title: smaller ? '파일 크기 줄이기' : '다른 이름으로 저장',
        text: smaller?.text,
        content: [formRow('파일 이름', nameBox), formRow('위치', placeBox), formRow('암호와 권한', lockBox), formRow('메모·판서', notesBox), error],
        actions: [
          { label: '취소', run: () => resolve(false) },
          {
            label: '저장',
            main: true,
            run: async () => {
              const { place: where, flatten } = filled();
              let file = name.value.trim();
              if (!file) {
                sayError(error, nameProblem());
                return false;
              }
              if (!/\.pdf$/i.test(file)) file += '.pdf';
              const choice = smaller ? '' : `${security.value} ${flatten}`;
              if (made?.choice !== choice) {
                const bytes = await this.alone(() => this.make(doc, security.value === 'next' ? null : (security.value as Security), flatten));
                if (!bytes) return resolve(false);
                made = { ...bytes, choice };
              }
              const { bytes } = made;
              let handle: FileSystemFileHandle | null = null;
              if (where === 'pick') {
                const own = await this.ownContent();
                try {
                  handle = await window.showSaveFilePicker({ suggestedName: file, types: PDF_TYPES });
                } catch (why) {
                  if (!isCancel(why)) sayError(error, '저장할 준비가 끝났습니다. 「저장」을 한 번 더 눌러 주세요');
                  return false;
                }
                file = handle.name;
                if (!(await this.writePicked(handle, bytes, own))) return resolve(this.cannotWrite(file));
              } else {
                // the browser does not tell whether it arrives, or under what name, so the document stays by its file, with its changes to save
                download(bytes, file);
                showToast('내려받기를 시작했습니다');
                return resolve(flatten || !!smaller);
              }
              if (smaller) {
                showToast(`크기를 줄여 「${file}」에 저장했습니다`);
                return resolve(true);
              }
              if (flatten) {
                showToast(`메모·판서를 쪽에 굳혀 「${file}」에 저장했습니다`);
                return resolve(true);
              }
              resolve(await this.commit(doc, made, { name: file, handle, url: null, inPlace: false }));
            },
          },
        ],
      });
    });
  }

  /** Writes `bytes`, a PDF the document does not go by, where the user says, named `name` at first, and says `said` of the name it got. */
  async saveNew(bytes: Uint8Array<ArrayBuffer>, name: string, said: (name: string) => string): Promise<void> {
    const own = await this.ownContent();
    let handle: FileSystemFileHandle;
    try {
      handle = await window.showSaveFilePicker({ suggestedName: name, types: PDF_TYPES });
    } catch (why) {
      // too long after the press for the browser to open the picker
      if (!isCancel(why)) showToast('새 PDF를 만들었습니다', { label: '저장할 곳 고르기', run: () => void this.saveNew(bytes, name, said) });
      return;
    }
    showToast((await this.writePicked(handle, bytes, own)) ? said(handle.name) : `「${handle.name}」에 쓰지 못했습니다`);
  }

  /** What the document's own file on this computer holds now; null when it has none, or it cannot be read. */
  private async ownContent(): Promise<ArrayBuffer | null> {
    const { handle, url } = this.target() ?? {};
    if (handle) return contentOf(handle);
    return url && sourceKind(url) === 'file' ? this.readUrl(url).catch(() => null) : null;
  }

  /**
   * Writes `bytes` to `handle`, just picked to save to, which emptied a file
   * that was there. When they cannot be written and the document's own file is
   * the one emptied, puts back `own`, what it held before.
   */
  private async writePicked(handle: FileSystemFileHandle, bytes: Uint8Array<ArrayBuffer>, own: ArrayBuffer | null): Promise<boolean> {
    if (await write(handle, bytes)) return true;
    if (own?.byteLength && (await this.ownContent())?.byteLength === 0) await write(handle, own);
    return false;
  }

  /**
   * 암호와 권한 (S24): the passwords and permissions the next save puts on,
   * which only the owner of a locked file changes. The passwords go to the
   * worker only. `then` runs when the sheet closes, as 다른 이름으로 저장
   * comes back after it.
   */
  async secureSheet(then?: () => void): Promise<void> {
    const doc = this.doc;
    const locks = await this.worker.request('locks', doc, {}).catch(() => null);
    if (!locks || doc !== this.doc) return;
    if (!locks.changeable) {
      showToast('소유자 암호를 넣어야 암호와 권한을 바꿀 수 있습니다', { label: '소유자 암호로 풀기', run: () => this.permissions.askOwner() });
      return then?.();
    }
    const now = locks.next ?? locks.file;
    const allow = new Set(now.encrypted ? now.allow : FIRST_GRANTS);
    const [userBox, user] = textBox('password', '', '없음(누구나 열 수 있음)');
    const [ownerBox, owner] = textBox('password', '');
    const [printBox, print] = choice(
      [
        ['hq', '고품질'],
        ['low', '저해상도'],
        ['no', '안 됨'],
      ],
      !allow.has('print') ? 'no' : allow.has('print-hq') ? 'hq' : 'low',
    );
    printBox.classList.replace('inp', 'plain');
    const switches = SWITCHES.map(([grant, label]) => ({ grant, label, button: toggle(allow.has(grant), label) }));
    const group = Object.assign(document.createElement('div'), { className: 'group' });
    group.append(listRow('인쇄', printBox), ...switches.map(({ label, button }) => listRow(label, button)));
    const heading = Object.assign(document.createElement('div'), { className: 'group-h', textContent: '허용할 기능' });
    const error = errorLine();
    const problem = () => passwordProblem(user.value, owner.value);
    recheck(error, problem, user, owner);
    showSheet({
      title: '암호와 권한',
      content: [formRow('열기 암호', userBox), formRow('소유자 암호', ownerBox), heading, group, error],
      actions: [
        ...(now.encrypted ? [{ label: '암호 없애기', look: 'danger' as const, apart: true, run: () => this.secure('none', then) }] : []),
        { label: '취소', run: then },
        {
          label: '적용',
          main: true,
          run: async () => {
            const wrong = problem();
            if (wrong) {
              sayError(error, wrong);
              return false;
            }
            const grants = [...PRINTS[print.value], ...switches.filter(({ button }) => isOn(button)).map(({ grant }) => grant)];
            return this.secure({ user: user.value, owner: owner.value, allow: grants } satisfies Lock, then);
          },
        },
      ],
    });
  }

  private async secure(security: Security, then?: () => void): Promise<boolean> {
    const doc = this.doc;
    const history = await this.worker.request('secure', doc, { security }).catch(() => null);
    if (doc !== this.doc) return true;
    if (!history) {
      showToast('암호와 권한을 바꾸지 못했습니다');
      return false;
    }
    this.edits.set(history);
    showToast(security === 'none' ? '저장하면 암호가 풀립니다' : '저장하면 새 암호와 권한이 걸립니다');
    then?.();
    return true;
  }

  /**
   * Before the document gives way to another (S18): settles true when it may
   * go, saved or let go of with `drop`, and false to keep it. `kept` is when
   * its changes were last kept in this browser, 0 for not yet.
   */
  async leave(kept: number, drop: () => void): Promise<boolean> {
    const target = this.target();
    if (!target) return true;
    await this.saves;
    const unsaved = await this.unsaved();
    if (unsaved && !hasChanges(unsaved)) return true;
    const what = unsaved ? changesOf(unsaved.steps, unsaved.passwords) : '';
    const text =
      `${what || '고친 내용을'} 「${target.name}」에 저장할까요?` + (kept ? ` 변경은 이 브라우저에 임시로 보관돼 있습니다(${ago(kept, Date.now())}).` : '');
    return new Promise((resolve) =>
      showSheet({
        icon: 'save',
        title: '저장하지 않은 변경이 있습니다',
        text,
        actions: [
          { label: '저장', main: true, run: async () => resolve(await this.save()) },
          {
            label: '저장하지 않고 닫기',
            look: 'danger',
            run: () => {
              drop();
              resolve(true);
            },
          },
          { label: '취소', run: () => resolve(false) },
        ],
      }),
    );
  }

  /**
   * What differs from the file, with what was being typed and the changes
   * still being made; null when the worker cannot tell.
   */
  private async unsaved(): Promise<Unsaved | null> {
    let unsaved: Unsaved | null;
    do {
      await this.edits.settled();
      unsaved = await this.worker.request('unsaved', this.doc, {}).catch(() => null);
    } while (this.edits.busy);
    return unsaved;
  }

  /** Document `doc` saved by the worker; null, said, when it could not be. */
  private async make(doc: number, security: Security | null, flatten: boolean): Promise<Made | null> {
    // asked for together, so that no change comes between them
    const [bytes, refs] = await Promise.all([this.worker.request('save', doc, { security, flatten }), this.worker.request('pageRefs', doc, {})]).catch(() => []);
    if (bytes && refs) return { bytes, refs };
    showToast('저장하지 못했습니다');
    return null;
  }

  /** Has the worker take the bytes just written as the file of document `doc`; they are handed over, so nothing uses them after. */
  private async commit(doc: number, { bytes, refs }: Made, where: Omit<Saved, 'lock' | 'id' | 'size' | 'refs'>): Promise<boolean> {
    const id = await fingerprint(bytes);
    const size = bytes.byteLength; // before they are handed over
    const committed = await this.worker.request('commit', doc, { data: bytes.buffer }, [bytes.buffer]).catch(() => null);
    if (doc !== this.doc) return false;
    if (!committed) {
      showToast(`「${where.name}」에 저장했지만 이 문서에 이어서 저장할 수 없습니다. 파일을 다시 열어 주세요`);
      return false;
    }
    this.edits.set(committed.history);
    this.unsigned = doc;
    this.onSaved({ ...where, size, lock: committed.lock, id, refs });
    showToast(`「${where.name}」에 저장했습니다`);
    return true;
  }
}

/** Whether a picker threw because the user closed it. */
const isCancel = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/** What the file of `handle` holds now; null when it cannot be read. */
const contentOf = (handle: FileSystemFileHandle): Promise<ArrayBuffer | null> =>
  handle
    .getFile()
    .then((file) => file.arrayBuffer())
    .catch(() => null);

/**
 * Writes `bytes` to `handle` whole or not at all: the browser writes them
 * aside and puts them in the file's place only as the writer closes, so a
 * write that fails leaves the file as it was. Says whether they are there.
 */
async function write(handle: FileSystemFileHandle, bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<boolean> {
  let file: FileSystemWritableFileStream | null = null;
  try {
    file = await handle.createWritable();
    await file.write(bytes);
    await file.close();
    return true;
  } catch {
    await file?.abort().catch(() => {});
    return false;
  }
}

/** Folders the pickers can start in, by the name of the folder a file was opened from. */
const WELL_KNOWN: Record<string, 'desktop' | 'documents' | 'downloads' | undefined> = { desktop: 'desktop', documents: 'documents', downloads: 'downloads' };

/**
 * The choices of 「암호와 권한」 in 다른 이름으로 저장 (DESIGN 「암호가 걸린 파일을
 * 다시 저장할 때」). The first does what the next save would do anyway: keep
 * the file's passwords, or put on those set with 암호와 권한. Only the owner of
 * a locked file gets the others.
 */
export function lockChoices({ file, next, changeable }: Locks): [value: string, label: string][] {
  const choices: [string, string][] = [['next', next ? (next.encrypted ? '정한 새 암호 걸기' : '암호 없애기') : '원래대로 유지']];
  if (!changeable) return choices;
  if (next) choices.push(['keep', '원래대로 유지']);
  choices.push(['new', '새 암호 걸기…']);
  if (file.encrypted && (!next || next.encrypted)) choices.push(['none', '암호 없애기']);
  return choices;
}

/** Whether `unsaved` leaves something to save. */
const hasChanges = ({ steps, passwords }: Unsaved) => steps === null || steps.length > 0 || passwords;

/**
 * Why passwords cannot be put on, '' when they can: an empty owner password
 * would let anyone lift the limits, the same one as the open password too, and
 * a comma ends a save option (DESIGN 「암호 설정」).
 */
function passwordProblem(user: string, owner: string): string {
  if (!owner) return '소유자 암호를 넣어 주세요';
  if (user === owner) return '열기 암호와 소유자 암호는 달라야 합니다';
  if (`${user}${owner}`.includes(',')) return '암호에는 쉼표(,)를 쓸 수 없습니다';
  return '';
}

/**
 * What the steps since the last save did, with the particle that makes it the
 * object of 「저장할까요」: 「메모 2개와 펜 판서 5획을」. Empty when they are
 * not known, as after an undo past the save.
 */
export function changesOf(steps: string[] | null, passwords: boolean): string {
  if (!steps) return '';
  const parts = STEPS.flatMap(([ops, name, unit]) => {
    const count = steps.filter((step) => ops.includes(step.split(' ')[0])).length;
    return count ? [`${name} ${count}${unit}`] : [];
  });
  if (passwords) parts.push('암호 변경');
  if (!parts.length) return '';
  const last = parts.pop()!;
  const before = parts.length ? `${parts.join(', ')}${andMark(parts.at(-1)!)} ` : '';
  return `${before}${last}${objectMark(last)}`;
}

/** How long ago `time` was, as the sheets say it: 방금, 3분 전, 2시간 전, 2일 전. */
export function ago(time: number, now: number): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}시간 전` : `${Math.floor(hours / 24)}일 전`;
}

/** A file size as the sheets show it: 820KB, 2.4MB. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))}KB`;
  return `${(bytes / 1_000_000).toFixed(1)}MB`;
}

/** A row of a group in a sheet: its name, then what sets it. */
function listRow(label: string, control: HTMLElement): HTMLElement {
  const row = Object.assign(document.createElement('div'), { className: 'lrow' });
  row.append(Object.assign(document.createElement('span'), { className: 'l', textContent: label }), control);
  control.querySelector('select')?.setAttribute('aria-label', label);
  return row;
}

/** Hands `bytes` to the browser as a download named `name`, into its downloads folder. */
function download(bytes: Uint8Array<ArrayBuffer>, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  // a while later: taken back at once, the download may not start
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
