// Viewer page. Opens a PDF from ?file= (a file:// address sent by the
// background, or the tab the popup sent), from the 「파일 열기」 button or from
// a drop, and shows it in the continuous-scroll page view.
import { extensionSettingsUrl, fileNameFromUrl, originPattern, sourceKind } from '../shared/source.ts';
import { closeSheet, perFrame, showSheet } from './dom.ts';
import { stepZoom } from './geometry.ts';
import { PageView } from './pages.ts';
import { PdfWorker } from './worker-client.ts';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const nameEl = byId('doc-name');
const subEl = byId('doc-sub');
const main = byId('main');
const empty = byId('empty');
const dropzone = byId('dropzone');
const viewBtn = byId<HTMLButtonElement>('view-btn');
const menu = byId('view-menu');
const fileInput = byId<HTMLInputElement>('file-input');

const worker = new PdfWorker();
const view = new PageView(main, byId('pages'), worker, (page, count) => {
  subEl.textContent = `${page + 1} / ${count}쪽`;
});
/** Bumped by every open, so an earlier open that finishes late cannot replace a later one. */
let openCount = 0;

function setTitle(name: string, sub: string): void {
  nameEl.textContent = name;
  subEl.textContent = sub;
  document.title = name;
}

/** Back to the empty viewer; `name` and `sub` stay in the title while a sheet explains why. */
function showEmpty(name = 'Hossam PDF Viewer', sub = '열린 문서 없음'): void {
  view.clear();
  menu.togglePopover(false);
  empty.hidden = false;
  viewBtn.hidden = true;
  setTitle(name, sub);
}

// ---------- opening ----------

const LOCAL_UNREADABLE = '파일을 옮기거나 지웠을 수 있습니다. 파일을 다시 열어 보세요.';
const WEB_UNREADABLE = '주소가 바뀌었거나 연결이 끊겼을 수 있습니다. 원래 페이지에서 다시 열어 보세요.';

/** Reads the bytes with `read`, opens them in the worker and shows the pages. */
async function open(name: string, read: () => Promise<ArrayBuffer>, unreadable = LOCAL_UNREADABLE): Promise<void> {
  const ticket = ++openCount;
  closeSheet();
  menu.togglePopover(false);
  setTitle(name, '불러오는 중');
  const data = await read().catch(() => null);
  // checked before the worker gets the data: the worker keeps one document,
  // and it has to be the one the latest open asked for
  if (ticket !== openCount) return;
  if (!data) return cannotOpen(name, `「${name}」를 읽지 못했습니다`, unreadable);
  const opened = await worker.open(data).catch(() => null);
  if (ticket !== openCount) return;
  if (!opened) return engineFailed();
  const { doc, result } = opened;
  if (result.ok) {
    empty.hidden = true;
    viewBtn.hidden = false;
    view.show(doc, result.pages);
    main.focus();
  } else if (result.reason === 'password') {
    // Placeholder until stage 3 adds the password sheet (mockup S13, S14).
    cannotOpen(name, `「${name}」에 암호가 걸려 있습니다`, '암호가 걸린 PDF는 아직 열 수 없습니다.', 'lock');
  } else {
    cannotOpen(name, `「${name}」를 열 수 없습니다`, '파일이 손상됐거나 PDF가 아닙니다. 파일을 만든 프로그램에서 PDF로 다시 저장해 보세요.');
  }
}

const openFile = (file: File) => open(file.name, () => file.arrayBuffer());

async function openUrl(url: string): Promise<void> {
  const kind = sourceKind(url);
  if (!kind) return showEmpty();
  const name = fileNameFromUrl(url);
  if (kind === 'file') {
    if (await chrome.extension.isAllowedFileSchemeAccess()) await open(name, () => readFileUrl(url));
    else askFileAccess(name);
  } else if (await chrome.permissions.contains({ origins: [originPattern(url)] })) {
    await open(name, () => fetchBytes(url), WEB_UNREADABLE);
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
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.arrayBuffer();
}

// ---------- sheets ----------

function cannotOpen(name: string, title: string, text: string, icon = 'warn'): void {
  showEmpty(name, '열 수 없음');
  showSheet({
    icon,
    title,
    text,
    actions: [
      { label: '다른 파일 열기', main: true, run: () => fileInput.click() },
      { label: '닫기', run: () => showEmpty() },
    ],
  });
}

function engineFailed(): void {
  showEmpty();
  showSheet({
    icon: 'warn',
    title: 'PDF를 여는 부품을 불러오지 못했습니다',
    text: '확장을 다시 불러온 뒤 다시 열어 보세요.',
    actions: [{ label: '닫기', run: () => {} }],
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

// ---------- file button and drop ----------

byId('open-btn').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) void openFile(file);
});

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
  const file = event.dataTransfer?.files[0];
  if (file) void openFile(file);
});

// ---------- zoom ----------

// The menu is a popover: the browser opens it from the button, and closes it
// on Escape or a click outside. Its place under the button is set in CSS.
menu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  for (const item of menu.querySelectorAll<HTMLElement>('[data-fit]')) {
    const fit = item.dataset.fit;
    const on = fit === 'actual' ? view.fit === 'none' && Math.abs(view.zoom - 1) < 1e-6 : fit === view.fit;
    item.setAttribute('aria-checked', String(on));
  }
});
menu.addEventListener('toggle', (event) => {
  if (event.newState === 'open') (menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.querySelector<HTMLElement>('[data-fit]'))?.focus();
});
menu.addEventListener('click', (event) => {
  const fit = (event.target as Element).closest<HTMLElement>('[data-fit]')?.dataset.fit;
  if (fit === 'width' || fit === 'page') view.setFit(fit);
  else if (fit === 'actual') view.setZoom(1);
  else return;
  menu.hidePopover();
  main.focus();
});
byId('actual-key').textContent = navigator.userAgent.includes('Mac') ? '⌘0' : 'Ctrl+0';

// ⌘+ / ⌘- / ⌘0 (Ctrl on Windows) zoom the document instead of the browser page.
document.addEventListener('keydown', (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || !view.hasPages) return;
  if (event.key === '=' || event.key === '+') view.setZoom(stepZoom(view.zoom, 1));
  else if (event.key === '-') view.setZoom(stepZoom(view.zoom, -1));
  else if (event.key === '0') view.setZoom(1);
  else return;
  event.preventDefault();
});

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

const file = new URLSearchParams(location.search).get('file');
if (file) void openUrl(file);
else showEmpty();
