// Toolbar popup (mockup S30): opens the PDF in this tab in the viewer, opens an
// empty viewer for a file on this computer, and says when file URL access is off.
// Clicking the icon grants activeTab, which lets the popup read this tab's address.
import { extensionSettingsUrl, isPdfUrl, sourceKind, viewerHref } from './shared/source.ts';

const VIEWER = chrome.runtime.getURL('viewer.html');
const byId = (id: string) => document.getElementById(id) as HTMLElement;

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

if (!(await chrome.extension.isAllowedFileSchemeAccess())) {
  byId('access-sec').hidden = false;
  byId('open-settings').addEventListener('click', () => {
    void chrome.tabs.create({ url: extensionSettingsUrl(chrome.runtime.id) });
    window.close();
  });
}
