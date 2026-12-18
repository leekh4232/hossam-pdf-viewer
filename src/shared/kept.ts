// What this browser keeps for a document, found by the fingerprint of its
// file: the changes not saved yet (임시 보관) and the bookmarks (S4). Both are
// in the extension's IndexedDB only; passwords are never kept.
import { read, write } from './db.ts';

/** The SHA-256 of a file's bytes, in hex. */
export async function fingerprint(data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The document as it was when last kept, saved with the passwords of its file
 * (DESIGN 「저장 전 변경의 임시 보관」), under the fingerprint of the file it
 * was opened from.
 */
export type Draft = { id: string; name: string; keptAt: number; size: number; data: ArrayBuffer };

export const draftOf = (id: string): Promise<Draft | undefined> => read('drafts', (store) => store.get(id));
export const draftList = (): Promise<Draft[]> => read('drafts', (store) => store.getAll());
export const keepDraft = (draft: Draft): Promise<void> => write('drafts', (store) => store.put(draft));
export const dropDraft = (id: string): Promise<void> => write('drafts', (store) => store.delete(id));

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
