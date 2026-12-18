// The pointers of the tools that draw on a page (묶음 C): a pencil for the
// pens, a highlighter for the marker, a sticky note for notes, for text boxes
// a bar as tall as a line of the box about to be typed, and for the eraser a
// ring as wide as it erases (묶음 F). Each is an SVG
// given at 1x and 2x, so it is sharp on a hi-DPI screen, with a white rim
// around a dark outline, so it shows on white paper and on a dark page alike.
// CSS takes them from custom properties of the body.

/** Chrome leaves out a pointer bigger than this many CSS pixels. */
const MOST = 128;
/** The shortest bar of the text tool and the narrowest ring of the eraser, in CSS pixels, so a small size far out is still seen. */
const SHORTEST = 8;

/** A CSS cursor of the SVG `body`, `size` CSS pixels big with its hot spot at `at`; `fallback` stands in where it cannot be shown. */
function cursor(body: string, [width, height]: number[], [x, y]: number[], fallback: string): string {
  const url = (scale: number) =>
    `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">${body}</svg>`)}")`;
  return `image-set(${url(1)} 1x, ${url(2)} 2x) ${x} ${y}, ${fallback}`;
}

/** The parts `inside` of a shape whose outline is `d`, with the white rim under them and the dark outline over them. */
const framed = (d: string, inside: string) =>
  `<path d="${d}" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>${inside}<path d="${d}" fill="none" stroke="#1d1d1f" stroke-linejoin="round"/>`;

/** A pencil lying along x with its point at 0,0, turned to point down to the left; the point is the hot spot. */
const PENCIL = `<g transform="translate(2 22) rotate(-45)">${framed(
  'M0 0L7-3H23.5A1.5 1.5 0 0 1 25-1.5V1.5A1.5 1.5 0 0 1 23.5 3H7Z',
  '<path d="M0 0L7-3V3Z" fill="#f6dcb0"/><path d="M0 0L2.6-1.1V1.1Z" fill="#1d1d1f"/><path d="M7-3H21V3H7Z" fill="#ffc933"/><path d="M7 1H21V3H7Z" fill="#e6a817"/><path d="M21-3H23V3H21Z" fill="#b0b0b8"/><path d="M23-3H23.5A1.5 1.5 0 0 1 25-1.5V1.5A1.5 1.5 0 0 1 23.5 3H23Z" fill="#f39aa5"/>',
)}</g>`;

/** A highlighter turned the same way, its slanted tip lying flat on the line; the middle of the tip is the hot spot. */
const HIGHLIGHTER = `<g transform="translate(5 21) rotate(-45)">${framed(
  'M-1.8-1.8L4-2.6V-3H6.5V-3.4H21V3.4H6.5V3H4V2.6L1.8 1.8Z',
  '<path d="M-1.8-1.8L4-2.6V2.6L1.8 1.8Z" fill="#fff200"/><path d="M4-3H6.5V3H4Z" fill="#4a4a50"/><path d="M6.5-3.4H21V3.4H6.5Z" fill="#ffe75c"/><path d="M6.5 1.4H21V3.4H6.5Z" fill="#e9c400"/>',
)}</g>`;

/** A sticky note with a folded corner; a note goes in centered on the press, so its middle is the hot spot. */
const NOTE = framed(
  'M4 4H20V15L15 20H4Z',
  '<path d="M4 4H20V15L15 20H4Z" fill="#ffd60a"/><path d="M15 20V15H20" fill="#e0b400" stroke="#1d1d1f" stroke-width=".8" stroke-linejoin="round"/><path d="M7.5 8.5h9m-9 3h9m-9 3h4" stroke="#8a6d00" stroke-width="1.2" stroke-linecap="round"/>',
);

/** The pointers of the pens, the marker and notes, by the custom property CSS takes each from. */
export const TOOL_CURSORS = {
  '--pen-cursor': cursor(PENCIL, [24, 24], [2, 22], 'crosshair'),
  '--marker-cursor': cursor(HIGHLIGHTER, [24, 24], [5, 21], 'crosshair'),
  '--note-cursor': cursor(NOTE, [24, 24], [12, 12], 'crosshair'),
};

/**
 * The pointer of the text tool: a bar `height` CSS pixels tall, as a line of
 * the text box it opens, whose top is the hot spot, where the text starts. It
 * stops growing at the most Chrome shows.
 */
export function textCursor(height: number): string {
  const h = Math.round(Math.min(Math.max(height, SHORTEST), MOST - 4));
  const d = `M2 2H8M5 2V${h + 2}M2 ${h + 2}H8`;
  const bar = (color: string, width: number) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;
  return cursor(bar('#fff', 3.5) + bar('#1d1d1f', 1.5), [10, h + 4], [5, 2], 'text');
}

/**
 * The pointer of the eraser: a ring `across` CSS pixels wide, as wide as it
 * erases, whose middle is the hot spot; null when it is too big for Chrome to
 * show, and the page draws the ring instead (markup.ts).
 */
export function eraserCursor(across: number): string | null {
  const d = 2 * Math.round(Math.max(across, SHORTEST) / 2);
  if (d + 4 > MOST) return null;
  const c = d / 2 + 2;
  const ring = (color: string, width: number) => `<circle cx="${c}" cy="${c}" r="${d / 2}" fill="none" stroke="${color}" stroke-width="${width}"/>`;
  return cursor(ring('#fff', 3) + ring('#1d1d1f', 1), [d + 4, d + 4], [c, c], 'crosshair');
}
