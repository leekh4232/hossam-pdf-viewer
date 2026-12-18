// Small DOM parts of the viewer: the sheets the mockup uses for prompts and
// errors (S13, S16, S28), the note at the bottom of the window (S12), icons,
// page pictures, rows of the recent list (the popup has them too), a
// once-per-frame wrapper and a test for keys that go into text.
import { whenLabel, type Recent } from '../shared/recent.ts';

export type SheetAction = {
  label: string;
  /** The button Enter presses. */
  main?: boolean;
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
      className: action.main ? 'btn main' : 'btn',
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
  const error = Object.assign(document.createElement('p'), { className: 'errtxt', hidden: true });
  error.setAttribute('role', 'alert');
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
      error.textContent = WRONG_PASSWORD;
      error.hidden = false;
      input.focus();
      input.select();
      return false;
    },
  };
  const cancel: SheetAction = { label: '취소', run: o.cancel };
  showSheet({ icon: o.icon, title: o.title, text: o.text, content: [box, error], actions: o.icon ? [submit, cancel] : [cancel, submit] });
}

let toastTimer = 0;

/** A short note at the bottom of the window (S12), with a text button when `action` is given. */
export function showToast(text: string, action?: { label: string; run: () => void }): void {
  const toast = document.getElementById('toast')!;
  toast.replaceChildren(Object.assign(document.createElement('span'), { textContent: text }));
  if (action) {
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn plain', textContent: action.label });
    button.addEventListener('click', () => {
      hideToast();
      action.run();
    });
    toast.append(button);
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 6000 : 4000);
}

function hideToast(): void {
  clearTimeout(toastTimer);
  document.getElementById('toast')!.hidden = true;
}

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
