// The settings of 환경 설정 (S31), kept in this browser's IndexedDB. The
// viewer, the popup and the background read them through here; a setting
// never changed has its default. 웹 PDF 자동으로 열기 is no setting here: it is
// on while the extension may read every site (webAutoOn in source.ts).
import { read, write } from './db.ts';

/** The markup tools as last set: each tool's swatch, the shape, each pen tool's width and opacity, and how the eraser erases. */
export type Tools = {
  colors: Record<string, number>;
  shape: string;
  pens: Record<string, { width: number; opacity: number }>;
  part: boolean;
};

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
};

export const DEFAULTS: Settings = {
  fileRedirect: true,
  layout: 'continuous',
  side: 'thumbs',
  rememberTools: true,
  tools: null,
  drafts: true,
  saveTo: 'downloads',
};

export async function loadSettings(): Promise<Settings> {
  const saved: { id: string; value: unknown }[] = await read('settings', (store) => store.getAll()).catch(() => []);
  return { ...DEFAULTS, ...Object.fromEntries(saved.map(({ id, value }) => [id, value])) };
}

export function saveSetting<K extends keyof Settings>(id: K, value: Settings[K]): Promise<void> {
  return write('settings', (store) => store.put({ id, value }));
}
