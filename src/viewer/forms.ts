// Form fields over a page (mockup S26). Each field the PDF lets be filled in
// gets an input in its place: a text box, a check box or radio button, or a
// list. A finished entry is one change of the document, which one undo takes
// back. When the page's fields are read again after a change, the inputs are
// kept and only their values set, so a box being typed in keeps its text.
import type { Change, Field, PageSize } from '../shared/protocol.ts';
import { isTyping } from './dom.ts';
import { place, points } from './pages.ts';

type Input = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement;

/** Puts `fields` of page `page` in `layer`, and hands every entry to `change`. */
export function showFields(layer: HTMLElement, page: number, fields: Field[], size: PageSize, change: (change: Change) => void): void {
  const old = new Map([...layer.querySelectorAll<Input>('.field')].map((el) => [Number(el.dataset.ref), el]));
  for (const field of fields) {
    let el = old.get(field.ref);
    // a new input goes last, so Tab goes through them in the PDF's order; one
    // already there stays put, as moving it would take the focus out of it
    if (el) old.delete(field.ref);
    else layer.append((el = make(field, page, change)));
    place(el, field.rect, size);
    el.style.fontSize = points(fontSize(field));
    // a box being typed in keeps its text
    if (el !== document.activeElement || !isTyping(el)) setValue(el, field);
  }
  for (const el of old.values()) el.remove();
}

/** An input for `field`, which hands every finished entry to `change`. */
function make(field: Field, page: number, change: (change: Change) => void): Input {
  const { ref, kind } = field;
  let el: Input;
  if (kind === 'checkbox' || kind === 'radiobutton') {
    el = Object.assign(document.createElement('button'), { type: 'button', className: 'field cb ui' });
    el.setAttribute('role', kind === 'checkbox' ? 'checkbox' : 'radio');
    el.addEventListener('click', () => change({ op: 'toggle', page, ref }));
  } else {
    if (kind === 'text') {
      el = field.multiline ? document.createElement('textarea') : Object.assign(document.createElement('input'), { type: field.password ? 'password' : 'text' });
      if (field.maxLength) el.maxLength = field.maxLength;
      el.spellcheck = false;
    } else {
      el = document.createElement('select');
      el.multiple = field.multiple;
      el.append(...field.options.map((option, i) => new Option(option, String(i))));
    }
    el.className = 'field ui';
    // an input's change event comes once the entry is done: on Enter, on leaving it, on a choice
    el.addEventListener('change', () => change({ op: 'field', page, ref, value: el instanceof HTMLSelectElement ? Array.from(el.selectedOptions, (option) => Number(option.value)) : el.value }));
  }
  el.dataset.ref = String(ref);
  el.setAttribute('aria-label', field.label);
  return el;
}

function setValue(el: Input, field: Field): void {
  if (el instanceof HTMLButtonElement) {
    el.setAttribute('aria-checked', String(field.on));
    el.textContent = field.on ? (field.kind === 'checkbox' ? '✓' : '●') : '';
  } else if (el instanceof HTMLSelectElement) {
    for (const option of el.options) option.selected = field.picked.includes(Number(option.value));
    if (!field.picked.length) el.selectedIndex = -1;
  } else {
    el.value = field.value;
  }
}

/** The field's own font size in points; one that lets the box decide fits the text to its height. */
function fontSize({ size, kind, rect: [, y0, , y1] }: Field): number {
  const height = y1 - y0;
  if (kind === 'checkbox' || kind === 'radiobutton') return height * 0.8;
  return size || Math.min(12, height * 0.65);
}
