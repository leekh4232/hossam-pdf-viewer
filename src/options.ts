// 환경 설정 (mockup S31), the extension's options page: how PDFs open, the
// markup tools and their colors, the keys (단축키), saving, what this browser
// keeps for documents (bookmarks and changes not saved yet), and the parts the
// extension is made with. Each setting is kept as soon as it changes; a viewer
// open meanwhile takes them when it shows again.
import { bookmarkList, draftList, dropDraft, keepBookmarks } from './shared/kept.ts';
import { DEFAULTS, KEY_ACTIONS, keyName, loadSettings, MAX_COLORS, saveSetting, SHORTCUT_KEYS, SWATCHES, type Settings } from './shared/settings.ts';
import { setWebAuto, webAutoOn } from './shared/source.ts';
import { byId, icon, isOn, sayError, setOn, showToast } from './viewer/dom.ts';
import { ago, sizeLabel } from './viewer/save.ts';

const { version } = chrome.runtime.getManifest();
byId('version').textContent = `버전 ${version}`;
byId('about-version').textContent = version;
byId('footer-version').textContent = version;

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

/** Keeps setting `id`, and says so when the browser could not. */
function keep<K extends keyof Settings>(id: K, value: Settings[K]): void {
  saveSetting(id, value).catch(() => showToast('설정을 저장하지 못했습니다. 디스크에 빈 공간이 있는지 확인해 주세요.'));
}

/** A switch that keeps setting `id`. */
function switchFor(button: HTMLElement, id: 'fileRedirect' | 'rememberTools' | 'drafts'): void {
  setOn(button, settings[id]);
  button.addEventListener('click', () => {
    setOn(button, !isOn(button));
    keep(id, isOn(button));
  });
}

/** A list that keeps setting `id`. */
function choiceFor<K extends 'layout' | 'side' | 'saveTo'>(select: HTMLSelectElement, id: K): void {
  select.value = settings[id];
  select.addEventListener('change', () => keep(id, select.value as Settings[K]));
}

switchFor(byId('file-redirect'), 'fileRedirect');
switchFor(byId('remember-tools'), 'rememberTools');
switchFor(byId('drafts'), 'drafts');
choiceFor(byId<HTMLSelectElement>('layout'), 'layout');
choiceFor(byId<HTMLSelectElement>('side'), 'side');
choiceFor(byId<HTMLSelectElement>('save-to'), 'saveTo');
byId('reset-tools').addEventListener('click', () => keep('tools', null));
const fadeSeconds = byId<HTMLSelectElement>('fade-seconds');
fadeSeconds.value = String(settings.fadeSeconds);
fadeSeconds.addEventListener('change', () => keep('fadeSeconds', Number(fadeSeconds.value)));

// ---------- the colors of the pen and the marker ----------

/** The colors a list takes as one is added, each once: the mockup's, then others. */
const MORE_COLORS = [...SWATCHES.map(([, hex]) => hex), '#ff9500', '#af52de', '#5ac8fa', '#ff2d55', '#a2845e', '#8e8e93'];

/** The color list of setting `id` in `box`, whose colors are changed, taken out and added to; gives what sets it back to the first list. */
function colorList(box: HTMLElement, id: 'penColors' | 'markerColors', name: string): () => void {
  let colors = settings[id];
  const use = (next: string[]) => {
    colors = next;
    keep(id, colors);
    show();
  };
  const show = () => {
    box.replaceChildren(
      ...colors.map((hex, i) => {
        const chip = Object.assign(document.createElement('span'), { className: 'chip' });
        const input = Object.assign(document.createElement('input'), { type: 'color', value: hex });
        input.setAttribute('aria-label', `${name} ${i + 1}`);
        input.addEventListener('change', () => use(colors.with(i, input.value)));
        // a list keeps one color at least
        const out = Object.assign(document.createElement('button'), { type: 'button', className: 'x', title: '빼기', hidden: colors.length === 1 });
        out.setAttribute('aria-label', `${name} ${i + 1} 빼기`);
        out.append(icon('x'));
        out.addEventListener('click', () => use(colors.toSpliced(i, 1)));
        chip.append(input, out);
        return chip;
      }),
    );
    const add = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: '색 더하기', disabled: colors.length >= MAX_COLORS });
    add.addEventListener('click', () => use([...colors, MORE_COLORS.find((hex) => !colors.includes(hex))!]));
    box.append(add);
  };
  show();
  return () => use(DEFAULTS[id]);
}

const resets = [colorList(byId('pen-colors'), 'penColors', '펜 색'), colorList(byId('marker-colors'), 'markerColors', '형광펜 색')];
byId('reset-colors').addEventListener('click', () => resets.forEach((reset) => reset()));

// ---------- 단축키 ----------

// An action may have several keys, each on a button, and a + button after
// them. A button waits for a key while pressed: the key takes the place of
// the button's own or, on +, is added. Backspace or Delete takes the
// button's key away, a key another action has is refused, and a key that
// cannot be a shortcut is passed over.
const shortcuts = { ...settings.shortcuts };
/** What is wrong with the key last pressed, under the name of its action. */
const keyError = Object.assign(document.createElement('small'), { className: 'errtxt', hidden: true });
keyError.setAttribute('role', 'alert');
/** Shows each action's keys again. */
const showKeys: (() => void)[] = [];
/** The actions shown under 「쪽 넘기기와 발표」. */
const PAGE_ACTIONS = ['next', 'prev', 'present', 'fade', 'board', 'blank'];

/** A button showing `text` that waits for a key while pressed and gives it to `got`, '' for Backspace or Delete. */
function keyButton(text: string, label: string, got: (code: string) => void): HTMLButtonElement {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn key' });
  button.setAttribute('aria-label', label);
  const waiting = () => button.getAttribute('aria-pressed') === 'true';
  const show = () => {
    button.setAttribute('aria-pressed', 'false');
    button.textContent = text;
  };
  button.addEventListener('click', () => {
    if (waiting()) return show();
    sayError(keyError, '');
    button.setAttribute('aria-pressed', 'true');
    button.textContent = '키를 누르세요';
  });
  button.addEventListener('blur', show);
  button.addEventListener('keydown', (event) => {
    if (!waiting() || event.code === 'Tab' || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    const code = event.code === 'Backspace' || event.code === 'Delete' ? '' : event.code;
    if (!code || SHORTCUT_KEYS.test(code)) got(code);
  });
  show();
  return button;
}

for (const [action, name] of KEY_ACTIONS) {
  const row = Object.assign(document.createElement('div'), { className: 'lrow' });
  const label = Object.assign(document.createElement('span'), { className: 'l', textContent: name });
  const box = Object.assign(document.createElement('span'), { className: 'keys' });
  /** Shows the keys, with the focus on the button in place `focus`, if any. */
  const show = (focus = -1) => {
    const keys = shortcuts[action];
    box.replaceChildren(
      ...keys.map((code, i) => keyButton(keyName(code), `${name} 단축키 ${keyName(code)}`, (got) => put(i, got))),
      keyButton('+', `${name} 단축키 더하기`, (got) => put(keys.length, got)),
    );
    (box.children[focus] as HTMLElement | undefined)?.focus();
  };
  /** Puts `code` in place `i` of the keys, after the last one to add it; '' takes the key there away. */
  const put = (i: number, code: string) => {
    const keys = shortcuts[action];
    const other = code ? KEY_ACTIONS.find(([a]) => a !== action && shortcuts[a].includes(code)) : undefined;
    if (other) {
      label.append(keyError);
      sayError(keyError, `${keyName(code)} 키는 이미 「${other[1]}」에 쓰고 있습니다`);
    } else if (!keys.includes(code)) {
      shortcuts[action] = code ? keys.toSpliced(i, 1, code) : keys.toSpliced(i, 1);
      keep('shortcuts', { ...shortcuts });
    }
    show(i);
  };
  show();
  showKeys.push(show);
  row.append(label, box);
  byId(action.startsWith('color') ? 'color-keys' : PAGE_ACTIONS.includes(action) ? 'page-keys' : 'tool-keys').append(row);
}
byId('reset-keys').addEventListener('click', () => {
  Object.assign(shortcuts, DEFAULTS.shortcuts);
  keep('shortcuts', { ...shortcuts });
  sayError(keyError, '');
  for (const show of showKeys) show();
});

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
  byId('draft-docs').replaceChildren(...drafts.map(({ id, name, keptAt, size }) => keptRow(name, `${ago(keptAt, now)} 보관 · ${sizeLabel(size)}`, () => dropDraft(id, keptAt))));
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
