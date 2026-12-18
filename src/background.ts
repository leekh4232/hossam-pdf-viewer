// Sends a .pdf opened from this computer (file://) to the viewer before
// Chrome's own PDF viewer shows it. Reading the file needs 「파일 URL에 대한
// 액세스 허용」; without it the viewer and the popup say how to turn it on.
import { isPdfUrl, viewerHref } from './shared/source.ts';

const VIEWER = chrome.runtime.getURL('viewer.html');

chrome.webNavigation.onBeforeNavigate.addListener(
  ({ tabId, frameId, url }) => {
    if (frameId === 0 && isPdfUrl(url)) void chrome.tabs.update(tabId, { url: viewerHref(VIEWER, url) });
  },
  { url: [{ schemes: ['file'] }] },
);
