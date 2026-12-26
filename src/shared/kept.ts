// What this browser keeps for a document, found by the fingerprint of its
// file: the changes not saved yet (임시 보관) and the bookmarks (S4). Both are
// in the extension's IndexedDB only; passwords are never kept.
import { read, write } from './db.ts';
import { sameFile, type Source } from './recent.ts';

/** The SHA-256 of a file's bytes, in hex. */
export async function fingerprint(data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The document as it was when last kept, saved with the passwords of its file
 * (DESIGN 「저장 전 변경의 임시 보관」). `id` starts with the fingerprint of the
 * file it was opened from, and ends with the window that kept it; `url` and
 * `handle` tell where that file is.
 */
export type Draft = Source & { id: string; name: string; keptAt: number; size: number; data: ArrayBuffer; pages?: DraftPages };

/** The fingerprint of the file `draft` was opened from. */
export const fileOf = ({ id }: Pick<Draft, 'id'>): string => id.split(' ')[0];

/**
 * How the pages of a kept document go with those of its file, whose numbers
 * its bookmarks are kept by: for each page the one of the file it was, -1 for
 * one put in since; how many the file has; and the bookmarks of pages put in.
 */
export type DraftPages = { from: number[]; count: number; added: Bookmark[] };

/**
 * What a window closed since kept last of the file `name` from `source`, whose
 * fingerprint is `file`: of its content as it is now, or else of what it held
 * before another window or program changed it. Files whose places cannot be
 * compared go by their names. A copy of the same content with another name comes last.
 */
export async function draftOf(file: string, name: string, source: Source): Promise<Draft | undefined> {
  const ids = (await read('drafts', (store) => store.getAllKeys())) as string[];
  // a window holds a lock of its name as long as it is open (keeper.ts)
  const open = new Set((await navigator.locks.query()).held?.map((lock) => lock.name));
  const drafts: { draft: Draft; rank: number }[] = [];
  for (const id of ids.filter((id) => !open.has(id.split(' ')[1]))) {
    const draft: Draft | undefined = await read('drafts', (store) => store.get(id));
    if (!draft) continue;
    const same = (await sameFile(draft, source)) ?? draft.name === name;
    if (fileOf(draft) === file) drafts.push({ draft, rank: same ? 0 : 2 });
    else if (same) drafts.push({ draft, rank: 1 });
  }
  return drafts.sort((a, b) => a.rank - b.rank || b.draft.keptAt - a.draft.keptAt)[0]?.draft;
}
export const draftList = (): Promise<Draft[]> => read('drafts', (store) => store.getAll());
export const keepDraft = (draft: Draft): Promise<void> => write('drafts', (store) => store.put(draft));
/** Deletes what was kept at `keptAt`, not what its window kept since. */
export const dropDraft = (id: string, keptAt: number): Promise<void> =>
  write('drafts', (store) => {
    const kept: IDBRequest<Draft | undefined> = store.get(id);
    kept.onsuccess = () => {
      if (kept.result?.keptAt === keptAt) store.delete(id);
    };
  });

/** A bookmark: a page, counted from 0, and its name. */
export type Bookmark = { page: number; title: string };
export type Bookmarks = { id: string; name: string; marks: Bookmark[] };

export async function bookmarksOf(id: string): Promise<Bookmark[]> {
  const kept: Bookmarks | undefined = await read('bookmarks', (store) => store.get(id));
  return kept?.marks ?? [];
}

export const bookmarkList = (): Promise<Bookmarks[]> => read('bookmarks', (store) => store.getAll());

/** Keeps the bookmarks of a document; none deletes its entry. */
export const keepBookmarks = (id: string, name: string, marks: Bookmark[]): Promise<void> =>
  write('bookmarks', (store) => (marks.length ? store.put({ id, name, marks } satisfies Bookmarks) : store.delete(id)));

/**
 * Keeps `marks` as the bookmarks of the file `id` in place of `was`, which
 * the store held before, together with what another window with the same file
 * changed meanwhile. Gives what the store holds then.
 */
export async function mergeBookmarks(id: string, name: string, was: Bookmark[], marks: Bookmark[]): Promise<Bookmark[]> {
  let merged = marks;
  await write('bookmarks', (store) => {
    const kept: IDBRequest<Bookmarks | undefined> = store.get(id);
    kept.onsuccess = () => {
      merged = mergeMarks(was, marks, kept.result?.marks ?? was); // an entry gone, as after a save in another window, tells nothing
      if (merged.length) store.put({ id, name, marks: merged } satisfies Bookmarks);
      else store.delete(id);
    };
  });
  return merged;
}

/** `mine` and `theirs`, each made from `was`: what either added, renamed or took away counts, and mine where both renamed. */
export function mergeMarks(was: Bookmark[], mine: Bookmark[], theirs: Bookmark[]): Bookmark[] {
  const titles = (marks: Bookmark[]) => new Map(marks.map(({ page, title }) => [page, title]));
  const [before, own, other] = [titles(was), titles(mine), titles(theirs)];
  return [
    ...mine.flatMap(({ page, title }) => {
      if (title !== before.get(page)) return [{ page, title }]; // added or renamed here
      const now = other.get(page);
      return now === undefined ? [] : [{ page, title: now }];
    }),
    ...theirs.filter(({ page }) => !own.has(page) && !before.has(page)),
  ];
}
