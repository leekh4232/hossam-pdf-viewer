// Recently opened documents for the empty viewer and the toolbar popup
// (mockup S27, S30), kept in this browser's IndexedDB only. A PDF opened by
// address is kept by its address; one picked or dropped, by its file handle,
// which needs the user's leave again before the file can be read. `locked`
// marks a document that asks for a password to open; the password itself is
// never kept. `place` is where the document was being read, so it opens there
// again (읽던 쪽).

import { read, write } from './db.ts';

/**
 * Where a document is being read: the page in the middle of the view and how
 * far down it the middle is, from 0 at its top to 1 at its bottom, and the
 * zoom: fit to the width or to the page, or a zoom of its own (`zoom`, 1 for 100%).
 */
export type Place = { page: number; within: number; fit: 'width' | 'page' | 'none'; zoom: number };
export type Recent = { id: string; name: string; openedAt: number; url?: string; handle?: FileSystemFileHandle; locked?: boolean; place?: Place };
/** Where a document came from, kept in the list so it can be opened again. */
export type Source = Pick<Recent, 'url' | 'handle'>;

/** Documents kept; older ones are dropped. */
const KEEP = 20;

/** The documents, the one opened last first. */
export async function recentList(): Promise<Recent[]> {
  const all: Recent[] = await read('recent', (recent) => recent.getAll());
  return all.sort((a, b) => b.openedAt - a.openedAt);
}

export async function recentById(id: string): Promise<Recent | undefined> {
  return read('recent', (recent) => recent.get(id));
}

/** Whether two documents come from the same file; null when one has no address or handle to compare with the other's. */
export async function sameFile(a: Source, b: Source): Promise<boolean | null> {
  if (a.url && b.url) return a.url === b.url;
  if (a.handle && b.handle) return a.handle.isSameEntry(b.handle).catch(() => null);
  return null;
}

/** The entry in `list` of the same address as `source`, or else of the same file. */
async function sameIn(list: Recent[], { url, handle }: Source): Promise<Recent | undefined> {
  if (url) return list.find((old) => old.url === url);
  if (handle) return list[(await Promise.all(list.map((old) => old.handle?.isSameEntry(handle).catch(() => false)))).indexOf(true)];
}

/** The entry of the document from `source`, undefined when the list has none. */
export async function recentOf(source: Source): Promise<Recent | undefined> {
  return sameIn(await recentList(), source);
}

/**
 * Puts a document first in the list and gives the id of its entry; the same
 * address or file moves up instead of coming twice, keeping what it had: the
 * file a document opened by its address was saved to (S19) stays with it, and
 * so does where it was being read.
 */
export async function remember(doc: Pick<Recent, 'name' | 'url' | 'handle' | 'locked'>): Promise<string> {
  const list = await recentList();
  const same = await sameIn(list, doc);
  const id = same?.id ?? crypto.randomUUID();
  await write('recent', (recent) => {
    recent.put({ ...same, ...doc, id, openedAt: Date.now() } satisfies Recent);
    for (const old of list.filter((r) => r !== same).slice(KEEP - 1)) recent.delete(old.id);
  });
  return id;
}

/** Keeps where the document of entry `id` is being read; an entry dropped from the list meanwhile stays dropped. */
export function keepPlace(id: string, place: Place): Promise<void> {
  return write('recent', (recent) => {
    const entry = recent.get(id);
    entry.onsuccess = () => {
      if (entry.result) recent.put({ ...entry.result, place });
    };
  });
}

/** When a document was opened, as the lists show it: 오늘, 어제, 12월 15일, 2025년 12월 15일. */
export function whenLabel(time: number, now: number): string {
  const day = new Date(time);
  const today = new Date(now);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(today) - midnight(day)) / 86_400_000);
  if (days <= 0) return '오늘';
  if (days === 1) return '어제';
  const date = `${day.getMonth() + 1}월 ${day.getDate()}일`;
  return day.getFullYear() === today.getFullYear() ? date : `${day.getFullYear()}년 ${date}`;
}
