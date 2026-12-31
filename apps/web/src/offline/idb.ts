/** Small promise helpers for IndexedDB, shared by the stores in this folder. */

export function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB failed'));
  });
}

/** Resolves when the transaction is on the device, and rejects if it is not. */
export function done(change: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    change.oncomplete = () => resolve();
    change.onabort = () => reject(change.error ?? new Error('The device did not save'));
    change.onerror = () => reject(change.error ?? new Error('The device did not save'));
  });
}

/** Opens a database, giving it its stores the first time. Another window that wants a newer version may close it. */
export async function openDatabase(
  name: string,
  version: number,
  upgrade: (db: IDBDatabase, from: number, change: IDBTransaction) => void,
): Promise<IDBDatabase> {
  const opening = indexedDB.open(name, version);
  opening.onupgradeneeded = (event) => upgrade(opening.result, event.oldVersion, opening.transaction!);
  const db = await result(opening);
  db.onversionchange = () => db.close();
  return db;
}

/** A write that must be on the disk before the caller goes on: a finished sale, a shift, a parked sale. */
export function strict(db: IDBDatabase, stores: string[]): IDBTransaction {
  return db.transaction(stores, 'readwrite', { durability: 'strict' });
}
