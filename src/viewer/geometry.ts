// Page geometry: zoom steps, fitting, render size and which pages a scroll
// position shows. Pages laid out two to a row share one top.

/** CSS pixels per PDF point at 100%: 72 points and 96 CSS pixels are both one inch. */
export const PX_PER_PT = 96 / 72;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
/** The zoom levels ⌘+ and ⌘- move through. */
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8];
/** Largest page picture in device pixels: 4096 × 4096, 64 MB as RGBA. */
const MAX_PIXELS = 4096 * 4096;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** The next level above (`dir` 1) or below (`dir` -1) the current zoom. */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  const next = dir > 0 ? STEPS.find((s) => s > zoom + 1e-6) : STEPS.findLast((s) => s < zoom - 1e-6);
  return next ?? clampZoom(zoom);
}

/** Whether more than half of `sizes`, each as its page shows once turned, are wider than tall, as slides are. */
export function mostlyLandscape(sizes: readonly { width: number; height: number }[]): boolean {
  return sizes.filter(({ width, height }) => width > height).length > sizes.length / 2;
}

/** Zoom at which a page `widthPt` wide fills `available` CSS pixels. */
export function fitWidth(available: number, widthPt: number): number {
  return clampZoom(available / (widthPt * PX_PER_PT));
}

/** Zoom at which a whole page fits in the available box. */
export function fitPage(availableW: number, availableH: number, widthPt: number, heightPt: number): number {
  return clampZoom(Math.min(availableW / (widthPt * PX_PER_PT), availableH / (heightPt * PX_PER_PT)));
}

/**
 * Device pixels per point to render a page with: sharp on this screen, but
 * never more than MAX_PIXELS for the page, so a deep zoom cannot exhaust memory.
 */
export function renderScale(zoom: number, dpr: number, widthPt: number, heightPt: number): number {
  return Math.min(zoom * PX_PER_PT * dpr, Math.sqrt(MAX_PIXELS / (widthPt * heightPt)));
}

/**
 * Index of the page whose row, with the gap below it, contains `y`; the first
 * page of the row. `tops` is ascending, and equal for the pages of one row.
 */
export function pageAt(tops: readonly number[], y: number): number {
  let lo = 0;
  let hi = tops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  while (lo > 0 && tops[lo - 1] === tops[lo]) lo--;
  return lo;
}

/** First and last page that overlap the span from `top` to `bottom`; whole rows. */
export function visibleRange(tops: readonly number[], heights: readonly number[], top: number, bottom: number): [number, number] {
  let first = pageAt(tops, top);
  const end = rowEnd(tops, first);
  // `top` in the gap below a row: that row is already out of view
  if (tops[first] + Math.max(...heights.slice(first, end + 1)) <= top && end < tops.length - 1) first = end + 1;
  return [first, Math.max(first, rowEnd(tops, pageAt(tops, bottom)))];
}

/** The last page of the row that page `i` is in. */
function rowEnd(tops: readonly number[], i: number): number {
  while (i < tops.length - 1 && tops[i + 1] === tops[i]) i++;
  return i;
}
