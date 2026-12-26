// The fonts of this computer a text box can be written in (글꼴), and the
// menu that picks one (#font-menu). Chrome asks once whether the viewer may
// see them (Local Font Access). The list and the font files stay in this page
// and in the worker, which puts into a PDF only the letters a text box uses:
// nothing is sent anywhere or kept, but the name of the font last picked,
// with the other tools.
import type { Font, FontCheck } from '../shared/protocol.ts';
import { icon, showToast } from './dom.ts';

/** A font of this computer as the menu shows it: a font, and its style in its family. */
type Face = Font & { style: string };
/** A family of fonts of this computer, and the name the menu lists it by. */
type Family = { name: string; label: string; faces: Face[] };
/** A font read: whether it may go into a PDF, and the size in bytes of the file that goes in. */
type Loaded = { check: FontCheck; size: number };

/** A font family name for CSS, quoted. */
const quoted = (name: string) => `"${name.replace(/["\\]/g, '\\$&')}"`;
/** The family name the page knows font `name` (PostScript) of this computer by once read. */
const faceName = (name: string) => `hpv-${name}`;
/** The CSS font family of a font of this computer once read, which the editor of a text box shows its text in. */
export const cssFamily = (font: Font) => quoted(faceName(font.name));
/** The style of a family's face that the family itself picks: the upright one of normal weight, as its name goes. */
const PLAIN = /^(regular|normal|book|roman|plain|일반체|보통)$/i;
/**
 * `faces` of a family, each with a name of its own. On a Mac every style of a
 * variable font comes with the full name of its file, as Asta Sans Light: the
 * style in that name gives way to the face's own.
 */
export function namedApart(faces: Face[]): Face[] {
  return faces.map((face) => {
    const sharing = faces.filter((other) => other.label === face.label);
    if (sharing.length === 1) return face;
    const ends = sharing.map(({ style }) => ` ${style}`).filter((end) => face.label.endsWith(end));
    const longest = Math.max(0, ...ends.map((end) => end.length)); // Bold Italic, not Italic
    return { ...face, label: `${face.label.slice(0, face.label.length - longest)} ${face.style}` };
  });
}
const plainFace = (faces: Face[]) => faces.find((face) => PLAIN.test(face.style));
/**
 * The name to list family `name` by: the Korean one its plain font's full name
 * has, without the style, else `name`. Chrome gives family names in English on
 * Windows, and full names in its own language.
 */
function familyLabel(name: string, faces: Face[]): string {
  const label = plainFace(faces)?.label.replace(/\s+(regular|일반체)$/i, '') ?? '';
  return /[가-힣]/.test(label) ? label : name;
}

/** The fonts of this computer the worker and the page's CSS were given, read once each. */
export class LocalFonts {
  /** Gives the worker a font's file, which it answers with whether the font may go into a PDF; null when it could not answer. */
  private readonly send: (name: string, data: ArrayBuffer) => Promise<FontCheck | null>;
  /** The fonts read or being read, by PostScript name; null for one this computer lacks, or the viewer may not see, which is read again next time. */
  private readonly loaded = new Map<string, Promise<Loaded | null>>();

  constructor(send: (name: string, data: ArrayBuffer) => Promise<FontCheck | null>) {
    this.send = send;
  }

  /**
   * The families of fonts of this computer by name; 'denied' when the viewer
   * may not see them, as Chrome then gives none, and 'unsupported' without
   * Local Font Access. Chrome asks the first time, so a click calls it.
   */
  async families(): Promise<Family[] | 'denied' | 'unsupported'> {
    if (!window.queryLocalFonts) return 'unsupported';
    const fonts = await window.queryLocalFonts().catch(() => []);
    if (!fonts.length) return 'denied';
    const families = new Map<string, Face[]>();
    // a name starting with a dot is one macOS keeps for itself
    for (const { postscriptName: name, fullName: label, family, style } of fonts.filter((f) => !f.postscriptName.startsWith('.'))) {
      families.set(family, [...(families.get(family) ?? []), { name, label, style }]);
    }
    return [...families]
      .map(([name, all]) => {
        const faces = namedApart(all);
        return { name, label: familyLabel(name, faces), faces };
      })
      .sort((a, b) => a.label.localeCompare(b.label, 'ko'));
  }

  /** Reads font `name` and gives it to the worker and to the page's CSS, once; null when this computer lacks it or the viewer may not read it. */
  load(name: string): Promise<Loaded | null> {
    let loading = this.loaded.get(name);
    if (!loading) {
      loading = this.read(name);
      this.loaded.set(name, loading);
      void loading.then((loaded) => loaded || this.loaded.delete(name));
    }
    return loading;
  }

  private async read(name: string): Promise<Loaded | null> {
    try {
      const [found] = (await window.queryLocalFonts?.({ postscriptNames: [name] })) ?? [];
      if (!found) return null;
      const data = await (await found.blob()).arrayBuffer();
      // the worker takes a copy of its own
      const check = await this.send(name, data.slice(0));
      if (!check) return null;
      // the editor shows the same weight as the PDF
      const used = (check.ok && check.made) || data;
      // a file CSS cannot read, as a collection may be, leaves the editor in the default font
      if (check.ok) await new FontFace(faceName(name), used).load().then((face) => document.fonts.add(face), () => {});
      return { check, size: used.byteLength };
    } catch {
      return null; // a font gone since the list was read
    }
  }
}

export type FontParts = { button: HTMLButtonElement; label: HTMLElement; menu: HTMLElement; search: HTMLInputElement; list: HTMLElement; faces: HTMLElement; note: HTMLElement };

/**
 * The font menu of the text box tool: 「기본 글꼴」 and the families of fonts
 * of this computer, each shown in itself, found by a search; a family's
 * styles under the list. A font its maker keeps out of documents is refused,
 * and stays grey.
 */
export class FontPicker {
  private readonly fonts: LocalFonts;
  private readonly parts: FontParts;
  /** The families as last read; null until the menu opened once. */
  private families: Family[] | null = null;
  /** The family whose styles show under the list. */
  private family: Family | null = null;
  /** The font in use, null for the default font. */
  private font: Font | null = null;
  /** Fonts refused, by PostScript name. */
  private readonly refused = new Set<string>();
  /** How many fonts were picked: one picked before the last, still being read, is not used. */
  private picks = 0;
  /** Hears of the font picked, null for the default font, once it can be used. */
  onPick: (font: Font | null) => void = () => {};
  /** Hears of the menu closing. */
  onClose: () => void = () => {};

  constructor(fonts: LocalFonts, parts: FontParts) {
    this.fonts = fonts;
    this.parts = parts;
    // read on the click itself: Chrome asks only while the click lasts
    parts.button.addEventListener('click', () => void this.read());
    parts.search.addEventListener('input', () => this.showFamilies());
    parts.list.addEventListener('click', (event) => {
      const row = (event.target as Element).closest<HTMLElement>('[data-family]');
      if (!row) return;
      const family = this.families?.find((f) => f.name === row.dataset.family) ?? null;
      this.family = family;
      this.showFaces();
      void this.pick(family && (plainFace(family.faces) ?? family.faces[0]));
    });
    parts.faces.addEventListener('click', (event) => {
      const row = (event.target as Element).closest<HTMLElement>('[data-font]');
      const face = this.family?.faces.find((f) => f.name === row?.dataset.font);
      if (face) void this.pick(face, true);
    });
    parts.menu.addEventListener('toggle', (event) => {
      if (event.newState === 'closed') this.onClose();
    });
  }

  /** Shows `font` as the one in use, null for the default font. */
  show(font: Font | null): void {
    this.font = font;
    this.parts.label.textContent = font?.label ?? '기본 글꼴';
    this.parts.label.style.fontFamily = font ? `${cssFamily(font)}, inherit` : '';
    for (const row of this.parts.menu.querySelectorAll<HTMLElement>('[aria-checked]')) {
      row.setAttribute('aria-checked', String(row.dataset.font === (font?.name ?? '') || (row.dataset.family !== undefined && row.dataset.family === this.familyOf(font)?.name)));
    }
  }

  private familyOf(font: Font | null): Family | undefined {
    return font ? this.families?.find((family) => family.faces.some((face) => face.name === font.name)) : undefined;
  }

  private async read(): Promise<void> {
    if (this.families) return;
    const { note } = this.parts;
    const families = await this.fonts.families();
    note.hidden = Array.isArray(families);
    if (families === 'denied') note.textContent = '이 컴퓨터의 글꼴을 볼 수 없어 기본 글꼴만 씁니다. 크롬의 사이트 설정에서 이 확장의 「글꼴」을 허용하면 고를 수 있습니다.';
    else if (families === 'unsupported') note.textContent = '이 크롬에서는 이 컴퓨터의 글꼴을 쓸 수 없어 기본 글꼴만 씁니다.';
    // asked again at the next opening: the viewer may be let in later
    if (!Array.isArray(families)) return this.showFamilies();
    this.families = families;
    this.family = this.familyOf(this.font) ?? null;
    this.showFamilies();
    this.showFaces();
  }

  /** Lists 「기본 글꼴」 and the families whose names, or their fonts' names, have the words searched. */
  private showFamilies(): void {
    const words = this.parts.search.value.trim().toLowerCase();
    const found = (this.families ?? []).filter((family) => !words || [family.name, ...family.faces.map((face) => face.label)].some((name) => name.toLowerCase().includes(words)));
    const rows = found.map((family) => {
      const row = this.row(family.label, quoted(family.name));
      row.dataset.family = family.name;
      if (family.faces.every((face) => this.refused.has(face.name))) row.setAttribute('aria-disabled', 'true');
      return row;
    });
    const plain = this.row('기본 글꼴', '');
    plain.dataset.font = '';
    plain.dataset.family = '';
    this.parts.list.replaceChildren(...(words ? [] : [plain]), ...rows);
    this.show(this.font);
  }

  /** Lists the styles of the family picked last, when it has more than one. */
  private showFaces(): void {
    const faces = this.family && this.family.faces.length > 1 ? this.family.faces : [];
    this.parts.faces.hidden = !faces.length;
    this.parts.faces.replaceChildren(
      ...faces.map((face) => {
        const row = this.row(face.style, `${cssFamily(face)}, ${quoted(this.family!.name)}`);
        row.dataset.font = face.name;
        if (this.refused.has(face.name)) row.setAttribute('aria-disabled', 'true');
        return row;
      }),
    );
    this.show(this.font);
  }

  /** A row of the menu named `text`, shown in the CSS font family `family`. */
  private row(text: string, family: string): HTMLButtonElement {
    const row = Object.assign(document.createElement('button'), { type: 'button', className: 'r' });
    row.setAttribute('role', 'menuitemradio');
    row.setAttribute('aria-checked', 'false');
    const check = Object.assign(document.createElement('span'), { className: 'ck' });
    check.append(icon('check', 'sm'));
    const label = Object.assign(document.createElement('span'), { className: 'l', textContent: text });
    label.style.fontFamily = family;
    row.append(check, label);
    return row;
  }

  /** Reads `face` and, once the worker takes it, has it used; a style picked closes the menu. */
  private async pick(face: Face | null, close = false): Promise<void> {
    const pick = ++this.picks;
    if (!face) {
      this.onPick(null);
      return this.parts.menu.hidePopover();
    }
    const loaded = await this.fonts.load(face.name);
    if (pick !== this.picks) return;
    if (!loaded) return showToast(`${face.label} 글꼴을 읽지 못했습니다`);
    if (!loaded.check.ok) {
      if (loaded.check.reason === 'restricted') this.refused.add(face.name);
      this.showFamilies();
      this.showFaces();
      return showToast(loaded.check.reason === 'restricted' ? `${face.label}: 만든 곳이 PDF에 넣지 못하게 한 글꼴이라 쓸 수 없습니다` : `${face.label} 글꼴을 읽지 못했습니다`);
    }
    if (loaded.check.whole) showToast(`${face.label}: 만든 곳이 글꼴을 줄이지 못하게 해, 쓴 글자만이 아니라 글꼴 전체(${(loaded.size / 1048576).toFixed(1)}MB)를 PDF에 넣습니다`);
    this.onPick({ name: face.name, label: face.label });
    // a family of one style is picked whole; the others stay open for a style
    if (close || this.parts.faces.hidden) this.parts.menu.hidePopover();
  }
}
