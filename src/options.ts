// 환경 설정 (mockup S31), the extension's options page: how PDFs open, the
// markup tools, saving, what this browser keeps for documents (bookmarks and
// changes not saved yet), and the parts the extension is made with. Each
// setting is kept as soon as it changes; a viewer open meanwhile takes them
// when it shows again.
import { bookmarkList, draftList, dropDraft, keepBookmarks } from './shared/kept.ts';
import { loadSettings, saveSetting, type Settings } from './shared/settings.ts';
import { setWebAuto, webAutoOn } from './shared/source.ts';
import { byId, icon, isOn, setOn } from './viewer/dom.ts';
import { ago, sizeLabel } from './viewer/save.ts';

const { version } = chrome.runtime.getManifest();
byId('version').textContent = `버전 ${version}`;
byId('about-version').textContent = version;

// the sections, one at a time
const nav = byId('nav');
nav.addEventListener('click', (event) => {
  const tab = (event.target as Element).closest('[role=tab]');
  if (!tab) return;
  for (const other of nav.querySelectorAll('[role=tab]')) {
    other.setAttribute('aria-selected', String(other === tab));
    byId(other.getAttribute('aria-controls')!).hidden = other !== tab;
  }
});

const settings = await loadSettings();

/** A switch that keeps setting `id`. */
function switchFor(button: HTMLElement, id: 'fileRedirect' | 'rememberTools' | 'drafts'): void {
  setOn(button, settings[id]);
  button.addEventListener('click', () => {
    setOn(button, !isOn(button));
    void saveSetting(id, isOn(button));
  });
}

/** A list that keeps setting `id`. */
function choiceFor<K extends 'layout' | 'side' | 'saveTo'>(select: HTMLSelectElement, id: K): void {
  select.value = settings[id];
  select.addEventListener('change', () => void saveSetting(id, select.value as Settings[K]));
}

switchFor(byId('file-redirect'), 'fileRedirect');
switchFor(byId('remember-tools'), 'rememberTools');
switchFor(byId('drafts'), 'drafts');
choiceFor(byId<HTMLSelectElement>('layout'), 'layout');
choiceFor(byId<HTMLSelectElement>('side'), 'side');
choiceFor(byId<HTMLSelectElement>('save-to'), 'saveTo');
byId('reset-tools').addEventListener('click', () => void saveSetting('tools', null));

const fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
byId('file-access').textContent = `파일 URL 접근이 켜져 있어야 합니다 · 지금 ${fileAccess ? '켜짐' : '꺼짐'}`;

// 웹 PDF 자동으로 열기 is on while the extension may read every site; 확장 아이콘으로만 열기 is the same switch the other way round
const webAuto = byId('web-auto');
const webIcon = byId('web-icon');
const showWeb = async () => {
  const on = await webAutoOn();
  setOn(webAuto, on);
  setOn(webIcon, !on);
};
const setWeb = (on: boolean) => void setWebAuto(on).finally(showWeb);
webAuto.addEventListener('click', () => setWeb(!isOn(webAuto)));
webIcon.addEventListener('click', () => setWeb(isOn(webIcon)));
chrome.permissions.onAdded.addListener(() => void showWeb());
chrome.permissions.onRemoved.addListener(() => void showWeb());
await showWeb();

// ---------- what this browser keeps ----------

/** A row of a kept list: the document's name, what is kept, and a button that deletes it. */
function keptRow(name: string, what: string, drop: () => Promise<void>): HTMLElement {
  const row = Object.assign(document.createElement('div'), { className: 'lrow' });
  const label = Object.assign(document.createElement('span'), { className: 'l' });
  label.append(Object.assign(document.createElement('span'), { className: 'n', textContent: name, title: name }), Object.assign(document.createElement('small'), { textContent: what }));
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn danger', textContent: '지우기' });
  button.setAttribute('aria-label', `「${name}」 ${what} 지우기`);
  button.addEventListener('click', () => void drop().then(showKept, showKept));
  row.append(icon('doc', 'sm'), label, button);
  return row;
}

async function showKept(): Promise<void> {
  const [bookmarks, drafts] = await Promise.all([bookmarkList().catch(() => []), draftList().catch(() => [])]);
  const now = Date.now();
  byId('bookmark-docs').replaceChildren(...bookmarks.map(({ id, name, marks }) => keptRow(name, `북마크 ${marks.length}개`, () => keepBookmarks(id, name, []))));
  byId('draft-docs').replaceChildren(...drafts.map(({ id, name, keptAt, size }) => keptRow(name, `${ago(keptAt, now)} 보관 · ${sizeLabel(size)}`, () => dropDraft(id))));
  byId('bookmark-docs').hidden = !bookmarks.length;
  byId('bookmarks-none').hidden = bookmarks.length > 0;
  byId('draft-docs').hidden = !drafts.length;
  byId('drafts-none').hidden = drafts.length > 0;
}

await showKept();
// a viewer may keep more meanwhile
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void showKept();
});
