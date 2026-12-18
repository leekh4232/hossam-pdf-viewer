// Screen check, run only with the owner's approval: loads the built extension
// (dist/) into Playwright's Chromium without a window, takes pictures of the
// viewer and the popup and of the matching mockup boards, and checks what the
// pages show. Usage: node test/screens.ts <folder for pictures and result.json>
// Uses the Chromium already in Playwright's cache; it downloads nothing.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { originPattern, viewerHref } from '../src/shared/source.ts';
import { bookletPdf, notPdf } from './fixtures.ts';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const out = path.resolve(process.argv[2] ?? path.join(tmpdir(), 'hpv-shots'));
type Status = 'PASS' | 'FAIL' | 'SKIP';
const results: { name: string; status: Status; detail?: string }[] = [];
const errors: string[] = [];
const temps: string[] = [];
const contexts: BrowserContext[] = [];

/** Thrown when the test browser cannot set up what a check needs; reported as not checked. */
class Skip extends Error {}

/** Runs one check; a failure is recorded and the next check still runs. */
async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  try {
    results.push({ name, status: 'PASS', detail: (await run()) || undefined });
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 300);
    results.push({ name, status: error instanceof Skip ? 'SKIP' : 'FAIL', detail });
  }
}

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** Starts Chromium with one unpacked extension in a new throwaway profile. */
async function launch(extension: string): Promise<{ context: BrowserContext; id: string }> {
  const context = await chromium.launchPersistentContext(await temp('hpv-profile-'), {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1040, height: 600 },
    // Playwright turns extensions off by default
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  contexts.push(context);
  context.setDefaultTimeout(15_000);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  return { context, id: new URL(worker.url()).host };
}

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(out, `${name}.png`) });

async function newPage(context: BrowserContext, label: string): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${label}: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label}: ${message.text()}`);
  });
  return page;
}

/** Opens an address the extension sends elsewhere; the first navigation is cut short on purpose. */
async function gotoRedirected(page: Page, url: string): Promise<void> {
  await page.goto(url).catch((error: Error) => {
    if (!/ERR_ABORTED|interrupted by another navigation|Download is starting/.test(error.message)) throw error;
  });
}

const text = (page: Page, selector: string) => page.locator(selector).innerText();
const firstPicture = (page: Page) => page.locator('.page canvas').first().waitFor({ timeout: 20_000 });
const pageWidth = async (page: Page) => (await page.locator('.page').first().boundingBox())?.width ?? 0;

/** Share of dark pixels in the first page picture, to tell a drawn page from a blank one. */
function inkOnFirstPage(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.page canvas');
    if (!canvas) return 0;
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 128) dark++;
    return dark / (data.length / 4);
  });
}

/** Whether the extension may read file:// addresses, asked from one of its own pages. */
async function fileAccess(context: BrowserContext, id: string): Promise<boolean> {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${id}/popup.html`, { timeout: 5_000 });
    return await page.evaluate(() => chrome.extension.isAllowedFileSchemeAccess());
  } finally {
    await page.close();
  }
}

/**
 * Turns 「파일 URL에 대한 액세스 허용」 off the way chrome://extensions does, in the
 * throwaway test profile only. That reloads the extension, so this waits until
 * its pages open again. Gives '' once access is off, else why not.
 */
async function turnOffFileAccess(context: BrowserContext, id: string): Promise<string> {
  const settings = await context.newPage();
  try {
    await settings.goto(`chrome://extensions/?id=${id}`);
    await settings.evaluate(
      (id) => (chrome as unknown as { developerPrivate: any }).developerPrivate.updateExtensionConfiguration({ extensionId: id, fileAccess: false }),
      id,
    );
  } catch (error) {
    return `the setting could not be changed: ${error}`;
  } finally {
    await settings.close();
  }
  let why = '';
  for (let tries = 0; tries < 20; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      if (!(await fileAccess(context, id))) return '';
      why = 'file access stayed on';
    } catch (error) {
      why = `the extension did not come back after the reload: ${String(error).split('\n')[0]}`;
    }
  }
  return why;
}

/** Pictures the toolbar popup, opened as a page; `warned` is whether it shows the file access warning. */
async function popupCheck(context: BrowserContext, id: string, name: string, warned: boolean): Promise<void> {
  const popup = await newPage(context, 'popup');
  try {
    await popup.setViewportSize({ width: 380, height: 320 });
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.locator('#open-file').waitFor();
    await popup.locator('#access-sec').waitFor({ state: warned ? 'visible' : 'hidden' });
    await popup.locator('.popup').screenshot({ path: path.join(out, `${name}.png`) });
  } finally {
    await popup.close();
  }
}

/**
 * A copy of the build whose manifest already holds `origin`, as if the user
 * had allowed the site: a test browser cannot answer Chrome's permission prompt.
 */
async function buildAllowing(origin: string): Promise<string> {
  const copy = await temp('hpv-allowed-');
  await cp(dist, copy, { recursive: true });
  const file = path.join(copy, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.host_permissions.push(origin);
  await writeFile(file, JSON.stringify(manifest));
  return copy;
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const files = await temp('hpv-files-');
const booklet = path.join(files, 'Urban garden guide.pdf');
await writeFile(booklet, bookletPdf(3));
const broken = path.join(files, 'broken.pdf');
await writeFile(broken, notPdf());
const bookletUrl = pathToFileURL(booklet).href;

const server = createServer((request, response) => {
  if (request.url === '/docs/guide.pdf') {
    response.writeHead(200, { 'content-type': 'application/pdf' });
    response.end(bookletPdf(2));
  } else {
    response.writeHead(404).end();
  }
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const webPdf = `http://127.0.0.1:${(server.address() as AddressInfo).port}/docs/guide.pdf`;

try {
  const { context, id } = await launch(dist);
  const viewerUrl = `chrome-extension://${id}/viewer.html`;
  const viewer = await newPage(context, 'viewer');

  await check('빈 화면', async () => {
    await viewer.goto(viewerUrl);
    await viewer.locator('#dropzone').waitFor();
    await shot(viewer, 'empty');
    assert.equal(await text(viewer, '#doc-sub'), '열린 문서 없음');
  });

  await check('파일 열기로 연 문서', async () => {
    await viewer.setInputFiles('#file-input', booklet);
    await firstPicture(viewer);
    await shot(viewer, 'doc');
    assert.equal(await text(viewer, '#doc-name'), 'Urban garden guide.pdf');
    assert.equal(await text(viewer, '#doc-sub'), '1 / 3쪽');
    const ink = await inkOnFirstPage(viewer);
    assert.ok(ink > 0.005, `page looks blank (${ink})`);
    return `글자 픽셀 비율 ${ink.toFixed(3)}`;
  });

  await check('어두운 모드', async () => {
    await viewer.emulateMedia({ colorScheme: 'dark' });
    await shot(viewer, 'doc-dark');
    await viewer.emulateMedia({ colorScheme: 'light' });
  });

  await check('확대·100%·폭 맞춤', async () => {
    const fitted = await pageWidth(viewer);
    await viewer.keyboard.press('Control+Equal');
    await viewer.waitForTimeout(300);
    const bigger = await pageWidth(viewer);
    assert.ok(bigger > fitted, `⌘+ ${fitted} → ${bigger}`);
    await viewer.keyboard.press('Control+Digit0');
    await firstPicture(viewer);
    const actual = await pageWidth(viewer);
    assert.ok(Math.abs(actual - 793) <= 1, `100% width ${actual}`);
    await shot(viewer, 'zoom-100');
    await viewer.click('#view-btn');
    await viewer.locator('#view-menu').waitFor();
    await shot(viewer, 'view-menu');
    assert.equal(await viewer.locator('[data-fit="actual"]').getAttribute('aria-checked'), 'true');
    await viewer.click('[data-fit="width"]');
    await viewer.waitForTimeout(300);
    const refit = await pageWidth(viewer);
    assert.ok(Math.abs(refit - fitted) <= 1, `fit width ${fitted} → ${refit}`);
    return `폭 맞춤 ${fitted.toFixed(0)}px, ⌘+ ${bigger.toFixed(0)}px, 100% ${actual.toFixed(0)}px`;
  });

  await check('끝까지 스크롤', async () => {
    await viewer.locator('#main').evaluate((main) => main.scrollTo(0, main.scrollHeight));
    await viewer.waitForFunction(() => document.getElementById('doc-sub')?.textContent === '3 / 3쪽');
    await viewer.locator('.page').nth(2).locator('canvas').waitFor();
    await shot(viewer, 'scrolled');
  });

  await check('열 수 없는 파일', async () => {
    await viewer.setInputFiles('#file-input', broken);
    await viewer.locator('.sheet').waitFor();
    await shot(viewer, 'broken');
    assert.equal(await text(viewer, '#sheet-title'), '「broken.pdf」를 열 수 없습니다');
    await viewer.getByRole('button', { name: '닫기' }).click();
    await viewer.locator('#dropzone').waitFor();
  });

  await check('웹 PDF, 사이트 허락 전', async () => {
    await viewer.goto(viewerHref(viewerUrl, webPdf));
    await viewer.locator('.sheet').waitFor();
    await shot(viewer, 'site-access');
    const title = await text(viewer, '#sheet-title');
    assert.ok(title.includes(new URL(webPdf).host), title);
  });

  const access = await viewer.evaluate(() => chrome.extension.isAllowedFileSchemeAccess());
  await viewer.close();

  await check('주소창으로 연 내 컴퓨터의 PDF', async () => {
    if (!access) throw new Skip('file URL access is off in the test profile');
    const tab = await newPage(context, 'file-url');
    try {
      await gotoRedirected(tab, bookletUrl);
      // the redirect cuts navigations short on the way, so this waits for the page it ends on
      await firstPicture(tab);
      assert.match(tab.url(), /viewer\.html\?file=/);
      assert.equal(await text(tab, '#doc-name'), 'Urban garden guide.pdf');
    } catch (error) {
      throw new Error(`tab at ${tab.url()}: ${error instanceof Error ? error.message : error}`);
    } finally {
      await shot(tab, 'file-url').catch(() => {});
      await tab.close();
    }
  });

  await check('확장 팝업', async () => {
    await popupCheck(context, id, 'popup', !access);
    return `파일 주소 접근 ${access ? '켜짐' : '꺼짐'}`;
  });

  await check('시안 화면', async () => {
    const mockup = await newPage(context, 'mockup');
    await mockup.setViewportSize({ width: 1120, height: 800 });
    await mockup.goto(pathToFileURL(path.join(root, 'mockup', 'index.html')).href);
    for (const board of ['S1', 'S2', 'S22', 'S27', 'S28', 'S30']) {
      await mockup.locator(`#${board}`).screenshot({ path: path.join(out, `mockup-${board}.png`) });
    }
    await mockup.close();
  });

  await check('웹 PDF, 사이트 허락 뒤', async () => {
    const allowed = await launch(await buildAllowing(originPattern(webPdf)));
    const tab = await newPage(allowed.context, 'web');
    await tab.goto(viewerHref(`chrome-extension://${allowed.id}/viewer.html`, webPdf));
    await firstPicture(tab);
    await shot(tab, 'web');
    assert.equal(await text(tab, '#doc-sub'), '1 / 2쪽');
  });

  // Last, because turning file URL access off reloads the extension.
  const off = access ? await turnOffFileAccess(context, id) : '';
  await check('파일 주소 접근이 꺼졌을 때', async () => {
    if (off) throw new Skip(off);
    const page = await newPage(context, 'file-access-off');
    await page.goto(viewerHref(viewerUrl, bookletUrl));
    await page.locator('.sheet').waitFor();
    await shot(page, 'file-access-off');
    assert.equal(await text(page, '#sheet-title'), '내 컴퓨터의 PDF를 열지 못합니다');
    await page.close();
  });
  await check('확장 팝업, 파일 주소 접근 꺼짐', async () => {
    if (off) throw new Skip(off);
    await popupCheck(context, id, 'popup-access-off', true);
  });
} finally {
  for (const context of contexts) await context.close();
  server.close();
  for (const dir of temps) await rm(dir, { recursive: true, force: true });
}

const count = (status: Status) => results.filter((r) => r.status === status).length;
await writeFile(path.join(out, 'result.json'), JSON.stringify({ results, errors }, null, 2));
for (const r of results) console.log(`${r.status} ${r.name}${r.detail ? ` - ${r.detail}` : ''}`);
for (const e of errors) console.log(`ERROR ${e}`);
console.log(`${count('PASS')} passed, ${count('FAIL')} failed, ${count('SKIP')} not checked, ${errors.length} page errors`);
process.exitCode = count('FAIL') || errors.length ? 1 : 0;
