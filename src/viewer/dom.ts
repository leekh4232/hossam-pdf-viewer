// Small DOM parts of the viewer: the sheets the mockup uses for prompts and
// errors (S13, S16, S28) and the parts of their forms (S20, S23, S24), the
// note at the bottom of the window (S12), icons, page pictures, rows of the
// recent list (the popup has them too), a once-per-frame wrapper, a press
// followed until it ends and a test for keys that go into text.
import { whenLabel, type Recent } from '../shared/recent.ts';

/** What the file pickers offer. */
export const PDF_TYPES = [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }];

/** An element of the page by its id, which the page has. */
export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export type SheetAction = {
  label: string;
  /** The button Enter presses. */
  main?: boolean;
  /** A button of text only, or one in red for what throws something away. */
  look?: 'plain' | 'danger';
  /** Stands at the left end, apart from the others (S19, S24). */
  apart?: boolean;
  /**
   * Runs on a press, then the sheet closes. A promise keeps the buttons off
   * until it settles; an answer of false keeps the sheet open.
   */
  run?: () => void | Promise<void | boolean>;
};

export type Sheet = {
  /** A centered sheet with this icon on top (S13, S28); without one the sheet hangs under the toolbar (S16). */
  icon?: string;
  title: string;
  text?: string;
  /** Boxes and rows between the text and the buttons. */
  content?: Node[];
  /** In the order shown: a centered sheet stacks them, a hanging one lines them up on the right. */
  actions: SheetAction[];
};

let openSheet: HTMLDialogElement | null = null;

/**
 * Shows a sheet as a modal <dialog>, so the page behind it is inert. Text goes
 * in with textContent only: a file name from an address is not trusted.
 */
export function showSheet(o: Sheet): void {
  closeSheet();
  const dialog = document.createElement('dialog');
  dialog.className = o.icon ? 'sheet center' : 'sheet';
  dialog.setAttribute('aria-labelledby', 'sheet-title');
  const form = document.createElement('form');
  if (o.icon) {
    const badge = document.createElement('div');
    badge.className = o.icon === 'warn' ? 'appicon warn' : 'appicon';
    badge.append(icon(o.icon));
    form.append(badge);
  }
  form.append(Object.assign(document.createElement('h3'), { id: 'sheet-title', textContent: o.title }));
  if (o.text) form.append(Object.assign(document.createElement('p'), { textContent: o.text }));
  form.append(...(o.content ?? []));
  const buttons = o.actions.map((action) => {
    const button = Object.assign(document.createElement('button'), {
      type: action.main ? 'submit' : 'button',
      className: ['btn', action.main ? 'main' : action.look, action.apart && 'apart'].filter(Boolean).join(' '),
      textContent: action.label,
    });
    if (!action.main) button.addEventListener('click', () => void press(action));
    return button;
  });
  const actions = Object.assign(document.createElement('div'), { className: 'acts' });
  actions.append(...buttons);
  form.append(actions);
  (form.querySelector('input') ?? buttons.find((b) => b.type === 'submit') ?? buttons[0])?.setAttribute('autofocus', '');

  let busy = false;
  const press = async (action: SheetAction) => {
    if (busy) return;
    busy = true;
    for (const button of buttons) button.disabled = true;
    try {
      // run() starts at once, still inside the click, which file pickers and permission requests need
      if ((await action.run?.()) === false) return;
    } finally {
      busy = false;
      for (const button of buttons) button.disabled = false;
    }
    // the action may have put another sheet in this one's place
    if (openSheet === dialog) closeSheet();
  };
  const main = o.actions.find((a) => a.main);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (main) void press(main);
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    // Escape does what the last button other than the main one does: 취소 or 닫기 in every sheet of the mockup
    const cancel = o.actions.findLast((a) => !a.main);
    if (cancel) void press(cancel);
  });
  dialog.append(form);
  document.body.append(dialog);
  openSheet = dialog;
  dialog.showModal();
}

export function closeSheet(): void {
  openSheet?.close();
  openSheet?.remove();
  openSheet = null;
}

const WRONG_PASSWORD = '암호가 맞지 않습니다. 대소문자를 확인해 주세요.';

/**
 * A sheet that asks for a password (S13, S14, S16). `check` answers false for
 * a password that does not fit, which keeps the sheet open and says so (S14).
 */
export function askPassword(o: {
  icon?: string;
  title: string;
  text: string;
  /** What the box is called for screen readers. */
  label: string;
  submit: string;
  check: (password: string) => Promise<boolean>;
  cancel?: () => void;
}): void {
  const box = Object.assign(document.createElement('label'), { className: 'inp' });
  const input = Object.assign(document.createElement('input'), { type: 'password', autocomplete: 'off', spellcheck: false });
  input.setAttribute('aria-label', o.label);
  box.append(input);
  const error = errorLine();
  input.addEventListener('input', () => {
    box.classList.remove('err');
    error.hidden = true;
  });
  const submit: SheetAction = {
    label: o.submit,
    main: true,
    run: async () => {
      if (await o.check(input.value)) return;
      box.classList.add('err');
      sayError(error, WRONG_PASSWORD);
      input.focus();
      input.select();
      return false;
    },
  };
  const cancel: SheetAction = { label: '취소', run: o.cancel };
  showSheet({ icon: o.icon, title: o.title, text: o.text, content: [box, error], actions: o.icon ? [submit, cancel] : [cancel, submit] });
}

/** A row of a sheet's form: its name on the left, then what it holds. The name is also what screen readers call the first control. */
export function formRow(label: string, ...content: Node[]): HTMLElement {
  const row = Object.assign(document.createElement('div'), { className: 'form-row' });
  row.append(Object.assign(document.createElement('span'), { className: 'k', textContent: label }), ...content);
  row.querySelector('input, select, button')?.setAttribute('aria-label', label);
  return row;
}

/** A text or password box of a form; `hint` shows while it is empty. */
export function textBox(type: 'text' | 'password', value: string, hint = ''): [box: HTMLElement, input: HTMLInputElement] {
  const box = Object.assign(document.createElement('label'), { className: 'inp' });
  const input = Object.assign(document.createElement('input'), { type, value, placeholder: hint, autocomplete: 'off', spellcheck: false });
  box.append(input);
  return [box, input];
}

/** A drop-down list in a box with its arrow. */
export function choice(options: [value: string, label: string][], value: string): [box: HTMLElement, select: HTMLSelectElement] {
  const box = Object.assign(document.createElement('label'), { className: 'inp pick' });
  const select = document.createElement('select');
  select.append(...options.map(([v, label]) => Object.assign(document.createElement('option'), { value: v, textContent: label })));
  select.value = value;
  box.append(select, icon('down', 'sm'));
  return [box, select];
}

/** An on-off switch. */
export function toggle(on: boolean, label: string): HTMLButtonElement {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'tog' });
  button.setAttribute('role', 'switch');
  button.setAttribute('aria-label', label);
  setOn(button, on);
  button.addEventListener('click', () => setOn(button, !isOn(button)));
  return button;
}

export const isOn = (button: Element) => button.getAttribute('aria-checked') === 'true';
export const setOn = (button: Element, on: boolean) => button.setAttribute('aria-checked', String(on));

/** A line under a form that says what is wrong with it; empty, it hides. */
export function errorLine(): HTMLElement {
  const line = Object.assign(document.createElement('p'), { className: 'errtxt', hidden: true });
  line.setAttribute('role', 'alert');
  return line;
}

export function sayError(line: HTMLElement, text: string): void {
  line.textContent = text;
  line.hidden = !text;
}

/**
 * Once `line` says what is wrong, says it again whenever `inputs` change, so
 * it goes as soon as the values are right; gives the check, for other changes.
 */
export function recheck(line: HTMLElement, problem: () => string, ...inputs: HTMLElement[]): () => void {
  const again = () => {
    if (!line.hidden) sayError(line, problem());
  };
  for (const input of inputs) input.addEventListener('input', again);
  return again;
}

let toastTimer: ReturnType<typeof setTimeout> | 0 = 0;

/** A short note at the bottom of the window (S12), with a text button when `action` is given. */
export function showToast(text: string, action?: { label: string; run: () => void }): void {
  const toast = document.getElementById('toast')!;
  // the same button stays where only the text goes on, as while pages are made ready, so that a press on it is not lost
  let button = toast.hidden ? null : toast.querySelector('button');
  if (button?.textContent !== action?.label) button = null;
  if (action) {
    button ??= Object.assign(document.createElement('button'), { type: 'button', className: 'btn plain', textContent: action.label });
    button.onclick = () => {
      hideToast();
      action.run();
    };
  }
  const says = toast.querySelector('span') ?? document.createElement('span');
  says.textContent = text;
  if (button?.parentElement !== toast || !button) toast.replaceChildren(says, ...(button ? [button] : []));
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 6000 : 4000);
}

function hideToast(): void {
  clearTimeout(toastTimer);
  document.getElementById('toast')!.hidden = true;
}

/** Whether a sheet is open: it asks something first, and the keys of the document under it wait. */
export const sheetOpen = (): boolean => document.querySelector('.sheet[open]') !== null;

/** Whether keys pressed on `target` go into text: a form field, a note or a text box. */
export function isTyping(target: EventTarget | null): boolean {
  return target instanceof Element && target.matches('input, textarea, select, [contenteditable]');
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

/**
 * Has `redraw` draw a canvas in `list` again once Chrome gives it back empty:
 * the pictures go when the GPU process dies. The event does not bubble, so it
 * is caught on its way down, by one listener for all the canvases to come.
 */
export function onEmptied(list: HTMLElement, redraw: (canvas: Element) => void): void {
  list.addEventListener('contextrestored', (event) => redraw(event.target as Element), true);
}

/** `bitmap` as a PNG file; the bitmap and its pixels are let go of on the way. */
export async function pngOf(bitmap: ImageBitmap): Promise<Blob> {
  const canvas = document.createElement('canvas');
  // kept off the GPU: were its process to die now, the picture would come out empty without an error
  canvas.getContext('2d', { willReadFrequently: true });
  drawBitmap(canvas, bitmap);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  freeCanvas(canvas);
  if (!blob) throw new Error('no picture');
  return blob;
}

/** CSS pixels a press moves before it counts as a drag. */
const SLOP = 3;

/**
 * Follows a press on `box` until it ends: `move` hears of every move once the
 * press has gone farther than SLOP, and `up` of the end and whether it did, or
 * `cancel` when the browser took the press, as to scroll by touch. Another
 * finger, or the palm beside a pen, is no part of the press, and does nothing
 * until it ends.
 */
export function follow(
  event: PointerEvent,
  box: HTMLElement,
  move: (e: PointerEvent) => void,
  up: (e: PointerEvent, moved: boolean) => void,
  cancel: (e: PointerEvent, moved: boolean) => void,
): void {
  const { clientX: x, clientY: y, pointerId } = event;
  let moved = false;
  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    moved ||= Math.abs(e.clientX - x) + Math.abs(e.clientY - y) > SLOP;
    if (moved) move(e);
  };
  const stop = () => {
    box.removeEventListener('pointermove', onMove);
    box.removeEventListener('pointerup', onUp);
    box.removeEventListener('pointercancel', onUp);
    document.removeEventListener('pointerdown', onOther, true);
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    stop();
    (e.type === 'pointerup' ? up : cancel)(e, moved);
  };
  const onOther = (e: PointerEvent) => {
    // the box may have gone from the page, and the end of the press with it
    if (!box.hasPointerCapture(pointerId)) return stop();
    e.preventDefault();
    e.stopPropagation();
  };
  box.setPointerCapture(pointerId);
  document.addEventListener('pointerdown', onOther, true);
  box.addEventListener('pointermove', onMove);
  box.addEventListener('pointerup', onUp);
  box.addEventListener('pointercancel', onUp);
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

/**
 * A row of the recent list: the document's name, and below it when it was
 * opened; a lock for a document with an open password, which `long` rows
 * (the empty viewer, S27) also say in words.
 */
export function recentRow({ name, openedAt, locked }: Recent, now: number, long = false): HTMLButtonElement {
  const row = Object.assign(document.createElement('button'), { type: 'button', className: 'lrow', title: name });
  const label = Object.assign(document.createElement('span'), { className: 'l' });
  label.append(
    Object.assign(document.createElement('span'), { className: 'n', textContent: name }),
    Object.assign(document.createElement('small'), { textContent: whenLabel(openedAt, now) + (long && locked ? ' · 암호 걸림' : '') }),
  );
  row.append(icon(locked ? 'lock' : 'doc', 'sm'), label);
  return row;
}
