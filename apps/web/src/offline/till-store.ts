/** What a till keeps on the device. A sale is saved here before anything else happens. */

export interface Sale {
  id: string;
  till: string;
  number: number;
  total: number;
  deviceTime: string;
}

/** 'later' means the server did not clearly answer. The same sale is sent again. */
export type Answer = 'saved' | 'refused' | 'later';

interface Waiting {
  position: number;
  sale: Sale;
}

function done(change: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    change.oncomplete = () => resolve();
    change.onabort = () => reject(change.error ?? new Error('The device did not save'));
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class TillStore {
  private constructor(
    private readonly db: IDBDatabase,
    private readonly till: string,
  ) {}

  static async open(till: string): Promise<TillStore> {
    const opening = indexedDB.open(`till-${till}`, 1);
    opening.onupgradeneeded = () => {
      const db = opening.result;
      db.createObjectStore('sale', { keyPath: 'id' }).createIndex('number', 'number', { unique: true });
      db.createObjectStore('waiting', { keyPath: 'position', autoIncrement: true });
      db.createObjectStore('refused', { keyPath: 'position' });
    };
    return new TillStore(await result(opening), till);
  }

  /** Resolves only when the sale, its number and its place in the waiting list are all on the device. */
  async save(total: number): Promise<Sale> {
    const change = this.db.transaction(['sale', 'waiting'], 'readwrite', { durability: 'strict' });
    const saved = done(change);
    const sales = change.objectStore('sale');
    const last = await result(sales.index('number').openKeyCursor(null, 'prev'));
    const sale: Sale = {
      id: crypto.randomUUID(),
      till: this.till,
      number: last ? Number(last.key) + 1 : 1,
      total,
      deviceTime: new Date().toISOString(),
    };
    sales.add(sale);
    change.objectStore('waiting').add({ sale });
    await saved;
    return sale;
  }

  async count(store: 'sale' | 'waiting' | 'refused'): Promise<number> {
    return result(this.db.transaction(store).objectStore(store).count());
  }

  /**
   * Sends waiting sales one by one, oldest first. Stops at the first unclear answer, so order is kept.
   * A refused sale is set aside for the owner, and the rest carry on. Two open windows never send together.
   */
  async sendWaiting(send: (sale: Sale) => Promise<Answer>): Promise<void> {
    await navigator.locks.request(`send-${this.till}`, { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      for (;;) {
        const cursor = await result(this.db.transaction('waiting').objectStore('waiting').openCursor());
        if (!cursor) return;
        const next = cursor.value as Waiting;
        const answer = await send(next.sale);
        if (answer === 'later') return;
        const change = this.db.transaction(['waiting', 'refused'], 'readwrite', { durability: 'strict' });
        const saved = done(change);
        if (answer === 'refused') change.objectStore('refused').add(next);
        change.objectStore('waiting').delete(next.position);
        await saved;
      }
    });
  }
}
