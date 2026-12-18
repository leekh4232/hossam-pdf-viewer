// Store pictures, taken only with the owner's approval: loads the built
// extension (dist/) into Playwright's Chromium without a window and takes the
// 1280x800 pictures of the Chrome Web Store listing, one for each group of
// features store/listing.ko.md lists, of the made-up guide in test/fixtures.ts.
// Usage: node test/store-shots.ts [folder, store/screenshots/ when left out]
// [built extension, dist/ when left out]
// Uses the Chromium already in Playwright's cache; it downloads nothing.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import { bookletPdf } from './fixtures.ts';

const root = path.resolve(import.meta.dirname, '..');
const out = path.resolve(process.argv[2] ?? path.join(root, 'store', 'screenshots'));
const dist = path.resolve(process.argv[3] ?? path.join(root, 'dist'));
/** The size the store asks for, filled edge to edge. */
const SIZE = { width: 1280, height: 800 };
/** The made-up guide; the pictures show no real file. */
const GUIDE = '도시 텃밭 안내서';
type Point = [number, number];
/** Turns a place on a page, in points of the guide's A4 pages, into a place in the window. */
type At = (x: number, y: number) => Point;

const made: string[] = [];
const failed: string[] = [];
const errors: string[] = [];

/** Waits until `locator` finds at least `n` elements. */
async function waitForAtLeast(locator: Locator, n: number): Promise<void> {
  for (let i = 0; i < 100 && (await locator.count()) < n; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok((await locator.count()) >= n, `${await locator.count()} of ${n}`);
}

/** Lets go of a picked mark or chosen text with Esc; once nothing is, Esc would leave the mode instead. */
async function letGo(page: Page): Promise<void> {
  for (let i = 0; i < 3 && (await page.locator('.selbox:visible, .minibar:visible').count()); i++) await page.keyboard.press('Escape');
}

/** The places in the window of the page `box` shows. */
async function pointsOn(box: Locator): Promise<At> {
  const r = (await box.boundingBox())!;
  return (x, y) => [r.x + (x * r.width) / 595, r.y + (y * r.width) / 595];
}

/** Draws through `points` with the mouse held down, as a hand would. */
async function stroke(page: Page, points: Point[]): Promise<void> {
  await page.mouse.move(...points[0]);
  await page.mouse.down();
  for (const point of points.slice(1)) await page.mouse.move(...point, { steps: 3 });
  await page.mouse.up();
}

/** A line from `x0` to `x1` at height `y` that waves a little, as one drawn by hand. */
const wave = (at: At, x0: number, x1: number, y: number): Point[] => Array.from({ length: 13 }, (_, i) => at(x0 + ((x1 - x0) * i) / 12, y + Math.sin(i * 1.3) * 1.5));

/** A ring around (`cx`, `cy`), a little past its start as a hand closes one. */
const ring = (at: At, cx: number, cy: number, rx: number, ry: number): Point[] =>
  Array.from({ length: 29 }, (_, i) => {
    const a = -2 + (i / 28) * 2.15 * Math.PI;
    return at(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
  });

/** Chooses the text of the line whose letters stand at `y` points, from its start to `x` points, and marks it with `how`. */
async function markLine(page: Page, at: At, y: number, x: number, how: string): Promise<void> {
  await letGo(page);
  await stroke(page, [at(72, y), at(x, y)]);
  await page.locator('.layer.boxes .minibar').getByRole('button', { name: how }).click();
}

/** Saves the window as `name`.png once nothing is on its way: no toast, nothing picked, the last change drawn. */
async function shot(page: Page, name: string): Promise<void> {
  await letGo(page);
  await page.locator('#toast').waitFor({ state: 'hidden', timeout: 10_000 });
  await page.waitForTimeout(1000); // the worker draws the last change into the page picture
  const png = await page.screenshot({ path: path.join(out, `${name}.png`) });
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [SIZE.width, SIZE.height]);
}

await mkdir(out, { recursive: true });
const profile = await mkdtemp(path.join(tmpdir(), 'hpv-store-'));
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  viewport: SIZE,
  // Playwright turns extensions off by default
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
context.setDefaultTimeout(15_000);

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const viewerUrl = `chrome-extension://${new URL(worker.url()).host}/viewer.html`;

  /**
   * Takes picture `name` in a new tab with the guide of `pages` pages open as
   * `doc`.pdf, once `take` has set the scene; a failure is recorded and the
   * next picture is still taken. A test browser cannot work the real file
   * picker, so the viewer's picker hands over a file kept in the page's
   * private file system. Every picture opens a guide of its own number of
   * pages: the viewer finds kept changes by the SHA-256 of the file, so a
   * guide of the same bytes as an earlier picture's would first ask to bring
   * back that picture's changes.
   */
  const scene = async (name: string, doc: string, pages: number, take: (page: Page) => Promise<void>): Promise<void> => {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`${name}: ${message.text()}`);
    });
    try {
      await page.goto(viewerUrl);
      await page.evaluate(
        async ({ name, data }) => {
          const handle = await (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
          const writer = await handle.createWritable();
          await writer.write(new Uint8Array(data));
          await writer.close();
          window.showOpenFilePicker = async () => [handle];
        },
        { name: `${doc}.pdf`, data: [...bookletPdf(pages)] },
      );
      await page.click('#open-btn');
      await page.locator('.page canvas').first().waitFor({ timeout: 20_000 });
      await take(page);
      await shot(page, name);
      made.push(name);
    } catch (error) {
      const line = error instanceof Error ? error.stack?.match(/store-shots\.ts:(\d+)/)?.[1] : undefined;
      failed.push(`${name}: ${line ? `${line}행: ` : ''}${String(error instanceof Error ? error.message : error).replace(/\s+/g, ' ').slice(0, 300)}`);
    } finally {
      await page.close();
    }
  };

  // 읽기: 찾기 lists and marks every place a word is in the guide
  await scene('01-reading', GUIDE, 6, async (page) => {
    await page.locator('.thumb canvas').nth(2).waitFor();
    await page.keyboard.press('Control+f');
    await page.locator('#find-input').waitFor();
    await page.keyboard.type('garden');
    await page.waitForFunction(() => /곳 찾음$/.test(document.getElementById('find-status')?.textContent ?? ''));
  });

  // 메모: a highlight, an underline, a note, a text box and a ring, listed in the sidebar's 주석 tab
  await scene('02-notes', `${GUIDE}-메모`, 3, async (page) => {
    const hits = page.locator('.page').first().locator('.layer.annots .hit');
    await page.click('#modes [data-mode=markup]');
    await page.locator('#strip').waitFor();
    const at = await pointsOn(page.locator('.page').first());
    // the first line, from the left at 150 points down, and the third, 32 points under it
    await markLine(page, at, 146, 470, '강조');
    await waitForAtLeast(hits, 1);
    await markLine(page, at, 178, 380, '밑줄');
    await waitForAtLeast(hits, 2);
    await letGo(page);
    await page.click('#strip [data-tool=note]');
    await page.mouse.click(...at(540, 140));
    await page.locator('.note-pop textarea').waitFor();
    await page.keyboard.type('베란다 햇빛 시간 재 보기');
    await page.keyboard.press('Escape');
    await waitForAtLeast(hits, 3);
    await letGo(page);
    await page.click('#strip [data-tool=text]');
    await page.mouse.click(...at(395, 171));
    await page.locator('.tbox').waitFor();
    await page.keyboard.type('마사토 3 : 상토 7');
    await page.keyboard.press('Escape');
    await page.locator('.tbox').waitFor({ state: 'detached' });
    await waitForAtLeast(hits, 4);
    // a ring around "four hours" on the second line
    await letGo(page);
    await page.click('#strip [data-tool=shape]');
    await page.locator('#shape-menu').waitFor();
    await page.click('[data-shape=Circle]');
    await page.locator('#shape-menu').waitFor({ state: 'hidden' });
    await stroke(page, [at(238, 154), at(271, 163), at(304, 173)]);
    await waitForAtLeast(hits, 5);
    await page.click('#tab-notes');
    await waitForAtLeast(page.locator('#note-list li'), 5);
  });

  // 펜 판서: red pen lines and a blue arrow drawn by hand, and the marker fitted to the letters of a line
  await scene('03-pen', `${GUIDE}-판서`, 4, async (page) => {
    await page.click('#modes [data-mode=markup]');
    await page.locator('#strip').waitFor();
    const at = await pointsOn(page.locator('.page').first());
    await page.click('#strip [data-tool=pen]');
    await stroke(page, wave(at, 70, 310, 98)); // under the title
    await stroke(page, ring(at, 271, 162, 34, 11)); // around "four hours"
    await stroke(page, [at(398, 176), at(405, 184), at(420, 166)]); // a tick after the third line
    await page.click('#strip .sw[aria-label="파랑"]');
    await stroke(page, [at(480, 194), at(352, 194)]); // an arrow to the fourth line
    await stroke(page, [at(364, 186), at(352, 194), at(364, 202)]);
    await page.click('#strip .sw[aria-label="빨강"]');
    await page.click('#strip [data-tool=marker]');
    await stroke(page, [at(72, 210), at(330, 210)]); // over the fifth line
    // the red lines are one drawing, the blue ones another, as lines of one pen in a row join
    await waitForAtLeast(page.locator('.page').first().locator('.layer.annots .hit'), 3);
    // back to the pen, so the strip shows its colors, width and opacity
    await page.click('#strip [data-tool=pen]');
  });

  // 발표 모드: one page on the black screen, drawn on with the pen
  await scene('04-present', `${GUIDE}-발표`, 5, async (page) => {
    await page.click('#present-btn');
    await page.locator('body[data-present]').waitFor();
    const shown = page.locator('.page.shown');
    await shown.locator('canvas').waitFor();
    await page.waitForFunction(() => {
      const r = document.querySelector('.page.shown')!.getBoundingClientRect();
      return Math.abs(r.height - innerHeight) <= 2 || Math.abs(r.width - innerWidth) <= 2;
    });
    await page.keyboard.press('p');
    await page.locator('#strip').waitFor();
    const at = await pointsOn(shown);
    await stroke(page, wave(at, 70, 310, 98));
    await stroke(page, ring(at, 271, 162, 34, 11));
    await waitForAtLeast(shown.locator('.layer.annots .hit'), 1);
  });

  // 쪽 관리: as in the mockup, a blank page after page 3, page 9 turned, pages 6 and 7 picked
  await scene('05-pages', `${GUIDE}-전체`, 11, async (page) => {
    const cells = page.locator('#grid .thumb');
    await page.click('#modes [data-mode=pages]');
    await waitForAtLeast(cells, 11);
    await cells.nth(2).click();
    await page.click('#strip [data-act=blank]');
    await waitForAtLeast(cells, 12);
    await cells.nth(8).click();
    await page.click('#strip [data-act=rotate]');
    await page.waitForFunction(() => {
      const mini = document.querySelectorAll<HTMLElement>('#grid .mini')[8];
      return mini.offsetWidth > mini.offsetHeight;
    });
    await cells.nth(5).click();
    await cells.nth(6).click({ modifiers: ['ControlOrMeta'] });
    await page.waitForFunction(() => document.getElementById('gbar-count')?.textContent === '2쪽 고름');
    await waitForAtLeast(page.locator('#grid .thumb canvas'), 12);
  });
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}

console.log(`made ${made.length}: ${made.map((name) => `${name}.png`).join(', ')} -> ${out}`);
for (const line of failed) console.log(`FAIL ${line}`);
for (const line of errors) console.log(`page error ${line}`);
process.exitCode = failed.length || errors.length ? 1 : 0;
