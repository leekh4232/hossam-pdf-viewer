// The settings of 환경 설정 (S31), kept in this browser's IndexedDB. The
// viewer, the popup and the background read them through here; a setting
// never changed has its default. 웹 PDF 자동으로 열기 is no setting here: it is
// on while the extension may read every site (webAutoOn in source.ts).
import { read, write } from './db.ts';
import type { Font } from './protocol.ts';

/** The markup tools as last set: each tool's swatch, the shape, each pen tool's width and opacity, how the eraser erases, and whether the marker draws freely. */
export type Tools = {
  colors: Record<string, number>;
  shape: string;
  pens: Record<string, { width: number; opacity: number }>;
  part: boolean;
  free: boolean;
  /** The font size of a new text box, in points; tools kept before 묶음 C have none. */
  textSize?: number;
  /** The font of this computer a new text box is written in, by name only, null for the default font; tools kept before 묶음 E have none. */
  textFont?: Font | null;
};

/** The colors of the mockup, in the order the pen's list starts with (주인 요청 2026-12-18: 검정, 파랑, 빨강, 초록, 노랑); the chips of the 주석 list are all but black. */
export const SWATCHES = [
  ['검정', '#1d1d1f'],
  ['파랑', '#0a84ff'],
  ['빨강', '#ff6b6b'],
  ['초록', '#34c759'],
  ['노랑', '#ffd60a'],
] as const;

/** The colors the marker's list starts with: those of the pen but black, in the same order, brighter, as real highlighters are. */
export const MARKER_SWATCHES = [
  ['파랑', '#33ccff'],
  ['빨강', '#ff5c8a'],
  ['초록', '#66ee55'],
  ['노랑', '#fff200'],
] as const;

/** The tools that take the marker's colors: the highlight on text and the marker; the others take the pen's. */
export const MARKER_TOOLS: readonly string[] = ['hl', 'marker'];

/** Most colors a list holds, as many as the keys 1 to 9 and 0 that pick them. */
export const MAX_COLORS = 10;

/** What each key of 단축키 does, the name 환경 설정 gives it, and the keys it starts with, as KeyboardEvent.code. */
export const KEY_ACTIONS: readonly (readonly [action: string, name: string, keys: readonly string[]])[] = [
  ['pen', '펜', ['KeyP']],
  ['marker', '형광펜', ['KeyH']],
  // as in the PC판 (주인 결정 2026-12-20)
  ['eraser', '지우개', ['KeyD']],
  ['text', '글 상자', ['KeyT']],
  ['view', '보기(마우스)', ['Escape']],
  ['next', '다음 쪽', ['BracketRight', 'ArrowDown', 'ArrowRight', 'PageDown']],
  ['prev', '이전 쪽', ['BracketLeft', 'ArrowUp', 'ArrowLeft', 'PageUp']],
  ['present', '발표 모드', ['KeyF', 'F4']],
  ['fade', '지워지는 펜', ['KeyL']],
  ['board', '빈 칠판 쪽', ['KeyW']],
  // a blank page after the one shown, or after the sidebar's page in focus (주인 지시 2026-12-21)
  ['blank', '빈 쪽 추가', ['Insert']],
  ...Array.from({ length: MAX_COLORS }, (_, i) => [`color${i + 1}`, `색 ${i + 1}`, [`Digit${(i + 1) % 10}`]] as const),
];

/** The keys a shortcut can be: a letter, a digit, Esc, [ or ], an arrow, Page Up or Page Down, Insert, or F4. */
export const SHORTCUT_KEYS = /^(Key[A-Z]|Digit\d|Escape|Bracket(Left|Right)|Arrow(Up|Down|Left|Right)|Page(Up|Down)|Insert|F4)$/;

const KEY_NAMES: Record<string, string> = {
  Escape: 'Esc',
  BracketLeft: '[',
  BracketRight: ']',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
};

/** A key as 환경 설정 shows it: P, 1, Esc, ], ↓, Page Down, Insert, F4. */
export const keyName = (code: string) => KEY_NAMES[code] ?? code.replace(/^(Key|Digit)/, '');

export type Settings = {
  /** A PDF on this computer opened from the address bar opens in the viewer. */
  fileRedirect: boolean;
  /** How a document shows its pages first. */
  layout: 'single' | 'continuous' | 'two';
  /** The sidebar tab a document opens with, or 'none' for the sidebar closed. */
  side: 'thumbs' | 'outline' | 'bookmarks' | 'notes' | 'none';
  /** The markup tools keep the colors and widths last used for the next document. */
  rememberTools: boolean;
  /** The tools as last used, kept while rememberTools is on. */
  tools: Tools | null;
  /** Changes not saved are kept in this browser until they are (임시 보관). */
  drafts: boolean;
  /** Where 다른 이름으로 저장 puts a file first: the downloads folder, or a place picked each time. */
  saveTo: 'downloads' | 'pick';
  /**
   * The keys of each action of KEY_ACTIONS, as KeyboardEvent.code, none or
   * more. Kept apart from `keys`, which held one key each before.
   */
  shortcuts: Record<string, string[]>;
  /** The colors of the pen's list and of the marker's, as #rrggbb, 1 to MAX_COLORS each, in the order the strip shows them. */
  penColors: string[];
  markerColors: string[];
  /** How long the lines of 지워지는 펜 (발표 모드) stay after the last one ends, in seconds. */
  fadeSeconds: number;
  /** Which order of the color lists the kept tools' places are for: 2 since 묶음 C turned the lists round (see turnLists). */
  palette: number;
  /** Which keys the kept shortcuts were given: 2 since 묶음 F gave 발표 모드 F4 too (see giveF4), 3 since 0.1.2 gave Insert to 빈 쪽 추가 (see giveInsert). */
  keySet: number;
};

export const DEFAULTS: Settings = {
  fileRedirect: true,
  layout: 'continuous',
  side: 'thumbs',
  rememberTools: true,
  tools: null,
  drafts: true,
  saveTo: 'downloads',
  shortcuts: Object.fromEntries(KEY_ACTIONS.map(([action, , keys]) => [action, [...keys]])),
  penColors: SWATCHES.map(([, hex]) => hex),
  markerColors: MARKER_SWATCHES.map(([, hex]) => hex),
  fadeSeconds: 3,
  palette: 2,
  keySet: 3,
};

export async function loadSettings(): Promise<Settings> {
  const saved: { id: string; value: unknown }[] = await read('settings', (store) => store.getAll()).catch(() => []);
  const kept = known(Object.fromEntries(saved.map(({ id, value }) => [id, value])));
  if (kept.palette !== DEFAULTS.palette) keep(kept, turnLists(kept));
  if (!kept.keySet) keep(kept, giveF4(kept));
  if (kept.keySet !== DEFAULTS.keySet) keep(kept, giveInsert(kept));
  const settings: Settings = { ...DEFAULTS, ...kept };
  return { ...settings, shortcuts: withAllActions(settings.shortcuts) };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isColorList = (value: unknown) => Array.isArray(value) && value.length > 0 && value.length <= MAX_COLORS && value.every((hex) => /^#[0-9a-f]{6}$/i.test(hex));
const isKeyList = (value: unknown) => Array.isArray(value) && value.every((key) => typeof key === 'string' && SHORTCUT_KEYS.test(key));
const isOneOf = (...values: unknown[]) => (value: unknown) => values.includes(value);
const isFlag = isOneOf(true, false);
const isCount = (value: unknown) => typeof value === 'number' && value > 0;

/** What each setting must be to be used. */
const FITS: { [K in keyof Settings]: (value: unknown) => boolean } = {
  fileRedirect: isFlag,
  layout: isOneOf('single', 'continuous', 'two'),
  side: isOneOf('thumbs', 'outline', 'bookmarks', 'notes', 'none'),
  rememberTools: isFlag,
  // what is in them the tools look at one by one (useTools in markup.ts)
  tools: (value) => isObject(value) && isObject(value.colors) && isObject(value.pens) && Object.values(value.pens).every(isObject) && (!value.textFont || isObject(value.textFont)),
  drafts: isFlag,
  saveTo: isOneOf('downloads', 'pick'),
  shortcuts: isObject,
  penColors: isColorList,
  markerColors: isColorList,
  fadeSeconds: isCount,
  palette: isCount,
  keySet: isCount,
};

/** The settings of `kept` that fit; one damaged, or of a version that wrote it another way, is left out for its default. */
export function known(kept: Record<string, unknown>): Partial<Settings> {
  const fits = Object.fromEntries(Object.entries(kept).filter(([id, value]) => FITS[id as keyof Settings]?.(value))) as Partial<Settings>;
  if (fits.shortcuts) fits.shortcuts = Object.fromEntries(Object.entries(fits.shortcuts).filter(([, keys]) => isKeyList(keys)));
  return fits;
}

/** Puts `changed` in `kept`, and keeps it in its place. */
function keep(kept: Partial<Settings>, changed: Partial<Settings>): void {
  Object.assign(kept, changed);
  for (const id of Object.keys(changed) as (keyof Settings)[]) void saveSetting(id, changed[id]!);
}

/** The lists as they started before 묶음 C turned them round. */
const OLD_LISTS = {
  penColors: ['#ffd60a', '#34c759', '#ff6b6b', '#0a84ff', '#1d1d1f'],
  markerColors: ['#ffd60a', '#34c759', '#ff6b6b', '#0a84ff'],
};

/**
 * The settings that bring those kept before 묶음 C to the lists it starts
 * with now, to be kept in their place, so that it is done once. A list never
 * changed, or kept as it started, takes the new one, and the places of the
 * tools' colors in it turn with it, so that each tool keeps its color; a list
 * the user made stays as it is.
 */
export function turnLists(kept: Partial<Settings>): Partial<Settings> {
  const turned: Partial<Settings> = { palette: DEFAULTS.palette };
  const fresh = { penColors: false, markerColors: false };
  for (const id of ['penColors', 'markerColors'] as const) {
    const list = kept[id];
    if (list && list.join() !== OLD_LISTS[id].join()) continue;
    fresh[id] = true;
    if (list) turned[id] = DEFAULTS[id];
  }
  if (kept.tools) {
    const colors = Object.entries(kept.tools.colors).map(([tool, i]) => {
      const id = MARKER_TOOLS.includes(tool) ? 'markerColors' : 'penColors';
      return [tool, fresh[id] ? OLD_LISTS[id].length - 1 - i : i] as const;
    });
    turned.tools = { ...kept.tools, colors: Object.fromEntries(colors) };
  }
  return turned;
}

/**
 * The settings that give 발표 모드 F4 too in the shortcuts kept before 묶음 F,
 * unless another action has it, to be kept in their place, so that it is done
 * once and F4 taken away afterwards stays away.
 */
export function giveF4(kept: Partial<Settings>): Partial<Settings> {
  const given: Partial<Settings> = { keySet: 2 };
  const { shortcuts } = kept;
  if (shortcuts?.present && !Object.values(shortcuts).flat().includes('F4')) given.shortcuts = { ...shortcuts, present: [...shortcuts.present, 'F4'] };
  return given;
}

/**
 * The settings that give 빈 쪽 추가 the Insert key 빈 칠판 쪽 had in the
 * shortcuts kept before 0.1.2, to be kept in their place, so that it is done
 * once; Insert given to another action stays there.
 */
export function giveInsert(kept: Partial<Settings>): Partial<Settings> {
  const given: Partial<Settings> = { keySet: DEFAULTS.keySet };
  const { shortcuts } = kept;
  if (shortcuts?.board?.includes('Insert') && !shortcuts.blank) given.shortcuts = { ...shortcuts, board: shortcuts.board.filter((key) => key !== 'Insert'), blank: ['Insert'] };
  return given;
}

/** The keys kept for each action; an action added since they were kept gets its first keys, those no other action took. */
export function withAllActions(kept: Record<string, string[]>): Record<string, string[]> {
  const taken = new Set(Object.values(kept).flat());
  return Object.fromEntries(KEY_ACTIONS.map(([action, , keys]) => [action, kept[action] ?? keys.filter((key) => !taken.has(key))]));
}

export function saveSetting<K extends keyof Settings>(id: K, value: Settings[K]): Promise<void> {
  return write('settings', (store) => store.put({ id, value }));
}
