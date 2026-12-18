// The settings of 환경 설정 (S31), kept in this browser's IndexedDB. The
// viewer, the popup and the background read them through here; a setting
// never changed has its default. 웹 PDF 자동으로 열기 is no setting here: it is
// on while the extension may read every site (webAutoOn in source.ts).
import { read, write } from './db.ts';

/** The markup tools as last set: each tool's swatch, the shape, each pen tool's width and opacity, how the eraser erases, and whether the marker draws freely. */
export type Tools = {
  colors: Record<string, number>;
  shape: string;
  pens: Record<string, { width: number; opacity: number }>;
  part: boolean;
  free: boolean;
};

/** The colors of the mockup, which the pen's list starts with and the marker's with the first four; the chips of the 주석 list are those four. */
export const SWATCHES = [
  ['노랑', '#ffd60a'],
  ['초록', '#34c759'],
  ['빨강', '#ff6b6b'],
  ['파랑', '#0a84ff'],
  ['검정', '#1d1d1f'],
] as const;

/** Most colors a list holds, as many as the keys 1 to 9 and 0 that pick them. */
export const MAX_COLORS = 10;

/** What each key of 단축키 does, the name 환경 설정 gives it, and the key it starts with, as KeyboardEvent.code. */
export const KEY_ACTIONS: readonly (readonly [action: string, name: string, key: string])[] = [
  ['pen', '펜', 'KeyP'],
  ['marker', '형광펜', 'KeyH'],
  ['text', '글 상자', 'KeyT'],
  ['view', '보기(마우스)', 'Escape'],
  ...Array.from({ length: MAX_COLORS }, (_, i) => [`color${i + 1}`, `색 ${i + 1}`, `Digit${(i + 1) % 10}`] as const),
];

/** The keys a shortcut can be: a letter, a digit or Esc. */
export const SHORTCUT_KEYS = /^(Key[A-Z]|Digit\d|Escape)$/;

/** A key as 환경 설정 shows it: P, 1, Esc, or 없음 for none. */
export const keyName = (code: string) => (code === 'Escape' ? 'Esc' : code.replace(/^(Key|Digit)/, '') || '없음');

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
  /** The key of each action of KEY_ACTIONS, as KeyboardEvent.code; '' for none. */
  keys: Record<string, string>;
  /** The colors of the pen's list and of the marker's, as #rrggbb, 1 to MAX_COLORS each, in the order the strip shows them. */
  penColors: string[];
  markerColors: string[];
};

export const DEFAULTS: Settings = {
  fileRedirect: true,
  layout: 'continuous',
  side: 'thumbs',
  rememberTools: true,
  tools: null,
  drafts: true,
  saveTo: 'downloads',
  keys: Object.fromEntries(KEY_ACTIONS.map(([action, , key]) => [action, key])),
  penColors: SWATCHES.map(([, hex]) => hex),
  markerColors: SWATCHES.slice(0, 4).map(([, hex]) => hex),
};

export async function loadSettings(): Promise<Settings> {
  const saved: { id: string; value: unknown }[] = await read('settings', (store) => store.getAll()).catch(() => []);
  return { ...DEFAULTS, ...Object.fromEntries(saved.map(({ id, value }) => [id, value])) };
}

export function saveSetting<K extends keyof Settings>(id: K, value: Settings[K]): Promise<void> {
  return write('settings', (store) => store.put({ id, value }));
}
