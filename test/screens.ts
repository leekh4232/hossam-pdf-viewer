// Screen check, run only with the owner's approval: loads the built extension
// (dist/) into Playwright's Chromium without a window, takes pictures of the
// viewer and the popup and of the matching mockup boards, and checks what the
// pages show. Usage: node test/screens.ts <folder for pictures and result.json>
// [built extension, dist/ when left out] [part, 1 to 5]
// Without a part all five run side by side, each in a browser of its own.
// Uses the Chromium already in Playwright's cache; it downloads nothing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as mupdf from 'mupdf';
import { chromium, type BrowserContext, type Dialog, type Locator, type Page } from 'playwright-core';
import { originPattern, viewerHref } from '../src/shared/source.ts';
import { reduction } from '../src/viewer/compress.ts';
import { sizeLabel } from '../src/viewer/save.ts';
import * as engine from '../src/worker/engine.ts';
import { bookletPdf, choicesPdf, formPdf, keptValues, lockedPdf, misplaced, notPdf, redOverBluePng, scanPdf, signedPdf, squaresPdf } from './fixtures.ts';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.resolve(process.argv[3] ?? path.join(root, 'dist'));
const out = path.resolve(process.argv[2] ?? path.join(tmpdir(), 'hpv-shots'));
const PARTS = 5;
/** The part to run, 0 for all of them. */
const only = Number(process.argv[4] ?? 0);
/** The part the checks from here on belong to; one starts where a new document is opened. */
let part = 1;
type Status = 'PASS' | 'FAIL' | 'SKIP';
const results: { name: string; status: Status; detail?: string }[] = [];
const errors: string[] = [];
/** A variable font every Mac has. */
const SKIA = '/System/Library/Fonts/Supplemental/Skia.ttf';
const temps: string[] = [];
const contexts: BrowserContext[] = [];

/** Thrown when the test browser cannot set up what a check needs; reported as not checked. */
class Skip extends Error {}

/** Runs one check; a failure is recorded and the next check still runs. */
async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  if (part !== only) return;
  try {
    results.push({ name, status: 'PASS', detail: (await run()) || undefined });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // the line it stopped at, as a wait's message does not tell which of the same waits it was
    const line = error instanceof Error ? error.stack?.match(/screens\.ts:(\d+)/)?.[1] : undefined;
    const detail = `${line ? `${line}행: ` : ''}${message}`.replace(/\s+/g, ' ').slice(0, 300);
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
    // beside the sidebar an A4 page has no room at 100%: the documents here still open in the layout picked, as they are upright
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

/** Notes the page's errors, which the result reports with the checks. */
function watch(page: Page, label: string): Page {
  page.on('pageerror', (error) => errors.push(`${label}: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label}: ${message.text()}`);
  });
  return page;
}

async function newPage(context: BrowserContext, label: string): Promise<Page> {
  return watch(await context.newPage(), label);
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
const pageShown = (page: Page, sub: string) => page.waitForFunction((sub) => document.getElementById('doc-sub')?.textContent === sub, sub);

/**
 * Makes the viewer's file picker hand over a file with `bytes`, kept in the
 * page's private file system, as if the user had picked it: a test browser
 * cannot work the real picker.
 */
async function stubPicker(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  await page.evaluate(
    async ({ name, data }) => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
      const writer = await handle.createWritable();
      await writer.write(new Uint8Array(data));
      await writer.close();
      window.showOpenFilePicker = async () => [handle];
    },
    { name, data: [...bytes] },
  );
}

/**
 * Drags a file named `name` holding `bytes` over the left side of the page
 * `index` in the grid of the 「쪽」 mode, and drops it there when `drop`. The
 * drag events are made up: a test browser cannot drag a file in from the computer.
 */
function dragFile(page: Page, name: string, bytes: Uint8Array, index: number, drop: boolean): Promise<void> {
  return page.evaluate(
    ({ name, data, index, drop }) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(data)], name, { type: 'application/pdf' }));
      const cell = document.querySelectorAll('#grid .thumb')[index];
      const r = cell.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, dataTransfer, clientX: r.left + r.width / 4, clientY: r.top + r.height / 2 };
      cell.dispatchEvent(new DragEvent('dragover', init));
      if (drop) cell.dispatchEvent(new DragEvent('drop', init));
    },
    { name, data: [...bytes], index, drop },
  );
}

/** Drops a file named `name` holding `bytes` on the viewer, as a file dragged in from the computer would be. */
function dropOnWindow(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  return page.evaluate(
    ({ name, data }) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(data)], name, { type: 'application/pdf' }));
      document.getElementById('main')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    },
    { name, data: [...bytes] },
  );
}

/** Makes the viewer's save picker hand over a file in the page's private file system, named as the viewer suggests or `name`. */
function stubSavePicker(page: Page, name?: string): Promise<void> {
  return page.evaluate((name) => {
    window.showSaveFilePicker = async (options) => (await navigator.storage.getDirectory()).getFileHandle(name ?? options!.suggestedName!, { create: true });
  }, name);
}

/** The bytes of the file `name` in the page's private file system, where the stubbed pickers keep files. */
async function privateFile(page: Page, name: string): Promise<Uint8Array> {
  const bytes = await page.evaluate(async (name) => {
    const file = await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile();
    return [...new Uint8Array(await file.arrayBuffer())];
  }, name);
  return new Uint8Array(bytes);
}

/** Opens `bytes` with mupdf for `look`, and lets go of the document after. */
function withPdf<T>(bytes: Uint8Array, look: (doc: mupdf.Document) => T): T {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  try {
    return look(doc);
  } finally {
    doc.destroy();
  }
}

/** The first line of each page's text: a booklet page's title, '' for a blank page. */
const firstLines = (doc: mupdf.Document) => Array.from({ length: doc.countPages() }, (_, i) => doc.loadPage(i).toStructuredText('').asText().split('\n')[0]);

/** The names of the documents whose changes the viewer keeps in this browser (임시 보관), read from its database. */
function draftNames(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('hpv');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction('drafts').objectStore('drafts').getAll();
          all.onsuccess = () => resolve(all.result.map((draft: { name: string }) => draft.name));
          all.onerror = () => reject(all.error);
          db.close(); // once the reading is done
        };
      }),
  );
}

/** Waits up to 20 seconds until the viewer keeps the changes of `name` in this browser, or with `kept` false, until it no longer does. */
async function waitForDraft(page: Page, name: string, kept = true): Promise<void> {
  for (let i = 0; i < 80 && (await draftNames(page)).includes(name) !== kept; i++) await page.waitForTimeout(250);
  assert.equal((await draftNames(page)).includes(name), kept, kept ? 'nothing kept' : 'still kept');
}

/** Waits until ⌘C would copy text that starts with `start`, as a copy event shows it. */
function waitForCopy(page: Page, start: string): Promise<unknown> {
  return page.waitForFunction((start) => {
    const data = new DataTransfer();
    document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data }));
    return data.getData('text/plain').startsWith(start);
  }, start);
}

/** The box of `locator` in the window, waited for when it is just being drawn again. */
async function boxOf(locator: Locator): Promise<NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>> {
  for (let i = 0; i < 100; i++) {
    const box = await locator.boundingBox();
    if (box) return box;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no box of ${locator}`);
}

/** Turns a place on the first page, in points, into a place in the window. */
async function firstPageAt(page: Page): Promise<(x: number, y: number) => [number, number]> {
  const box = (await page.locator('.page').first().boundingBox())!;
  return (x, y) => [box.x + (x * box.width) / 595, box.y + (y * box.width) / 595];
}

/** Drags across the start of the first body line of the first page, which is at 146 points from the top. */
async function selectFirstLine(page: Page): Promise<void> {
  const at = await firstPageAt(page);
  await page.mouse.move(...at(72, 146));
  await page.mouse.down();
  await page.mouse.move(...at(200, 146), { steps: 5 });
  await page.mouse.up();
}

/** Drags the mouse from `from` to `to`, places in the window. */
async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
}

/** Drags the mouse across the first page from `from` to `to`, in points. */
async function dragOnFirstPage(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  const at = await firstPageAt(page);
  await drag(page, at(...from), at(...to));
}

/** What a copy event would put on the clipboard now. */
function copied(page: Page): Promise<string> {
  return page.evaluate(() => {
    const data = new DataTransfer();
    document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data }));
    return data.getData('text/plain');
  });
}

type RGB = [r: number, g: number, b: number];

/** Waits until the first page picture has from `min` to `max` pixels near `rgb` within `rect`, in points of the A4 page. */
function waitForPixels(page: Page, rgb: RGB, rect: [number, number, number, number], min: number, max = Infinity): Promise<unknown> {
  return page.waitForFunction(
    ({ rgb, rect, min, max }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('.page canvas');
      if (!canvas) return false;
      const k = canvas.width / 595;
      const [x0, y0, x1, y1] = rect.map((v) => Math.round(v * k));
      const data = canvas.getContext('2d')!.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let near = 0;
      for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - rgb[0]) + Math.abs(data[i + 1] - rgb[1]) + Math.abs(data[i + 2] - rgb[2]) < 90) near++;
      return near >= min && near <= max;
    },
    { rgb, rect, min, max },
  );
}

/** Waits until `locator` finds `n` elements. */
async function waitForCount(locator: Locator, n: number): Promise<void> {
  for (let i = 0; i < 100 && (await locator.count()) !== n; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await locator.count(), n);
}

/** Scrolls so that the height `y`, in points, of the first page is at the top of the view. */
function scrollFirstPageTo(page: Page, y: number): Promise<void> {
  return page.locator('#main').evaluate((main, y) => {
    const box = main.querySelector<HTMLElement>('.page')!;
    main.scrollTop = box.offsetTop + (y * box.offsetWidth) / 595;
  }, y);
}

/** How much ink the first page picture has within `rect`, in points of the A4 page: each pixel by how far it is from white. */
function inkIn(page: Page, rect: [number, number, number, number]): Promise<number> {
  return page.evaluate((rect) => {
    const canvas = document.querySelector<HTMLCanvasElement>('.page canvas')!;
    const [x0, y0, x1, y1] = rect.map((v) => Math.round((v * canvas.width) / 595));
    const { data } = canvas.getContext('2d')!.getImageData(x0, y0, x1 - x0, y1 - y0);
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) ink += (255 - data[i]) / 255;
    return ink;
  }, rect);
}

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
    // Chromium without developer mode switches an unpacked extension off as it reloads; its switch there turns it on again
    await settings.waitForFunction((id) => chrome.management.get(id).then((extension) => !extension.enabled), id, { timeout: 5_000 }).then(
      () => settings.evaluate((id) => chrome.management.setEnabled(id, true), id),
      () => {}, // one that leaves it on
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
    await popup.locator('#open-file ~ .lrow').first().waitFor(); // a recent document, opened by the checks before
    await popup.locator('#access-sec').waitFor({ state: warned ? 'visible' : 'hidden' });
    // 웹 PDF 자동으로 열기 shows only while files can be opened by their address
    await popup.locator('#web-sec').waitFor({ state: warned ? 'hidden' : 'visible' });
    await popup.locator('.popup').screenshot({ path: path.join(out, `${name}.png`) });
  } finally {
    await popup.close();
  }
}

/**
 * A copy of the build whose manifest already holds `origins`, as if the user
 * had allowed the sites: a test browser cannot answer Chrome's permission prompt.
 */
async function buildAllowing(...origins: string[]): Promise<string> {
  const copy = await temp('hpv-allowed-');
  await cp(dist, copy, { recursive: true });
  const file = path.join(copy, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.host_permissions.push(...origins);
  await writeFile(file, JSON.stringify(manifest));
  return copy;
}

/** Writes the results with the pictures, and says them. */
async function report(file: string): Promise<void> {
  const count = (status: Status) => results.filter((r) => r.status === status).length;
  await writeFile(path.join(out, file), JSON.stringify({ results, errors }, null, 2));
  for (const r of results) console.log(`${r.status} ${r.name}${r.detail ? ` - ${r.detail}` : ''}`);
  for (const e of errors) console.log(`ERROR ${e}`);
  console.log(`${count('PASS')} passed, ${count('FAIL')} failed, ${count('SKIP')} not checked, ${errors.length} page errors`);
  process.exitCode = count('FAIL') || errors.length ? 1 : 0;
}
const partFile = (n: number) => `result-${n}.json`;

if (!only) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const parts = Array.from({ length: PARTS }, (_, i) => i + 1);
  // what a part says is said again below, with the others
  await Promise.all(parts.map((n) => new Promise((done) => spawn(process.execPath, [import.meta.filename, out, dist, String(n)], { stdio: ['ignore', 'ignore', 'inherit'] }).on('close', done))));
  for (const n of parts) {
    const file = path.join(out, partFile(n));
    if (!existsSync(file)) {
      results.push({ name: `묶음 ${n}`, status: 'FAIL', detail: '결과를 남기지 못하고 멈춤' });
      continue;
    }
    const ran = JSON.parse(await readFile(file, 'utf8'));
    results.push(...ran.results);
    errors.push(...ran.errors);
  }
  await report('result.json');
  process.exit();
}

await mkdir(out, { recursive: true });
const files = await temp('hpv-files-');
const booklet = path.join(files, 'Urban garden guide.pdf');
await writeFile(booklet, bookletPdf(3));
const bookletUrl = pathToFileURL(booklet).href;

const server = createServer((request, response) => {
  if (request.url === '/docs/guide.pdf') {
    response.writeHead(200, { 'content-type': 'application/pdf' });
    response.end(bookletPdf(2));
  } else if (request.url?.startsWith('/docs/Mixed.Pdf')) {
    response.writeHead(200, { 'content-type': 'application/pdf' });
    response.end(bookletPdf(4));
  } else if (request.url === '/docs/stalled.pdf') {
    // the start of the file, and then nothing more
    response.writeHead(200, { 'content-type': 'application/pdf' });
    response.write('%PDF-1.7');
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
    await stubPicker(viewer, 'Urban garden guide.pdf', bookletPdf(3));
    await viewer.click('#open-btn');
    await firstPicture(viewer);
    await shot(viewer, 'doc');
    assert.equal(await text(viewer, '#doc-name'), 'Urban garden guide.pdf');
    assert.equal(await text(viewer, '#doc-sub'), '1 / 3쪽');
    const ink = await inkOnFirstPage(viewer);
    assert.ok(ink > 0.005, `page looks blank (${ink})`);
    return `글자 픽셀 비율 ${ink.toFixed(3)}`;
  });

  await check('사이드바와 작은 쪽', async () => {
    await viewer.locator('.thumb canvas').first().waitFor();
    assert.equal(await viewer.locator('#side-btn').getAttribute('aria-pressed'), 'true');
    assert.equal(await viewer.locator('.thumb').count(), 3);
    assert.equal((await text(viewer, '.thumb[aria-current=page]')).trim(), '1');
    await viewer.locator('.thumb').nth(2).click();
    await pageShown(viewer, '3 / 3쪽');
    assert.equal((await text(viewer, '.thumb[aria-current=page]')).trim(), '3');
    await viewer.locator('.thumb').first().click();
    await pageShown(viewer, '1 / 3쪽');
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
    await pageShown(viewer, '3 / 3쪽');
    await viewer.locator('.page').nth(2).locator('canvas').waitFor();
    await shot(viewer, 'scrolled');
  });

  await check('목차', async () => {
    await viewer.click('#tab-outline');
    await viewer.locator('.outline li').first().waitFor();
    assert.deepEqual(await viewer.locator('.outline .t').allInnerTexts(), ['Urban Garden Guide', 'Soil and compost', 'Watering']);
    assert.equal(await text(viewer, '.outline li.on .t'), 'Watering'); // the view is at the end, from the check before
    await viewer.locator('.outline .go', { hasText: 'Soil and compost' }).click();
    await pageShown(viewer, '2 / 3쪽');
    assert.equal(await text(viewer, '.outline li.on .t'), 'Soil and compost');
    await shot(viewer, 'outline');
    await viewer.click('#tab-thumbs');
  });

  await check('링크', async () => {
    await viewer.locator('.thumb').first().click();
    const links = viewer.locator('.page').first().locator('.layer.links a');
    await links.first().waitFor();
    assert.equal(await links.count(), 2); // the javascript: link is left out
    assert.equal(await links.nth(1).getAttribute('href'), 'https://www.example.org/');
    assert.equal(await links.nth(1).getAttribute('target'), '_blank');
    await links.first().click();
    await pageShown(viewer, '3 / 3쪽');
  });

  await check('찾기', async () => {
    await viewer.keyboard.press('Control+f');
    await viewer.locator('#find-input').waitFor();
    await viewer.keyboard.type('compost');
    await viewer.waitForFunction(() => /곳 찾음$/.test(document.getElementById('find-status')?.textContent ?? ''));
    const status = await text(viewer, '#find-status');
    const count = Number(/(\d+)곳/.exec(status)?.[1]);
    assert.equal(await viewer.locator('.findhit').count(), count);
    assert.equal(await viewer.locator('#find-list li').count(), count);
    assert.equal(await viewer.locator('.findhit.cur').count(), 1);
    const current = () => viewer.locator('#find-list li').evaluateAll((rows) => rows.findIndex((row) => row.classList.contains('on')));
    const before = await current();
    await viewer.keyboard.press('Enter');
    assert.equal(await current(), (before + 1) % count);
    await shot(viewer, 'find');
    await viewer.keyboard.press('Escape');
    assert.equal(await viewer.locator('.findhit').count(), 0);
    assert.ok(await viewer.locator('#find-btn').isVisible());
    return status;
  });

  await check('글자 선택과 복사', async () => {
    await viewer.locator('.thumb').first().click();
    await pageShown(viewer, '1 / 3쪽');
    await selectFirstLine(viewer);
    await waitForCopy(viewer, 'A single planter');
    assert.ok((await viewer.locator('.layer.sel > *').count()) > 0);
    await shot(viewer, 'selection');
    const at = await firstPageAt(viewer);
    await viewer.mouse.dblclick(...at(95, 146));
    await waitForCopy(viewer, 'single');
  });

  await check('영역 캡처', async () => {
    const capturing = viewer.locator('body[data-capture]');
    const startCapture = async () => {
      await viewer.click('#more-btn');
      await viewer.click('#more-menu [data-act=capture]');
      await capturing.waitFor({ state: 'attached' });
    };
    // the clipboard itself is not checked (DESIGN 「확인하지 못한 것」): the picture written to it is kept instead
    await viewer.evaluate(() => {
      const kept = window as unknown as { picture?: Promise<Blob> };
      navigator.clipboard.write = async ([item]) => {
        kept.picture = item.getType('image/png');
      };
    });
    // Esc lets it go
    await startCapture();
    await viewer.keyboard.press('Escape');
    await capturing.waitFor({ state: 'detached' });
    // a drag across the first line of the first page, 240 by 30 points, selects no text and copies a picture of it
    await startCapture();
    await dragOnFirstPage(viewer, [60, 130], [300, 160]);
    await viewer.waitForFunction(() => document.querySelector('#toast span')?.textContent === '고른 곳을 그림으로 복사했습니다');
    await capturing.waitFor({ state: 'detached' });
    assert.equal(await viewer.locator('.layer.sel > *').count(), 0);
    const { type, width, height, inked } = await viewer.evaluate(async () => {
      const blob = await (window as unknown as { picture: Promise<Blob> }).picture;
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      let inked = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 128) inked++;
      return { type: blob.type, width: bitmap.width, height: bitmap.height, inked };
    });
    assert.equal(type, 'image/png');
    // the page shows at less than 200 dpi here, so it is drawn at 200: 240 by 30 points are 667 by 83 pixels
    assert.ok(Math.abs(width - 667) <= 8 && Math.abs(height - 83) <= 8, `${width}×${height}`);
    assert.ok(inked > 100, `${inked} dark pixels`); // the letters of the line
    return `${width}×${height} PNG, 어두운 화소 ${inked}개`;
  });

  /** Picks an item of the view menu. */
  const choose = async (item: string) => {
    await viewer.click('#view-btn');
    await viewer.click(item);
  };

  await check('보기 설정: 두 쪽, 한 쪽, 읽기 테마', async () => {
    const top = (i: number) => viewer.locator('.page').nth(i).evaluate((el) => (el as HTMLElement).offsetTop);
    await choose('[data-layout="two"]');
    assert.equal(await top(0), await top(1));
    await viewer.locator('.page').nth(1).locator('canvas').waitFor();
    await shot(viewer, 'two-up');
    await choose('[data-layout="single"]');
    assert.equal(await viewer.locator('.page:visible').count(), 1);
    await viewer.keyboard.press('ArrowRight');
    await pageShown(viewer, '2 / 3쪽');
    await viewer.locator('.page.shown canvas').waitFor();
    await shot(viewer, 'single');
    await choose('[data-theme="sepia"]');
    assert.match(await viewer.locator('.page.shown canvas').evaluate((canvas) => getComputedStyle(canvas).filter), /url/);
    await shot(viewer, 'sepia');
    await choose('[data-theme="dark"]');
    await shot(viewer, 'reading-dark');
    await choose('[data-theme="light"]');
    await choose('[data-layout="continuous"]');
  });

  await check('쪽 넘김 키', async () => {
    const main = viewer.locator('#main');
    const scrolled = () => main.evaluate((el) => ({ top: Math.round(el.scrollTop), left: Math.round(el.scrollLeft) }));
    /** Where the view's top is when page `i` is at its top, with the space goTo leaves above it. */
    const topOf = (i: number) => viewer.locator('.page').nth(i).evaluate((el) => (el as HTMLElement).offsetTop - 22);
    const press = async (key: string, page: number) => {
      await viewer.keyboard.press(key);
      await pageShown(viewer, `${page} / 3쪽`);
    };
    // 연속 스크롤: ] ↓ → go on and [ ↑ ← go back, each to the top of a page
    await main.evaluate((el) => el.scrollTo(0, 0));
    await pageShown(viewer, '1 / 3쪽');
    await main.focus();
    await press(']', 2);
    assert.equal((await scrolled()).top, await topOf(1));
    await press('ArrowDown', 3);
    await press('ArrowUp', 2);
    await press('[', 1);
    await press('ArrowRight', 2);
    await press('ArrowLeft', 1);
    await press('PageDown', 2);
    await press('PageUp', 1);
    // partway down a page, going back starts at its own top
    await press('ArrowDown', 2);
    await main.evaluate((el) => (el.scrollTop += 300));
    await viewer.keyboard.press('ArrowUp');
    await viewer.waitForFunction((top) => Math.round(document.getElementById('main')!.scrollTop) === top, await topOf(1));
    // zoomed in, the arrows still turn the pages and leave the sideways scroll as it is
    await viewer.keyboard.press('Control+Equal');
    await viewer.keyboard.press('Control+Equal');
    const { left } = await scrolled();
    await press('ArrowRight', 3);
    assert.deepEqual(await scrolled(), { top: await topOf(2), left });
    // held down, a page key keeps turning
    await viewer.keyboard.down('ArrowUp');
    await viewer.keyboard.down('ArrowUp');
    await viewer.keyboard.up('ArrowUp');
    await pageShown(viewer, '1 / 3쪽');
    await choose('[data-fit="width"]');
    // 두 쪽: a row at a time
    await choose('[data-layout="two"]');
    await press('ArrowDown', 3);
    await press('ArrowUp', 1);
    // 한 쪽 보기: Page Up goes to the top of the page before, as [ does
    await choose('[data-layout="single"]');
    await press(']', 2);
    await press('[', 1);
    await press('PageDown', 2);
    await press('PageUp', 1);
    assert.equal((await scrolled()).top, 0);
    await choose('[data-layout="continuous"]');
  });

  await check('발표 모드', async () => {
    const presenting = viewer.locator('body[data-present]');
    const shown = viewer.locator('.page.shown');
    await viewer.click('#present-btn');
    await presenting.waitFor();
    const full = await viewer.waitForFunction(() => document.fullscreenElement !== null, null, { timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    // one page fit to the black screen, without the toolbar and the sidebar
    assert.ok(await viewer.locator('.tb').isHidden());
    assert.ok(await viewer.locator('#side').isHidden());
    assert.equal(await viewer.locator('.page:visible').count(), 1);
    assert.equal(await viewer.locator('#main').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(0, 0, 0)');
    await viewer.waitForFunction(() => {
      const r = document.querySelector('.page.shown')!.getBoundingClientRect();
      const inside = r.top >= -1 && r.left >= -1 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1;
      return inside && (Math.abs(r.height - innerHeight) <= 2 || Math.abs(r.width - innerWidth) <= 2);
    });
    // the page keys turn the pages
    await viewer.keyboard.press('ArrowDown');
    await pageShown(viewer, '2 / 3쪽');
    await shown.locator('canvas').waitFor();
    await shot(viewer, 'present');
    // Alt held brings the toolbar over the page until it is let go
    await viewer.keyboard.down('Alt');
    await viewer.locator('.tb').waitFor();
    await shot(viewer, 'present-alt');
    await viewer.keyboard.up('Alt');
    await viewer.locator('.tb').waitFor({ state: 'hidden' });
    // P draws with the pen as in the 메모·펜 mode; a small mark in a corner shows the tool and its color
    await viewer.keyboard.press('p');
    await viewer.locator('#strip').waitFor();
    assert.equal(await viewer.evaluate(() => document.body.dataset.markupTool), 'pen');
    const mark = (await viewer.locator('#strip').boundingBox())!;
    assert.ok(mark.width < 120 && mark.height < 50, `mark ${mark.width}×${mark.height}`);
    const marked = await viewer.locator('#strip > :visible').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
    assert.ok(marked.length === 2 && marked[0] === '펜', marked.join());
    const box = (await shown.boundingBox())!;
    await drag(viewer, [box.x + box.width * 0.3, box.y + box.height * 0.5], [box.x + box.width * 0.7, box.y + box.height * 0.5]);
    const lines = viewer.locator('.page').nth(1).locator('.layer.annots .hit');
    await waitForCount(lines, 1);
    await shot(viewer, 'present-pen');
    // Esc turns off the tool picked in 발표 모드 first, then ends it
    await viewer.keyboard.press('Escape');
    await viewer.locator('#strip').waitFor({ state: 'hidden' });
    assert.equal(await presenting.count(), 1);
    await viewer.keyboard.press('Escape');
    await presenting.waitFor({ state: 'detached' });
    if (full) await viewer.waitForFunction(() => document.fullscreenElement === null);
    // back to the layout and zoom before, on the page shown last
    assert.ok(await viewer.locator('.tb').isVisible());
    assert.equal(await viewer.locator('.page:visible').count(), 3);
    await pageShown(viewer, '2 / 3쪽');
    // the pen line is a change like any other
    await viewer.locator('#doc-dirty').waitFor();
    await viewer.keyboard.press('Control+z');
    await waitForCount(lines, 0);
    await viewer.locator('#doc-dirty').waitFor({ state: 'hidden' });
    // its keys turn it on and off too
    for (const key of ['f', 'F4', 'F11']) {
      await viewer.keyboard.press(key);
      await presenting.waitFor();
      if (full) await viewer.waitForFunction(() => document.fullscreenElement !== null);
      await viewer.keyboard.press(key);
      await presenting.waitFor({ state: 'detached' });
      if (full) await viewer.waitForFunction(() => document.fullscreenElement === null);
    }
    // with the marker, the text tool or the eraser on before, 발표 모드 starts in the 보기 mode, and one Esc ends it
    for (const tool of ['marker', 'text', 'eraser']) {
      await viewer.keyboard.press('p');
      await viewer.click(`#strip [data-tool=${tool}]`);
      await viewer.keyboard.press('f');
      await presenting.waitFor();
      assert.ok(await viewer.locator('#strip').isHidden(), tool);
      await viewer.keyboard.press('Escape');
      await presenting.waitFor({ state: 'detached' });
      if (full) await viewer.waitForFunction(() => document.fullscreenElement === null);
    }
    // where the browser takes Esc itself, without Keyboard Lock, full screen ends before the page hears of it:
    // 발표 모드 ends at once in the 보기 mode, with a tool on too
    if (full) {
      await viewer.keyboard.press('f');
      await presenting.waitFor();
      await viewer.keyboard.press('p');
      // the viewer hears of the full screen a frame after fullscreenElement is set, and its button shows it
      await viewer.locator('#full-btn[aria-pressed=true]').waitFor({ state: 'attached' });
      await viewer.evaluate(() => document.exitFullscreen());
      await presenting.waitFor({ state: 'detached' });
      assert.ok(await viewer.locator('#strip').isHidden());
    }
    return `전체 화면 ${full ? '들어감' : '되지 않음'}`;
  });

  await check('지워지는 펜과 빈 칠판 쪽', async () => {
    const presenting = viewer.locator('body[data-present]');
    const shown = viewer.locator('.page.shown');
    const dirty = viewer.locator('#doc-dirty');
    await viewer.keyboard.press('f');
    await presenting.waitFor();
    await pageShown(viewer, '2 / 3쪽');
    // L picks 지워지는 펜, which the mark in the corner shows
    await viewer.keyboard.press('l');
    await viewer.locator('#strip').waitFor();
    assert.equal(await viewer.evaluate(() => document.body.dataset.markupTool), 'fade');
    const marked = await viewer.locator('#strip > :visible').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
    assert.ok(marked.length === 2 && marked[0] === '지워지는 펜', marked.join());
    // its lines go into no document and fade away together 3 seconds after the last one
    const lines = shown.locator('.layer.boxes .preview');
    const box = (await shown.boundingBox())!;
    for (const y of [0.4, 0.5]) await drag(viewer, [box.x + box.width * 0.3, box.y + box.height * y], [box.x + box.width * 0.7, box.y + box.height * y]);
    await waitForCount(lines, 2);
    const drawn = Date.now();
    await shot(viewer, 'present-fade');
    await waitForCount(lines, 0);
    const lasted = Date.now() - drawn;
    assert.ok(lasted >= 2500, `${lasted}ms`);
    // the toolbar with its dot is hidden in 발표 모드, so the dot's own attribute tells
    assert.ok(await dirty.evaluate((el: HTMLElement) => el.hidden));
    // L again goes back to the 보기 mode
    await viewer.keyboard.press('l');
    await viewer.locator('#strip').waitFor({ state: 'hidden' });
    // W puts a blank white page after the one shown and goes to it, and so does Insert
    await viewer.keyboard.press('w');
    await pageShown(viewer, '3 / 4쪽');
    await viewer.waitForFunction(() => !document.getElementById('doc-dirty')!.hidden);
    const canvas = shown.locator('canvas');
    await canvas.waitFor();
    const middle = await canvas.evaluate((el: HTMLCanvasElement) => [...el.getContext('2d')!.getImageData(el.width / 2, el.height / 2, 1, 1).data].join());
    assert.equal(middle, '255,255,255,255');
    await shot(viewer, 'present-board');
    await viewer.keyboard.press('Insert');
    await pageShown(viewer, '4 / 5쪽');
    // after 발표 모드 the pages show again: each blank page is the size of the page before it, and undone like any page added
    await viewer.keyboard.press('f');
    await presenting.waitFor({ state: 'detached' });
    const pages = viewer.locator('.page');
    const sizes = await pages.evaluateAll((els: HTMLElement[]) => els.slice(1, 4).map((el) => `${el.offsetWidth}×${el.offsetHeight}`));
    assert.deepEqual(sizes, [sizes[0], sizes[0], sizes[0]]);
    await viewer.keyboard.press('Control+z');
    await viewer.keyboard.press('Control+z');
    await waitForCount(pages, 3);
    await dirty.waitFor({ state: 'hidden' });
    // without 발표 모드 W and L do nothing, and Insert still adds a blank page after the one shown (빈 쪽 추가)
    await viewer.keyboard.press('w');
    await viewer.keyboard.press('l');
    await viewer.waitForTimeout(300);
    assert.equal(await pages.count(), 3);
    assert.ok(await viewer.locator('#strip').isHidden());
    await viewer.keyboard.press('Insert');
    await pageShown(viewer, '4 / 4쪽');
    await viewer.keyboard.press('Control+z');
    await waitForCount(pages, 3);
    await dirty.waitFor({ state: 'hidden' });
    return `선이 ${lasted}ms 뒤 사라짐`;
  });

  await check('최근 문서', async () => {
    // the page read last comes back with the document (읽던 쪽), kept half a second after it changed
    const read = await text(viewer, '#doc-sub');
    await viewer.waitForTimeout(600);
    await viewer.goto(viewerUrl);
    await viewer.locator('#recent .lrow').first().waitFor();
    assert.deepEqual(await viewer.locator('#recent .lrow .n').allInnerTexts(), ['Urban garden guide.pdf']);
    await shot(viewer, 'empty-recent');
    await viewer.locator('#recent .lrow').first().click();
    await firstPicture(viewer);
    assert.equal(await text(viewer, '#doc-name'), 'Urban garden guide.pdf');
    await pageShown(viewer, read);
    // the checks after this one work on the first page
    await viewer.locator('.thumb').first().click();
    await pageShown(viewer, '1 / 3쪽');
    return `${read}에서 다시 열림`;
  });

  // ---------- notes and marks (S6, S7, S9, S26) ----------
  const YELLOW: RGB = [255, 214, 10];
  const BLUE: RGB = [10, 132, 255];
  const RED: RGB = [255, 107, 107];
  const hits = () => viewer.locator('.page').first().locator('.layer.annots .hit');
  const bar = viewer.locator('.layer.boxes .minibar');
  const markup = viewer.locator('#modes [data-mode=markup]');
  /** The pointer over the first page, as Chrome took it from the CSS of the tool. */
  const pointer = () => viewer.locator('.page').first().evaluate((page) => getComputedStyle(page).cursor);

  await check('메모·펜 모드', async () => {
    assert.deepEqual(await viewer.locator('#modes button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-mode'))), ['view', 'pages', 'markup']);
    await markup.click();
    await viewer.locator('#strip').waitFor();
    assert.equal(await markup.getAttribute('aria-pressed'), 'true');
    assert.equal(await viewer.locator('#strip [data-tool=hl]').getAttribute('aria-pressed'), 'true');
    assert.ok(await viewer.locator('#undo-btn').isDisabled());
    assert.ok(await viewer.locator('#doc-dirty').isHidden());
    await shot(viewer, 'markup');
  });

  await check('강조·밑줄·취소선', async () => {
    await selectFirstLine(viewer);
    await bar.waitFor();
    assert.deepEqual(await bar.locator('button').evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-label'))), ['강조', '밑줄', '취소선', '메모 달기', '복사']);
    await shot(viewer, 'markup-select');
    await bar.getByRole('button', { name: '강조' }).click();
    await waitForPixels(viewer, YELLOW, [72, 136, 200, 152], 200);
    await viewer.locator('#doc-dirty').waitFor();
    assert.ok(await viewer.locator('#undo-btn').isEnabled());
    await waitForCount(hits(), 1);
  });

  await check('붙임 메모', async () => {
    await viewer.click('#strip [data-tool=note]');
    assert.match(await pointer(), /svg.*crosshair$/);
    const at = await firstPageAt(viewer);
    await viewer.mouse.click(...at(530, 200));
    const card = viewer.locator('.note-pop');
    await card.locator('textarea').waitFor();
    assert.ok(await card.locator('textarea').evaluate((el) => el === document.activeElement));
    await viewer.keyboard.type('베란다 햇빛 시간 재 보기');
    await shot(viewer, 'note-new');
    await viewer.keyboard.press('Escape');
    await viewer.locator('.hit.note').waitFor();
    await viewer.locator('.hit.note').click();
    await card.waitFor();
    assert.equal(await card.locator('textarea').inputValue(), '베란다 햇빛 시간 재 보기');
    assert.match(await text(viewer, '.note-pop b'), /^메모 · 오늘 \d\d:\d\d$/);
    await shot(viewer, 'note');
    await viewer.keyboard.press('Escape');
    await viewer.keyboard.press('Escape');
    await card.waitFor({ state: 'detached' });
  });

  await check('글 상자', async () => {
    await scrollFirstPageTo(viewer, 640);
    await viewer.click('#strip [data-tool=text]');
    // the size of the next box, from its menu of 8 to 72 points; the bar of the pointer is as tall as a line of it
    const sizes = viewer.locator('#size-menu');
    const pickSize = async (size: number) => {
      await viewer.click('#size-btn');
      await sizes.locator(`[data-size="${size}"]`).click();
      await sizes.waitFor({ state: 'hidden' });
    };
    assert.equal(await text(viewer, '#size-value'), '12pt');
    const bar12 = await pointer();
    assert.match(bar12, /svg.*text$/);
    await viewer.click('#size-btn');
    await sizes.waitFor();
    assert.equal(await sizes.locator('[data-size]').count(), 15);
    await shot(viewer, 'text-sizes');
    await viewer.keyboard.press('Escape');
    await pickSize(18);
    assert.equal(await text(viewer, '#size-value'), '18pt');
    assert.equal(await sizes.locator('[aria-checked=true]').getAttribute('data-size'), '18');
    assert.notEqual(await pointer(), bar12);
    await pickSize(12);
    assert.equal(await pointer(), bar12);
    const at = await firstPageAt(viewer);
    await viewer.mouse.click(...at(72, 700));
    const box = viewer.locator('.tbox');
    await box.waitFor();
    await viewer.keyboard.type('마사토 3 : 상토 7');
    await viewer.keyboard.press('Escape');
    await box.waitFor({ state: 'detached' });
    await waitForPixels(viewer, BLUE, [72, 695, 300, 730], 30);
    await waitForCount(hits(), 3);
  });

  await check('글 상자 글꼴', async () => {
    // Chrome asks once whether the viewer may see the fonts of this computer; here a DevTools command says yes,
    // for as long as its session lasts: Chrome takes the yes back as the session goes
    const cdp = await context.newCDPSession(viewer);
    await cdp.send('Browser.grantPermissions', { origin: `chrome-extension://${id}`, permissions: ['localFonts'] });
    const menu = viewer.locator('#font-menu');
    const box = viewer.locator('.tbox');
    const focused = () => viewer.evaluate(() => document.activeElement?.classList.contains('tbox') ?? false);
    assert.equal(await text(viewer, '#font-value'), '기본 글꼴');
    const at = await firstPageAt(viewer);
    // clear of the text above and of the links below
    await viewer.mouse.click(...at(300, 730));
    await box.waitFor();
    // typing goes on where it was, after a font is searched for and picked
    await viewer.keyboard.type('XG 자');
    await viewer.keyboard.press('ArrowLeft');
    // Chrome late with the fonts: the menu says it waits, then that there are none, or lists them
    const note = viewer.locator('#font-note');
    await viewer.evaluate(() => {
      const query = window.queryLocalFonts!.bind(window);
      let waiting: ((allowed: boolean) => void)[] = [];
      window.queryLocalFonts = async (options) => {
        if (!(await new Promise<boolean>((resolve) => waiting.push(resolve)))) throw new Error('refused');
        return query(options);
      };
      Object.assign(window, {
        answerFonts: (allowed: boolean) => {
          for (const resolve of waiting) resolve(allowed);
          waiting = [];
          if (allowed) window.queryLocalFonts = query;
        },
      });
    });
    const answer = (allowed: boolean) => viewer.evaluate((yes) => (window as unknown as { answerFonts(allowed: boolean): void }).answerFonts(yes), allowed);
    await viewer.click('#font-btn');
    await menu.waitFor();
    assert.equal(await note.textContent(), '글꼴을 불러오는 중…');
    await shot(viewer, 'font-menu-waiting');
    await answer(false);
    await note.filter({ hasText: '글꼴을 볼 수 없어' }).waitFor();
    await viewer.click('#font-btn');
    await menu.waitFor({ state: 'hidden' });
    await viewer.click('#font-btn');
    await menu.waitFor();
    assert.equal(await note.textContent(), '글꼴을 불러오는 중…');
    await answer(true);
    await viewer.locator('#font-list .r').nth(1).waitFor();
    assert.ok(await note.isHidden(), 'no note over the list');
    assert.ok(await focused(), 'the font button leaves the focus in the text box');
    await viewer.locator('#font-search').fill('Apple SD');
    await shot(viewer, 'font-menu');
    await viewer.locator('#font-list .r', { hasText: 'Apple SD' }).first().click();
    const bold = viewer.locator('#font-faces [data-font="AppleSDGothicNeo-Bold"]');
    await bold.click();
    await menu.waitFor({ state: 'hidden' });
    assert.match(await text(viewer, '#font-value'), /Apple SD/);
    assert.match(await box.evaluate((el) => getComputedStyle(el).fontFamily), /hpv-AppleSDGothicNeo-Bold/);
    assert.ok(await focused(), 'the text box has the focus again');
    await viewer.keyboard.type('상');
    assert.equal(await text(viewer, '.tbox'), 'XG 상자');
    // Escape in the menu empties its search first, as Chrome's search fields do, then closes the menu, not the text box
    await viewer.click('#font-btn');
    await menu.waitFor();
    await viewer.locator('#font-search').click();
    await viewer.keyboard.press('Escape');
    assert.equal(await viewer.locator('#font-search').inputValue(), '');
    await viewer.locator('#font-list [data-font=""]').waitFor();
    await viewer.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await focused(), 'the text box has the focus after Escape');
    await viewer.keyboard.press('Escape');
    await box.waitFor({ state: 'detached' });
    await waitForCount(hits(), 4);
    await waitForPixels(viewer, BLUE, [300, 725, 500, 760], 30);
    // the text box keeps its font, which its editor shows again
    await viewer.mouse.click(...at(308, 737));
    await viewer.mouse.click(...at(308, 737));
    await box.waitFor();
    assert.match(await box.evaluate((el) => getComputedStyle(el).fontFamily), /hpv-AppleSDGothicNeo-Bold/);
    await viewer.keyboard.press('Escape');
    await box.waitFor({ state: 'detached' });
    await viewer.keyboard.press('Escape');
    await viewer.locator('.selbox').waitFor({ state: 'detached' });
    // back to the default font for the next text boxes, and the box taken back
    await viewer.click('#font-btn');
    await viewer.locator('#font-list [data-font=""]').click();
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await text(viewer, '#font-value'), '기본 글꼴');
    await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 3);
    await cdp.detach();
  });

  await check('가변 글꼴의 굵기', async () => {
    if (!existsSync(SKIA)) throw new Skip('이 컴퓨터에 Skia 글꼴이 없음');
    const cdp = await context.newCDPSession(viewer);
    await cdp.send('Browser.grantPermissions', { origin: `chrome-extension://${id}`, permissions: ['localFonts'] });
    const before = await hits().count();
    const at = await firstPageAt(viewer);
    const inks: number[] = [];
    const widths: number[] = [];
    for (const [i, style] of ['Regular', 'Black'].entries()) {
      const y = 715 + 25 * i;
      await viewer.mouse.click(...at(300, y));
      await viewer.locator('.tbox').waitFor();
      await viewer.click('#font-btn');
      await viewer.locator('#font-list [data-family=Skia]').click();
      await viewer.locator('#font-faces .r', { hasText: new RegExp(`^${style}$`) }).click();
      await viewer.locator('#font-menu').waitFor({ state: 'hidden' });
      // named by the style picked, not by the file
      assert.equal(await text(viewer, '#font-value'), `Skia ${style}`);
      await viewer.keyboard.type('HIHIHIHI');
      widths.push((await boxOf(viewer.locator('.tbox'))).width);
      await viewer.keyboard.press('Escape');
      await viewer.locator('.tbox').waitFor({ state: 'detached' });
      await waitForCount(hits(), before + i + 1);
      const rect: [number, number, number, number] = [295, y - 8, 420, y + 14];
      await waitForPixels(viewer, BLUE, rect, 30);
      inks.push(await inkIn(viewer, rect));
    }
    await shot(viewer, 'variable-font');
    assert.ok(widths[1] > widths[0], `the text box while typing: ${widths}`);
    assert.ok(inks[1] > inks[0] * 1.5, `the page: ${inks}`);
    // the default font for the next text boxes, and the boxes taken back
    await viewer.click('#font-btn');
    await viewer.locator('#font-list [data-font=""]').click();
    for (const left of [before + 1, before]) {
      await viewer.keyboard.press('Control+z');
      await waitForCount(hits(), left);
    }
    await cdp.detach();
    return `Regular ${inks[0].toFixed(0)}, Black ${inks[1].toFixed(0)}`;
  });

  await check('도형', async () => {
    await viewer.click('#strip [data-tool=shape]');
    await viewer.locator('#shape-menu').waitFor();
    await shot(viewer, 'shape-menu');
    await viewer.click('[data-shape=Circle]');
    await viewer.locator('#shape-menu').waitFor({ state: 'hidden' });
    const at = await firstPageAt(viewer);
    await viewer.mouse.move(...at(330, 700));
    await viewer.mouse.down();
    await viewer.mouse.move(...at(450, 750), { steps: 6 });
    await viewer.mouse.up();
    await waitForPixels(viewer, BLUE, [328, 698, 452, 752], 50);
    await waitForCount(hits(), 4);
    await shot(viewer, 'shapes');
  });

  await check('주석 고르기와 고치기', async () => {
    const at = await firstPageAt(viewer);
    await viewer.mouse.click(...at(390, 725));
    await viewer.locator('.selbox').waitFor();
    assert.equal(await text(viewer, '.minibar .what'), '원');
    await shot(viewer, 'picked');
    await bar.getByRole('button', { name: '빨강' }).click();
    await waitForPixels(viewer, RED, [328, 698, 452, 752], 50);
    await viewer.mouse.move(...at(390, 725));
    await viewer.mouse.down();
    await viewer.mouse.move(...at(450, 725), { steps: 5 });
    await viewer.mouse.up();
    await waitForPixels(viewer, RED, [452, 698, 512, 752], 50);
    await viewer.keyboard.press('Delete');
    await waitForCount(hits(), 3);
  });

  await check('실행 취소와 다시 실행', async () => {
    await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 4);
    await viewer.click('#redo-btn');
    await waitForCount(hits(), 3);
    // highlight, note, text box, circle, color, move, delete
    for (let i = 0; i < 7; i++) await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 0);
    await viewer.locator('#doc-dirty').waitFor({ state: 'hidden' });
    assert.ok(await viewer.locator('#undo-btn').isDisabled());
    assert.ok(await viewer.locator('#redo-btn').isEnabled());
    await shot(viewer, 'undone');
  });

  // ---------- pens and signatures (S8, S9, S25) ----------
  /** The green marker over white: the marker's green swatch at 35%. */
  const MARKER: RGB = [201, 249, 196];
  const tool = (name: string) => viewer.locator(`#strip [data-tool=${name}]`);
  const penCard = viewer.locator('#pen-pop');

  await check('펜·형광펜·지우개', async () => {
    // the first press picks the pen, the second opens its card
    await tool('pen').click();
    assert.equal(await tool('pen').getAttribute('aria-pressed'), 'true');
    assert.ok(await penCard.isHidden());
    assert.deepEqual(await viewer.locator('#strip .sw').evaluateAll((swatches) => swatches.map((sw) => sw.getAttribute('aria-label'))), ['검정', '파랑', '빨강', '초록', '노랑']);
    const penPointer = await pointer();
    assert.match(penPointer, /svg.*crosshair$/);
    await tool('pen').click();
    await penCard.waitFor();
    assert.equal(await text(viewer, '#pen-title'), '펜');
    assert.deepEqual(await penCard.locator('output').allInnerTexts(), ['2.0', '100%']);
    // the values used most, beside the sliders, set them at a press
    assert.deepEqual(await penCard.locator('.presets[data-for=width] button').allInnerTexts(), ['1', '2', '4', '6']);
    assert.deepEqual(await penCard.locator('.presets[data-for=opacity] button').allInnerTexts(), ['25', '50', '75', '100']);
    await penCard.locator('.presets[data-for=width] button[value="4"]').click();
    assert.equal(await text(viewer, '#pen-pop output[name=width]'), '4.0');
    await penCard.locator('input[name=width]').fill('6');
    assert.equal(await viewer.locator('#pens input[name=width]').inputValue(), '6');
    assert.equal(await text(viewer, '#pen-pop output[name=width]'), '6.0');
    await shot(viewer, 'pen-card');
    await viewer.keyboard.press('Escape');
    await penCard.waitFor({ state: 'hidden' });
    await dragOnFirstPage(viewer, [100, 715], [250, 715]);
    await dragOnFirstPage(viewer, [100, 735], [250, 735]);
    await waitForPixels(viewer, RED, [110, 713, 240, 717], 100);
    await waitForPixels(viewer, RED, [110, 733, 240, 737], 100);
    await tool('marker').click();
    assert.match(await pointer(), /svg.*crosshair$/);
    assert.notEqual(await pointer(), penPointer);
    // the marker first marks text; 자유 draws where it goes
    assert.equal(await viewer.locator('#strip [data-free=false]').getAttribute('aria-pressed'), 'true');
    await viewer.click('#strip [data-free=true]');
    await dragOnFirstPage(viewer, [200, 765], [380, 765]);
    await waitForPixels(viewer, MARKER, [210, 762, 370, 768], 100);
    await waitForCount(hits(), 2);
    // the eraser has no color and no opacity
    await tool('eraser').click();
    assert.ok(await viewer.locator('#strip .sw').first().isHidden());
    assert.ok(await viewer.locator('#pens input[name=opacity]').isHidden());
    await tool('eraser').click();
    await penCard.waitFor();
    assert.equal(await text(viewer, '#pen-title'), '지우개');
    await penCard.getByRole('button', { name: '지나간 부분만' }).click();
    assert.equal(await penCard.locator('[data-part=true]').getAttribute('aria-pressed'), 'true');
    await shot(viewer, 'eraser-card');
    await viewer.keyboard.press('Escape');
    await penCard.waitFor({ state: 'hidden' });
    // across both pen lines, taking out only what it passes over
    await dragOnFirstPage(viewer, [175, 700], [175, 750]);
    await waitForPixels(viewer, RED, [172, 710, 178, 740], 0, 0);
    await waitForPixels(viewer, RED, [110, 713, 160, 717], 50);
    await shot(viewer, 'pens');
    // its pointer is a ring as wide as it erases, at its width and the zoom (주인 요청 2026-12-19)
    /** How wide `points` are on the first page, in CSS pixels: the booklet's pages are 595 points wide. */
    const erasing = async (points: number) => (points * (await pageWidth(viewer))) / 595;
    /** Checks that the ring of the pointer, without the room for its rim, is as wide as an eraser `points` wide. */
    const ringFits = async (points: number) => {
      const [ring, erases] = [Number((await pointer()).match(/width%3D%22(\d+)%22/)?.[1]) - 4, await erasing(points)];
      assert.ok(Math.abs(ring - erases) <= 2, `ring ${ring}px for ${points}pt, ${erases}px`);
    };
    assert.match(await pointer(), /svg.*circle.*crosshair$/);
    await ringFits(12);
    const width = viewer.locator('#pens input[name=width]');
    await width.fill('40');
    await ringFits(40);
    // zoomed in past the most Chrome shows as a pointer, the page draws the ring where the pointer is
    const drawn = () => viewer.evaluate(() => document.body.hasAttribute('data-ring'));
    for (let i = 0; i < 12 && !(await drawn()); i++) await viewer.keyboard.press('Control+Equal');
    assert.ok(await drawn(), 'the page draws the ring');
    assert.equal(await pointer(), 'none');
    const area = (await viewer.locator('#main').boundingBox())!;
    await viewer.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    const ring = viewer.locator('.ring');
    await ring.waitFor();
    const box = (await ring.boundingBox())!;
    assert.ok(Math.abs(box.width - (await erasing(40))) <= 2 && Math.abs(box.x + box.width / 2 - (area.x + area.width / 2)) <= 2, `ring ${box.width} at ${box.x}`);
    await shot(viewer, 'eraser-ring');
    await width.fill('12');
    await choose('[data-fit="width"]');
    await viewer.waitForFunction(() => !document.body.hasAttribute('data-ring'));
    await ring.waitFor({ state: 'hidden' });
  });

  await check('판서 고르기와 굵기', async () => {
    // a pen draws over annotations, so another tool picks one; the two pen lines, cut in two, are one drawing
    await tool('hl').click();
    await viewer.mouse.click(...(await firstPageAt(viewer))(130, 715));
    await viewer.locator('.selbox').waitFor();
    assert.equal(await text(viewer, '.minibar .what'), '획 4개');
    await bar.getByRole('button', { name: '굵기' }).click();
    const widthCard = viewer.locator('#width-pop');
    await widthCard.waitFor();
    assert.equal(await text(viewer, '#width-pop output'), '6.0');
    await widthCard.locator('input').fill('12');
    await waitForPixels(viewer, RED, [110, 709, 160, 711], 50);
    await shot(viewer, 'ink-width');
    await viewer.keyboard.press('Escape');
    await widthCard.waitFor({ state: 'hidden' });
    // the eraser takes the whole marker line it touches
    await tool('eraser').click();
    await tool('eraser').click();
    await penCard.getByRole('button', { name: '획 전체' }).click();
    await viewer.keyboard.press('Escape');
    await dragOnFirstPage(viewer, [290, 755], [290, 775]);
    await waitForCount(hits(), 1);
    await waitForPixels(viewer, MARKER, [210, 762, 370, 768], 0, 0);
    // the text tool picks text boxes only: a press on the drawing opens a new text box there (주인 요청 2026-12-19)
    await tool('text').click();
    await viewer.mouse.click(...(await firstPageAt(viewer))(130, 715));
    await viewer.locator('.tbox').waitFor();
    assert.equal(await viewer.locator('.selbox').count(), 0);
    await viewer.keyboard.press('Escape');
    await viewer.locator('.tbox').waitFor({ state: 'detached' });
    await waitForCount(hits(), 1);
  });

  await check('GPU가 죽었다 살아난 뒤의 그림', async () => {
    /** The dark or colored pixels of each picture of a page, large and small, read from a copy: read itself, a picture would leave the GPU. */
    const inks = () =>
      viewer.locator('.page canvas, #thumbs .thumb canvas').evaluateAll((pictures: HTMLCanvasElement[]) =>
        pictures.map((picture) => {
          const copy = new OffscreenCanvas(picture.width, picture.height).getContext('2d', { willReadFrequently: true })!;
          copy.drawImage(picture, 0, 0);
          const { data } = copy.getImageData(0, 0, picture.width, picture.height);
          return data.filter((value, i) => i % 4 === 1 && value < 200 && data[i + 2] === 255).length;
        }),
      );
    await tool('pen').click();
    const before = await inks();
    assert.ok(before.length > 2 && before.every((ink) => ink > 0), `before: ${before}`);
    await viewer.evaluate(() => document.addEventListener('contextrestored', () => (document.body.dataset.restored = ''), { capture: true, once: true }));
    // in the middle of a pen line
    const at = await firstPageAt(viewer);
    await viewer.mouse.move(...at(100, 760));
    await viewer.mouse.down();
    await viewer.mouse.move(...at(175, 760), { steps: 5 });
    const cdp = await context.newCDPSession(viewer);
    await cdp.send('Browser.crashGpuProcess');
    await viewer.locator('body[data-restored]').waitFor();
    let after = await inks();
    for (let i = 0; i < 50 && after.join() !== before.join(); i++) {
      await viewer.waitForTimeout(100);
      after = await inks();
    }
    // the line goes on, and the changes not saved yet are there
    await viewer.mouse.move(...at(250, 760), { steps: 5 });
    await viewer.mouse.up();
    assert.deepEqual(after, before);
    await waitForCount(hits(), 2);
    for (const x of [110, 190]) await waitForPixels(viewer, RED, [x, 758, x + 50, 762], 100);
    assert.ok(await viewer.locator('#doc-dirty').isVisible());
    await shot(viewer, 'gpu-back');
    await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 1);
    await cdp.detach();
    return `그림 ${before.length}장`;
  });

  const markupTool = (page: Page) => page.evaluate(() => (document.body.hasAttribute('data-markup') ? document.body.dataset.markupTool : 'view'));
  const pressedColor = () => viewer.locator('#strip .sw[aria-pressed=true]').getAttribute('aria-label');

  await check('연필 없음', async () => {
    // 연필 is out of the pens (주인 요청 2026-12-19); the pen keeps the pointer of a pencil
    assert.equal(await tool('pencil').count(), 0);
  });

  await check('단축키', async () => {
    await viewer.locator('#main').focus();
    await viewer.keyboard.press('Escape');
    await viewer.locator('#strip').waitFor({ state: 'hidden' });
    assert.equal(await viewer.locator('#modes [data-mode=view]').getAttribute('aria-pressed'), 'true');
    // P: the pen in the 메모·펜 mode, whose colors the number keys pick
    await viewer.keyboard.press('p');
    await viewer.locator('#strip').waitFor();
    assert.equal(await markupTool(viewer), 'pen');
    await viewer.keyboard.press('2');
    assert.equal(await pressedColor(), '파랑');
    await viewer.keyboard.press('3');
    assert.equal(await pressedColor(), '빨강');
    // H: the marker, with its own four colors, so 5 picks none
    await viewer.keyboard.press('h');
    assert.equal(await tool('marker').getAttribute('aria-pressed'), 'true');
    assert.equal(await viewer.locator('#strip .sw').count(), 4);
    await viewer.keyboard.press('5');
    assert.equal(await pressedColor(), '초록');
    // T: the text box, in which P and T are text
    await viewer.keyboard.press('t');
    assert.equal(await markupTool(viewer), 'text');
    await scrollFirstPageTo(viewer, 640);
    await viewer.mouse.click(...(await firstPageAt(viewer))(72, 800));
    await viewer.locator('.tbox').waitFor();
    await viewer.keyboard.type('pt 12');
    assert.equal(await text(viewer, '.tbox'), 'pt 12');
    assert.equal(await markupTool(viewer), 'text');
    // the arrows move in the text, and the page stays
    const sub = await text(viewer, '#doc-sub');
    await viewer.keyboard.press('ArrowLeft');
    await viewer.keyboard.press('ArrowLeft');
    await viewer.keyboard.type('X');
    assert.equal(await text(viewer, '.tbox'), 'pt X12');
    assert.equal(await text(viewer, '#doc-sub'), sub);
    // the first Esc ends the typing, and the mode stays
    await viewer.keyboard.press('Escape');
    await viewer.locator('.tbox').waitFor({ state: 'detached' });
    await waitForCount(hits(), 2);
    assert.ok(await viewer.locator('#strip').isVisible());
    await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 1);
    // a key an input method is putting together is text; with a Korean layout P (ㅔ) is still P
    const keydown = (init: { code: string; key: string; isComposing?: boolean }) => viewer.locator('#main').evaluate((main, init) => main.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })), init);
    await keydown({ code: 'KeyP', key: 'ㅔ', isComposing: true });
    assert.equal(await markupTool(viewer), 'text');
    await keydown({ code: 'KeyP', key: 'ㅔ' });
    assert.equal(await markupTool(viewer), 'pen');
  });

  await check('형광펜 글자 맞춤', async () => {
    await viewer.keyboard.press('h');
    await viewer.click('#strip [data-free=false]');
    assert.equal(await markupTool(viewer), 'marker-text');
    assert.ok(await viewer.locator('#pens input[name=width]').isHidden());
    await viewer.keyboard.press('4');
    assert.equal(await pressedColor(), '노랑');
    await scrollFirstPageTo(viewer, 100);
    await selectFirstLine(viewer);
    await waitForPixels(viewer, YELLOW, [72, 136, 200, 152], 200);
    await waitForCount(hits(), 2);
    // the selection goes with the mark
    assert.equal(await viewer.locator('.layer.sel > *').count(), 0);
    await shot(viewer, 'marker-text');
    await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 1);
  });

  await check('손글씨 서명', async () => {
    const sheet = viewer.locator('.sheet');
    const pad = sheet.locator('.pad');
    await scrollFirstPageTo(viewer, 300);
    await viewer.click('#sign-btn');
    await pad.waitFor();
    assert.equal(await text(viewer, '#sheet-title'), '서명 만들기');
    assert.equal(await text(viewer, '.sheet .lrow .l'), '저장한 서명 없음');
    const box = (await pad.boundingBox())!;
    const strokes: [[number, number], [number, number]][] = [
      [[0.15, 0.7], [0.45, 0.3]],
      [[0.4, 0.65], [0.8, 0.5]],
    ];
    const at = ([x, y]: [number, number]): [number, number] => [box.x + x * box.width, box.y + y * box.height];
    for (const [from, to] of strokes) await drag(viewer, at(from), at(to));
    await waitForCount(pad.locator('path:not(.base)'), 2);
    await shot(viewer, 'signature');
    await sheet.getByRole('button', { name: '저장하고 넣기' }).click();
    await sheet.waitFor({ state: 'detached' });
    // put in and picked, to be dragged into place
    await waitForCount(hits(), 2);
    await viewer.locator('.selbox').waitFor();
    assert.equal(await text(viewer, '.minibar .what'), '획 2개');
    await shot(viewer, 'signature-put');
    // kept for next time, to put in again or delete
    await viewer.click('#sign-btn');
    await waitForCount(sheet.locator('.sig'), 1);
    assert.equal(await text(viewer, '.sheet .lrow .l'), '저장한 서명 1개');
    await sheet.getByRole('button', { name: '저장한 서명 넣기' }).click();
    await waitForCount(hits(), 3);
    await viewer.click('#sign-btn');
    await sheet.getByRole('button', { name: '이 서명 지우기' }).click();
    await waitForCount(sheet.locator('.sig'), 0);
    assert.equal(await text(viewer, '.sheet .lrow .l'), '저장한 서명 없음');
    await sheet.getByRole('button', { name: '취소' }).click();
    await sheet.waitFor({ state: 'detached' });
  });

  await check('그림 넣기', async () => {
    const RED_PART: RGB = [255, 0, 0];
    const BLUE_PART: RGB = [0, 0, 255];
    /** Waits until the frame of the picked picture turns `angle` degrees clockwise, give or take a hundredth. */
    const turned = (angle: number) =>
      viewer.waitForFunction((angle) => Math.abs(parseFloat(document.querySelector<HTMLElement>('.selbox')?.style.rotate ?? '') - angle) < 0.01, angle);
    /** The box of the picked picture's frame, as it turns, in points of the first page. */
    const framed = async (): Promise<[number, number, number, number]> => {
      const page = (await viewer.locator('.page').first().boundingBox())!;
      const box = await boxOf(viewer.locator('.selbox'));
      const k = 595 / page.width;
      return [(box.x - page.x) * k, (box.y - page.y) * k, (box.x + box.width - page.x) * k, (box.y + box.height - page.y) * k];
    };
    // a PNG of 160 by 80 pixels goes in 120 by 60 points, in the middle of what shows, and is picked
    await stubPicker(viewer, '모종 배치도.png', new Uint8Array(redOverBluePng(160, 80)));
    await viewer.click('#image-btn');
    await waitForCount(hits(), 4);
    await viewer.locator('.minibar .what', { hasText: '그림' }).waitFor();
    const [x0, y0, x1, y1] = await framed();
    assert.ok(Math.abs(x1 - x0 - 120) < 3 && Math.abs(y1 - y0 - 60) < 3, `picture ${x1 - x0} by ${y1 - y0}`);
    // its red half on top
    const [w, h] = [x1 - x0, y1 - y0];
    await waitForPixels(viewer, RED_PART, [x0 + w * 0.2, y0 + h * 0.1, x1 - w * 0.2, y0 + h * 0.4], 200);
    await waitForPixels(viewer, BLUE_PART, [x0 + w * 0.2, y0 + h * 0.6, x1 - w * 0.2, y1 - h * 0.1], 200);
    await shot(viewer, 'picture');
    // a quarter turn clockwise puts the red half on the right
    await bar.getByRole('button', { name: '90° 돌리기' }).click();
    await turned(90);
    const [a0, b0, a1, b1] = await framed();
    const [v, u] = [a1 - a0, b1 - b0];
    await waitForPixels(viewer, RED_PART, [a0 + v * 0.6, b0 + u * 0.2, a1 - v * 0.1, b1 - u * 0.2], 200);
    await waitForPixels(viewer, BLUE_PART, [a0 + v * 0.1, b0 + u * 0.2, a0 + v * 0.4, b1 - u * 0.2], 200);
    // ⌘X cuts it, and ⌘V puts it in again as it was
    await viewer.keyboard.press('Control+x');
    await waitForCount(hits(), 3);
    await viewer.keyboard.press('Control+v');
    await waitForCount(hits(), 4);
    await turned(90);
    // the handle above it turns it toward the pointer, by 15° with Shift: straight up is 0°
    const handle = await boxOf(viewer.locator('.selbox .turn'));
    const frame = await boxOf(viewer.locator('.selbox'));
    await viewer.keyboard.down('Shift');
    await drag(viewer, [handle.x + handle.width / 2, handle.y + handle.height / 2], [frame.x + frame.width / 2 + 3, frame.y - 120]);
    await viewer.keyboard.up('Shift');
    await turned(0);
    // and the page draws it so once the turn is done: its upper half red, with no blue left of the quarter turn
    const [c0, d0, c1, d1] = await framed();
    const top: [number, number, number, number] = [c0 + (c1 - c0) * 0.2, d0 + (d1 - d0) * 0.1, c1 - (c1 - c0) * 0.2, d0 + (d1 - d0) * 0.4];
    await waitForPixels(viewer, RED_PART, top, 200);
    await waitForPixels(viewer, BLUE_PART, top, 0, 0);
    await shot(viewer, 'picture-turned');
  });

  await check('보기에서 고르고 고치기', async () => {
    // in 보기 a press picks a drawing near its lines, a text box or a picture, to move, stretch, turn or delete it (주인 요청 묶음 G)
    const picked = viewer.locator('.selbox');
    const named = (name: string) => viewer.locator('.minibar .what', { hasText: name }).waitFor();
    const turnHandles = viewer.locator('.selbox .turn');
    await viewer.keyboard.press('Escape'); // lets go of the picture
    await picked.waitFor({ state: 'detached' });
    await scrollFirstPageTo(viewer, 480);
    await viewer.keyboard.press('p');
    await dragOnFirstPage(viewer, [300, 600], [450, 700]);
    await waitForCount(hits(), 5);
    // a text box, in which Delete takes out a letter and leaves the box, picked as it is
    await viewer.keyboard.press('t');
    let at = await firstPageAt(viewer);
    await viewer.mouse.click(...at(72, 560));
    await viewer.locator('.tbox').waitFor();
    await viewer.keyboard.type('XG 상자');
    await viewer.keyboard.press('Escape');
    await waitForCount(hits(), 6);
    await viewer.mouse.click(...at(80, 567));
    await named('글 상자');
    await viewer.mouse.click(...at(80, 567));
    await viewer.locator('.tbox').waitFor();
    // to the start of the text, by the arrow: Home on a Mac scrolls and leaves the caret where it is
    for (let i = 0; i < 'XG 상자'.length; i++) await viewer.keyboard.press('ArrowLeft');
    await viewer.keyboard.press('Delete');
    assert.equal(await text(viewer, '.tbox'), 'G 상자');
    // closing it keeps the text: the page is drawn again, the boxes over it are made again, and the box opens again with it
    await viewer.evaluate(() => {
      const page = document.querySelector('.page')!;
      page.querySelectorAll('.hit').forEach((hit) => hit.setAttribute('data-before', ''));
      (window as unknown as { redrawn: Promise<void> }).redrawn = new Promise((resolve) => page.addEventListener('drawn', () => resolve(), { once: true }));
    });
    await viewer.keyboard.press('Escape');
    await viewer.locator('.tbox').waitFor({ state: 'detached' });
    await viewer.evaluate(() => (window as unknown as { redrawn: Promise<void> }).redrawn);
    await viewer.locator('.hit[data-before]').first().waitFor({ state: 'detached' });
    await waitForCount(hits(), 6);
    await shot(viewer, 'text-box-redrawn');
    await viewer.mouse.click(...at(80, 567));
    await viewer.locator('.tbox').waitFor();
    assert.equal(await text(viewer, '.tbox'), 'G 상자');
    await viewer.keyboard.press('Escape');
    await viewer.locator('.tbox').waitFor({ state: 'detached' });
    await viewer.keyboard.press('Escape');
    await picked.waitFor({ state: 'detached' });
    await viewer.keyboard.press('Escape');
    await viewer.locator('#strip').waitFor({ state: 'hidden' });

    // a drawing: not where its box is clear of its lines, and the text there stays to be selected; near a line it is picked
    at = await firstPageAt(viewer);
    await viewer.mouse.click(...at(440, 610));
    assert.equal(await picked.count(), 0);
    await viewer.mouse.click(...at(375, 653));
    await named('획 1개');
    assert.equal(await turnHandles.count(), 1);
    await shot(viewer, 'view-picked');
    // a drag moves it 50 points up
    await dragOnFirstPage(viewer, [375, 653], [375, 603]);
    await waitForPixels(viewer, RED, [300, 548, 320, 562], 20);
    await waitForPixels(viewer, RED, [430, 688, 450, 702], 0, 0);
    // its handle turns it about its middle, by 15° with Shift: a quarter turn clockwise, from (425, 525) to (325, 675)
    const handle = (await turnHandles.boundingBox())!;
    const frame = (await picked.boundingBox())!;
    await viewer.keyboard.down('Shift');
    await drag(viewer, [handle.x + handle.width / 2, handle.y + handle.height / 2], [frame.x + frame.width + 120, frame.y + frame.height / 2 + 3]);
    await viewer.keyboard.up('Shift');
    await waitForPixels(viewer, RED, [415, 525, 435, 540], 20);
    await waitForPixels(viewer, RED, [300, 548, 320, 562], 0, 0);
    // picked again upright around its lines, taller than wide
    await viewer.waitForFunction(() => {
      const frame = document.querySelector<HTMLElement>('.selbox');
      const box = frame?.getBoundingClientRect();
      return !!box && !frame!.style.rotate && box.height > box.width * 1.3;
    });
    // a corner stretches it
    const corner = (await viewer.locator('.selbox i[data-corner="3"]').boundingBox())!;
    const narrow = (await picked.boundingBox())!.width;
    await drag(viewer, [corner.x + corner.width / 2, corner.y + corner.height / 2], [corner.x + corner.width / 2 + 40, corner.y + corner.height / 2 + 40]);
    await viewer.waitForFunction((narrow) => (document.querySelector('.selbox')?.getBoundingClientRect().width ?? 0) > narrow + 30, narrow);
    // Delete takes it away; each change was one undo step, back to the line as it was drawn
    await viewer.keyboard.press('Delete');
    await waitForCount(hits(), 5);
    for (let i = 0; i < 4; i++) await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 6);
    await waitForPixels(viewer, RED, [300, 598, 320, 612], 20);

    // a text box is picked but not typed in, and does not turn
    await viewer.mouse.click(...at(80, 567));
    await named('글 상자');
    assert.equal(await turnHandles.count(), 0);
    await viewer.mouse.click(...at(80, 567));
    assert.equal(await viewer.locator('.tbox').count(), 0);
    await viewer.keyboard.press('Delete');
    await waitForCount(hits(), 5);
    await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 6);

    // a picture, with its handle to turn it; and so in 발표 모드
    const presenting = viewer.locator('body[data-present]');
    const picture = viewer.locator('.page').first().locator('.hit[data-kind=Stamp]');
    await picture.click();
    await named('그림');
    assert.equal(await turnHandles.count(), 1);
    await viewer.keyboard.press('Escape');
    await picked.waitFor({ state: 'detached' });
    await viewer.keyboard.press('f');
    await presenting.waitFor({ state: 'attached' });
    await picture.click();
    await named('그림');
    await viewer.keyboard.press('Delete');
    await waitForCount(hits(), 5);
    await viewer.keyboard.press('Escape');
    await presenting.waitFor({ state: 'detached' });
    await viewer.keyboard.press('Control+z');
    await waitForCount(hits(), 6);
  });

  await check('양식 채우기', async () => {
    await viewer.goto(viewerUrl);
    await stubPicker(viewer, '텃밭 분양 신청서.pdf', formPdf());
    await viewer.click('#open-btn');
    await waitForCount(viewer.locator('.layer.fields .field'), 6); // the read-only field and the signature are left out
    const name = viewer.getByRole('textbox', { name: 'Applicant name' });
    assert.equal(await name.inputValue(), 'Kim');
    await name.fill('김예시');
    await viewer.keyboard.press('Tab');
    await viewer.locator('#doc-dirty').waitFor();
    await viewer.keyboard.type('010-0000-0000');
    await viewer.getByRole('combobox').selectOption('B-12');
    await viewer.getByRole('checkbox').click();
    await viewer.getByRole('radio').nth(1).click();
    await viewer.waitForFunction(() => {
      const radios = [...document.querySelectorAll('[role=radio]')].map((radio) => radio.getAttribute('aria-checked'));
      return document.querySelector('[role=checkbox]')?.getAttribute('aria-checked') === 'true' && radios.join() === 'false,true';
    });
    assert.equal(await name.inputValue(), '김예시');
    assert.equal(await viewer.getByRole('textbox', { name: 'phone' }).inputValue(), '010-0000-0000');
    await shot(viewer, 'form');
  });

  // ---------- the pages themselves (S10, S11, S12) ----------
  const GUIDE = '도시 텃밭 안내서.pdf';
  const ADDED = '부록-작물 달력.pdf';
  const cells = viewer.locator('#grid .thumb');
  const where = (has: string) => cells.evaluateAll((items, has) => items.flatMap((item, i) => (item.matches(has) ? [i] : [])), has);
  const toastSays = (says: string) => viewer.waitForFunction((says) => document.querySelector('#toast span')?.textContent === says, says);
  const undoByToast = () => viewer.locator('#toast').getByRole('button', { name: '실행 취소' }).click();

  part = 2;
  await check('쪽 모드', async () => {
    await viewer.goto(viewerUrl);
    await stubPicker(viewer, GUIDE, bookletPdf(11));
    await viewer.click('#open-btn');
    await firstPicture(viewer);
    await viewer.click('#modes [data-mode=pages]');
    await waitForCount(cells, 11);
    assert.ok(await viewer.locator('#side').isHidden());
    assert.equal(await viewer.locator('#strip').getAttribute('aria-label'), '쪽 도구');
    assert.ok(await viewer.locator('#strip [data-act=blank]').isVisible());
    assert.ok(await viewer.locator('#strip [data-tool=hl]').isHidden());
    assert.ok(await viewer.locator('#strip [data-act=delete]').isDisabled());
    // as in the mockup: a blank page after page 3, page 9 turned, pages 6 and 7 picked
    await cells.nth(2).click();
    await viewer.click('#strip [data-act=blank]');
    await waitForCount(cells, 12);
    assert.deepEqual(await where('[aria-pressed=true]'), [3]);
    await cells.nth(8).click();
    await viewer.click('#strip [data-act=rotate]');
    await viewer.waitForFunction(() => {
      const mini = document.querySelectorAll<HTMLElement>('#grid .mini')[8];
      return mini.offsetWidth > mini.offsetHeight;
    });
    await cells.nth(5).click();
    await cells.nth(6).click({ modifiers: ['ControlOrMeta'] });
    assert.equal(await text(viewer, '#gbar-count'), '2쪽 고름');
    assert.deepEqual(await where('[aria-pressed=true]'), [5, 6]);
    await waitForCount(viewer.locator('#grid .thumb canvas'), 12);
    await shot(viewer, 'pages');
  });

  await check('쪽 삭제와 실행 취소', async () => {
    await viewer.click('#gbar [data-act=delete]');
    await toastSays('2쪽을 지웠습니다');
    await waitForCount(cells, 10);
    assert.ok(await viewer.locator('#gbar').isHidden());
    await undoByToast();
    await waitForCount(cells, 12);
  });

  await check('쪽 끌어 옮기기', async () => {
    // the first page goes after the third, and the outline leads to it there
    const box = (await cells.nth(2).boundingBox())!;
    await cells.nth(0).dragTo(cells.nth(2), { targetPosition: { x: box.width * 0.8, y: box.height / 2 }, steps: 5 });
    await viewer.waitForFunction(() => document.querySelector('.outline .n')?.textContent === '3');
    assert.deepEqual(await where('[aria-pressed=true]'), [2]);
  });

  await check('다른 PDF 끌어다 놓기', async () => {
    // a click between the pages lets the picked one go
    await viewer.locator('#grid').click({ position: { x: 8, y: 8 } });
    await viewer.locator('#gbar').waitFor({ state: 'hidden' });
    // before page 5, as in the mockup
    await dragFile(viewer, ADDED, bookletPdf(3), 4, false);
    await viewer.locator('#drop-hint').waitFor();
    assert.equal(await text(viewer, '#drop-hint'), '4쪽 뒤에 넣습니다');
    assert.deepEqual(await where(':has(.dropbar:not(.after))'), [4]);
    await shot(viewer, 'pages-drop');
    await dragFile(viewer, ADDED, bookletPdf(3), 4, true);
    // the link on its first page to its own third page stays behind
    await toastSays(`${ADDED}에서 3쪽을 넣었습니다. 양식 칸이나 문서 안쪽 링크는 빠졌습니다`);
    assert.deepEqual(await where('.new'), [4, 5, 6]);
    assert.ok(await viewer.locator('#drop-hint').isHidden());
    await waitForCount(viewer.locator('#grid .new .mini canvas'), 3);
    assert.deepEqual(await viewer.locator('#grid .badge').allTextContents(), ['새로 넣음', '새로 넣음', '새로 넣음']);
    await shot(viewer, 'pages-dropped');
    // the labels go after a while, and the pictures stay
    await viewer.waitForFunction(() => !document.querySelector('#grid .badge'));
    const drawn = await where(':has(.mini canvas)');
    assert.deepEqual([4, 5, 6].filter((page) => !drawn.includes(page)), []);
    await shot(viewer, 'pages-dropped-later');
    await viewer.click('#undo-btn'); // the toast and its undo have gone by now
    await waitForCount(cells, 12);
  });

  await check('새 PDF로 추출', async () => {
    const name = GUIDE.replace('.pdf', '-추출.pdf');
    await stubSavePicker(viewer);
    await cells.nth(1).click();
    await cells.nth(2).click({ modifiers: ['Shift'] });
    await viewer.click('#gbar [data-act=extract]');
    await toastSays(`2쪽을 「${name}」에 저장했습니다`);
    // the guide's third page, then its first, which the drag before put there
    assert.deepEqual(withPdf(await privateFile(viewer, name), firstLines), ['Watering', 'Urban Garden Guide']);
  });

  const pageMenu = viewer.locator('#page-menu');
  const gapMenu = viewer.locator('#gap-menu');
  /** Waits until the picture of the first page is wider than tall, or taller than wide. */
  const firstWide = (wide: boolean) =>
    viewer.waitForFunction((wide) => {
      const mini = document.querySelector<HTMLElement>('#grid .mini')!;
      return mini.offsetWidth > mini.offsetHeight === wide;
    }, wide);

  await check('쪽 오른쪽 단추 메뉴', async () => {
    // on a page not picked, for that page, which it picks
    await cells.nth(0).locator('.mini').click({ button: 'right' });
    await pageMenu.waitFor();
    assert.deepEqual(await where('[aria-pressed=true]'), [0]);
    assert.deepEqual(await pageMenu.getByRole('menuitem').allInnerTexts(), ['잘라내기', '삭제', '회전']);
    await shot(viewer, 'pages-menu');
    await pageMenu.getByRole('menuitem', { name: '회전' }).click();
    await pageMenu.waitFor({ state: 'hidden' });
    await firstWide(true);
    await viewer.click('#undo-btn');
    await firstWide(false);
    await cells.nth(3).locator('.mini').click({ button: 'right' });
    await pageMenu.getByRole('menuitem', { name: '삭제' }).click();
    await toastSays('1쪽을 지웠습니다');
    await waitForCount(cells, 11);
    await undoByToast();
    await waitForCount(cells, 12);
  });

  await check('쪽 잘라내기와 붙여넣기', async () => {
    const paste = gapMenu.getByRole('menuitem', { name: '붙여넣기' });
    // on one of the picked pages, for all of them; they stay, dimmed, until they are pasted
    await cells.nth(1).click();
    await cells.nth(2).click({ modifiers: ['Shift'] });
    await cells.nth(2).locator('.mini').click({ button: 'right' });
    await pageMenu.getByRole('menuitem', { name: '잘라내기' }).click();
    await toastSays('2쪽을 잘라냈습니다. 넣을 자리에서 오른쪽 단추를 눌러 붙여넣어 주세요');
    assert.deepEqual(await where('.cut'), [1, 2]);
    assert.equal(await cells.count(), 12);
    // beside a page, a line shows the place after it, and goes over the page's picture
    const box = (await cells.nth(4).boundingBox())!;
    const beside: [number, number] = [box.x + box.width + 8, box.y + box.height / 3];
    await viewer.mouse.move(...beside);
    await viewer.waitForFunction(() => document.querySelectorAll('#grid .thumb')[4]?.querySelector(':scope > .dropbar.after'));
    await viewer.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
    await viewer.waitForFunction(() => !document.querySelector('#grid .dropbar'));
    // the right button there: 붙여넣기 on while pages are cut, and the line stays while the menu is open
    await viewer.mouse.click(...beside, { button: 'right' });
    await gapMenu.waitFor();
    assert.deepEqual(await gapMenu.getByRole('menuitem').allInnerTexts(), ['붙여넣기', '페이지 삽입\nInsert']);
    assert.equal(await paste.getAttribute('aria-disabled'), 'false');
    assert.deepEqual(await where(':has(> .dropbar.after)'), [4]);
    await shot(viewer, 'pages-gap-menu');
    // pages 2 and 3 go after page 5, picked there
    await paste.click();
    await gapMenu.waitFor({ state: 'hidden' });
    await viewer.waitForFunction(() => !document.querySelector('#grid .cut'));
    assert.deepEqual(await where('[aria-pressed=true]'), [3, 4]);
    await viewer.click('#undo-btn');
    // nothing cut: 붙여넣기 grey; 페이지 삽입 puts a blank page there
    await viewer.mouse.click(...beside, { button: 'right' });
    await gapMenu.waitFor();
    assert.equal(await paste.getAttribute('aria-disabled'), 'true');
    await viewer.keyboard.press('Escape');
    await gapMenu.waitFor({ state: 'hidden' });
    await viewer.waitForFunction(() => !document.querySelector('#grid .dropbar'));
    await viewer.mouse.click(...beside, { button: 'right' });
    await gapMenu.getByRole('menuitem', { name: '페이지 삽입' }).click();
    await waitForCount(cells, 13);
    assert.deepEqual(await where('[aria-pressed=true]'), [5]);
    await viewer.click('#undo-btn');
    await waitForCount(cells, 12);
  });

  await check('쪽 모드 나가기', async () => {
    await viewer.click('#modes [data-mode=view]');
    await viewer.locator('#organizer').waitFor({ state: 'hidden' });
    assert.ok(await viewer.locator('#side').isVisible());
    assert.ok(await viewer.locator('#strip').isHidden());
    await firstPicture(viewer);
    assert.match(await text(viewer, '#doc-sub'), / \/ 12쪽$/);
  });

  await check('쪽 두 번 눌러 보기', async () => {
    await viewer.click('#modes [data-mode=pages]');
    await waitForCount(cells, 12);
    await cells.nth(4).locator('.mini').dblclick();
    await viewer.locator('#organizer').waitFor({ state: 'hidden' });
    assert.equal(await viewer.locator('#modes [data-mode=view]').getAttribute('aria-pressed'), 'true');
    await pageShown(viewer, '5 / 12쪽');
  });

  // ---------- saving (S18, S20, S24), bookmarks (S4), the notes list (S5), printing (S23), 환경 설정 (S31) ----------
  const MEMO = GUIDE.replace('.pdf', '-메모.pdf');
  const sheet = viewer.locator('.sheet');
  /** A box or a list of the open sheet, by the name screen readers call it. */
  const sheetField = (name: string) => sheet.getByLabel(name, { exact: true });
  const sheetButton = (name: string) => sheet.getByRole('button', { name, exact: true });

  await check('저장하지 않은 변경', async () => {
    assert.equal(await viewer.locator('#save-btn').getAttribute('class'), 'btn main');
    // another PDF dropped on the window would take the place of the changed one
    await dropOnWindow(viewer, ADDED, bookletPdf(3));
    await sheet.waitFor();
    assert.equal(await text(viewer, '#sheet-title'), '저장하지 않은 변경이 있습니다');
    assert.match(await text(viewer, '#sheet-title + p'), /^쪽 변경 3번을 「도시 텃밭 안내서\.pdf」에 저장할까요\?/);
    await shot(viewer, 'unsaved');
    await sheetButton('취소').click();
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await text(viewer, '#doc-name'), GUIDE);
  });

  await check('쪽을 바꾼 문서의 제자리 저장', async () => {
    await viewer.keyboard.press('Control+s');
    await toastSays(`「${GUIDE}」에 저장했습니다`);
    await viewer.locator('#doc-dirty').waitFor({ state: 'hidden' });
    assert.equal(await viewer.locator('#save-btn').getAttribute('class'), 'ibtn');
    withPdf(await privateFile(viewer, GUIDE), (doc) => {
      // the guide's second and third pages, its first, the blank page, then the rest
      assert.deepEqual(firstLines(doc), ['Soil and compost', 'Watering', 'Urban Garden Guide', '', 'Crops by season', 'Tools', 'Pests', 'Harvest', 'Notes', 'Getting started', 'Soil and compost', 'Watering']);
      const [x0, y0, x1, y1] = doc.loadPage(8).getBounds();
      assert.ok(x1 - x0 > y1 - y0, 'page 9 is not turned');
      assert.equal(doc.loadOutline()?.[0].page, 2);
    });
  });

  await check('주석 목록', async () => {
    const rows = viewer.locator('#note-list li');
    await scrollFirstPageTo(viewer, 0);
    await markup.click();
    await viewer.locator('#strip').waitFor();
    await selectFirstLine(viewer);
    await bar.getByRole('button', { name: '강조' }).click();
    await viewer.locator('#doc-dirty').waitFor();
    await viewer.click('#strip [data-tool=note]');
    await viewer.mouse.click(...(await firstPageAt(viewer))(530, 300));
    await viewer.locator('.note-pop textarea').waitFor();
    await viewer.keyboard.type('물 주기 표 붙이기');
    await viewer.keyboard.press('Escape');
    await viewer.locator('.hit.note').waitFor();
    await viewer.click('#tab-notes');
    await waitForCount(rows, 2);
    assert.deepEqual(await viewer.locator('#note-list h4').allInnerTexts(), ['1쪽 · 2개']);
    const said = await viewer.locator('#note-list small').allInnerTexts();
    assert.match(said[0], /^Look for a spot/);
    assert.equal(said[1], '물 주기 표 붙이기');
    // a chip leaves the annotations of one color
    const chips = viewer.locator('#note-chips');
    await chips.getByRole('button', { name: '초록' }).click();
    await viewer.locator('#notes-none').waitFor();
    assert.equal(await text(viewer, '#notes-none'), '이 색의 주석이 없습니다.');
    assert.equal(await rows.count(), 0);
    await chips.getByRole('button', { name: '모든 색' }).click();
    await waitForCount(rows, 2);
    await rows.nth(1).locator('.go').click();
    assert.equal(await viewer.locator('#note-list li.on').count(), 1);
    await shot(viewer, 'notes');
    await viewer.keyboard.press('Escape');
    await viewer.keyboard.press('Escape');
    await viewer.click('#modes [data-mode=view]');
  });

  await check('북마크', async () => {
    const marks = viewer.locator('#bookmark-list li[data-i]');
    await viewer.click('#tab-thumbs');
    await viewer.locator('#thumbs .thumb').nth(4).click();
    await pageShown(viewer, '5 / 12쪽');
    await viewer.click('#tab-bookmarks');
    assert.equal(await marks.count(), 0);
    await viewer.locator('#bookmark-list li.add button').click();
    await waitForCount(marks, 1);
    // named after the part of the outline the page is in
    assert.equal(await text(viewer, '#bookmark-list li[data-i] .t'), 'Crops by season');
    assert.equal(await text(viewer, '#bookmark-list li[data-i] small'), '5쪽');
    assert.deepEqual(await viewer.locator('#thumbs .thumb').evaluateAll((items) => items.flatMap((item, i) => (item.classList.contains('marked') ? [i] : []))), [4]);
    await marks.first().dblclick();
    await viewer.locator('#bookmark-list input.rename').fill('모종 심는 때');
    await viewer.keyboard.press('Enter');
    await viewer.waitForFunction(() => document.querySelector('#bookmark-list li[data-i] .t')?.textContent === '모종 심는 때');
    await shot(viewer, 'bookmarks');
    await scrollFirstPageTo(viewer, 0);
    await pageShown(viewer, '1 / 12쪽');
    await viewer.locator('#bookmark-list li[data-i] .go').click();
    await pageShown(viewer, '5 / 12쪽');
  });

  await check('임시 보관', async () => {
    // ten seconds after the last change, the note of the check before last
    await waitForDraft(viewer, GUIDE);
  });

  await check('닫기 전 알림', async () => {
    let asked = '';
    const answer = (dialog: Dialog) => {
      asked = dialog.type();
      void dialog.accept();
    };
    viewer.on('dialog', answer);
    try {
      await viewer.goto(viewerUrl);
    } finally {
      viewer.off('dialog', answer);
    }
    assert.equal(asked, 'beforeunload');
  });

  await check('임시 보관한 변경 되살리기', async () => {
    const recent = viewer.locator('#recent .lrow').first();
    await recent.waitFor();
    assert.equal(await recent.locator('.n').innerText(), GUIDE);
    await recent.click();
    await sheet.waitFor();
    assert.equal(await text(viewer, '#sheet-title'), '저장하지 않은 변경이 남아 있습니다');
    assert.match(await text(viewer, '#sheet-title + p'), /^「도시 텃밭 안내서\.pdf」 파일을 고친 내용이 이 브라우저에 임시로 보관돼 있습니다\((방금|\d+분 전)\)\. 되살릴까요\?$/);
    await shot(viewer, 'restore');
    await sheetButton('되살리기').click();
    // page 9, turned, is wider at 100% than its room, but the others are upright: the pages run on, on the page read last
    await pageShown(viewer, '5 / 12쪽');
    assert.equal(await viewer.locator('.page:visible').count(), 12);
    await viewer.locator('#doc-dirty').waitFor();
    assert.ok(await viewer.locator('#undo-btn').isDisabled());
    await viewer.click('#tab-notes');
    await waitForCount(viewer.locator('#note-list li'), 2);
    // the bookmark stays with the file
    await viewer.waitForFunction(() => document.querySelector('#bookmark-list li[data-i] .t')?.textContent === '모종 심는 때');
  });

  await check('암호와 권한', async () => {
    await viewer.click('#more-btn');
    await viewer.locator('#more-menu').waitFor();
    await shot(viewer, 'more-menu');
    await viewer.click('#more-menu [data-act=secure]');
    await sheet.waitFor();
    assert.equal(await text(viewer, '#sheet-title'), '암호와 권한');
    // what a new lock allows first: printing, notes and forms
    assert.deepEqual(await sheet.getByRole('switch').evaluateAll((switches) => switches.map((s) => s.getAttribute('aria-checked'))), ['false', 'true', 'true', 'false', 'false']);
    await sheetField('열기 암호').fill('garden');
    await sheetButton('적용').click();
    await viewer.locator('.sheet .errtxt').waitFor();
    assert.equal(await text(viewer, '.sheet .errtxt'), '소유자 암호를 넣어 주세요');
    await sheetField('소유자 암호').fill('garden');
    assert.equal(await text(viewer, '.sheet .errtxt'), '열기 암호와 소유자 암호는 달라야 합니다');
    await sheetField('소유자 암호').fill('boss');
    await viewer.locator('.sheet .errtxt').waitFor({ state: 'hidden' });
    await sheetField('인쇄').selectOption('low');
    await shot(viewer, 'secure');
    await sheetButton('적용').click();
    await toastSays('저장하면 새 암호와 권한이 걸립니다');
    await sheet.waitFor({ state: 'detached' });
  });

  await check('다른 이름으로 저장', async () => {
    await stubSavePicker(viewer);
    await viewer.keyboard.press('Control+Shift+s');
    await sheet.waitFor();
    assert.equal(await text(viewer, '#sheet-title'), '다른 이름으로 저장');
    assert.equal(await sheetField('파일 이름').inputValue(), MEMO);
    assert.equal(await sheetField('위치').inputValue(), 'pick');
    assert.deepEqual(await sheetField('암호와 권한').locator('option').allTextContents(), ['정한 새 암호 걸기', '원래대로 유지', '새 암호 걸기…']);
    assert.equal(await sheetField('메모·판서').inputValue(), 'keep');
    await shot(viewer, 'save-as');
    await sheetField('파일 이름').fill(' ');
    await sheetButton('저장').click();
    await viewer.locator('.sheet .errtxt').waitFor();
    assert.equal(await text(viewer, '.sheet .errtxt'), '파일 이름을 넣어 주세요');
    await sheetField('파일 이름').fill(MEMO);
    await viewer.locator('.sheet .errtxt').waitFor({ state: 'hidden' });
    await sheetButton('저장').click();
    await toastSays(`「${MEMO}」에 저장했습니다`);
    assert.equal(await text(viewer, '#doc-name'), MEMO);
    assert.ok(await viewer.locator('#doc-lock').isVisible());
    assert.ok(await viewer.locator('#doc-dirty').isHidden());
    // the one who set the passwords keeps every permission
    assert.ok(await viewer.locator('#banner').isHidden());
    withPdf(await privateFile(viewer, MEMO), (doc) => {
      assert.ok(doc.needsPassword());
      assert.equal(doc.authenticatePassword('garden'), 2);
      assert.deepEqual((['print', 'print-hq', 'copy', 'annotate'] as const).map((grant) => doc.hasPermission(grant)), [true, false, false, true]);
      const kinds = (doc.loadPage(0) as mupdf.PDFPage).getAnnotations().map((annot) => annot.getType());
      assert.ok(kinds.includes('Highlight') && kinds.includes('Text'), kinds.join());
    });
  });

  await check('인쇄', async () => {
    // the browser's print window cannot be worked here, so what it would print is noted instead
    await viewer.evaluate(() => {
      window.print = () => {
        const out = document.getElementById('print-out')!;
        const sizes = [...out.querySelectorAll('img')].map((img) => `${img.style.width} ${img.style.height}`);
        document.body.dataset.printed = JSON.stringify({ printing: document.body.classList.contains('printing'), page: out.querySelector('style')?.textContent, sizes });
      };
    });
    await viewer.click('#print-btn');
    await sheet.waitFor();
    assert.equal(await text(viewer, '#sheet-title'), '인쇄');
    await sheetButton('고른 쪽').click();
    await sheetField('쪽 번호').fill('0-3');
    await sheetButton('인쇄 창 열기').click();
    await viewer.locator('.sheet .errtxt').waitFor();
    assert.equal(await text(viewer, '.sheet .errtxt'), '1부터 12까지의 쪽 번호를 넣어 주세요. 예: 1-3, 5');
    await sheetField('쪽 번호').fill('1, 9');
    await viewer.locator('.sheet .errtxt').waitFor({ state: 'hidden' });
    await shot(viewer, 'print');
    await sheetButton('인쇄 창 열기').click();
    const printed = await (await viewer.waitForFunction(() => document.body.dataset.printed)).jsonValue();
    // a sheet of paper the size of the first page, and each page at its own size, the turned one too
    assert.deepEqual(JSON.parse(printed!), { printing: true, page: '@page{size:595pt 842pt;margin:0}', sizes: ['595pt 842pt', '842pt 595pt'] });
  });

  await check('크롬 메뉴의 인쇄', async () => {
    // the browser's own 인쇄… and ⌥⌘P print the page as it is: the paper gets a note in place of the viewer
    await viewer.emulateMedia({ media: 'print' });
    try {
      assert.ok(await viewer.locator('.app').isHidden());
      assert.match(await text(viewer, '#print-note'), /^이 화면은 인쇄하지 않습니다\. 문서를 인쇄하려면 (⌘|Ctrl\+)P나 도구 막대의 인쇄 단추를 써 주세요\.$/);
      // while the viewer prints its pages, the note stays off the paper
      await viewer.evaluate(() => document.body.classList.add('printing'));
      assert.ok(await viewer.locator('#print-note').isHidden());
    } finally {
      await viewer.evaluate(() => document.body.classList.remove('printing'));
      await viewer.emulateMedia({ media: 'screen' });
    }
  });

  await check('쪽에 굳혀 내려받기', async () => {
    await viewer.keyboard.press('Control+Shift+s');
    await sheet.waitFor();
    // a copy saved as one before keeps its name
    assert.equal(await sheetField('파일 이름').inputValue(), MEMO);
    assert.deepEqual(await sheetField('암호와 권한').locator('option').allTextContents(), ['원래대로 유지', '새 암호 걸기…', '암호 없애기']);
    await sheetField('암호와 권한').selectOption('none');
    await sheetField('메모·판서').selectOption('flat');
    await sheetField('위치').selectOption('downloads');
    const [download] = await Promise.all([viewer.waitForEvent('download'), sheetButton('저장').click()]);
    await toastSays('내려받기를 시작했습니다');
    assert.equal(download.suggestedFilename(), MEMO);
    const file = path.join(await temp('hpv-download-'), MEMO);
    await download.saveAs(file);
    withPdf(await readFile(file), (doc) => {
      assert.ok(!doc.needsPassword());
      const kinds = (doc.loadPage(0) as mupdf.PDFPage).getAnnotations().map((annot) => annot.getType());
      assert.deepEqual(kinds.filter((kind) => kind === 'Highlight' || kind === 'Text'), []);
    });
    // the document itself keeps its notes, and goes by the file it went by
    assert.ok(await viewer.locator('#doc-dirty').isHidden());
    assert.equal(await text(viewer, '#doc-name'), MEMO);
  });

  await check('파일 크기 줄이기', async () => {
    const smaller = MEMO.replace('.pdf', '-압축.pdf');
    // the sheets as they come: the first shows the copy being made
    await viewer.evaluate(() => {
      const seen: string[] = [];
      const watch = new MutationObserver(() => {
        const title = document.querySelector('.sheet #sheet-title')?.textContent;
        const shown = title && (document.querySelector('.sheet progress') ? `${title} (막대)` : title);
        if (shown && seen.at(-1) !== shown) seen.push(shown);
        document.body.dataset.sheets = seen.join(', ');
        if (title === '파일 크기 줄이기') watch.disconnect();
      });
      watch.observe(document.body, { childList: true });
    });
    await viewer.click('#more-btn');
    await viewer.click('#more-menu [data-act=compress]');
    await viewer.waitForFunction(() => document.getElementById('sheet-title')?.textContent === '파일 크기 줄이기');
    assert.equal(await viewer.evaluate(() => document.body.dataset.sheets), '파일 크기를 줄이는 중 (막대), 파일 크기 줄이기');
    const says = await text(viewer, '#sheet-title + p');
    assert.equal(await sheetField('파일 이름').inputValue(), smaller);
    assert.equal(await sheetField('암호와 권한').inputValue(), 'next');
    assert.ok(await sheetField('암호와 권한').isDisabled());
    assert.equal(await sheetField('메모·판서').inputValue(), 'keep');
    assert.ok(await sheetField('메모·판서').isDisabled());
    await shot(viewer, 'compress');
    await sheetField('위치').selectOption('downloads');
    const [download] = await Promise.all([viewer.waitForEvent('download'), sheetButton('저장').click()]);
    await toastSays('내려받기를 시작했습니다');
    assert.equal(download.suggestedFilename(), smaller);
    const file = path.join(await temp('hpv-download-'), smaller);
    await download.saveAs(file);
    const bytes = await readFile(file);
    // the sizes it said: of the file the last save wrote, and of the copy
    const memo = await privateFile(viewer, MEMO);
    assert.equal(says, reduction(memo.length, bytes.length));
    withPdf(bytes, (doc) => {
      assert.ok(doc.needsPassword());
      assert.equal(doc.authenticatePassword('garden'), 2);
      assert.deepEqual((['print', 'print-hq', 'copy', 'annotate'] as const).map((grant) => doc.hasPermission(grant)), [true, false, false, true]);
      const kinds = (doc.loadPage(0) as mupdf.PDFPage).getAnnotations().map((annot) => annot.getType());
      assert.ok(kinds.includes('Highlight') && kinds.includes('Text'), kinds.join());
      assert.equal(doc.authenticatePassword('boss') & 4, 4);
    });
    // the document goes on by its own file
    assert.equal(await text(viewer, '#doc-name'), MEMO);
    assert.ok(await viewer.locator('#doc-dirty').isHidden());
    return `${memo.length} → ${bytes.length} bytes`;
  });

  await check('환경 설정', async () => {
    await viewer.click('#more-btn');
    const [options] = await Promise.all([context.waitForEvent('page'), viewer.click('#more-menu [data-act=settings]')]);
    watch(options, 'options');
    try {
      await options.waitForLoadState();
      assert.match(options.url(), /\/options\.html$/);
      // the version and the home page under every tab
      assert.equal(await text(options, '#footer-version'), JSON.parse(await readFile(path.join(dist, 'manifest.json'), 'utf8')).version);
      assert.equal(await options.locator('footer.about-meta a[href="https://hossam.kr/apps/hossam-pdf-viewer/"]').count(), 1);
      await options.locator('#web-icon[aria-checked]').waitFor();
      assert.equal(await options.locator('#file-redirect').getAttribute('aria-checked'), 'true');
      assert.equal(await options.locator('#web-auto').getAttribute('aria-checked'), 'false');
      assert.equal(await options.locator('#web-icon').getAttribute('aria-checked'), 'true');
      assert.match(await text(options, '#file-access'), /^파일 URL 접근이 켜져 있어야 합니다 · 지금 (켜짐|꺼짐)$/);
      await shot(options, 'settings');
      // 정보와 라이선스 opens every license as text in a new tab; a file name
      // Chrome knows no type for is downloaded instead, and the tab closes
      await options.getByRole('tab', { name: '정보와 라이선스' }).click();
      await shot(options, 'settings-about');
      const agpl = /^\s*GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3/;
      for (const [href, start] of [['LICENSE.txt', agpl], ['vendor/mupdf/LICENSE.txt', agpl], ['vendor/harfbuzz/LICENSE.txt', /^\s*harfbuzz-subset\.wasm is built by harfbuzzjs from HarfBuzz/], ['fonts/OFL.txt', /^\s*Copyright \(c\) 2010, NHN Corporation/]] as const) {
        const [license] = await Promise.all([context.waitForEvent('page'), options.locator(`#sec-about a[href="${href}"]`).click()]);
        try {
          await license.waitForLoadState();
          assert.match(await license.locator('body').innerText(), start, href);
        } finally {
          await license.close();
        }
      }
      await options.getByRole('tab', { name: '북마크와 보관 자료' }).click();
      const docs = options.locator('#bookmark-docs .lrow');
      await waitForCount(docs, 2);
      // the bookmark went with the copy, and stays with the file it was made on
      assert.deepEqual((await docs.locator('.n').allInnerTexts()).sort(), [GUIDE, MEMO].sort());
      assert.deepEqual(await docs.locator('small').allInnerTexts(), ['북마크 1개', '북마크 1개']);
      // changes kept from the checks before go, so no later check is asked to bring them back
      const drafts = options.locator('#draft-docs .lrow');
      for (let n = await drafts.count(); n > 0; n--) {
        await drafts.first().getByRole('button').click();
        await waitForCount(drafts, n - 1);
      }
      await options.locator('#drafts-none').waitFor();
      await shot(options, 'settings-kept');
    } finally {
      await options.close();
    }
  });

  await check('환경 설정의 단축키와 색', async () => {
    const options = await newPage(context, 'options-keys');
    try {
      await options.goto(`chrome-extension://${id}/options.html`);
      // a key another action has is refused; J is free
      await options.getByRole('tab', { name: '단축키' }).click();
      // the section takes the whole window but the list on its left (S31)
      const width = (await options.locator('#sec-keys').boundingBox())!.width;
      assert.ok(width > 800, `section ${width}px wide`);
      /** Each action's keys, then its + button. */
      const keysShown = () => options.locator('#sec-keys .keys').evaluateAll((boxes) => boxes.map((box) => [...box.children].map((button) => button.textContent).join(' ')));
      const first = ['P', 'H', 'D', 'T', 'Esc', '] ↓ → Page Down', '[ ↑ ← Page Up', 'F F4', 'L', 'W', 'Insert', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
      assert.deepEqual(await keysShown(), first.map((keys) => `${keys} +`));
      assert.deepEqual(await options.locator('#page-keys .l').allInnerTexts(), ['다음 쪽', '이전 쪽', '발표 모드', '지워지는 펜', '빈 칠판 쪽', '빈 쪽 추가']);
      const penKey = options.locator('#tool-keys .key').first();
      await penKey.click();
      assert.equal(await penKey.innerText(), '키를 누르세요');
      await options.keyboard.press('h');
      assert.equal(await text(options, '#sec-keys .errtxt'), 'H 키는 이미 「형광펜」에 쓰고 있습니다');
      assert.equal(await penKey.innerText(), 'P');
      await shot(options, 'settings-keys');
      await penKey.click();
      await options.keyboard.press('j');
      assert.equal(await penKey.innerText(), 'J');
      // 다음 쪽 takes N besides its keys and lets → go; an arrow another action has is refused
      const addKey = (name: string) => options.getByRole('button', { name: `${name} 단축키 더하기`, exact: true });
      await addKey('다음 쪽').click();
      await options.keyboard.press('n');
      await options.getByRole('button', { name: '다음 쪽 단축키 →', exact: true }).click();
      await options.keyboard.press('Backspace');
      await addKey('발표 모드').click();
      await options.keyboard.press('ArrowLeft');
      assert.equal(await text(options, '#sec-keys .errtxt'), '← 키는 이미 「이전 쪽」에 쓰고 있습니다');
      assert.deepEqual((await keysShown()).slice(5, 8), ['] ↓ Page Down N +', '[ ↑ ← Page Up +', 'F F4 +']);
      await shot(options, 'settings-keys-more');
      // the marker's list: a color changed, then one added
      await options.getByRole('tab', { name: '펜과 메모' }).click();
      assert.equal(await options.locator('#fade-seconds').inputValue(), '3');
      const markerList = options.locator('#marker-colors input[type=color]');
      const add = options.locator('#marker-colors').getByRole('button', { name: '색 더하기' });
      await waitForCount(markerList, 4);
      await markerList.first().fill('#123456');
      await add.click();
      await waitForCount(markerList, 5);
      await shot(options, 'settings-colors');
      await viewer.bringToFront(); // a tab behind another is hidden, and reads no settings
      // the viewer takes both when it shows again, which is said until the list it reads is the new one: 강조, in use, has the marker's colors
      await viewer.waitForFunction(
        () => {
          document.dispatchEvent(new Event('visibilitychange'));
          return document.querySelectorAll('#strip .sw').length === 5;
        },
        null,
        { polling: 250 },
      );
      assert.equal(await viewer.locator('#strip .sw').first().getAttribute('aria-label'), '색 1');
      await viewer.locator('#main').focus();
      await viewer.keyboard.press('j');
      await viewer.locator('#strip').waitFor();
      assert.equal(await markupTool(viewer), 'pen');
      await viewer.keyboard.press('Escape');
      await viewer.locator('#strip').waitFor({ state: 'hidden' });
      // N turns the page now, and → no longer does
      await viewer.locator('#main').evaluate((main) => main.scrollTo(0, 0));
      await pageShown(viewer, '1 / 12쪽');
      await viewer.keyboard.press('n');
      await pageShown(viewer, '2 / 12쪽');
      await viewer.keyboard.press('ArrowRight');
      await viewer.waitForTimeout(300);
      assert.equal(await text(viewer, '#doc-sub'), '2 / 12쪽');
      // at most ten colors, and back to the first lists and keys
      await options.bringToFront();
      await options.getByRole('tab', { name: '펜과 메모' }).click();
      for (let n = 6; n <= 10; n++) {
        await add.click();
        await waitForCount(markerList, n);
      }
      assert.ok(await add.isDisabled());
      await options.getByRole('button', { name: '형광펜 색 10 빼기' }).click();
      await waitForCount(markerList, 9);
      await options.click('#reset-colors');
      await waitForCount(markerList, 4);
      assert.equal(await markerList.first().inputValue(), '#33ccff');
      await options.getByRole('tab', { name: '단축키' }).click();
      await options.click('#reset-keys');
      assert.deepEqual(await keysShown(), first.map((keys) => `${keys} +`));
    } finally {
      await options.close();
    }
  });

  part = 3;
  await check('좁은 창의 세로 문서와 가로 문서', async () => {
    const tab = await newPage(context, 'landscape');
    try {
      await tab.setViewportSize({ width: 700, height: 600 });
      await tab.goto(viewerUrl);
      const [tall, wide, turned] = [{ width: 595, height: 842 }, { width: 842, height: 595 }, { width: 595, height: 842, rotate: 90 as const }];
      /** Opens a document of `sizes`, and says how many of its pages show and how wide the first is. */
      const opened = async (name: string, sizes: Parameters<typeof squaresPdf>[0]) => {
        await dropOnWindow(tab, `${name}.pdf`, squaresPdf(sizes));
        // its name shows before it is open, over the pages of the one before
        await tab.waitForFunction(
          ([name, sub]) => document.getElementById('doc-name')?.textContent === name && document.getElementById('doc-sub')?.textContent === sub,
          [`${name}.pdf`, `1 / ${sizes!.length}쪽`],
        );
        await firstPicture(tab);
        return { shown: await tab.locator('.page:visible').count(), width: await pageWidth(tab) };
      };
      // upright, or with half its pages or fewer on their side: the pages run on, fitted to the window
      for (const [name, sizes] of [['세로', [tall, tall, tall]], ['한 쪽만 돌린 세로', [turned, tall, tall]], ['절반만 가로', [wide, tall]]] as const) {
        const { shown, width } = await opened(name, [...sizes]);
        assert.equal(shown, sizes.length, name);
        assert.ok(width < 700, `${name}: ${width}px`);
      }
      // most of them on their side, by their size or by their turn: one page at a time, at 100%
      for (const [name, sizes] of [['가로', [wide, wide, tall]], ['돌려서 가로', [turned, turned, tall]]] as const) {
        const { shown, width } = await opened(name, [...sizes]);
        assert.equal(shown, 1, name);
        assert.ok(Math.abs(width - (842 * 96) / 72) <= 1, `${name}: ${width}px`);
      }
      // the next upright one goes back to the layout before
      assert.equal((await opened('다시 세로', [tall, tall])).shown, 2);
      // with room for a page on its side at 100%, it is as any other
      await tab.setViewportSize({ width: 1600, height: 600 });
      assert.equal((await opened('넓은 창의 가로', [wide, wide])).shown, 2);
    } finally {
      await tab.close();
      await viewer.bringToFront();
    }
  });

  // A page scanned as a picture, with no text to mark, in a tab of its own
  const SCAN = '스캔한 영수증.pdf';
  const scanBytes = scanPdf();
  const scan = await newPage(context, 'scan');

  await check('글자 정보가 없는 쪽', async () => {
    await scan.bringToFront();
    await scan.goto(viewerUrl);
    await stubPicker(scan, SCAN, scanBytes);
    await scan.click('#open-btn');
    await firstPicture(scan);
    await scan.keyboard.press('h');
    await scan.locator('#strip').waitFor();
    await scan.click('#strip [data-free=false]');
    await dragOnFirstPage(scan, [100, 200], [300, 200]);
    await scan.locator('#toast').waitFor();
    assert.equal(await text(scan, '#toast span'), '이 쪽에는 글자 정보가 없어 글자에 맞춰 칠할 수 없습니다');
    await shot(scan, 'no-text');
    await scan.locator('#toast').getByRole('button', { name: '자유롭게 칠하기' }).click();
    assert.equal(await markupTool(scan), 'marker');
    assert.equal(await scan.locator('#strip [data-free=true]').getAttribute('aria-pressed'), 'true');
    await dragOnFirstPage(scan, [100, 200], [300, 200]);
    await waitForCount(scan.locator('.layer.annots .hit'), 1);
    await scan.locator('#doc-dirty').waitFor();
  });

  await check('전체 화면', async () => {
    const full = scan.locator('#full-btn');
    await full.click();
    const entered = await scan.waitForFunction(() => document.fullscreenElement !== null, null, { timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    if (!entered) throw new Skip('이 시험 브라우저에서 전체 화면이 되지 않음');
    // the button follows fullscreenchange, which comes a frame after fullscreenElement is set
    await scan.locator('#full-btn[aria-pressed=true]').waitFor();
    assert.equal(await full.locator('use').getAttribute('href'), '#i-unfull');
    await shot(scan, 'fullscreen');
    // whether the browser lets this page take Esc (Keyboard Lock); the viewer asks for it as full screen begins
    const lock = await scan.evaluate(() =>
      navigator.keyboard
        ? navigator.keyboard.lock(['Escape']).then(
            () => '받아들임',
            (error: Error) => `거절(${error.message})`,
          )
        : '없음',
    );
    // Esc is the key of the 보기 mode in full screen too
    await scan.keyboard.press('Escape');
    await scan.locator('#strip').waitFor({ state: 'hidden' });
    await scan.waitForTimeout(500);
    const stayed = await scan.evaluate(() => document.fullscreenElement !== null);
    // and whether this browser leaves full screen on Esc itself once the lock is let go, as a window does without it
    let unlocked = '';
    if (stayed) {
      await scan.evaluate(() => navigator.keyboard?.unlock());
      await scan.keyboard.press('Escape');
      await scan.waitForTimeout(500);
      const left = await scan.evaluate(() => document.fullscreenElement === null);
      unlocked = `, 잠금을 푼 뒤 Esc에 전체 화면 ${left ? '끝남' : '그대로'}`;
      if (!left) await full.click();
      await scan.waitForFunction(() => document.fullscreenElement === null);
    }
    await scan.locator('#full-btn[aria-pressed=false]').waitFor();
    return `Keyboard Lock 요청 ${lock}, Esc 뒤 전체 화면 ${stayed ? '그대로' : '끝남'}${unlocked}`;
  });

  await check('저장하지 않고 닫기', async () => {
    // kept in this browser ten seconds after the change, then let go of with the document
    await waitForDraft(scan, SCAN);
    await scan.click('#more-btn');
    await scan.click('#more-menu [data-act=close]');
    const asked = scan.locator('.sheet');
    await asked.waitFor();
    assert.equal(await text(scan, '#sheet-title'), '저장하지 않은 변경이 있습니다');
    await shot(scan, 'close-unsaved');
    await asked.getByRole('button', { name: '저장하지 않고 닫기', exact: true }).click();
    await scan.locator('#dropzone').waitFor();
    assert.equal(await text(scan, '#doc-sub'), '열린 문서 없음');
    await waitForDraft(scan, SCAN, false);
    // the file stays as it was
    assert.deepEqual(await privateFile(scan, SCAN), scanBytes);
    await scan.close();
    await viewer.bringToFront();
  });

  await check('더 줄일 수 없는 파일', async () => {
    // a booklet made smaller once, as the viewer makes it: made smaller again, it is just as big
    engine.open(bookletPdf(3));
    const once = engine.compress();
    engine.close();
    await viewer.goto(viewerUrl);
    await stubPicker(viewer, '한 번 줄인 안내서.pdf', once);
    await viewer.click('#open-btn');
    await firstPicture(viewer);
    await viewer.click('#more-btn');
    await viewer.click('#more-menu [data-act=compress]');
    await viewer.waitForFunction(() => document.getElementById('sheet-title')?.textContent === '파일 크기를 더 줄일 수 없습니다');
    assert.equal(
      await text(viewer, '#sheet-title + p'),
      `화질을 그대로 두고 다시 압축해도 지금 크기(${sizeLabel(once.length)})보다 작아지지 않아 저장하지 않았습니다. 이미 압축된 파일이나 사진·스캔이 대부분인 파일은 줄지 않을 수 있습니다.`,
    );
    await shot(viewer, 'compress-not-smaller');
    await sheetButton('닫기').click();
    await sheet.waitFor({ state: 'detached' });
  });

  // A booklet with an open password whose maker allows filling forms only (S15).
  const LOCKED = '강의 자료 3주차.pdf';
  const sheetInput = viewer.locator('.sheet input[type=password]');
  const errorShown = () => viewer.locator('.sheet .errtxt').waitFor();

  await check('암호 입력', async () => {
    await viewer.goto(viewerUrl);
    await stubPicker(viewer, LOCKED, lockedPdf());
    await viewer.click('#open-btn');
    await sheetInput.waitFor();
    assert.equal(await text(viewer, '#sheet-title'), `「${LOCKED}」에 암호가 걸려 있습니다`);
    assert.equal(await text(viewer, '#doc-sub'), '암호가 걸린 문서');
    assert.ok(await viewer.locator('#doc-lock').isVisible());
    await sheetInput.pressSequentially('lesson');
    await shot(viewer, 'password');
  });

  await check('틀린 암호', async () => {
    await viewer.keyboard.press('Enter');
    await errorShown();
    assert.equal(await text(viewer, '.sheet .errtxt'), '암호가 맞지 않습니다. 대소문자를 확인해 주세요.');
    await viewer.emulateMedia({ colorScheme: 'dark' });
    await shot(viewer, 'password-wrong-dark');
    await viewer.emulateMedia({ colorScheme: 'light' });
  });

  await check('권한이 제한된 문서', async () => {
    await sheetInput.fill('user');
    await viewer.keyboard.press('Enter');
    await pageShown(viewer, '1 / 3쪽');
    await firstPicture(viewer);
    assert.equal(await text(viewer, '#banner-text'), '메모·펜 판서, 쪽 편집, 인쇄, 글 복사를 쓸 수 없습니다. 보기와 찾기는 쓸 수 있습니다.');
    assert.ok(await viewer.locator('#doc-lock').isVisible());
    await viewer.getByRole('button', { name: '권한 보기' }).click();
    await viewer.locator('#perm-pop').waitFor();
    assert.deepEqual(await viewer.locator('#perm-list .state').allInnerTexts(), ['허용', '막힘', '허용', '막힘', '막힘', '막힘', '허용']);
    await shot(viewer, 'permissions');
    await viewer.keyboard.press('Escape');
    await viewer.locator('#perm-pop').waitFor({ state: 'hidden' });
  });

  await check('잠긴 메모·펜', async () => {
    assert.equal(await markup.getAttribute('aria-disabled'), 'true');
    assert.equal(await markup.locator('use').getAttribute('href'), '#i-lock');
    // Playwright waits for an aria-disabled button to be enabled; a person's press still reaches it
    await markup.click({ force: true });
    await viewer.locator('#toast').waitFor();
    assert.equal(await text(viewer, '#toast span'), '문서를 만든 사람이 메모·펜 판서를 막아 두었습니다.');
    // on one line (18 px high), not broken in the middle of a word
    assert.ok((await viewer.locator('#toast span').boundingBox())!.height < 30);
    assert.ok(await viewer.locator('#strip').isHidden());
    // nor does 보기 pick a drawing, a text box or a picture (app.css)
    assert.ok(await viewer.evaluate(() => document.body.hasAttribute('data-no-annotate')));
    await shot(viewer, 'markup-locked');
  });

  await check('글 복사 막힘', async () => {
    await selectFirstLine(viewer);
    await viewer.locator('.layer.sel > *').first().waitFor();
    assert.equal(await copied(viewer), '');
    await viewer.locator('#toast').waitFor();
    assert.equal(await text(viewer, '#toast span'), '문서를 만든 사람이 글 복사를 막아 두었습니다.');
    await shot(viewer, 'copy-blocked');
    // 고른 글 번역 takes the text out of the document too, so it gets a lock as 인쇄 does and only says why
    const translate = viewer.locator('#tr-btn');
    assert.equal(await translate.getAttribute('aria-disabled'), 'true');
    assert.equal(await translate.getAttribute('title'), '고른 글 번역 (권한 없음)');
    assert.ok(await viewer.locator('#tr-lock').isVisible());
    await translate.click({ force: true }); // Playwright waits for a button marked aria-disabled to be enabled
    await toastSays('문서를 만든 사람이 글 복사를 막아 두었습니다.');
    assert.ok(await viewer.locator('#tr-pop').isHidden());
  });

  await check('잠긴 쪽 편집', async () => {
    const pages = viewer.locator('#modes [data-mode=pages]');
    const items = viewer.locator('#grid .thumb');
    // the pages show, to pick and to open; what changes them or takes them out only says why
    await pages.click();
    await viewer.locator('#organizer').waitFor();
    await waitForCount(items, 3);
    await items.nth(1).locator('.mini').click();
    await viewer.locator('#gbar').waitFor();
    await shot(viewer, 'pages-locked');
    for (const tool of ['#strip [data-act=blank]', '#gbar [data-act=extract]']) {
      assert.equal(await viewer.locator(tool).getAttribute('aria-disabled'), 'true');
      await viewer.locator(tool).click({ force: true }); // Playwright waits for a button marked aria-disabled to be enabled
      await toastSays('문서를 만든 사람이 쪽 편집을 막아 두었습니다.');
    }
    await items.nth(1).locator('.mini').click({ button: 'right' });
    assert.ok(await viewer.locator('#page-menu').isHidden());
    assert.equal(await items.count(), 3);
    await items.nth(1).locator('.mini').dblclick();
    await viewer.locator('#organizer').waitFor({ state: 'hidden' });
    await pageShown(viewer, '2 / 3쪽');
  });

  await check('잠긴 인쇄', async () => {
    assert.equal(await viewer.locator('#print-btn').getAttribute('aria-disabled'), 'true');
    assert.ok(await viewer.locator('#print-lock').isVisible());
    // ⌘P only says why, in place of the print sheet and the browser's print window
    await viewer.keyboard.press('Control+p');
    await toastSays('문서를 만든 사람이 인쇄를 막아 두었습니다.');
    assert.equal(await sheet.count(), 0);
    await viewer.click('#more-btn');
    const item = viewer.locator('#more-menu [data-act=print]');
    assert.equal(await item.getAttribute('aria-disabled'), 'true');
    await shot(viewer, 'print-locked');
    await item.click({ force: true }); // Playwright waits for a row marked aria-disabled to be enabled
    await viewer.locator('#more-menu').waitFor({ state: 'hidden' });
    assert.equal(await sheet.count(), 0);
    await viewer.emulateMedia({ media: 'print' });
    try {
      assert.equal(await text(viewer, '#print-note'), '문서를 만든 사람이 인쇄를 막아 두었습니다. 소유자 암호로 권한을 풀면 인쇄할 수 있습니다.');
    } finally {
      await viewer.emulateMedia({ media: 'screen' });
    }
  });

  await check('잠긴 영역 캡처', async () => {
    await viewer.click('#more-btn');
    const item = viewer.locator('#more-menu [data-act=capture]');
    assert.equal(await item.getAttribute('aria-disabled'), 'true');
    await item.click({ force: true }); // Playwright waits for a row marked aria-disabled to be enabled
    await toastSays('문서를 만든 사람이 글 복사를 막아 두었습니다.');
    assert.equal(await viewer.locator('body[data-capture]').count(), 0);
  });

  await check('소유자 암호로 권한 풀기', async () => {
    await viewer.click('#unlock-btn');
    await sheetInput.waitFor();
    assert.equal(await text(viewer, '#sheet-title'), '소유자 암호로 권한 풀기');
    await sheetInput.pressSequentially('nope');
    await viewer.keyboard.press('Enter');
    await errorShown();
    await shot(viewer, 'owner-wrong');
    await sheetInput.fill('owner');
    await viewer.keyboard.press('Enter');
    await viewer.locator('.sheet').waitFor({ state: 'detached' });
    await viewer.locator('#banner').waitFor({ state: 'hidden' });
    assert.match(await text(viewer, '#toast span'), /^권한을 풀었습니다/);
    assert.equal(await markup.getAttribute('aria-disabled'), 'false');
    // printing is open again: the button, the menu row and the note of the browser's own 인쇄…
    for (const control of ['#print-btn', '#more-menu [data-act=print]']) assert.equal(await viewer.locator(control).getAttribute('aria-disabled'), 'false');
    assert.ok(await viewer.locator('#tr-lock').isHidden());
    assert.match((await viewer.locator('#print-note').textContent())!, /^이 화면은 인쇄하지 않습니다\./);
    await shot(viewer, 'unlocked');
    await selectFirstLine(viewer);
    await waitForCopy(viewer, 'A single planter');
  });

  await check('최근 문서의 자물쇠', async () => {
    await viewer.goto(viewerUrl);
    await viewer.locator('#recent .lrow').first().waitFor();
    assert.equal(await text(viewer, '#recent .lrow .n >> nth=0'), LOCKED);
    assert.match(await text(viewer, '#recent .lrow small >> nth=0'), / · 암호 걸림$/);
    await shot(viewer, 'empty-recent-locked');
  });

  await check('열 수 없는 파일', async () => {
    await viewer.goto(viewerUrl);
    await stubPicker(viewer, 'broken.pdf', notPdf());
    await viewer.click('#open-btn');
    await viewer.locator('.sheet').waitFor();
    await shot(viewer, 'broken');
    assert.equal(await text(viewer, '#sheet-title'), '「broken.pdf」 파일을 열 수 없습니다');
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

  const access = await fileAccess(context, id);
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

  await check('주소창으로 연 파일의 첫 저장', async () => {
    if (!access) throw new Skip('file URL access is off in the test profile');
    const tab = await newPage(context, 'file-save');
    try {
      await tab.goto(viewerHref(viewerUrl, bookletUrl));
      await firstPicture(tab);
      // a change to save: the first page turned in the 「쪽」 mode
      await tab.click('#modes [data-mode=pages]');
      await tab.locator('#grid .thumb').first().click();
      await tab.click('#strip [data-act=rotate]');
      await tab.locator('#doc-dirty').waitFor();
      await tab.click('#modes [data-mode=view]');
      await tab.keyboard.press('Control+s');
      await tab.locator('.sheet').waitFor();
      assert.equal(await text(tab, '#sheet-title'), '원본 파일에 저장하려면 한 번 골라 주세요');
      assert.match(await text(tab, '.sheet .lrow small'), /^hpv-files-\w+ 폴더 · \d+KB$/);
      await shot(tab, 'save-pick');
      await stubPicker(tab, 'Urban garden guide.pdf', await readFile(booklet));
      await tab.locator('.sheet').getByRole('button', { name: '파일 고르기' }).click();
      await tab.waitForFunction(() => document.querySelector('#toast span')?.textContent === '「Urban garden guide.pdf」에 저장했습니다');
      assert.equal(await text(tab, '#doc-name'), 'Urban garden guide.pdf');
      assert.ok(await tab.locator('#doc-dirty').isHidden());
    } finally {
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
    // every board but S29, the opening of a large PDF
    for (const board of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11', 'S12', 'S13', 'S14', 'S15', 'S16', 'S17', 'S18', 'S19', 'S20', 'S21', 'S22', 'S23', 'S24', 'S25', 'S26', 'S27', 'S28', 'S30', 'S31']) {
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

  // ---------- nothing written is lost: each check in tabs of its own ----------
  part = 4;
  /** A PDF of its own, which no kept changes or bookmarks of another check go with. */
  let copies = 0;
  const ownPdf = (bytes: Uint8Array = bookletPdf(3)) => new Uint8Array([...bytes, ...Buffer.from(`\n% ${++copies}\n`)]);
  /** Runs `run` in a new tab, closed after without a question. */
  const inTab = async (run: (tab: Page) => Promise<void>, url = viewerUrl) => {
    const tab = await newPage(context, 'loss');
    try {
      await tab.goto(url);
      await run(tab);
    } finally {
      await tab.close();
    }
  };
  const openFile = async (tab: Page, name: string, bytes: Uint8Array) => {
    await stubPicker(tab, name, bytes);
    await tab.click('#open-btn');
    await firstPicture(tab);
  };
  /** Writes a note on the first page, one below the other for each `n`. */
  const addNote = async (tab: Page, n = 1) => {
    if (!(await tab.locator('#strip').isVisible())) await tab.click('#modes [data-mode=markup]');
    await tab.click('#strip [data-tool=note]');
    await tab.mouse.click(...(await firstPageAt(tab))(450, 200 + 60 * n));
    await tab.locator('.note-pop textarea').waitFor();
    await tab.keyboard.type(`메모 ${n}`);
    await tab.keyboard.press('Escape');
    await waitForCount(tab.locator('.hit.note'), n);
  };
  const notesIn = (bytes: Uint8Array) => withPdf(bytes, (doc) => (doc.loadPage(0) as mupdf.PDFPage).getAnnotations().filter((annot) => annot.getType() === 'Text').length);
  const toast = (tab: Page, says: string) => tab.waitForFunction((says) => document.querySelector('#toast span')?.textContent === says, says);
  const sheetOf = (tab: Page) => tab.locator('.sheet');
  const press = (tab: Page, name: string) => sheetOf(tab).getByRole('button', { name, exact: true }).click();
  const titled = (tab: Page, title: string) => tab.waitForFunction((title) => document.getElementById('sheet-title')?.textContent === title, title);
  const isDirty = (tab: Page) => tab.locator('#doc-dirty').isVisible();
  const clean = (tab: Page) => tab.locator('#doc-dirty').waitFor({ state: 'hidden' });
  /** As when another tab is put in front: what is not saved is kept in this browser. */
  const hide = (tab: Page) =>
    tab.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete (document as { hidden?: boolean }).hidden;
    });
  /** Makes the next `times` writes to a file fail, as on a full disk. */
  const failWrites = (tab: Page, times: number) =>
    tab.evaluate((times) => {
      const { createWritable } = FileSystemFileHandle.prototype;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        if (times-- > 0) throw new DOMException('full', 'QuotaExceededError');
        return createWritable.apply(this, args);
      };
    }, times);
  /** Has the picker for saving hand over the private file `name`, emptied as Chrome does with a file that is there. */
  const emptyingPicker = (tab: Page, name: string) =>
    tab.evaluate((name) => {
      const { createWritable } = FileSystemFileHandle.prototype;
      window.showSaveFilePicker = async () => {
        const handle = await (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
        await (await createWritable.call(handle)).close();
        return handle;
      };
    }, name);
  const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));
  /** Opens the file at `url` by its address, with a note on it, and comes to the sheet that asks for the file. */
  const firstSave = async (tab: Page) => {
    await firstPicture(tab);
    await addNote(tab);
    await tab.keyboard.press('Control+s');
    await titled(tab, '원본 파일에 저장하려면 한 번 골라 주세요');
  };
  const onDisk = async (name: string) => {
    const bytes = ownPdf();
    const file = path.join(files, name);
    await writeFile(file, bytes);
    return { bytes, url: viewerHref(viewerUrl, pathToFileURL(file).href) };
  };
  const needsFileAccess = () => {
    if (!access) throw new Skip('file URL access is off in the test profile');
  };
  const rowsOf = (tab: Page) => tab.locator('#bookmark-list li[data-i]');
  const rowsSay = async (tab: Page, pages: string[]) => {
    await tab.click('#tab-bookmarks');
    await waitForCount(rowsOf(tab), pages.length);
    assert.deepEqual(await rowsOf(tab).locator('small').allInnerTexts(), pages);
  };
  const bookmarkPage = async (tab: Page, page: number, count: number) => {
    await tab.click('#tab-thumbs');
    await tab.locator('#thumbs .thumb').nth(page).click();
    await tab.waitForFunction((start) => document.getElementById('doc-sub')?.textContent?.startsWith(start), `${page + 1} / `);
    await tab.click('#tab-bookmarks');
    await tab.locator('#bookmark-list li.add button').click();
    await waitForCount(rowsOf(tab), count);
  };

  await check('첫 저장의 쓰기 실패와 원본', async () => {
    needsFileAccess();
    const { bytes, url } = await onDisk('first-save.pdf');
    await inTab(async (tab) => {
      await firstSave(tab);
      await stubPicker(tab, 'first-save.pdf', bytes);
      await emptyingPicker(tab, 'first-save.pdf');
      await failWrites(tab, 1);
      await press(tab, '파일 고르기');
      await toast(tab, '「first-save.pdf」에 쓸 수 없어 저장하지 못했습니다. 고친 내용은 그대로 있습니다');
      assert.ok(same(await privateFile(tab, 'first-save.pdf'), bytes), 'the original changed');
      assert.ok(await isDirty(tab));
    }, url);
  });

  await check('다른 이름으로 원본을 골랐을 때의 쓰기 실패', async () => {
    const bytes = ownPdf();
    await inTab(async (tab) => {
      await openFile(tab, 'own.pdf', bytes);
      await addNote(tab);
      await emptyingPicker(tab, 'own.pdf');
      await failWrites(tab, 1);
      await tab.keyboard.press('Control+Shift+s');
      await sheetOf(tab).getByLabel('위치', { exact: true }).selectOption('pick');
      await press(tab, '저장');
      await toast(tab, '「own.pdf」에 쓸 수 없어 저장하지 못했습니다. 고친 내용은 그대로 있습니다');
      assert.ok(same(await privateFile(tab, 'own.pdf'), bytes), 'the original is not put back');
      assert.ok(await isDirty(tab));
    });
  });

  await check('저장 창이 열리지 않을 때 한 번 더 누르기', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'late.pdf', ownPdf());
      await addNote(tab);
      await tab.evaluate(() => {
        let tries = 0;
        window.showSaveFilePicker = async () => {
          if (!tries++) throw new DOMException('Must be handling a user gesture', 'SecurityError');
          return (await navigator.storage.getDirectory()).getFileHandle('late-copy.pdf', { create: true });
        };
      });
      await tab.keyboard.press('Control+Shift+s');
      await sheetOf(tab).getByLabel('위치', { exact: true }).selectOption('pick');
      await press(tab, '저장');
      await tab.locator('.sheet .errtxt', { hasText: '한 번 더 눌러 주세요' }).waitFor();
      await press(tab, '저장');
      await toast(tab, '「late-copy.pdf」에 저장했습니다');
      assert.equal(notesIn(await privateFile(tab, 'late-copy.pdf')), 1);
    });
  });

  await check('연 뒤에 다른 프로그램이 바꾼 파일', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'changed.pdf', ownPdf());
      await addNote(tab);
      const theirs = ownPdf();
      await stubPicker(tab, 'changed.pdf', theirs);
      await tab.keyboard.press('Control+s');
      await titled(tab, '「changed.pdf」의 내용이 문서를 열 때와 다릅니다');
      await shot(tab, 'changed-outside');
      assert.ok(same(await privateFile(tab, 'changed.pdf'), theirs));
      await press(tab, '취소');
      await sheetOf(tab).waitFor({ state: 'detached' });
      assert.ok(await isDirty(tab));
      await tab.keyboard.press('Control+s');
      await press(tab, '덮어쓰기');
      await toast(tab, '「changed.pdf」에 저장했습니다');
      assert.equal(notesIn(await privateFile(tab, 'changed.pdf')), 1);
      // the file is the one the last save wrote: no question for the next
      await addNote(tab, 2);
      await tab.keyboard.press('Control+s');
      await clean(tab);
      assert.equal(notesIn(await privateFile(tab, 'changed.pdf')), 2);
    });
  });

  await check('내려받기로 저장한 뒤의 변경 표시와 임시 보관', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'download.pdf', ownPdf());
      await addNote(tab);
      await hide(tab);
      await waitForDraft(tab, 'download.pdf');
      await tab.keyboard.press('Control+Shift+s');
      await sheetOf(tab).getByLabel('위치', { exact: true }).selectOption('downloads');
      await press(tab, '저장');
      await toast(tab, '내려받기를 시작했습니다');
      assert.ok(await isDirty(tab), 'counts as saved');
      assert.ok((await draftNames(tab)).includes('download.pdf'), 'nothing kept');
    });
  });

  await check('저장하는 동안 넣은 메모', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'overlap.pdf', ownPdf());
      await addNote(tab);
      await tab.evaluate(() => {
        const { createWritable } = FileSystemFileHandle.prototype;
        const waiting = new Promise<void>((resolve) => Object.assign(window, { letWrite: resolve }));
        // the first write is a slow one
        FileSystemFileHandle.prototype.createWritable = async function (...args) {
          if (!document.body.dataset.writing) {
            document.body.dataset.writing = 'yes';
            await waiting;
          }
          return createWritable.apply(this, args);
        };
      });
      await tab.keyboard.press('Control+s');
      await tab.waitForFunction(() => document.body.dataset.writing);
      await addNote(tab, 2);
      await tab.keyboard.press('Control+s');
      await tab.waitForTimeout(500); // the second save asks the worker, or waits for the first
      await tab.evaluate(() => (window as unknown as { letWrite(): void }).letWrite());
      await clean(tab);
      await tab.waitForTimeout(500);
      assert.equal(notesIn(await privateFile(tab, 'overlap.pdf')), 2);
    });
  });

  await check('쓰는 중인 글과 다른 PDF', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'typing.pdf', ownPdf());
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=text]');
      await tab.mouse.click(...(await firstPageAt(tab))(300, 250));
      await tab.locator('.tbox').waitFor();
      await tab.keyboard.type('half written');
      await dropOnWindow(tab, 'other.pdf', ownPdf());
      await titled(tab, '저장하지 않은 변경이 있습니다');
      await press(tab, '저장');
      await tab.waitForFunction(() => document.getElementById('doc-name')?.textContent === 'other.pdf');
      const saved = withPdf(await privateFile(tab, 'typing.pdf'), (doc) => (doc.loadPage(0) as mupdf.PDFPage).getAnnotations().map((annot) => annot.getContents()));
      assert.ok(saved.includes('half written'), saved.join());
    });
  });

  await check('쓰는 중인 메모와 양식 칸의 닫기 전 알림', async () => {
    const asksToLeave = async (tab: Page) => {
      let asked = '';
      tab.once('dialog', (dialog) => {
        asked = dialog.type();
        void dialog.accept();
      });
      await tab.goto('about:blank');
      return asked;
    };
    await inTab(async (tab) => {
      await openFile(tab, 'typing-note.pdf', ownPdf());
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=note]');
      await tab.mouse.click(...(await firstPageAt(tab))(450, 250));
      await tab.locator('.note-pop textarea').waitFor();
      await tab.keyboard.type('half written');
      assert.equal(await asksToLeave(tab), 'beforeunload', 'a note');
    });
    await inTab(async (tab) => {
      await openFile(tab, 'typing-field.pdf', ownPdf(formPdf()));
      const field = tab.locator('.layer.fields input[type=text]').first();
      await field.click();
      await tab.keyboard.type('Kim');
      assert.equal(await asksToLeave(tab), 'beforeunload', 'a form field');
    });
  });

  await check('새 PDF를 읽는 동안의 앞 문서', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'before.pdf', ownPdf());
      await tab.evaluate(() => {
        const { arrayBuffer } = Blob.prototype;
        const waiting = new Promise<void>((resolve) => Object.assign(window, { letRead: resolve }));
        Blob.prototype.arrayBuffer = async function () {
          await waiting;
          return arrayBuffer.call(this);
        };
      });
      await dropOnWindow(tab, 'slow.pdf', ownPdf());
      await tab.waitForFunction(() => document.getElementById('doc-name')?.textContent === 'slow.pdf');
      assert.equal(await tab.locator('.page').count(), 0, 'the document before can still be changed');
      await tab.evaluate(() => (window as unknown as { letRead(): void }).letRead());
      await firstPicture(tab);
    });
  });

  await check('글꼴을 기다리는 글 상자와 바로 저장', async () => {
    await inTab(async (tab) => {
      const cdp = await context.newCDPSession(tab);
      await cdp.send('Browser.grantPermissions', { origin: `chrome-extension://${id}`, permissions: ['localFonts'] });
      await openFile(tab, 'font-pick.pdf', ownPdf());
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=text]');
      await tab.click('#font-btn');
      await tab.locator('#font-list .r').nth(1).waitFor();
      await tab.locator('#font-search').fill('Apple SD');
      await tab.locator('#font-list .r', { hasText: 'Apple SD' }).first().click();
      await tab.locator('#font-faces [data-font="AppleSDGothicNeo-Bold"]').click();
      await tab.locator('#font-menu').waitFor({ state: 'hidden' });
      // the font picked is remembered half a second later, and read when a text box is written in it
      await tab.waitForTimeout(1500);
      await tab.goto(viewerUrl);
      await openFile(tab, 'font.pdf', ownPdf());
      await tab.evaluate(() => {
        const query = window.queryLocalFonts!.bind(window);
        const waiting = new Promise<void>((resolve) => Object.assign(window, { letFont: resolve }));
        window.queryLocalFonts = async (options) => {
          await waiting;
          return query(options);
        };
      });
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=text]');
      assert.match(await text(tab, '#font-value'), /Apple SD/);
      await tab.mouse.click(...(await firstPageAt(tab))(300, 250));
      await tab.locator('.tbox').waitFor();
      await tab.keyboard.type('late font');
      await tab.keyboard.press('Control+s');
      await tab.waitForTimeout(300);
      await tab.evaluate(() => (window as unknown as { letFont(): void }).letFont());
      await toast(tab, '「font.pdf」에 저장했습니다');
      const saved = withPdf(await privateFile(tab, 'font.pdf'), (doc) => (doc.loadPage(0) as mupdf.PDFPage).getAnnotations().map((annot) => annot.getContents()));
      assert.ok(saved.includes('late font'), saved.join());
      await cdp.detach();
    });
  });

  await check('빠르게 이어 쓴 획과 바로 저장', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'strokes.pdf', ownPdf());
      await tab.keyboard.press('p');
      await tab.locator('#strip').waitFor();
      // a page so heavy that each change takes a while
      await tab.evaluate(() => {
        const { postMessage } = Worker.prototype;
        Worker.prototype.postMessage = function (message: { type?: string }, transfer: any) {
          if (message.type === 'change') setTimeout(() => postMessage.call(this, message, transfer), 300);
          else postMessage.call(this, message, transfer);
        };
      });
      for (const y of [230, 270, 310]) await dragOnFirstPage(tab, [300, y], [400, y]);
      await tab.keyboard.press('Control+s');
      await toast(tab, '「strokes.pdf」에 저장했습니다');
      const lines = withPdf(await privateFile(tab, 'strokes.pdf'), (doc) =>
        (doc.loadPage(0) as mupdf.PDFPage)
          .getAnnotations()
          .filter((annot) => annot.getType() === 'Ink')
          .reduce((sum, annot) => sum + annot.getInkList().length, 0),
      );
      assert.equal(lines, 3);
    });
  });

  await check('쪽을 지우고 저장하지 않은 문서의 북마크', async () => {
    const bytes = ownPdf(bookletPdf(5));
    /** Takes the first two pages out, and leaves the document as `leave` does. */
    const deleteTwo = async (tab: Page) => {
      await tab.click('#modes [data-mode=pages]');
      const cells = tab.locator('#grid .thumb');
      await cells.nth(0).click();
      await cells.nth(1).click({ modifiers: ['ControlOrMeta'] });
      await tab.click('#gbar [data-act=delete]');
      await waitForCount(cells, 3);
      await tab.click('#modes [data-mode=view]');
    };
    await inTab(async (tab) => {
      await openFile(tab, 'marks.pdf', bytes);
      await bookmarkPage(tab, 1, 1);
      await bookmarkPage(tab, 3, 2);
      await deleteTwo(tab);
      await rowsSay(tab, ['2쪽']);
      await hide(tab);
      await waitForDraft(tab, 'marks.pdf');
    });
    // thrown away: the bookmarks are where they were
    await inTab(async (tab) => {
      await stubPicker(tab, 'marks.pdf', bytes);
      await tab.click('#open-btn');
      await press(tab, '버리기');
      await firstPicture(tab);
      await rowsSay(tab, ['2쪽', '4쪽']);
      await deleteTwo(tab);
      await hide(tab);
      await waitForDraft(tab, 'marks.pdf');
    });
    // brought back, and saved: they are where their pages went
    await inTab(async (tab) => {
      await stubPicker(tab, 'marks.pdf', bytes);
      await tab.click('#open-btn');
      await press(tab, '되살리기');
      await firstPicture(tab);
      await rowsSay(tab, ['2쪽']);
      await tab.keyboard.press('Control+s');
      await toast(tab, '「marks.pdf」에 저장했습니다');
      await rowsSay(tab, ['2쪽']);
      const saved = await privateFile(tab, 'marks.pdf');
      await tab.goto(viewerUrl);
      await openFile(tab, 'marks.pdf', saved);
      await rowsSay(tab, ['2쪽']);
    });
  });

  await check('임시 보관 실패 알림', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'unkept.pdf', ownPdf());
      await tab.evaluate(() => {
        const { put } = IDBObjectStore.prototype;
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name === 'drafts') throw new DOMException('full', 'QuotaExceededError');
          return put.apply(this, args);
        };
      });
      await addNote(tab);
      await hide(tab);
      await toast(tab, '변경을 이 브라우저에 임시로 보관하지 못했습니다. 문서를 저장해 주세요');
      await dropOnWindow(tab, 'other.pdf', ownPdf());
      await titled(tab, '저장하지 않은 변경이 있습니다');
      assert.doesNotMatch(await text(tab, '#sheet-title + p'), /임시로 보관돼/);
    });
  });

  await check('두 창에서 연 파일의 임시 보관', async () => {
    const bytes = ownPdf();
    await inTab(async (one) => {
      await openFile(one, 'two.pdf', bytes);
      await inTab(async (two) => {
        await openFile(two, 'two.pdf', bytes);
        await one.bringToFront();
        await addNote(one);
        await hide(one);
        await waitForDraft(one, 'two.pdf');
        await two.bringToFront();
        await addNote(two);
        await hide(two);
        await two.waitForTimeout(1000);
        await two.locator('#main').focus();
        await two.keyboard.press('Control+z');
        await clean(two);
        await two.waitForTimeout(500);
        assert.equal((await draftNames(two)).filter((name) => name === 'two.pdf').length, 1);
      });
    });
  });

  await check('쉬지 않고 고치는 문서의 임시 보관', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'busy.pdf', ownPdf());
      await addNote(tab);
      // 58 seconds of changes one after another
      await tab.evaluate(() => {
        const now = Date.now;
        Date.now = () => now() + 58_000;
      });
      await addNote(tab, 2);
      await tab.waitForTimeout(5000);
      assert.ok((await draftNames(tab)).includes('busy.pdf'), 'nothing kept');
    });
  });

  await check('내용이 같은 두 파일의 임시 보관', async () => {
    const bytes = ownPdf();
    await inTab(async (one) => {
      await openFile(one, '1반.pdf', bytes);
      await inTab(async (two) => {
        await openFile(two, '2반.pdf', bytes);
        for (const [tab, name] of [[one, '1반.pdf'], [two, '2반.pdf']] as const) {
          await tab.bringToFront();
          await addNote(tab);
          await hide(tab);
          await waitForDraft(tab, name);
        }
      });
    });
    // each gets its own back, and lets go of its own only
    await inTab(async (tab) => {
      await stubPicker(tab, '1반.pdf', bytes);
      await tab.click('#open-btn');
      await sheetOf(tab).waitFor();
      assert.match(await text(tab, '#sheet-title + p'), /^「1반\.pdf」/);
      await press(tab, '버리기');
      await firstPicture(tab);
      await waitForDraft(tab, '1반.pdf', false);
      assert.ok((await draftNames(tab)).includes('2반.pdf'));
    });
  });

  await check('다른 창이 저장한 뒤 꺼진 창의 임시 보관', async () => {
    const bytes = ownPdf();
    const name = 'crashed.pdf';
    const reopen = async (tab: Page) => {
      await stubPicker(tab, name, saved);
      await tab.click('#open-btn');
    };
    let saved: Uint8Array = bytes;
    await inTab(async (one) => {
      await openFile(one, name, bytes);
      await inTab(async (two) => {
        await openFile(two, name, bytes);
        for (const n of [1, 2]) await addNote(two, n);
        await hide(two);
        await waitForDraft(two, name);
        await one.bringToFront();
        await addNote(one);
        await one.keyboard.press('Control+s');
        await toast(one, `「${name}」에 저장했습니다`);
        saved = await privateFile(one, name);
        // while the window is open, its changes are not offered to another
        await inTab(async (tab) => {
          await reopen(tab);
          await firstPicture(tab);
          assert.equal(await sheetOf(tab).count(), 0);
        });
      }); // closed without a question, as in a crash
    });
    await inTab(async (tab) => {
      await reopen(tab);
      await sheetOf(tab).waitFor();
      assert.match(await text(tab, '#sheet-title + p'), /그 뒤에 파일의 내용이 바뀌어/);
      await shot(tab, 'restore-changed');
      await press(tab, '보관해 두고 지금 파일 열기');
      await firstPicture(tab);
      await waitForCount(tab.locator('.hit.note'), 1);
    });
    // a file of the same name in another folder is not asked about
    await inTab(async (tab) => {
      await tab.evaluate(async (data) => {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('other', { create: true });
        const handle = await folder.getFileHandle('crashed.pdf', { create: true });
        const writer = await handle.createWritable();
        await writer.write(new Uint8Array(data));
        await writer.close();
        window.showOpenFilePicker = async () => [handle];
      }, [...ownPdf()]);
      await tab.click('#open-btn');
      await firstPicture(tab);
      assert.equal(await sheetOf(tab).count(), 0);
    });
    await inTab(async (tab) => {
      await reopen(tab);
      await press(tab, '되살리기');
      await waitForCount(tab.locator('.hit.note'), 2);
      // over the file only after a question
      await tab.keyboard.press('Control+s');
      await titled(tab, `「${name}」의 내용이 문서를 열 때와 다릅니다`);
      assert.ok(same(await privateFile(tab, name), saved));
      await stubSavePicker(tab);
      await press(tab, '다른 이름으로 저장');
      await titled(tab, '다른 이름으로 저장');
      await press(tab, '저장');
      await toast(tab, '「crashed-메모.pdf」에 저장했습니다');
      assert.equal(notesIn(await privateFile(tab, 'crashed-메모.pdf')), 2);
      assert.ok(same(await privateFile(tab, name), saved));
      await waitForDraft(tab, name, false);
    });
  });

  await check('두 창에서 넣은 북마크', async () => {
    const bytes = ownPdf();
    await inTab(async (one) => {
      await openFile(one, 'two-marks.pdf', bytes);
      await inTab(async (two) => {
        await openFile(two, 'two-marks.pdf', bytes);
        await one.bringToFront();
        await bookmarkPage(one, 0, 1);
        await two.bringToFront();
        await two.click('#tab-thumbs');
        await two.locator('#thumbs .thumb').nth(1).click();
        await pageShown(two, '2 / 3쪽');
        await two.click('#tab-bookmarks');
        await two.locator('#bookmark-list li.add button').click();
        await two.waitForTimeout(500);
      });
    });
    await inTab(async (tab) => {
      await openFile(tab, 'two-marks.pdf', bytes);
      await tab.click('#tab-bookmarks');
      await waitForCount(rowsOf(tab), 2);
      assert.deepEqual((await rowsOf(tab).locator('small').allInnerTexts()).sort(), ['1쪽', '2쪽']);
    });
  });

  await check('첫 저장에서 고른 다른 파일', async () => {
    needsFileAccess();
    const { bytes, url } = await onDisk('right.pdf');
    await inTab(async (tab) => {
      await firstSave(tab);
      const pick = async (name: string, bytes: Uint8Array) => {
        await stubPicker(tab, name, bytes);
        await stubSavePicker(tab, name);
        await press(tab, '파일 고르기');
      };
      const wrong = ownPdf();
      await pick('wrong.pdf', wrong);
      await tab.locator('.sheet .errtxt', { hasText: '「wrong.pdf」는 지금 연 문서의 파일이 아닙니다. 「right.pdf」를 골라 주세요' }).waitFor();
      await shot(tab, 'wrong-file');
      assert.ok(same(await privateFile(tab, 'wrong.pdf'), wrong), 'the other file is written');
      await pick('right.pdf', wrong); // of the same name, in another folder
      await tab.locator('.sheet .errtxt', { hasText: '「right.pdf」는 지금 연' }).waitFor();
      assert.ok(same(await privateFile(tab, 'right.pdf'), wrong));
      await pick('right.pdf', bytes);
      await toast(tab, '「right.pdf」에 저장했습니다');
      assert.equal(notesIn(await privateFile(tab, 'right.pdf')), 1);
    }, url);
  });

  await check('쓰기 허락 요청의 오류', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'asked.pdf', ownPdf());
      await addNote(tab);
      await tab.evaluate(() => {
        FileSystemHandle.prototype.queryPermission = async () => 'prompt';
        FileSystemHandle.prototype.requestPermission = async () => {
          throw new DOMException('User activation is required', 'SecurityError');
        };
      });
      await tab.keyboard.press('Control+s');
      await toast(tab, '「asked.pdf」에 쓸 수 없어 저장하지 못했습니다. 고친 내용은 그대로 있습니다');
      assert.ok(await isDirty(tab));
    });
  });

  await check('주소에 %가 그대로 든 파일의 저장', async () => {
    needsFileAccess();
    const { bytes } = await onDisk('50%.pdf');
    const url = `${pathToFileURL(files).href}/50%.pdf`;
    await inTab(async (tab) => {
      await firstSave(tab);
      await stubPicker(tab, '50%.pdf', bytes);
      await press(tab, '파일 고르기');
      await toast(tab, '「50%.pdf」에 저장했습니다');
    }, viewerHref(viewerUrl, url));
  });

  await check('저장한 뒤 이어 쓰지 못하는 문서', async () => {
    await inTab(async (tab) => {
      await openFile(tab, 'uncommitted.pdf', ownPdf());
      await addNote(tab);
      await tab.evaluate(() => {
        const { postMessage } = Worker.prototype;
        Worker.prototype.postMessage = function (message: { type?: string }, transfer: any) {
          postMessage.call(this, message.type === 'commit' ? { ...message, doc: -1 } : message, transfer);
        };
      });
      await tab.keyboard.press('Control+s');
      await toast(tab, '「uncommitted.pdf」에 저장했지만 이 문서에 이어서 저장할 수 없습니다. 파일을 다시 열어 주세요');
      assert.equal(notesIn(await privateFile(tab, 'uncommitted.pdf')), 1);
    });
  });

  await check('객체 위치가 틀린 문서의 메모, 쪽 넘김과 찾기 뒤의 저장', async () => {
    const sound = bookletPdf(30);
    const contents = withPdf(sound, (doc) => (doc as mupdf.PDFDocument).findPage(24).get('Contents').asIndirect());
    await inTab(async (tab) => {
      await openFile(tab, 'damaged.pdf', ownPdf(misplaced(sound, contents)));
      await addNote(tab);
      await tab.keyboard.press('Escape');
      await tab.keyboard.press('Escape');
      // page by page to the one after the damage, drawing each and its small picture
      for (let page = 1; page < 27; page++) {
        await tab.locator('#thumbs .thumb').nth(page).click();
        await tab.waitForFunction((start) => document.getElementById('doc-sub')?.textContent?.startsWith(start), `${page + 1} / `);
        await tab.locator('.page').nth(page).locator('canvas').waitFor();
      }
      await tab.keyboard.press('Control+f');
      await tab.keyboard.type('Watering');
      await tab.keyboard.press('Enter');
      await tab.waitForTimeout(1000);
      await tab.keyboard.press('Escape');
      await tab.keyboard.press('Control+s');
      await toast(tab, '「damaged.pdf」에 저장했습니다');
      assert.equal(notesIn(await privateFile(tab, 'damaged.pdf')), 1);
    });
  });
  part = 3;

  part = 5;
  /** Runs `run` in a viewer tab of its own, with `bytes` open in it. */
  const withOpen = async (bytes: Uint8Array, pages: number, run: (tab: Page) => Promise<string | void>, name = '시험.pdf') => {
    const tab = await newPage(context, name);
    try {
      await tab.goto(viewerUrl);
      // what the checks before left of the same bytes: changes kept, and where they were read
      await tab.evaluate(
        () =>
          new Promise<void>((resolve) => {
            indexedDB.open('hpv').onsuccess = (event) => {
              const db = (event.target as IDBOpenDBRequest).result;
              const change = db.transaction(['drafts', 'recent'], 'readwrite');
              for (const store of ['drafts', 'recent']) change.objectStore(store).clear();
              change.oncomplete = () => (db.close(), resolve());
            };
          }),
      );
      await stubPicker(tab, name, bytes);
      await tab.click('#open-btn');
      await pageShown(tab, `1 / ${pages}쪽`);
      await firstPicture(tab);
      return await run(tab);
    } finally {
      await tab.close({ runBeforeUnload: false });
    }
  };
  /** Touches the screen with the fingers at `points`, by number; an end lifts those given, or all of them. */
  const toucher = async (tab: Page) => {
    const cdp = await tab.context().newCDPSession(tab);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    return (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: [id: number, x: number, y: number][]) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([id, x, y]) => ({ id, x, y })) });
  };

  await check('창이 열려 있을 때와 발표 중의 단축키', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      const marks = tab.locator('.page').first().locator('.layer.annots .hit');
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=shape]');
      await dragOnFirstPage(tab, [100, 200], [200, 260]);
      await waitForCount(marks, 1);
      await marks.first().click();
      await tab.locator('.selbox').waitFor();
      await tab.keyboard.press('Control+p');
      await tab.locator('.sheet[open]').waitFor();
      await tab.locator('.sheet .seg button').first().focus();
      for (const key of ['Delete', 'Control+z', 'Control+f']) await tab.keyboard.press(key);
      await tab.waitForTimeout(400);
      assert.equal(await marks.count(), 1);
      assert.ok(await tab.locator('#find-box').isHidden());
      await tab.keyboard.press('Escape');
      await tab.locator('.sheet[open]').waitFor({ state: 'detached' });
      // with Caps Lock on, F comes as a capital
      await tab.locator('#main').focus();
      const caps = () => tab.evaluate(() => document.getElementById('main')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true })));
      await caps();
      await tab.locator('#find-box').waitFor();
      await tab.locator('#find-box input').press('Escape');
      await tab.locator('#find-box').waitFor({ state: 'hidden' });
      await tab.click('#present-btn');
      await tab.locator('body[data-present]').waitFor();
      await caps();
      assert.ok(await tab.locator('#find-box').evaluate((box) => (box as HTMLElement).hidden));
    }));

  await check('손가락과 손바닥', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      const touch = await toucher(tab);
      const marks = tab.locator('.page').first().locator('.layer.annots .hit');
      await tab.click('#modes [data-mode=markup]');
      await tab.locator('#main').focus();
      await tab.keyboard.press('p');
      const at = await firstPageAt(tab);
      const [y, away] = [at(100, 180)[1], at(100, 320)[1]];
      const x = (n: number) => at(100 + 20 * n, 180)[0];
      // a palm comes down beside the pen, moves and goes; the line goes on as it was drawn
      await touch('touchStart', [1, x(0), y]);
      await touch('touchMove', [1, x(2), y]);
      await touch('touchStart', [1, x(2), y], [2, x(8), away]);
      await touch('touchMove', [1, x(3), y], [2, x(9), away + 20]);
      await touch('touchEnd', [2, x(9), away + 20]);
      await touch('touchMove', [1, x(5), y]);
      await touch('touchEnd');
      await waitForCount(marks, 1);
      const line = await boxOf(marks.first());
      // the box of a level line is the thickness and the margins around it; the palm was 140 points away
      assert.ok(line.height < 40 && line.width > (x(5) - x(0)) * 0.9, `line ${line.width}×${line.height}`);
      await tab.keyboard.press('Control+z');
      await waitForCount(marks, 0);
      // a shape drawn by a finger is as large as the finger went, and the page stays
      await tab.click('#strip [data-tool=shape]');
      const top = await tab.locator('#main').evaluate((main) => main.scrollTop);
      const [from, to] = [at(100, 300), at(220, 180)];
      await touch('touchStart', [1, ...from]);
      for (let i = 1; i <= 8; i++) await touch('touchMove', [1, from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8]);
      await touch('touchEnd');
      await waitForCount(marks, 1);
      const box = await boxOf(marks.first());
      assert.ok(Math.abs(box.height - (from[1] - to[1])) < 8 && Math.abs(box.width - (to[0] - from[0])) < 8, `shape ${box.width}×${box.height}`);
      assert.equal(await tab.locator('#main').evaluate((main) => main.scrollTop), top);
      // so is one picked moved by a finger
      await marks.first().click();
      await tab.locator('.selbox').waitFor();
      const middle: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
      await touch('touchStart', [1, ...middle]);
      for (let i = 1; i <= 6; i++) await touch('touchMove', [1, middle[0], middle[1] + 10 * i]);
      await touch('touchEnd');
      await tab.waitForFunction((y) => Math.abs(document.querySelector('.page .layer.annots .hit')!.getBoundingClientRect().top - y) < 5, box.y + 60);
      assert.equal(await tab.locator('#main').evaluate((main) => main.scrollTop), top);
    }));

  await check('문서를 열자마자 넣은 북마크', async () => {
    await inTab(async (tab) => {
      // the numbers of the pages come late, as from a busy worker
      await tab.evaluate(() => {
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message: { type?: string }, ...rest: []) {
          setTimeout(() => post.call(this, message, ...rest), message.type === 'pageRefs' ? 1000 : 0);
        };
      });
      await openFile(tab, 'early.pdf', ownPdf());
      await tab.click('#tab-bookmarks');
      await tab.locator('#bookmark-list li.add button').click();
      await waitForCount(rowsOf(tab), 1);
    });
  });

  await check('좁은 창의 도구 줄', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      await tab.click('#modes [data-mode=markup]');
      for (const width of [1240, 700, 620, 500]) {
        await tab.setViewportSize({ width, height: 600 });
        for (const tool of ['text', 'pen', 'marker', 'eraser', 'hl']) {
          await tab.locator(`#strip [data-tool=${tool}]`).evaluate((button: HTMLElement) => button.click());
          await tab.evaluate(() => document.querySelectorAll<HTMLElement>(':popover-open').forEach((popover) => popover.hidePopover()));
          const lost = await tab.locator('#strip :is(button, input):visible').evaluateAll((controls) =>
            controls
              .filter((control) => {
                const r = control.getBoundingClientRect();
                const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return r.left < 0 || r.right > innerWidth || !(top && (control.contains(top) || top.contains(control)));
              })
              .map((control) => control.id || control.getAttribute('aria-label')),
          );
          assert.deepEqual(lost, [], `${tool}, ${width}px`);
        }
        await shot(tab, `strip-${width}`);
      }
    }));

  await check('새로 고침', () =>
    withOpen(bookletPdf(5), 5, async (tab) => {
      const names = () => text(tab, '#doc-name');
      await tab.waitForURL(/\?recent=/);
      await tab.reload();
      // the leave to read the file is asked for again, but it is this file
      await tab.waitForFunction(() => document.getElementById('doc-name')?.textContent === '다시 읽을 문서.pdf');
      // a file dropped over one opened by its address takes its place
      await tab.goto(viewerHref(viewerUrl, bookletUrl));
      await pageShown(tab, '1 / 3쪽').catch(() => {});
      await dropOnWindow(tab, '놓은 문서.pdf', bookletPdf(2));
      await pageShown(tab, '1 / 2쪽');
      await tab.reload();
      await tab.locator('#open-btn').waitFor();
      assert.notEqual(await names(), 'Urban garden guide.pdf');
      await stubPicker(tab, '닫을 문서.pdf', bookletPdf(2));
      await tab.click('#open-btn');
      await pageShown(tab, '1 / 2쪽');
      await tab.waitForURL(/\?recent=/);
      await tab.click('#more-btn');
      await tab.click('#more-menu [data-act=close]');
      await tab.waitForURL(viewerUrl);
    }, '다시 읽을 문서.pdf'));

  await check('인쇄 준비 취소', () =>
    withOpen(bookletPdf(40), 40, async (tab) => {
      await tab.evaluate(() => {
        window.print = () => void (document.body.dataset.printed = 'yes');
      });
      const ask = () => tab.keyboard.press('Control+p');
      const says = tab.locator('#toast span');
      await ask();
      await tab.locator('.sheet').getByRole('button', { name: '인쇄 창 열기' }).click();
      await tab.waitForFunction(() => /· [2-9] \/ 40$/.test(document.querySelector('#toast span')?.textContent ?? ''));
      await ask();
      assert.equal(await tab.locator('.sheet[open]').count(), 0);
      assert.match(await says.innerText(), /^인쇄할 쪽을 준비하는 중/);
      await tab.locator('#toast').getByRole('button', { name: '취소' }).click();
      await tab.waitForFunction(() => document.querySelector('#toast span')?.textContent === '인쇄를 취소했습니다');
      assert.equal(await tab.evaluate(() => document.body.dataset.printed), undefined);
      // and it can be printed again
      await ask();
      await tab.locator('.sheet').getByRole('button', { name: '지금 쪽' }).click();
      await tab.locator('.sheet').getByRole('button', { name: '인쇄 창 열기' }).click();
      await tab.waitForFunction(() => document.body.dataset.printed === 'yes');
    }));

  await check('사라진 파일 끼워 넣기', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      await tab.click('#modes [data-mode=pages]');
      await tab.evaluate(async () => {
        const folder = await navigator.storage.getDirectory();
        const gone = await folder.getFileHandle('gone.pdf', { create: true });
        await folder.removeEntry('gone.pdf');
        window.showOpenFilePicker = async () => [gone];
      });
      await tab.click('#strip [data-act=insert]');
      await tab.waitForFunction(() => document.querySelector('#toast span')?.textContent?.startsWith('파일을 읽지 못했습니다'));
    }));

  await check('보이는 값과 저장하는 값이 다른 양식 목록', () =>
    withOpen(choicesPdf(), 2, async (tab) => {
      const city = tab.getByRole('combobox', { name: 'city' }).first();
      const days = tab.getByRole('listbox', { name: 'days' });
      const shown = () => city.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.text);
      assert.equal(await shown(), 'Seoul');
      await city.selectOption('Busan');
      await days.selectOption(['Tuesday', 'Wednesday']);
      await tab.locator('#doc-dirty').waitFor();
      await shot(tab, 'form-lists');
      await tab.keyboard.press('Control+s');
      await tab.waitForFunction(() => document.querySelector('#toast span')?.textContent?.includes('저장했습니다'));
      const kept = keptValues(await privateFile(tab, '목록.pdf'));
      assert.deepEqual([kept.city, kept.days], ['(b)', '[(tue)(wed)]']);
      assert.equal(await shown(), 'Busan');
    }, '목록.pdf'));

  await check('잘못된 설정값', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      const put = (values: Record<string, unknown>) =>
        tab.evaluate(
          (values) =>
            new Promise<void>((resolve, reject) => {
              const open = indexedDB.open('hpv');
              open.onsuccess = () => {
                const change = open.result.transaction('settings', 'readwrite');
                for (const [id, value] of Object.entries(values)) value === undefined ? change.objectStore('settings').delete(id) : change.objectStore('settings').put({ id, value });
                change.oncomplete = () => (open.result.close(), resolve());
                change.onerror = () => reject(change.error);
              };
            }),
          values,
        );
      const damaged = { shortcuts: null, penColors: null, markerColors: 'red', tools: { colors: {} }, fadeSeconds: 'long', layout: 'three' };
      await put(damaged);
      const before = errors.length;
      const again = await newPage(context, 'damaged settings');
      try {
        await again.goto(`chrome-extension://${id}/options.html`);
        await again.getByRole('tab', { name: '단축키' }).click();
        assert.equal(await again.locator('#tool-keys .key').first().innerText(), 'P');
        await again.goto(viewerUrl);
        await again.locator('#open-btn').waitFor();
      } finally {
        await again.close();
        await tab.evaluate((ids) => {
          indexedDB.open('hpv').onsuccess = (event) => {
            const db = (event.target as IDBOpenDBRequest).result;
            const store = db.transaction('settings', 'readwrite').objectStore('settings');
            for (const id of ids) store.delete(id);
            db.close();
          };
        }, Object.keys(damaged));
      }
      assert.deepEqual(errors.splice(before), []);
    }));

  await check('들어가자마자 나간 전체 화면', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      const left = await tab.evaluate(async () => {
        const again = new Promise((resolve) => {
          const look = () => (document.fullscreenElement ? resolve(document.exitFullscreen().then(() => 'left', String)) : setTimeout(look));
          look();
          setTimeout(() => resolve('no full screen'), 5_000);
        });
        document.getElementById('present-btn')!.click();
        return again;
      });
      if (left === 'no full screen') throw new Skip(left);
      await tab.locator('body[data-present]').waitFor({ state: 'detached', timeout: 5_000 });
    }));

  await check('빠르게 그은 글자 맞춤 형광펜', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      const marks = tab.locator('.page').first().locator('.layer.annots .hit');
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=marker]');
      const at = await firstPageAt(tab);
      const [from, to] = [at(80, 146), at(400, 146)];
      // the whole drag comes before the worker answers its first move
      await tab.evaluate(
        ([from, to]) => {
          const on = document.elementFromPoint(from[0], from[1])!;
          const send = (kind: string, [clientX, clientY]: number[]) => {
            const how = { clientX, clientY, bubbles: true, cancelable: true, detail: 1, pointerId: 1, isPrimary: true, buttons: 1 };
            on.dispatchEvent(kind.startsWith('pointer') ? new PointerEvent(kind, how) : new MouseEvent(kind, how));
          };
          send('pointerdown', from);
          send('mousedown', from);
          for (let i = 1; i <= 4; i++) send('mousemove', [from[0] + ((to[0] - from[0]) * i) / 4, from[1]]);
          send('mouseup', to);
          send('pointerup', to);
        },
        [from, to],
      );
      await waitForCount(marks, 1);
      const { width } = await boxOf(marks.first());
      assert.ok(width > (to[0] - from[0]) * 0.9, `marked ${width} of ${to[0] - from[0]}`);
    }));

  await check('크기가 섞인 문서의 발표 모드', () =>
    withOpen(squaresPdf([{ width: 595, height: 842 }, { width: 842, height: 595 }, { width: 300, height: 300 }]), 3, async (tab) => {
      await tab.keyboard.press('f');
      await tab.locator('body[data-present]').waitFor();
      for (const key of ['', 'ArrowRight', 'ArrowRight', 'ArrowLeft']) {
        if (key) await tab.keyboard.press(key);
        await tab.waitForTimeout(100);
        const filled = await tab.evaluate(() => {
          const [room, shown] = ['#main', '.page.shown'].map((name) => document.querySelector(name)!.getBoundingClientRect());
          return Math.max(shown.width / room.width, shown.height / room.height);
        });
        assert.ok(filled > 0.9 && filled <= 1.001, `after ${key || 'the start'} the page fills ${filled}`);
      }
    }));

  await check('한글 조합 중의 Esc와 Enter', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      /** A key that ends a Korean letter being put together, as the browser tells of it. */
      const composing = (key: string) =>
        tab.evaluate((key) => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true })), key);
      await tab.keyboard.press('Control+f');
      await tab.locator('#find-box input').fill('compost');
      await composing('Escape');
      assert.ok(await tab.locator('#find-box').isVisible());
      const look = await tab.locator('#find-box input').evaluate((input) => [getComputedStyle(input, '::placeholder').color, getComputedStyle(document.querySelector('#doc-sub')!).color]);
      assert.equal(look[0], look[1]); // as dark as the other small text
      await tab.keyboard.press('Escape');
      await tab.locator('#find-box').waitFor({ state: 'hidden' });
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=note]');
      const at = await firstPageAt(tab);
      await tab.mouse.click(...at(300, 200));
      const note = tab.locator('.note-pop textarea');
      await note.fill('한글');
      await composing('Escape');
      assert.ok(await note.isVisible());
      await tab.keyboard.press('Escape');
      await note.waitFor({ state: 'detached' });
    }));

  await check('설정과 서명을 저장하지 못할 때, 도구를 처음 값으로 되돌릴 때', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      const options = await newPage(context, 'options');
      /** Has the store refuse what `page` writes, as a full disk does. */
      const full = (page: Page) =>
        page.evaluate(() => {
          IDBObjectStore.prototype.put = () => {
            throw new DOMException('full', 'QuotaExceededError');
          };
        });
      try {
        const thickness = () => tab.locator('#pens [aria-pressed=true]').first().getAttribute('title');
        await tab.click('#modes [data-mode=markup]');
        await tab.click('#strip [data-tool=pen]');
        const swatches = tab.locator('#strip > .sw');
        const picked = () => swatches.evaluateAll((all) => all.findIndex((one) => one.getAttribute('aria-pressed') === 'true'));
        const [color, first] = [await picked(), await thickness()];
        await swatches.nth(color === 0 ? 1 : 0).click();
        await tab.waitForTimeout(800);
        await options.goto(`chrome-extension://${id}/options.html`);
        await options.getByRole('tab', { name: '펜과 메모' }).click();
        await options.click('#reset-tools');
        await options.waitForTimeout(200);
        await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await tab.waitForTimeout(300);
        assert.equal(await picked(), color);
        assert.equal(await thickness(), first);

        await full(options);
        await options.click('#remember-tools');
        await options.waitForFunction(() => document.querySelector('#toast span')?.textContent?.startsWith('설정을 저장하지 못했습니다'), null, { timeout: 3_000 });
        await shot(options, 'options-full');
        await full(tab);
        await tab.click('#sign-btn');
        const pad = await boxOf(tab.locator('.sheet .pad'));
        await drag(tab, [pad.x + 40, pad.y + 40], [pad.x + 160, pad.y + 60]);
        await tab.locator('.sheet').getByRole('button', { name: '저장하고 넣기' }).click();
        await waitForCount(tab.locator('.page').first().locator('.layer.annots .hit'), 1);
        await tab.waitForFunction(() => document.querySelector('#toast span')?.textContent?.startsWith('서명을 문서에 넣었지만'), null, { timeout: 3_000 });
      } finally {
        await options.close();
      }
    }));

  await check('전자 서명이 든 문서의 저장', () =>
    withOpen(signedPdf(), 3, async (tab) => {
      const sheet = tab.locator('.sheet[open]');
      const press = (name: string) => sheet.getByRole('button', { name, exact: true }).click();
      const signed = signedPdf();
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=shape]');
      await dragOnFirstPage(tab, [100, 200], [200, 260]);
      await tab.locator('#doc-dirty').waitFor();
      await tab.keyboard.press('Control+s');
      await tab.waitForFunction(() => document.getElementById('sheet-title')?.textContent === '전자 서명이 든 문서입니다', null, { timeout: 3_000 });
      await shot(tab, 'signed');
      await press('취소');
      await sheet.waitFor({ state: 'detached' });
      assert.deepEqual(await privateFile(tab, '서명.pdf'), new Uint8Array(signed));
      await tab.keyboard.press('Control+s');
      await press('다른 이름으로 저장');
      await tab.waitForFunction(() => document.getElementById('sheet-title')?.textContent === '다른 이름으로 저장');
      await press('취소');
      await tab.keyboard.press('Control+s');
      await press('원본에 저장');
      await tab.waitForFunction(() => document.querySelector('#toast span')?.textContent === '「서명.pdf」에 저장했습니다');
      // asked once, as the signature is undone by then
      await tab.locator('#main').focus();
      await tab.keyboard.press('Control+z');
      await tab.locator('#doc-dirty').waitFor();
      await tab.keyboard.press('Control+s');
      await tab.waitForTimeout(500);
      assert.equal(await sheet.count(), 0);
    }, '서명.pdf'));

  await check('다른 이름으로 저장의 이름과 안내', () =>
    withOpen(bookletPdf(3), 3, async (tab) => {
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=shape]');
      await dragOnFirstPage(tab, [100, 200], [200, 260]);
      await tab.locator('#doc-dirty').waitFor();
      await tab.keyboard.press('Control+Shift+s');
      // the name says 메모 already, with its letters taken apart as on a Mac
      const name = tab.locator('.sheet input').first();
      await name.waitFor();
      assert.equal((await name.inputValue()).normalize(), '안내서-메모.pdf');
      await tab.keyboard.press('Escape');
      await tab.locator('.sheet[open]').waitFor({ state: 'detached' });
      // a file dropped without its handle is not from the web
      await tab.evaluate(() => {
        DataTransferItem.prototype.getAsFileSystemHandle = async () => null;
      });
      await tab.keyboard.press('Control+s');
      await tab.locator('#doc-dirty').waitFor({ state: 'hidden' });
      await dropOnWindow(tab, '놓은 문서.pdf', bookletPdf(2));
      await pageShown(tab, '1 / 2쪽');
      await tab.click('#modes [data-mode=markup]');
      await tab.click('#strip [data-tool=shape]');
      await dragOnFirstPage(tab, [100, 200], [200, 260]);
      await tab.locator('#doc-dirty').waitFor();
      await tab.keyboard.press('Control+s');
      await tab.locator('.sheet[open]').waitFor();
      assert.equal(await text(tab, '#toast span'), '브라우저가 이 문서의 원래 파일을 알려 주지 않아 사본으로 저장합니다');
    }, '안내서-메모.pdf'.normalize('NFD')));

  await check('네트워크 폴더의 PDF', async () => {
    const page = await newPage(context, 'network folder');
    await page.goto(viewerHref(viewerUrl, 'file://server/share/guide.pdf'));
    await page.locator('.sheet[open]').waitFor();
    assert.equal(await text(page, '#sheet-title'), '네트워크 폴더의 PDF는 바로 열 수 없습니다');
    await stubPicker(page, 'guide.pdf', bookletPdf());
    await page.getByRole('button', { name: '다른 파일 열기' }).click();
    await firstPicture(page);
    await page.close();
  });

  await check('시크릿 창', async () => {
    const { context, id } = await launch(dist);
    const settings = await context.newPage();
    await settings.goto(`chrome://extensions/?id=${id}`);
    // without developer mode Chromium leaves an unpacked extension off after the reload this makes
    await settings.evaluate(async (id) => {
      const { developerPrivate } = chrome as unknown as { developerPrivate: any };
      await developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
      await developerPrivate.updateExtensionConfiguration({ extensionId: id, incognitoAccess: true });
    }, id);
    const options = await context.newPage();
    for (let i = 0; i < 20 && !options.url().startsWith('chrome-extension:'); i++) {
      await options.goto(`chrome-extension://${id}/options.html`).catch(() => options.waitForTimeout(250));
    }
    if (!(await options.evaluate(() => chrome.extension.isAllowedFileSchemeAccess()))) throw new Skip('file URL access is off in the test profile');
    await options.evaluate((url) => void chrome.windows.create({ incognito: true, url }), bookletUrl);
    const cdp = await context.newCDPSession(settings);
    // the page is titled by its document once the viewer runs there
    const titles = async () => (await cdp.send('Target.getTargets')).targetInfos.filter(({ url }) => url.includes('/viewer.html?file=')).map(({ title }) => title);
    for (let i = 0; i < 50 && !(await titles()).includes('Urban garden guide.pdf'); i++) await options.waitForTimeout(100);
    assert.deepEqual(await titles(), ['Urban garden guide.pdf']);
  });

  await check('웹 PDF 자동으로 열기와 멈춘 서버', async () => {
    const { context, id } = await launch(await buildAllowing('http://*/*', 'https://*/*'));
    // the background hears of addresses once it has started
    const worker = context.serviceWorkers()[0];
    for (let i = 0; i < 50 && !(await worker.evaluate(() => chrome.webNavigation.onBeforeNavigate.hasListeners())); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const tab = await newPage(context, 'web auto');
    await gotoRedirected(tab, webPdf.replace('guide.pdf', 'Mixed.Pdf?from=list'));
    await pageShown(tab, '1 / 4쪽');
    assert.ok(tab.url().startsWith(`chrome-extension://${id}/viewer.html?file=`));
    await tab.clock.install();
    await tab.goto(viewerHref(`chrome-extension://${id}/viewer.html`, webPdf.replace('guide.pdf', 'stalled.pdf')));
    await pageShown(tab, '불러오는 중');
    await tab.waitForTimeout(500);
    await tab.clock.fastForward(61_000);
    await tab.locator('.sheet[open]').waitFor({ timeout: 5_000 });
    assert.equal(await text(tab, '#sheet-title'), '「stalled.pdf」 파일을 읽지 못했습니다');
  });

  // Last, because turning file URL access off reloads the extension.
  part = 3;
  const off = access && part === only ? await turnOffFileAccess(context, id) : '';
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

await report(partFile(only));
