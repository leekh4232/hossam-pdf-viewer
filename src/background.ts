// Sends a PDF to the viewer before Chrome's own PDF viewer shows it: a .pdf
// opened from this computer (file://), unless 환경 설정 turned that off, and a
// web address ending in .pdf while 웹 PDF 자동으로 열기 is on, which is while the
// extension may read every site (S30, S31). Reading a file needs 「파일 URL에
// 대한 액세스 허용」; without it the viewer and the popup say how to turn it on.
import { loadSettings } from './shared/settings.ts';
import { isPdfUrl, viewerHref, webAutoOn } from './shared/source.ts';

const VIEWER = chrome.runtime.getURL('viewer.html');

/** Opens the PDF a tab is going to in the viewer instead, when `wanted` settles true. */
function redirect({ tabId, frameId, url }: chrome.webNavigation.WebNavigationBaseCallbackDetails, wanted: () => Promise<boolean>): void {
  if (frameId !== 0 || !isPdfUrl(url)) return;
  void wanted().then<unknown>((yes) => yes && chrome.tabs.update(tabId, { url: viewerHref(VIEWER, url) }));
}

const fileRedirect = () => loadSettings().then(({ fileRedirect }) => fileRedirect);

chrome.webNavigation.onBeforeNavigate.addListener((details) => redirect(details, fileRedirect), { url: [{ schemes: ['file'] }] });
// the filter keeps the background asleep for other web addresses; isPdfUrl() checks the rest
chrome.webNavigation.onBeforeNavigate.addListener((details) => redirect(details, webAutoOn), {
  url: [
    // in any case, as .Pdf; the address without its query and fragment
    { schemes: ['http', 'https'], originAndPathMatches: '\\.[Pp][Dd][Ff]$' },
  ],
});
