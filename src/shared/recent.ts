// Recently opened documents for the empty viewer and the toolbar popup
// (mockup S27, S30), kept in this browser's IndexedDB only. A PDF opened by
// address is kept by its address; one picked or dropped, by its file handle,
// which needs the user's leave again before the file can be read. `locked`
// marks a document that asks for a password to open; the password itself is
// never kept.

import { read, write } from './db.ts';

export type Recent = { id: string; name: string; openedAt: number; url?: string; handle?: FileSystemFileHandle; locked?: boolean };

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

/**
 * Puts a document first in the list; the same address or file moves up
 * instead of coming twice, keeping what it had: the file a document opened
 * by its address was saved to (S19) stays with it.
 */
export async function remember(doc: Pick<Recent, 'name' | 'url' | 'handle' | 'locked'>): Promise<void> {
  const list = await recentList();
  const { url, handle } = doc;
  let same: Recent | undefined;
  if (url) same = list.find((old) => old.url === url);
  else if (handle) same = list[(await Promise.all(list.map((old) => old.handle?.isSameEntry(handle).catch(() => false)))).indexOf(true)];
  await write('recent', (recent) => {
    recent.put({ ...same, ...doc, id: same?.id ?? crypto.randomUUID(), openedAt: Date.now() } satisfies Recent);
    for (const old of list.filter((r) => r !== same).slice(KEEP - 1)) recent.delete(old.id);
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
