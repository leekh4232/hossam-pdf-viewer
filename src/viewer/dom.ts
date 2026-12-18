// Small DOM parts of the viewer: the centered sheet the mockup uses for prompts
// and errors (S13, S28), icons, page pictures, rows of the recent list (the
// popup has them too) and a once-per-frame wrapper.
import { whenLabel, type Recent } from '../shared/recent.ts';

export type SheetAction = { label: string; main?: boolean; run: () => void };

let openSheet: HTMLDialogElement | null = null;

/**
 * Shows a sheet as a modal <dialog>, so the page behind it is inert. Escape
 * does what the last action does. Text goes in with textContent only: a file
 * name from an address is not trusted.
 */
export function showSheet(o: { icon: string; title: string; text: string; actions: SheetAction[] }): void {
  closeSheet();
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet center';
  dialog.setAttribute('aria-labelledby', 'sheet-title');
  const badge = document.createElement('div');
  badge.className = o.icon === 'warn' ? 'appicon warn' : 'appicon';
  badge.append(icon(o.icon));
  const title = Object.assign(document.createElement('h3'), { id: 'sheet-title', textContent: o.title });
  const text = Object.assign(document.createElement('p'), { textContent: o.text });
  const actions = document.createElement('div');
  actions.className = 'acts';
  for (const action of o.actions) {
    const button = Object.assign(document.createElement('button'), { type: 'button', className: action.main ? 'btn main' : 'btn', textContent: action.label });
    button.addEventListener('click', () => {
      closeSheet();
      action.run();
    });
    actions.append(button);
  }
  actions.firstElementChild?.setAttribute('autofocus', '');
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeSheet();
    o.actions.at(-1)?.run();
  });
  dialog.append(badge, title, text, actions);
  document.body.append(dialog);
  openSheet = dialog;
  dialog.showModal();
}

export function closeSheet(): void {
  openSheet?.close();
  openSheet?.remove();
  openSheet = null;
}

/** Wraps `run` so that any number of calls within one frame run it once, at the next frame. */
export function perFrame(run: () => void): () => void {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      run();
    });
  };
}

/** Puts `bitmap` on `canvas` at its own size, then frees the bitmap. */
export function drawBitmap(canvas: HTMLCanvasElement, bitmap: ImageBitmap): void {
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
  bitmap.close();
}

/** Takes a picture away and gives its memory back right away, before garbage collection would. */
export function freeCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.remove();
}

/** A line icon from the page's SVG sprite. */
export function icon(name: string, size = ''): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', size ? `ic ${size}` : 'ic');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

/** A row of the recent list: the document's name, and below it when it was opened. */
export function recentRow({ name, openedAt }: Recent, now: number): HTMLButtonElement {
  const row = Object.assign(document.createElement('button'), { type: 'button', className: 'lrow', title: name });
  const label = Object.assign(document.createElement('span'), { className: 'l' });
  label.append(
    Object.assign(document.createElement('span'), { className: 'n', textContent: name }),
    Object.assign(document.createElement('small'), { textContent: whenLabel(openedAt, now) }),
  );
  row.append(icon('doc', 'sm'), label);
  return row;
}
