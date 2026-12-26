// The extension's IndexedDB, in this browser only: the recent documents, the
// saved signatures, the changes kept until they are saved, the bookmarks and
// the settings. Every page of the extension opens it through here, so all of
// them ask for the same version.

/** 2 added the signatures; 3 the kept changes, the bookmarks and the settings. */
const VERSION = 3;
const STORES = ['recent', 'signatures', 'drafts', 'bookmarks', 'settings'] as const;
type Store = (typeof STORES)[number];

let db: Promise<IDBDatabase> | undefined;

function store(name: Store, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  db ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('hpv', VERSION);
    request.onupgradeneeded = () => {
      for (const store of STORES) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      db = undefined; // the next one asks again
      reject(request.error);
    };
  });
  return db.then((opened) => opened.transaction(name, mode).objectStore(name));
}

/** The answer to what `ask` asks of store `name`. */
export async function read<T>(name: Store, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const request = ask(await store(name, 'readonly'));
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Settles when what `change` does to store `name` is written. */
export async function write(name: Store, change: (store: IDBObjectStore) => void): Promise<void> {
  const changed = await store(name, 'readwrite');
  change(changed);
  return new Promise((resolve, reject) => {
    changed.transaction.oncomplete = () => resolve();
    // an abort, as when the disk is full, may come without an error
    changed.transaction.onerror = changed.transaction.onabort = () => reject(changed.transaction.error);
  });
}
