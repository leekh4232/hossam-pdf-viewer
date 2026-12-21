// What the document's maker allows (mockup S15–S17). A restricted document
// gets a banner above the pages that says what it cannot do, the list of its
// permissions, and a sheet for the owner password, which lifts them all until
// the document is closed; the file's own passwords stay as they are. A locked
// tool only says why (S17).
import { objectMark } from '../shared/korean.ts';
import { allows, type Access, type Permission } from '../shared/protocol.ts';
import { askPassword, icon, showToast } from './dom.ts';
import type { PdfWorker } from './worker-client.ts';

/** What the viewer checks before doing something a maker can deny. */
export type Feature = Exclude<Permission, 'print-hq'>;

const NAMES: Record<Permission, string> = {
  annotate: '메모·펜 판서',
  form: '양식 채우기',
  assemble: '쪽 편집',
  print: '인쇄',
  'print-hq': '고품질 인쇄',
  copy: '글 복사',
};

/** Allowed, allowed at low resolution only (printing), or denied. */
type State = 'ok' | 'low' | 'no';
const STATES: Record<State, [icon: string, word: string]> = { ok: ['check', '허용'], low: ['info', '저해상도만'], no: ['x', '막힘'] };

const OPEN: Access = { encrypted: false, owner: false, denied: [] };

type Parts = { banner: HTMLElement; text: HTMLElement; pop: HTMLElement; list: HTMLElement; unlock: HTMLElement; close: HTMLElement };

export class Permissions {
  private readonly worker: PdfWorker;
  private readonly parts: Parts;
  private readonly onChange: () => void;
  private access = OPEN;
  /** The worker's number for the document, 0 for none. */
  private doc = 0;
  /** The banner was closed (×): it stays away until a document is opened again; what is denied stays denied. */
  private closed = false;

  /** `onChange` hears of every change of what is allowed: another document, or the owner password. */
  constructor(worker: PdfWorker, parts: Parts, onChange: () => void) {
    this.worker = worker;
    this.parts = parts;
    this.onChange = onChange;
    parts.unlock.addEventListener('click', () => this.askOwner());
    // the view takes the room back as it grows (PageView refits on a resize)
    parts.close.addEventListener('click', () => {
      this.closed = true;
      parts.banner.hidden = true;
    });
    // the list is made as it opens, from what the document allows then
    parts.pop.addEventListener('beforetoggle', (event) => {
      if (event.newState === 'open') parts.list.replaceChildren(...this.rows());
    });
  }

  show(doc: number, access: Access): void {
    this.doc = doc;
    this.closed = false;
    this.set(access);
  }

  clear(): void {
    this.show(0, OPEN);
  }

  /** True when the document allows `feature`; otherwise says why, with the way to lift it, and gives false. */
  permit(feature: Feature): boolean {
    if (this.allows(feature)) return true;
    showToast(this.reason(feature), { label: '소유자 암호로 풀기', run: () => this.askOwner() });
    return false;
  }

  /** Why `feature` cannot be used, in the words the viewer says it. */
  reason(feature: Feature): string {
    const name = NAMES[feature];
    return `문서를 만든 사람이 ${name}${objectMark(name)} 막아 두었습니다.`;
  }

  allows(feature: Feature): boolean {
    return allows(this.access.denied, feature);
  }

  /** Whether the document lets itself be printed at low resolution only. */
  get lowPrint(): boolean {
    return this.state('print') === 'low';
  }

  private state(feature: Feature): State {
    if (!this.allows(feature)) return 'no';
    return feature === 'print' && this.access.denied.includes('print-hq') ? 'low' : 'ok';
  }

  private set(access: Access): void {
    this.access = access;
    const blocked = (['annotate', 'assemble', 'print', 'copy'] as const).flatMap((feature) => {
      const state = this.state(feature);
      return state === 'ok' ? [] : [NAMES[state === 'low' ? 'print-hq' : feature]];
    });
    const { banner, text, pop } = this.parts;
    banner.hidden = this.closed || !blocked.length;
    text.textContent = `${blocked.join(', ')}${objectMark(blocked.at(-1) ?? '')} 쓸 수 없습니다. 보기와 찾기는 쓸 수 있습니다.`;
    pop.togglePopover(false);
    this.onChange();
  }

  /** The rows of the permission list, in the mockup's order. */
  private rows(): Node[] {
    const rows: [icon: string, label: string, state: State][] = [
      ['view', '보기·찾기', 'ok'],
      ['note', NAMES.annotate, this.state('annotate')],
      ['form', NAMES.form, this.state('form')],
      ['pages', '쪽 추가·삭제·끼워 넣기', this.state('assemble')],
      ['print', NAMES.print, this.state('print')],
      ['outline', NAMES.copy, this.state('copy')],
      ['bookmark', '북마크(브라우저에 저장)', 'ok'],
    ];
    return rows.flatMap(([name, label, state]) => {
      const what = document.createElement('span');
      what.append(icon(name, 'sm'), label);
      const [mark, word] = STATES[state];
      const how = Object.assign(document.createElement('span'), { className: `state ${state}` });
      how.append(icon(mark, 'sm'), word);
      return [what, how];
    });
  }

  /** The owner password sheet (S16). */
  askOwner(): void {
    const doc = this.doc;
    if (!doc) return;
    askPassword({
      title: '소유자 암호로 권한 풀기',
      text: '문서를 만든 사람이 정한 소유자 암호를 넣어 주세요. 열기 암호와는 다릅니다.',
      label: '소유자 암호',
      submit: '권한 풀기',
      check: async (password) => {
        const access = await this.worker.request('unlock', doc, { password }).catch(() => null);
        if (doc !== this.doc || !access) return true; // another document took its place, or the worker stopped
        if (!access.owner) return false;
        this.set(access);
        showToast('권한을 풀었습니다. 이 문서를 닫을 때까지 모든 기능을 쓸 수 있습니다.');
        return true;
      },
    });
  }
}
