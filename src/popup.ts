// Toolbar popup (mockup S30): opens the PDF in this tab in the viewer, opens an
// empty viewer for a file on this computer or a recent document, says when
// file URL access is off, and else turns 웹 PDF 자동으로 열기 on or off; 설정
// opens 환경 설정, and 도움말 opens the manual on the web. Clicking the icon
// grants activeTab, which lets the popup read this tab's address.
import { recentList } from './shared/recent.ts';
import { extensionSettingsUrl, HELP_URL, isPdfUrl, setWebAuto, sourceKind, viewerHref, webAutoOn } from './shared/source.ts';
import { byId, isOn, recentRow, setOn } from './viewer/dom.ts';

const VIEWER = chrome.runtime.getURL('viewer.html');

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const tabId = tab?.id;
const url = tab?.url ?? '';
if (tabId !== undefined && isPdfUrl(url)) {
  const where = sourceKind(url) === 'file' ? '내 컴퓨터' : new URL(url).hostname;
  byId('tab-info').textContent = `이 탭: ${where}의 PDF`;
  byId('tab-sec').hidden = false;
  byId('open-tab').addEventListener('click', () => {
    void chrome.tabs.update(tabId, { url: viewerHref(VIEWER, url) });
    window.close();
  });
}

byId('open-file').addEventListener('click', () => {
  void chrome.tabs.create({ url: VIEWER });
  window.close();
});

/** Recent documents under 「파일 열기」; the empty viewer shows more. */
const RECENT_SHOWN = 3;
const [recent, fileAccess] = await Promise.all([recentList().catch(() => []), chrome.extension.isAllowedFileSchemeAccess()]);
const now = Date.now();
const rows = recent.slice(0, RECENT_SHOWN).map((entry) => {
  const row = recentRow(entry, now);
  // a file picked or dropped earlier opens through its handle, which only the viewer can ask leave for
  const href = entry.url ? viewerHref(VIEWER, entry.url) : `${VIEWER}?recent=${encodeURIComponent(entry.id)}`;
  row.addEventListener('click', () => {
    void chrome.tabs.create({ url: href });
    window.close();
  });
  return row;
});
byId('open-file').after(...rows);

if (!fileAccess) {
  byId('access-sec').hidden = false;
  byId('open-settings').addEventListener('click', () => {
    void chrome.tabs.create({ url: extensionSettingsUrl(chrome.runtime.id) });
    window.close();
  });
} else {
  // on while the extension may read every site; the browser asks first, so the request goes out right in the click
  const web = byId('web-auto');
  const showWeb = async () => setOn(web, await webAutoOn());
  web.addEventListener('click', () => void setWebAuto(!isOn(web)).finally(showWeb));
  await showWeb();
  byId('web-sec').hidden = false;
}

byId('open-options').addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
  window.close();
});

byId('open-help').addEventListener('click', () => {
  void chrome.tabs.create({ url: HELP_URL });
  window.close();
});
