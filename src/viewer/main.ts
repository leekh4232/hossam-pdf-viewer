// Viewer page. Opens a PDF from ?file= (a file:// address sent by the
// background, or the tab the popup sent), from ?recent= (a recent document
// picked in the popup), from the 「파일 열기」 button, a drop or the recent list,
// asks for its password when it has one, and shows it with the sidebar, find,
// text selection, the view menu, the modes, the undo history of its changes and
// what its permissions allow. It saves and prints the document, copies a part
// of a page as a picture (영역 캡처), keeps its changes in this browser until
// they are saved, and asks what to do with them before another document takes
// its place or it is closed (S18). Keys turn the pages and switch the modes,
// tools and colors (단축키), the window can go full screen, and 발표 모드
// shows one page at a time on the whole screen. A document opens again where
// it was being read (읽던 쪽), and the text selected can be translated on this
// device (고른 글 번역).
import { draftOf, fileOf, fingerprint, type Draft } from '../shared/kept.ts';
import type { Opened, PageSize } from '../shared/protocol.ts';
import { keepPlace, recentById, recentList, recentOf, remember, type Place, type Recent, type Source } from '../shared/recent.ts';
import { DEFAULTS, KEY_ACTIONS, keyName, loadSettings, saveSetting, type Settings } from '../shared/settings.ts';
import { extensionSettingsUrl, fileNameFromUrl, HELP_URL, originPattern, sourceKind } from '../shared/source.ts';
import { Permissions, type Feature } from './access.ts';
import { Bookmarks } from './bookmarks.ts';
import { Capture } from './capture.ts';
import { compress } from './compress.ts';
import { askPassword, byId, closeSheet, isTyping, PDF_TYPES, perFrame, recentRow, sheetOpen, showSheet } from './dom.ts';
import { Edits } from './edits.ts';
import { Find } from './find.ts';
import { stepZoom } from './geometry.ts';
import { askRestore, Keeper } from './keeper.ts';
import { Markup } from './markup.ts';
import { Notes } from './notes.ts';
import { Organizer } from './organizer.ts';
import { Outline } from './outline.ts';
import { PageView, type Fit, type Layout } from './pages.ts';
import { Printer } from './print.ts';
import { Saver, type Saved, type Target } from './save.ts';
import { TextSelection } from './select.ts';
import { Thumbs } from './thumbs.ts';
import { Translation } from './translate.ts';
import { PdfWorker } from './worker-client.ts';

const nameEl = byId('doc-name');
const subEl = byId('doc-sub');
/** An <svg>, which has no hidden property, so its attribute is set instead. */
const lockEl = document.getElementById('doc-lock')!;
const main = byId('main');
const pagesEl = byId('pages');
const empty = byId('empty');
const dropzone = byId('dropzone');
const sideBtn = byId('side-btn');
const side = byId('side');
const tools = byId('tools');
const strip = byId('strip');
const menu = byId('view-menu');
const moreMenu = byId('more-menu');
const saveBtn = byId('save-btn');
const saveAsBtn = byId('save-as-btn');
const thumbsEl = byId('thumbs');
const printBtn = byId('print-btn');
const printLock = document.getElementById('print-lock')!;
const printItem = moreMenu.querySelector('[data-act=print]')!;
const captureItem = moreMenu.querySelector('[data-act=capture]')!;
const printNote = byId('print-note');

/** Whether a document is shown; the toolbar tools and the sidebar are for it. */
let docOpen = false;
/** The id of the sidebar panel picked with the tabs. */
let tab = 'thumbs';
let sideOpen = true;
/** Whether the sidebar was open before find took it over. */
let sideBefore = true;
/** Whether the sidebar was open before the 「쪽」 mode, whose grid shows the pages in its place (S10). */
let sideBeforePages = true;
/**
 * The document's file: the fingerprint of what it holds now, which is not that
 * of `id` when it changed since the changes brought back were made; what was kept of
 * those; and where it was being read when it was last shown (읽던 쪽).
 */
type Shown = Target & { onDisk: string; draft?: Pick<Draft, 'id' | 'keptAt' | 'pages'>; place?: Place };
/** The file of the document shown, null for none. */
let current: Target | null = null;
/** 환경 설정 (S31), read at the start and whenever this tab shows again. */
let settings: Settings = DEFAULTS;

const worker = new PdfWorker();
const view = new PageView(
  main,
  pagesEl,
  worker,
  (page, count) => {
    subEl.textContent = `${page + 1} / ${count}쪽`;
    thumbs.mark(page);
    outline.mark(page);
    bookmarks.mark(page);
    placeChanged();
  },
  (page) => markup.load(page),
);
const thumbs = new Thumbs(thumbsEl, worker, (page) => view.goTo({ page, y: null }));
const outline = new Outline(byId('outline-list'), byId('outline-none'), ({ target, uri }) => {
  if (target) view.goTo(target);
  else if (uri) window.open(uri, '_blank', 'noopener,noreferrer');
});
const permissions = new Permissions(
  worker,
  {
    banner: byId('banner'),
    text: byId('banner-text'),
    pop: byId('perm-pop'),
    list: byId('perm-list'),
    unlock: byId('unlock-btn'),
    close: byId('banner-close'),
  },
  () => accessChanged(),
);
const selection = new TextSelection(
  view,
  worker,
  main,
  () => permissions.permit('copy'),
  () => markup.textChanged(),
);
// made before the 메모·펜 mode, so that its Escape comes first (「Esc의 차례」)
const capture = new Capture(view, worker, main);
const edits = new Edits(
  worker,
  { undo: byId<HTMLButtonElement>('undo-btn'), redo: byId<HTMLButtonElement>('redo-btn'), dirty: byId('doc-dirty') },
  (pages, sizes) => {
    if (sizes) return repaginate(sizes);
    view.refresh(pages);
    thumbs.refresh(pages);
    organizer.refresh(pages); // an undo in the 「쪽」 mode may take back a note
    markup.reload(pages);
    notes.changed();
  },
  ({ dirty }) => {
    // the 저장 button stands out while there is something to save (S18)
    saveBtn.className = dirty ? 'btn main' : 'ibtn';
    keeper.changed(dirty);
  },
);
const markup = new Markup(view, worker, edits, selection, main, {
  strip,
  shapes: byId('shape-menu'),
  sizes: byId('size-menu'),
  penPop: byId('pen-pop'),
  widthPop: byId('width-pop'),
  font: { button: byId('font-btn'), label: byId('font-value'), menu: byId('font-menu'), search: byId('font-search'), list: byId('font-list'), faces: byId('font-faces'), note: byId('font-note') },
});
const organizer = new Organizer(
  worker,
  edits,
  {
    box: byId('organizer'),
    grid: byId('grid'),
    strip,
    bar: byId('gbar'),
    count: byId('gbar-count'),
    hint: byId('drop-hint'),
    pageMenu: byId('page-menu'),
    gapMenu: byId('gap-menu'),
    side: thumbsEl,
  },
  () => nameEl.textContent ?? '',
  (bytes, name, said) => saver.saveNew(bytes, name, said),
);
const find = new Find(
  view,
  worker,
  {
    button: byId('find-btn'),
    box: byId('find-box'),
    input: byId<HTMLInputElement>('find-input'),
    status: byId('find-status'),
    list: byId('find-list'),
    matchCase: byId('find-case'),
    wholeWord: byId('find-word'),
  },
  (finding) => {
    // the matches take the sidebar over while find is open; then it goes back as it was
    if (finding) [sideBefore, sideOpen] = [sideOpen, true];
    else sideOpen = sideBefore;
    layoutSide();
  },
);
const keeper = new Keeper(
  worker,
  () => settings.drafts,
  () => edits.settled(),
  (refs) => bookmarks.draftPages(refs),
);
const saver = new Saver(worker, edits, permissions, () => current, saved, () => settings, readFileUrl);
edits.finishTyping = () => markup.finishTyping();
const printer = new Printer(worker, byId('print-out'), (page) => view.sizeOf(page));
const bookmarks = new Bookmarks(
  worker,
  byId('bookmark-list'),
  (page) => view.goTo({ page, y: null }),
  (page) => outline.titleAt(page),
  (pages) => {
    thumbs.setBookmarks(pages);
    organizer.setBookmarks(pages);
  },
);
const notes = new Notes(worker, { chips: byId('note-chips'), list: byId('note-list'), none: byId('notes-none') }, (page, { ref, rect }) => {
  view.reveal(page, rect);
  markup.reveal(page, ref);
});
const translation = new Translation(
  {
    button: byId('tr-btn'),
    lock: document.getElementById('tr-lock')!,
    item: moreMenu.querySelector('[data-act=translate]')!,
    card: byId('tr-pop'),
    head: byId('tr-head'),
    note: byId('tr-note'),
    out: byId<HTMLTextAreaElement>('tr-out'),
    acts: byId('tr-acts'),
    copy: byId<HTMLButtonElement>('tr-copy'),
    download: byId<HTMLButtonElement>('tr-get'),
  },
  () => selection.current?.text ?? '',
  () => permissions.permit('copy'),
);
/** Bumped by every open, so an earlier open that finishes late cannot replace a later one. */
let openCount = 0;

/** The name and the line under it; `locked` puts a lock by the name, for a document with passwords. */
function setTitle(name: string, sub: string, locked = false): void {
  nameEl.textContent = name;
  subEl.textContent = sub;
  lockEl.toggleAttribute('hidden', !locked);
  document.title = name;
}

/** Shows an opened document with its small pages, outline, bookmarks and permissions. */
function showDocument(doc: number, { pages, access }: Opened, file: Shown): void {
  settlePlace();
  stopPresenting();
  find.close();
  translation.close();
  selection.clear();
  keeper.clear(); // before the history, which would have it keep or drop the changes of the document before
  current = file;
  markup.show(doc); // before the pages, which ask it for their annotations as they are drawn
  edits.show(doc, !!file.draft);
  keeper.show(doc, file, file.draft);
  saver.show(doc);
  printer.show(doc);
  setMode('view');
  empty.hidden = true;
  docOpen = true;
  lockEl.toggleAttribute('hidden', !access.encrypted);
  permissions.show(doc, access); // the banner goes in before the pages fit the room left
  void bookmarks.show(doc, file.onDisk, file.name, file.draft?.pages);
  notes.show(doc);
  layoutSide();
  thumbs.show(doc, pages);
  organizer.show(doc, pages);
  outline.clear();
  const wide = useWideLayout(pages);
  view.show(doc, pages);
  if (file.place) goToPlace(file.place);
  else if (wide) view.setZoom(1);
  loadOutline(doc);
  main.focus();
}

/** The layout a wide document put aside for 한 쪽씩, which the next document that is not wide comes back to. */
let layoutBeforeWide: Layout | null = null;

/**
 * A wide document (PageView.isWide), as slides are, opens one page at a time
 * (한 쪽씩), at 100% when no zoom was kept for it (주인 요청 2026-12-21). Says
 * whether it is wide.
 */
function useWideLayout(pages: PageSize[]): boolean {
  const wide = view.isWide(pages);
  if (wide) {
    layoutBeforeWide ??= view.layout;
    view.setLayout('single');
  } else if (layoutBeforeWide) {
    view.setLayout(layoutBeforeWide);
    layoutBeforeWide = null;
  }
  return wide;
}

/** Shows every page again after a change of the pages themselves; the view keeps its zoom and, as far as it can, its page. */
function repaginate(sizes: PageSize[]): void {
  const { doc, fit, zoom } = view;
  const page = Math.min(view.page, sizes.length - 1);
  find.close();
  selection.clear();
  markup.show(doc);
  thumbs.show(doc, sizes);
  organizer.show(doc, sizes);
  outline.clear();
  view.show(doc, sizes);
  if (fit === 'none') view.setZoom(zoom);
  view.goTo({ page, y: null });
  loadOutline(doc); // its entries lead to the pages where they are now
  void bookmarks.repaged();
  notes.changed();
}

function loadOutline(doc: number): void {
  worker
    .request('outline', doc, {})
    .catch(() => []) // an outline that cannot be read shows as none
    .then((nodes) => view.doc === doc && outline.show(nodes));
}

/** Back to the empty viewer; `name` and `sub` stay in the title while a sheet explains why. */
function showEmpty(name = 'Hossam PDF Viewer', sub = '열린 문서 없음', locked = false): void {
  settlePlace();
  stopPresenting();
  find.close();
  translation.close();
  selection.clear();
  markup.clear();
  keeper.clear(); // before the history, which would have it drop what it kept
  edits.clear();
  saver.show(0);
  printer.show(0);
  current = null;
  setMode('view');
  view.clear();
  thumbs.clear();
  organizer.clear();
  outline.clear();
  bookmarks.clear();
  notes.clear();
  permissions.clear();
  menu.togglePopover(false);
  moreMenu.togglePopover(false);
  empty.hidden = false;
  docOpen = false;
  layoutSide();
  setTitle(name, sub, locked);
  void showRecents();
}

// ---------- sidebar ----------

/** Shows the sidebar with its chosen tab, or with the matches while find is open. */
function layoutSide(): void {
  const finding = find.isOpen;
  sideBtn.hidden = tools.hidden = !docOpen;
  side.hidden = !docOpen || !sideOpen;
  sideBtn.setAttribute('aria-pressed', String(!side.hidden));
  byId('side-tabs').hidden = finding;
  for (const button of side.querySelectorAll('[role=tab]')) {
    const panel = button.getAttribute('aria-controls')!;
    button.setAttribute('aria-selected', String(panel === tab));
    byId(panel).hidden = finding || panel !== tab;
  }
  byId('finds').hidden = !finding;
  notes.setShown(!side.hidden && !finding && tab === 'notes');
}

sideBtn.addEventListener('click', () => {
  sideOpen = !sideOpen;
  layoutSide();
});
byId('side-tabs').addEventListener('click', (event) => {
  const button = (event.target as Element).closest('[role=tab]');
  if (!button) return;
  tab = button.getAttribute('aria-controls')!;
  layoutSide();
});

// ---------- modes ----------

type Mode = 'view' | 'markup' | 'pages';
let shownMode: Mode = 'view';
/** What a mode needs the document to allow. A mode it denies shows a lock, and pressed only says why (S17). */
const NEEDS: Partial<Record<Mode, Feature>> = { markup: 'annotate' };
const modes = byId('modes');
/** Each mode button with its own title and icon, which a lock takes the place of. */
const modeButtons = [...modes.querySelectorAll<HTMLElement>('[data-mode]')].map((button) => ({
  button,
  mode: button.dataset.mode as Mode,
  title: button.title,
  icon: button.querySelector('use')!.getAttribute('href')!,
}));

function setMode(mode: Mode): void {
  capture.stop(); // a press on the pages is the mode's again
  shownMode = mode;
  const pages = mode === 'pages';
  if (pages !== document.body.hasAttribute('data-pages')) {
    // the grid of the 「쪽」 mode takes the place of the sidebar and of find; leaving it, the sidebar comes back as it was
    find.close();
    if (pages) [sideBeforePages, sideOpen] = [sideOpen, false];
    else sideOpen = sideBeforePages;
    layoutSide();
    document.body.toggleAttribute('data-pages', pages);
  }
  document.body.toggleAttribute('data-markup', mode === 'markup');
  for (const { button, mode: own } of modeButtons) button.setAttribute('aria-pressed', String(own === mode));
  markup.setOn(mode === 'markup');
  organizer.setOn(pages);
  // one strip holds the tools of the mode on; its undo buttons serve both
  strip.hidden = mode === 'view';
  strip.ariaLabel = pages ? '쪽 도구' : '메모·펜 도구';
}

/** Whether the document allows `mode`; when it does not, says why. */
function allowsMode(mode: Mode): boolean {
  const needs = NEEDS[mode];
  return !needs || permissions.permit(needs);
}

organizer.canEdit = () => permissions.allows('assemble');
organizer.mayEdit = () => permissions.permit('assemble');

// a double click on a page of the 「쪽」 mode shows it in 보기
organizer.onOpen = (page) => {
  setMode('view');
  view.goTo({ page, y: null });
};

modes.addEventListener('click', (event) => {
  const mode = (event.target as Element).closest('button')?.dataset.mode as Mode | undefined;
  if (!mode || !allowsMode(mode)) return;
  // the grid of the 「쪽」 mode has no place in 발표 모드, whose toolbar Alt brings
  if (mode === 'pages') stopPresenting();
  setMode(mode);
});

/** What the document allows changed: the modes it denies get a lock, and its form fields show only when it lets them be filled. */
function accessChanged(): void {
  for (const { button, mode, title, icon } of modeButtons) {
    const needs = NEEDS[mode];
    const locked = needs !== undefined && !permissions.allows(needs);
    button.setAttribute('aria-disabled', String(locked));
    button.title = locked ? `${title} (권한 없음)` : title;
    button.querySelector('use')!.setAttribute('href', locked ? '#i-lock' : icon);
  }
  // the 「쪽」 mode shows the pages of any document; its tools go grey where the pages may not change
  for (const tool of document.querySelectorAll('.pt[data-act], #gbar [data-act]')) tool.setAttribute('aria-disabled', String(!permissions.allows('assemble')));
  document.body.toggleAttribute('data-no-forms', !permissions.allows('form'));
  // 보기 picks drawings, text boxes and pictures only where 메모·펜 is allowed (app.css)
  document.body.toggleAttribute('data-no-annotate', !permissions.allows('annotate'));
  // copying a part of a page as a picture is copying it too
  captureItem.setAttribute('aria-disabled', String(!permissions.allows('copy')));
  // printing keeps its icon, with a small lock (S15), and its menu row goes grey
  const printable = permissions.allows('print');
  for (const control of [printBtn, printItem]) control.setAttribute('aria-disabled', String(!printable));
  printBtn.title = printable ? '인쇄' : '인쇄 (권한 없음)';
  printLock.toggleAttribute('hidden', printable);
  // so does 고른 글 번역, as it takes the text out of the document
  translation.setCopyable(permissions.allows('copy'));
  // what the paper says when the browser's own 인쇄… prints the viewer page (app.css)
  printNote.textContent = printable
    ? `이 화면은 인쇄하지 않습니다. 문서를 인쇄하려면 ${shortcut('⌘P')}나 도구 막대의 인쇄 단추를 써 주세요.`
    : `${permissions.reason('print')} 소유자 암호로 권한을 풀면 인쇄할 수 있습니다.`;
}

// ---------- opening ----------

/** Has a reload of the tab open what it shows now: the document of `source`, or the empty viewer. */
function setAddress(source: { file?: string; recent?: string } = {}): void {
  const query = new URLSearchParams(source).toString();
  history.replaceState(null, '', query ? `?${query}` : location.pathname);
}

const LOCAL_UNREADABLE = '파일을 옮기거나 지웠을 수 있습니다. 파일을 다시 열어 보세요.';
const NETWORK_FOLDER = '크롬은 확장 프로그램이 네트워크 폴더를 직접 읽지 못하게 합니다. 「다른 파일 열기」에서 이 파일을 고르면 열립니다.';
const WEB_UNREADABLE = '주소가 바뀌었거나 연결이 끊겼을 수 있습니다. 원래 페이지에서 다시 열어 보세요.';

/**
 * Reads the bytes with `read`, offers the changes kept for them in this
 * browser, opens them in the worker and shows the pages, where they were
 * being read the last time. A document shown with changes not saved asks
 * first what to do with them (S18).
 */
async function open(name: string, read: () => Promise<ArrayBuffer>, source: Source = {}, unreadable = LOCAL_UNREADABLE): Promise<void> {
  if (!(await leave())) return;
  const ticket = ++openCount;
  closeSheet();
  // the document before goes now: a change made to it while the new one is read would be lost
  showEmpty(name, '불러오는 중');
  const data = await read().catch(() => null);
  // checked before the worker gets the data: the worker keeps one document,
  // and it has to be the one the latest open asked for
  if (ticket !== openCount) return;
  if (!data) return cannotOpen(name, `「${name}」 파일을 읽지 못했습니다`, unreadable);
  // read before the bytes go to the worker, which takes them
  const id = await fingerprint(data);
  const [draft, entry] = await Promise.all([draftOf(id, name, source).catch(() => undefined), recentOf(source).catch(() => undefined)]);
  if (ticket !== openCount) return;
  let kept: Draft | undefined;
  const changed = !!draft && fileOf(draft) !== id;
  if (draft) {
    showEmpty(name, '임시 보관된 변경 있음');
    const choice = await askRestore(draft, changed);
    if (ticket !== openCount) return;
    if (!choice) return showEmpty();
    if (choice === 'restore') kept = draft;
  }
  const file: Shown = { name, handle: source.handle ?? null, url: source.url ?? null, size: data.byteLength, id: kept ? fileOf(kept) : id, onDisk: id, draft: kept && { id: kept.id, keptAt: kept.keptAt, pages: kept.pages }, place: entry?.place };
  // changes to what the file held before are saved from what was kept; a save over the file then asks, as it holds something else
  const opened = await (kept ? worker.open(kept.data, changed ? kept.data.slice(0) : data) : worker.open(data)).catch(() => null);
  if (ticket !== openCount) return;
  if (!opened) return engineFailed();
  const { doc, result } = opened;
  if (result.ok) shown(doc, result, file, false);
  else if (result.reason === 'password') askOpenPassword(doc, ticket, file);
  else showBroken(name);
}

/** Before another document takes the place of this one: true when it may, its changes saved or let go (S18). */
const leave = () => saver.leave(keeper.keptAt, () => keeper.drop());

function shown(doc: number, result: Opened, file: Shown, locked: boolean): void {
  showDocument(doc, result, file);
  rememberFile(file, locked);
}

/**
 * Puts the document first in the recent list, which finds its file again by
 * its address, its handle, or both, and keeps where it is being read. The
 * list only helps; a document opens and saves even when it cannot be kept
 * there.
 */
function rememberFile(file: Target, locked: boolean): void {
  const { name, url, handle } = file;
  settlePlace(); // a save as another file moves the document to another entry
  setAddress(url ? { file: url } : {});
  if (!url && !handle) return;
  // left out rather than undefined, so the entry keeps what it had
  const source: Source = {};
  if (url) source.url = url;
  if (handle) source.handle = handle;
  void remember({ name, ...source, locked })
    .then((id) => {
      if (current !== file) return; // another document took its place meanwhile
      placeId = id;
      if (!url) setAddress({ recent: id });
      placeChanged(); // the page may have changed while the entry was found
    })
    .catch(() => {});
}

/** A PDF with an open password (S13, S14). The worker keeps it open, locked, while the sheet asks. */
function askOpenPassword(doc: number, ticket: number, file: Shown): void {
  const { name } = file;
  showEmpty(name, '암호가 걸린 문서', true);
  askPassword({
    icon: 'lock',
    title: `「${name}」에 암호가 걸려 있습니다`,
    text: '문서를 열 암호를 넣어 주세요.',
    label: '열기 암호',
    submit: '열기',
    check: async (password) => {
      const result = await worker.request('password', doc, { password }).catch(() => null);
      if (ticket !== openCount) return true; // another document is opening in its place
      if (result?.ok) shown(doc, result, file, true);
      else if (result?.reason === 'password') return false;
      else showBroken(name);
      return true;
    },
    cancel: () => showEmpty(),
  });
}

/**
 * After a save the document now goes by: its name and lock, and the file a
 * later save writes over; its bookmarks and kept changes go with it.
 */
function saved({ name, handle, url, size, lock, id, inPlace, refs }: Saved): void {
  if (!current) return;
  Object.assign(current, { name, handle, url, size, id });
  nameEl.textContent = document.title = name;
  lockEl.toggleAttribute('hidden', !lock.encrypted);
  keeper.moved(current);
  bookmarks.moved(id, name, inPlace, refs);
  rememberFile(current, lock.open);
}

const openFile = (file: File) => open(file.name, () => file.arrayBuffer());
const openHandle = (handle: FileSystemFileHandle) => open(handle.name, async () => (await handle.getFile()).arrayBuffer(), { handle });

/** The 「파일 열기」 button. Unlike a file input, the picker gives a handle the recent list can open again. */
async function pickFile(): Promise<void> {
  const [handle] = await window.showOpenFilePicker({ types: PDF_TYPES }).catch(() => []);
  if (handle) await openHandle(handle);
}

async function openUrl(url: string): Promise<void> {
  const kind = sourceKind(url);
  if (!kind) return showEmpty();
  const name = fileNameFromUrl(url);
  if (kind === 'file') {
    // Chrome grants file:///* for this computer only, not for an address with a host (\\server\folder on Windows)
    if (new URL(url).host) return cannotOpen(name, '네트워크 폴더의 PDF는 바로 열 수 없습니다', NETWORK_FOLDER);
    // the file picked once to save over it (S19) is saved over again
    let handle = (await recentList().catch((): Recent[] => [])).find((entry) => entry.url === url)?.handle;
    if (handle?.name.normalize() !== name.normalize()) handle = undefined; // another file, picked by mistake in an earlier version
    if (await chrome.extension.isAllowedFileSchemeAccess()) await open(name, () => readFileUrl(url), { url, handle });
    else askFileAccess(name);
  } else if (await chrome.permissions.contains({ origins: [originPattern(url)] })) {
    await open(name, () => fetchBytes(url), { url }, WEB_UNREADABLE);
  } else {
    askSiteAccess(url, name);
  }
}

/** file:// is read with XHR, because fetch() does not support the file scheme. */
function readFileUrl(url: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    xhr.onload = () => (xhr.status === 0 || xhr.status === 200 ? resolve(xhr.response as ArrayBuffer) : reject(new Error(`HTTP ${xhr.status}`)));
    xhr.onerror = () => reject(new Error('file read failed'));
    xhr.send();
  });
}

/** A web PDF, read with the site's cookies, which the site permission allows. */
async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const stalled = new AbortController();
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), STALLED_MS);
  };
  wait();
  try {
    const response = await fetch(url, { credentials: 'include', signal: stalled.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const heard = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, passed) {
        wait();
        passed.enqueue(chunk);
      },
    });
    return await new Response(response.body?.pipeThrough(heard)).arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}

/** How long a site may send nothing before its PDF is given up; one that makes the PDF first takes a while. */
const STALLED_MS = 60_000;

// ---------- sheets ----------

function cannotOpen(name: string, title: string, text: string): void {
  showEmpty(name, '열 수 없음');
  showSheet({
    icon: 'warn',
    title,
    text,
    actions: [
      { label: '다른 파일 열기', main: true, run: () => void pickFile() },
      { label: '닫기', run: () => showEmpty() },
    ],
  });
}

/** A file that is not a PDF or is damaged (S28). */
function showBroken(name: string): void {
  cannotOpen(name, `「${name}」 파일을 열 수 없습니다`, '파일이 손상됐거나 PDF가 아닙니다. 파일을 만든 프로그램에서 PDF로 다시 저장해 보세요.');
}

function engineFailed(): void {
  showEmpty();
  showSheet({
    icon: 'warn',
    title: 'PDF를 여는 부품을 불러오지 못했습니다',
    text: '확장을 다시 불러온 뒤 다시 열어 보세요.',
    actions: [{ label: '닫기' }],
  });
}

/** Without 「파일 URL에 대한 액세스 허용」 the viewer cannot read file:// addresses. */
function askFileAccess(name: string): void {
  showEmpty(name, '열 수 없음');
  showSheet({
    icon: 'warn',
    title: '내 컴퓨터의 PDF를 열지 못합니다',
    text: '확장 설정에서 「파일 URL에 대한 액세스 허용」을 켜 주세요.',
    actions: [
      { label: '확장 설정 열기', main: true, run: () => void chrome.tabs.create({ url: extensionSettingsUrl(chrome.runtime.id) }) },
      { label: '닫기', run: () => showEmpty() },
    ],
  });
}

/**
 * A web PDF opened from the toolbar icon. The extension asks for this one
 * site only, and only now; the request has to come from the button press.
 */
function askSiteAccess(url: string, name: string): void {
  showEmpty(name, '권한 필요');
  showSheet({
    icon: 'web',
    title: `「${new URL(url).host}」의 PDF를 열려면 허락이 필요합니다`,
    text: '「허락하고 열기」를 누르면 브라우저가 이 사이트에 접근해도 되는지 묻습니다. 다른 사이트에는 접근하지 않습니다.',
    actions: [
      {
        label: '허락하고 열기',
        main: true,
        run: () => void chrome.permissions.request({ origins: [originPattern(url)] }).then((granted) => (granted ? openUrl(url) : showEmpty())),
      },
      { label: '취소', run: () => showEmpty() },
    ],
  });
}

// ---------- recent documents ----------

/** Rows on the empty screen; the popup shows fewer. */
const RECENT_SHOWN = 5;

async function showRecents(): Promise<void> {
  const list = (await recentList().catch((): Recent[] => [])).slice(0, RECENT_SHOWN);
  const now = Date.now();
  byId('recent-list').replaceChildren(
    ...list.map((entry) => {
      const row = recentRow(entry, now, true);
      row.addEventListener('click', () => void openRecent(entry));
      return row;
    }),
  );
  byId('recent').hidden = list.length === 0;
}

/** Opens a recent document. A file handle needs the user's leave again, which takes a click. */
async function openRecent({ name, url, handle }: Recent): Promise<void> {
  if (url) return openUrl(url);
  if (!handle) return;
  if ((await handle.queryPermission()) === 'granted') return openHandle(handle);
  // a click on the list can ask right away; the popup's ?recent= comes without one, so a sheet asks for it
  if (navigator.userActivation.isActive) {
    if ((await handle.requestPermission()) === 'granted') await openHandle(handle);
    return;
  }
  showEmpty(name, '권한 필요');
  showSheet({
    icon: 'doc',
    title: `「${name}」 다시 열기`,
    text: '「열기」를 누르면 브라우저가 이 파일을 다시 읽어도 되는지 묻습니다.',
    actions: [
      { label: '열기', main: true, run: () => void handle.requestPermission().then((state) => (state === 'granted' ? openHandle(handle) : showEmpty())) },
      { label: '닫기', run: () => showEmpty() },
    ],
  });
}

// ---------- 읽던 쪽 ----------

// Where the document is being read, the spot in the middle of the view and
// the zoom, is kept in its entry of the recent list half a second after it
// last changed, and at once when the tab is hidden or another document takes
// its place; opened again, the document shows there.
/** The entry of the document shown; null when it has none, or until it is found. */
let placeId: string | null = null;
/** Runs out half a second after the place last changed; 0 when nothing waits to be kept. */
let placeTimer: ReturnType<typeof setTimeout> | 0 = 0;

function placeChanged(): void {
  clearTimeout(placeTimer);
  placeTimer = placeId ? setTimeout(keepPlaceNow, 500) : 0;
}

/** Keeps at once the place waiting to be kept; in 발표 모드, with the zoom it goes back to. */
function keepPlaceNow(): void {
  clearTimeout(placeTimer);
  if (placeTimer && placeId) {
    const { fit, zoom } = presenting ?? view;
    void keepPlace(placeId, { ...view.spot, fit, zoom }).catch(() => {});
  }
  placeTimer = 0;
}

/** Keeps what waits, and nothing more until the entry of the document shown next is found. */
function settlePlace(): void {
  keepPlaceNow();
  placeId = null;
}

/** Shows the spot and zoom kept for the document; a file that has fewer pages now shows its last. */
function goToPlace(place: Place): void {
  const { fit, zoom } = place;
  if (fit === 'none') view.setZoom(zoom);
  else view.setFit(fit, Math.min(place.page, view.count - 1));
  view.goToSpot(place);
}

// a tab is hidden before it closes
document.addEventListener('visibilitychange', () => {
  if (document.hidden) keepPlaceNow();
});

// ---------- file button and drop ----------

byId('open-btn').addEventListener('click', () => void pickFile());

// A file dropped anywhere on the window opens. A file that is not a PDF gets
// the 「열 수 없습니다」 sheet from mupdf's answer (mockup S28).
const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
document.addEventListener('dragover', (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  dropzone.classList.add('over');
});
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) dropzone.classList.remove('over');
});
document.addEventListener('drop', (event) => {
  event.preventDefault();
  dropzone.classList.remove('over');
  const item = event.dataTransfer?.items[0];
  if (item?.kind !== 'file') return;
  // both can only be had during the event; the handle lets the recent list open the file again
  const file = item.getAsFile();
  void item
    .getAsFileSystemHandle()
    .catch(() => null)
    .then((handle) => (handle?.kind === 'file' ? openHandle(handle as FileSystemFileHandle) : file && openFile(file)));
});

// ---------- view menu and zoom ----------

// The menu is a popover: the browser opens it from the button, and closes it
// on Escape or a click outside. Its place under the button is set in CSS.
// Its items choose the page layout, the zoom and the reading theme.
menu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  const fit = view.fit !== 'none' ? view.fit : Math.abs(view.zoom - 1) < 1e-6 ? 'actual' : '';
  for (const item of menu.querySelectorAll<HTMLElement>('[role=menuitemradio]')) {
    const { layout, theme } = item.dataset;
    const on = layout ? layout === view.layout : theme ? theme === pagesEl.dataset.theme : item.dataset.fit === fit;
    item.setAttribute('aria-checked', String(on));
  }
});
menu.addEventListener('toggle', (event) => {
  if (event.newState === 'open') menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
});
menu.addEventListener('click', (event) => {
  const item = (event.target as Element).closest<HTMLElement>('[role=menuitemradio]');
  if (!item) return;
  const { layout, theme, fit } = item.dataset;
  if (layout) view.setLayout(layout as Layout);
  else if (theme) pagesEl.dataset.theme = thumbsEl.dataset.theme = theme;
  else if (fit === 'actual') view.setZoom(1);
  else view.setFit(fit as 'width' | 'page');
  menu.hidePopover();
  main.focus();
});

// ⌘+ / ⌘- / ⌘0 (Ctrl on Windows) zoom the document instead of the browser
// page, and ⌘F finds in the document instead of in the page around it.
document.addEventListener('keydown', (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || !view.hasPages) return;
  // with Caps Lock on, F comes as a capital
  const finds = event.key.toLowerCase() === 'f' && !event.shiftKey;
  if (event.key === '=' || event.key === '+') view.setZoom(stepZoom(view.zoom, 1));
  else if (event.key === '-') view.setZoom(stepZoom(view.zoom, -1));
  else if (event.key === '0') view.setZoom(1);
  else if (!finds) return;
  // the sidebar it lists in is away in 발표 모드
  else if (!presenting && !sheetOpen()) find.open();
  event.preventDefault();
});

// ---------- saving and printing ----------

saveBtn.addEventListener('click', () => void saver.save());
saveAsBtn.addEventListener('click', () => void saver.saveAs());
printBtn.addEventListener('click', print);
moreMenu.addEventListener('click', (event) => {
  const act = (event.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act;
  if (!act) return;
  moreMenu.hidePopover();
  if (act === 'save-as') void saver.saveAs();
  else if (act === 'compress' && current) void compress(worker, saver, view.doc, current);
  else if (act === 'secure') void saver.secureSheet();
  else if (act === 'print') print();
  else if (act === 'capture') startCapture();
  else if (act === 'translate') void translation.run();
  else if (act === 'close') void closeDocument();
  else if (act === 'settings') void chrome.runtime.openOptionsPage();
  else if (act === 'help') void chrome.tabs.create({ url: HELP_URL });
});
for (const key of document.querySelectorAll('.menu .kbd')) key.textContent = shortcut(key.textContent!);
saveBtn.title = `저장 (${shortcut('⌘S')})`;
saveAsBtn.title = `다른 이름으로 저장 (${shortcut('⇧⌘S')})`;

/** 문서 닫기: back to the empty viewer once the changes are saved or let go of (S18); the file stays as it was. */
async function closeDocument(): Promise<void> {
  if (!(await leave())) return;
  showEmpty();
  setAddress();
}

/** The print sheet (S23), for a document that allows printing; one that allows low resolution only is printed at that. */
function print(): void {
  if (permissions.permit('print')) printer.ask(view.count, view.page, organizer.pages, permissions.lowPrint);
}

/** 영역 캡처, for a document that allows copying; the 「쪽」 mode's grid makes way for the pages. */
function startCapture(): void {
  if (!permissions.permit('copy')) return;
  if (shownMode === 'pages') setMode('view');
  selection.clear();
  capture.start();
}

/** A shortcut as the menus show it: with ⌘ on a Mac, with Ctrl elsewhere. */
function shortcut(keys: string): string {
  return navigator.userAgent.includes('Mac') ? keys : keys.replace('⇧⌘', 'Ctrl+Shift+').replace('⌘', 'Ctrl+');
}

// ⌘S saves, ⇧⌘S saves as another file and ⌘P prints, in place of what the
// browser does with the viewer page itself (Ctrl on Windows).
document.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  if (!(event.metaKey || event.ctrlKey) || event.altKey || !docOpen || (key !== 's' && key !== 'p')) return;
  event.preventDefault();
  if (event.repeat) return; // held down, it saves once
  if (sheetOpen()) return; // it asks something already
  if (key === 'p') return print();
  // a note or a text box being typed in keeps what it holds as it closes
  if (isTyping(event.target)) (event.target as HTMLElement).blur();
  void (event.shiftKey ? saver.saveAs() : saver.save());
});

// Leaving the page with changes not saved asks first, in the browser's own
// words; what is being typed becomes a change now, which `busy` tells.
window.addEventListener('beforeunload', (event) => {
  edits.finishTyping();
  if (edits.dirty || edits.busy) event.preventDefault();
});

// ---------- keys of the pages, modes, tools and colors (단축키) ----------

// A key goes by its place on the keyboard (event.code), so P is P with a
// Korean layout too. Keys that go into text or an input method or move in it,
// keys held with others, keys held down but the page keys, and keys while a
// sheet or a card is open are left alone, as is the Escape that closed a
// note, let go of an annotation or took a selection away.
document.addEventListener('keydown', (event) => {
  if (!docOpen || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  // Esc ends 발표 모드 even when 보기 has been given other keys
  const action = presenting && event.code === 'Escape' ? 'view' : Object.keys(settings.shortcuts).find((name) => settings.shortcuts[name].includes(event.code));
  const dir = action === 'next' ? 1 : action === 'prev' ? -1 : 0;
  if (!action || (event.repeat && !dir) || isTyping(event.target) || document.querySelector('.sheet[open], :popover-open')) return;
  if (dir) {
    // the grid of the 「쪽」 mode stands where the pages were, and its arrows are its own
    if (shownMode === 'pages') return;
    view.step(dir);
  } else if (action === 'present') {
    if (presenting) stopPresenting();
    else startPresenting();
  } else if (action === 'fade' || action === 'board') {
    // the keys of 발표 모드 have nothing to do without it
    if (!presenting) return;
    if (action === 'board') void addBoard();
    else if (markup.fading) setMode('view'); // its key turns 지워지는 펜 off too
    else pickTool('fade');
  } else if (action === 'blank') {
    // the grid of the 「쪽」 mode adds it as its button does, the sidebar after its page in focus
    if (shownMode === 'pages') organizer.act('blank');
    else void addBoard(Number((event.target as Element).closest<HTMLElement>('#thumbs .thumb')?.dataset.page ?? view.page));
  } else if (action === 'view') {
    // in 발표 모드 a tool picked there goes first, and the next press ends it
    if (shownMode !== 'view') setMode('view');
    else if (presenting) stopPresenting();
    else return;
  } else if (action.startsWith('color')) {
    // only the 메모·펜 mode has colors to pick
    if (!markup.pickColor(Number(action.slice(5)) - 1)) return;
  } else {
    pickTool(action as 'pen' | 'marker' | 'eraser' | 'text');
  }
  event.preventDefault();
});

/** Picks a tool of the 메모·펜 mode, turning the mode on, when the document allows it; when it does not, says why. */
function pickTool(tool: 'pen' | 'marker' | 'eraser' | 'text' | 'fade'): void {
  if (!allowsMode('markup')) return;
  if (shownMode !== 'markup') setMode('markup');
  markup.pickTool(tool);
}

// ---------- full screen ----------

// The button at the right end of the toolbar. In full screen, Esc stays the
// key of the 보기 mode as Keyboard Lock takes it from the browser, which then
// leaves full screen when Esc is held; without it, Esc leaves full screen.
const fullBtn = byId('full-btn');
fullBtn.addEventListener('click', () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}));
document.addEventListener('fullscreenchange', () => {
  const full = document.fullscreenElement !== null;
  fullBtn.setAttribute('aria-pressed', String(full));
  fullBtn.title = full ? '전체 화면 끝내기' : '전체 화면';
  fullBtn.querySelector('use')!.setAttribute('href', full ? '#i-unfull' : '#i-full');
  if (full) {
    void navigator.keyboard?.lock(['Escape', 'F11']).catch(() => {});
    if (presenting) presenting.inFull = true;
  } else {
    navigator.keyboard?.unlock();
    // as when Esc is held: 발표 모드 is on the whole screen. The news of a full
    // screen left just before may come after another 발표 모드 has started,
    // which goes on until a full screen of its own ends. Where the browser
    // takes Esc itself, without Keyboard Lock, 발표 모드 ends at once in the
    // 보기 mode, with a tool on too (주인 결정 2026-12-24).
    if (presenting?.inFull) leftFull();
  }
});
function leftFull(): void {
  setMode('view');
  stopPresenting();
}

// ---------- 발표 모드 ----------

// One page at a time, fit to a black screen in full screen without the bars
// around it, from the toolbar button or its key. The page keys and the wheel
// turn the pages, and the keys of the pen tools draw on them as in
// the 메모·펜 mode; a small mark in a corner shows the tool and its color
// (CSS). Its own keys pick 지워지는 펜, whose lines fade away and leave
// nothing in the document, and add a blank page after the one shown (빈 칠판
// 쪽). Afterwards the view goes back to its layout and zoom, on the page
// shown last.
/**
 * The layout and zoom before 발표 모드, the full screen it asked for, none when
 * the window was in full screen already, and whether it is in full screen;
 * null while it is off.
 */
let presenting: { layout: Layout; fit: Fit; zoom: number; full: Promise<void> | null; inFull: boolean } | null = null;

function startPresenting(): void {
  // a tool on before goes off, so that one Esc ends 발표 모드 (주인 결정 2026-12-24)
  if (shownMode !== 'view') setMode('view');
  find.close();
  const inFull = document.fullscreenElement !== null;
  const full = inFull ? null : document.documentElement.requestFullscreen();
  const started = { layout: view.layout, fit: view.fit, zoom: view.zoom, full, inFull };
  presenting = started;
  full?.then(() => {
    started.inFull = true;
    // left at once, before fullscreenchange told of either
    if (presenting === started && !document.fullscreenElement) leftFull();
  }, () => {});
  document.body.toggleAttribute('data-present', true);
  view.setFit('page');
  view.setLayout('single');
  main.focus(); // the keys that scroll go to the pages
}

function stopPresenting(): void {
  if (!presenting) return;
  const { layout, fit, zoom, full } = presenting;
  presenting = null;
  document.body.removeAttribute('data-present');
  document.body.removeAttribute('data-peek');
  markup.endFading();
  if (fit === 'none') view.setZoom(zoom);
  else view.setFit(fit);
  view.setLayout(layout);
  // its own full screen goes with it, even one still coming
  void full?.then(() => document.exitFullscreen()).catch(() => {});
}

/** 빈 칠판 쪽 and 빈 쪽 추가: a blank page after the one shown, or after `page`, added as the 「쪽」 mode adds one, and on to it. */
async function addBoard(page = view.page): Promise<void> {
  if (!permissions.permit('assemble')) return;
  const at = page + 1;
  if (await organizer.addBlank(at)) view.goTo({ page: at, y: null });
}

// in 발표 모드 Alt brings its button too, which ends it as its key does
byId('present-btn').addEventListener('click', () => (presenting ? stopPresenting() : startPresenting()));

// F11 goes straight into 발표 모드 and out of it, in place of the browser's own
// full screen, which exitFullscreen does not end; from the full screen of the
// button it only leaves that. It is no key of 단축키: it works while
// typing too, and with keys changed there. Without a document, or while a
// sheet asks something, it stays the browser's.
document.addEventListener('keydown', (event) => {
  if (event.code !== 'F11' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (!docOpen || sheetOpen()) return;
  event.preventDefault();
  if (event.repeat) return;
  if (presenting) return stopPresenting();
  if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
  for (const popover of document.querySelectorAll<HTMLElement>(':popover-open')) popover.hidePopover();
  startPresenting();
});

// Alt held in 발표 모드 (⌥ on a Mac) brings the toolbar and the sidebar over
// the page, for the mouse, until it is let go (CSS); a menu or a sheet opened
// from them keeps them until it closes, and leaving the window lets them go.
// The browser does not get the presses of Alt, so that on Windows letting it
// go does not take the focus to the browser's menu.
let altDown = false;
function peek(on: boolean): void {
  if (on) {
    document.body.toggleAttribute('data-peek', true);
  } else if (!document.querySelector(':popover-open, .sheet[open]')) {
    document.body.removeAttribute('data-peek');
    // a key would press the hidden button that has the focus
    if (document.activeElement?.closest('.tb, .side')) main.focus();
  }
}
for (const type of ['keydown', 'keyup'] as const) {
  document.addEventListener(type, (event) => {
    if (event.key !== 'Alt' || !presenting) return;
    event.preventDefault();
    altDown = type === 'keydown';
    peek(altDown);
  });
}
window.addEventListener('blur', () => {
  altDown = false;
  peek(false);
});
// a popover's toggle and a sheet's close do not bubble, so they are heard on the way down
for (const type of ['toggle', 'close']) {
  document.addEventListener(type, () => {
    if (!altDown && document.body.hasAttribute('data-peek')) peek(false);
  }, true);
}

// The tools keep their colors and widths for the next document while 환경 설정 says so (S31).
let toolsTimer: ReturnType<typeof setTimeout> | 0 = 0;
markup.onTools = () => {
  clearTimeout(toolsTimer);
  if (!settings.rememberTools) return;
  toolsTimer = setTimeout(() => {
    const { tools } = markup;
    saveSetting('tools', tools).then(() => (settings.tools = tools), () => {});
  }, 500);
};

// A trackpad pinch, or the wheel with Ctrl held, arrives as wheel events with
// ctrlKey. They are gathered and applied once per frame; one mouse wheel notch
// (deltaY about 100) zooms by about 1.4 times.
let pinch = 1;
const applyPinch = perFrame(() => {
  view.setZoom(view.zoom * pinch);
  pinch = 1;
});
main.addEventListener(
  'wheel',
  (event) => {
    if (!event.ctrlKey || !view.hasPages) return;
    event.preventDefault();
    pinch *= Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) / 300);
    applyPinch();
  },
  { passive: false },
);

// ---------- start ----------

/** Takes 환경 설정; its keys, colors and the time 지워지는 펜 lasts count at once. */
function useSettings(loaded: Settings): void {
  settings = loaded;
  markup.setColors(settings.penColors, settings.markerColors);
  markup.fadeSeconds = settings.fadeSeconds;
  // the tools a key picks name their first key, as 「지우개 (D)」 in the PC판's 도구 menu
  for (const [action, name] of KEY_ACTIONS) {
    const button = strip.querySelector<HTMLElement>(`[data-tool="${action}"], .pt[data-act="${action}"]`);
    const [key] = settings.shortcuts[action];
    if (button) button.title = key ? `${name} (${keyName(key)})` : name;
    // and the menus show it, as 페이지 삽입 of the right button
    for (const kbd of document.querySelectorAll(`.menu .kbd[data-key="${action}"]`)) kbd.textContent = key ? keyName(key) : '';
  }
}

useSettings(await loadSettings());
view.setLayout(settings.layout);
if (settings.side === 'none') sideOpen = false;
else tab = settings.side;
const firstTools = markup.tools;
if (settings.rememberTools && settings.tools) markup.useTools(settings.tools);
// 환경 설정 may change in its own tab meanwhile: what it says about opening counts from the next document
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  void loadSettings().then((loaded) => {
    // 처음 값으로 되돌리기 there counts for the tools in use too, which would be kept again otherwise
    if (settings.tools && !loaded.tools) markup.useTools(firstTools);
    useSettings(loaded);
  });
});

const params = new URLSearchParams(location.search);
const file = params.get('file');
const recent = params.get('recent');
if (file) void openUrl(file);
else if (recent) void recentById(recent).then((entry) => (entry ? openRecent(entry) : showEmpty()), () => showEmpty());
else if (!openCount) showEmpty(); // a file may have been dropped while the settings were read
