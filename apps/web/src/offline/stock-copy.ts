/**
 * The device's copy of stock left (phase 4, task 3), so that "stock left", "Check shelf" and "low"
 * show without internet. Built like the products copy (products-copy.ts):
 *
 * - One IndexedDB database per business, `stock-<business id>`, with the levels by variant and the cursor.
 * - Filled from GET /api/stock?since= page by page, following `more`. Each page and its cursor are
 *   written in one transaction, so a closed app carries on from the last whole page.
 * - Only for people who may see stock (rights.ts, see_stock). A helper gets no copy at all: the
 *   server refuses them outside a shelf check, and nothing held for another person on this device is
 *   shown to them.
 * - A page is saved only if its businessId is the copy's business.
 * - Refreshed when the copy is chosen, when the browser comes back online, after this device's sales
 *   or counts were saved on the server, and when a screen calls refreshStock (after a delivery or a correction).
 *
 * What this device sold and the server has not counted yet is added in sale-store.ts (stockLeft),
 * and stock.ts gives the screens one view of both.
 *
 * The page shape is not in packages/shared yet: StockPage below is what the device expects.
 */
import { can, type Role, type StockLevel } from '@jumlisha/shared';
import { done, openDatabase, result } from './idb';
import { ask } from './server';

/** GET /api/stock?since= → StockPage. Same paging as ProductPage. */
export interface StockPage {
  businessId: string;
  levels: StockLevel[];
  cursor: string;
  more: boolean;
}

interface Copy {
  businessId: string;
  db: IDBDatabase | null;
  ready: Promise<void>;
  levels: Map<string, StockLevel>;
  cursor: string | null;
  /** True once the device or the server gave a whole list. */
  whole: boolean;
  failure: 'offline' | 'not_allowed' | 'server' | null;
  pulling: Promise<void> | null;
  again: boolean;
}

let copy: Copy | null = null;
let version = 0;
const listeners = new Set<() => void>();
const pulledListeners = new Set<(businessId: string) => void>();

function emit(): void {
  version++;
  listeners.forEach((listener) => listener());
}

export function subscribeStockCopy(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Changes each time the copy changes, for useSyncExternalStore. */
export function stockCopyVersion(): number {
  return version;
}

/** Called after each whole pull, for the stock left in sale-store.ts. */
export function onStockPulled(listener: (businessId: string) => void): () => void {
  pulledListeners.add(listener);
  return () => pulledListeners.delete(listener);
}

const PULLED_FROM = 'jumlisha.stockPulledFrom.';

/**
 * When the last whole pull of this business's stock started, by the device clock, or 0. Everything
 * the server saved before then is in the copy.
 */
export function stockPulledFrom(businessId: string): number {
  try {
    return Number(localStorage.getItem(PULLED_FROM + businessId) ?? 0);
  } catch {
    return 0;
  }
}

class OtherBusiness extends Error {}
class Refused extends Error {
  constructor(readonly code: 'not_allowed' | 'server') {
    super(code);
  }
}

async function openDb(businessId: string): Promise<IDBDatabase | null> {
  try {
    return await openDatabase(`stock-${businessId}`, 1, (db) => {
      db.createObjectStore('level', { keyPath: 'variantId' });
      db.createObjectStore('meta');
    });
  } catch {
    return null;
  }
}

async function readDevice(c: Copy): Promise<void> {
  c.db = await openDb(c.businessId);
  if (!c.db) return;
  const read = c.db.transaction(['level', 'meta']);
  const [levels, cursor] = await Promise.all([
    result(read.objectStore('level').getAll() as IDBRequest<StockLevel[]>),
    result(read.objectStore('meta').get('cursor') as IDBRequest<string | undefined>),
  ]);
  if (copy !== c) return;
  // What came from the server while the device was read is newer.
  for (const level of levels) if (!c.levels.has(level.variantId)) c.levels.set(level.variantId, level);
  c.cursor ??= cursor ?? null;
  if (c.cursor !== null) c.whole = true;
  emit();
}

function isPage(body: unknown): body is StockPage {
  const page = body as Partial<StockPage> | undefined;
  return (
    typeof page?.businessId === 'string' && Array.isArray(page.levels) && typeof page.cursor === 'string' && typeof page.more === 'boolean'
  );
}

function isLevel(level: StockLevel): boolean {
  return typeof level?.variantId === 'string' && typeof level.productId === 'string' && Number.isSafeInteger(level.onHand);
}

async function pull(c: Copy): Promise<void> {
  await c.ready;
  const startedAt = Date.now();
  for (;;) {
    const answer = await ask('GET', c.cursor ? `/stock?since=${encodeURIComponent(c.cursor)}` : '/stock', undefined, 20_000);
    if (copy !== c) return;
    if (!answer.answered) throw new Refused('server');
    if (answer.status === 401 || answer.status === 403) throw new Refused('not_allowed');
    if (answer.status !== 200 || !isPage(answer.body)) throw new Refused('server');
    const page = answer.body;
    if (page.businessId !== c.businessId) throw new OtherBusiness();
    const levels = page.levels.filter(isLevel).map(
      (level): StockLevel => ({
        variantId: level.variantId,
        productId: level.productId,
        onHand: level.onHand,
        checkShelf: Boolean(level.checkShelf),
        isLow: Boolean(level.isLow),
      }),
    );
    if (c.db) {
      const write = c.db.transaction(['level', 'meta'], 'readwrite');
      const saved = done(write);
      const store = write.objectStore('level');
      levels.forEach((level) => store.put(level));
      write.objectStore('meta').put(page.cursor, 'cursor');
      await saved;
    }
    if (copy !== c) return;
    levels.forEach((level) => c.levels.set(level.variantId, level));
    c.cursor = page.cursor;
    if (!page.more) break;
  }
  c.whole = true;
  c.failure = null;
  try {
    localStorage.setItem(PULLED_FROM + c.businessId, String(startedAt));
  } catch {
    // Without it, stock left counts this device's sent sales until the next pull.
  }
  emit();
  pulledListeners.forEach((listener) => listener(c.businessId));
}

function refresh(c: Copy): Promise<void> {
  if (c.pulling) {
    c.again = true;
    return c.pulling;
  }
  c.pulling = (async () => {
    try {
      let tries = 0;
      do {
        c.again = false;
        try {
          await pull(c);
        } catch (error) {
          if (!(error instanceof OtherBusiness) || ++tries > 1) throw error;
          // The session is changing business: start over once.
          c.cursor = null;
          c.again = true;
        }
      } while (c.again && copy === c);
    } catch (error) {
      if (copy === c) {
        c.failure = error instanceof Refused ? (error.code === 'not_allowed' ? 'not_allowed' : 'offline') : 'server';
        emit();
      }
    } finally {
      c.pulling = null;
    }
  })();
  return c.pulling;
}

/**
 * Chooses whose stock the device holds in memory: the session's business, only when the person may
 * see stock. Call it whenever the session changes; chooseSaleStore calls it. Idempotent.
 */
export function chooseStockCopy(businessId: string | null, roles: readonly Role[]): void {
  const wanted = businessId !== null && can(roles, 'see_stock') ? businessId : null;
  if (copy?.businessId === wanted) return;
  const old = copy;
  copy = null;
  old?.db?.close();
  if (wanted !== null) {
    const c: Copy = {
      businessId: wanted, db: null, ready: Promise.resolve(), levels: new Map(), cursor: null, whole: false, failure: null, pulling: null, again: false,
    };
    copy = c;
    c.ready = readDevice(c).catch(() => undefined);
    void refresh(c);
  }
  emit();
}

/** Asks the server what changed: after a delivery, a correction or an accepted count. Never throws. */
export function refreshStock(): Promise<void> {
  return copy ? refresh(copy) : Promise.resolve();
}

/** The level the server last gave for a variant, or undefined. Never for a business other than the session's. */
export function levelOnDevice(businessId: string, variantId: string): StockLevel | undefined {
  return copy?.businessId === businessId ? copy.levels.get(variantId) : undefined;
}

/** Every level held for this business, or undefined when there is no copy (a helper, or no business). */
export function levelsOnDevice(businessId: string): ReadonlyMap<string, StockLevel> | undefined {
  return copy?.businessId === businessId ? copy.levels : undefined;
}

export interface StockCopyState {
  /** A copy exists for this person (they may see stock). */
  held: boolean;
  /** The device or the server gave a whole list. */
  whole: boolean;
  /** Why the last refresh failed, or null. */
  failure: 'offline' | 'not_allowed' | 'server' | null;
}

export function stockCopyState(businessId: string | null): StockCopyState {
  const mine = copy !== null && copy.businessId === businessId;
  return { held: mine, whole: mine && copy!.whole, failure: mine ? copy!.failure : null };
}

if (typeof window !== 'undefined') {
  addEventListener('online', () => {
    if (copy) void refresh(copy);
  });
}
