/**
 * The device's copy of products (phase 2, decision 6), so that finding and scanning work without internet.
 *
 * - One IndexedDB database per business, `products-<business id>`. Only the copy of the business chosen
 *   in the session is ever held in memory, and the hook returns nothing while the copy in memory belongs
 *   to another business. Signing out or changing business can therefore never show another business's products.
 * - Filled from GET /api/products?since= page by page, following `more`. Each page and its cursor are
 *   written in one transaction, so a closed app carries on from the last whole page.
 * - Refreshed when the copy opens (the app opens or the business changes), when the browser comes back
 *   online, and after a product is added or changed on this device (keepProduct).
 * - Cost is never kept on the device. The server leaves it out for people who may not see it, and the
 *   device is shared by people with different rights. Screens that show cost read the product from the server.
 * - A page is saved only if its businessId is the copy's business. Otherwise it is dropped and the pull
 *   starts over once; the session is then changing business, and chooseProductCopy follows it.
 * - Categories are kept the same way (whole list from GET /api/categories, in the same database), refreshed
 *   on open, when back online, after a product is kept, and when a screen calls load after a change.
 * - The search index is built in memory each time the list changes, not on each letter (product-search.ts).
 */
import type { BarcodeFound, Category, Product, Variant } from '@jumlisha/shared';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { api, ApiFailure, asFailure } from '../screens/api';
import { useSession } from '../screens/session';
import { barcodeIn, indexOf } from './product-search';
import { askLastingStorage } from './storage';

export { hasBarcode, searchProducts } from './product-search';

interface Copy {
  businessId: string;
  /** Null when this browser gives no IndexedDB (some private windows): the copy lives in memory only. */
  db: IDBDatabase | null;
  /** Resolves when what the device holds has been read. */
  ready: Promise<void>;
  byId: Map<string, Product>;
  /** Null until the first page came. */
  cursor: string | null;
  /** By name. Undefined until the device or the server gave a whole list. */
  list: Product[] | undefined;
  failure: ApiFailure | null;
  pulling: Promise<void> | null;
  /** A refresh was asked for while one ran: run once more after it. */
  again: boolean;
  /** In position order. Undefined until the device or the server gave them. */
  categories: Category[] | undefined;
  categoriesFailure: ApiFailure | null;
  categoriesPulling: Promise<void> | null;
}

/** The server answered for another business than the copy's. */
class OtherBusiness extends Error {}

interface Snapshot {
  businessId: string | null;
  products: Product[] | undefined;
  failure: ApiFailure | null;
  categories: Category[] | undefined;
  categoriesFailure: ApiFailure | null;
}

let copy: Copy | null = null;
const EMPTY: Snapshot = { businessId: null, products: undefined, failure: null, categories: undefined, categoriesFailure: null };
let snapshot: Snapshot = EMPTY;
const listeners = new Set<() => void>();
const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function emit(): void {
  snapshot = copy
    ? { businessId: copy.businessId, products: copy.list, failure: copy.failure, categories: copy.categories, categoriesFailure: copy.categoriesFailure }
    : EMPTY;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ---- IndexedDB ----

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB failed'));
  });
}

function done(change: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    change.oncomplete = () => resolve();
    change.onabort = () => reject(change.error ?? new Error('The device did not save'));
    change.onerror = () => reject(change.error ?? new Error('The device did not save'));
  });
}

async function openDb(businessId: string): Promise<IDBDatabase | null> {
  try {
    const opening = indexedDB.open(`products-${businessId}`, 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore('product', { keyPath: 'id' });
      opening.result.createObjectStore('meta');
    };
    const db = await result(opening);
    // Another window wants a newer version: let it.
    db.onversionchange = () => db.close();
    return db;
  } catch {
    return null;
  }
}

async function write(c: Copy, products: Product[], removed: string[], cursor?: string): Promise<void> {
  if (!c.db) return;
  const change = c.db.transaction(['product', 'meta'], 'readwrite');
  const saved = done(change);
  const store = change.objectStore('product');
  products.forEach((product) => store.put(product));
  removed.forEach((id) => store.delete(id));
  if (cursor !== undefined) change.objectStore('meta').put(cursor, 'cursor');
  await saved;
}

async function readDevice(c: Copy): Promise<void> {
  c.db = await openDb(c.businessId);
  if (!c.db) return;
  const change = c.db.transaction(['product', 'meta']);
  const [products, cursor, categories] = await Promise.all([
    result(change.objectStore('product').getAll() as IDBRequest<Product[]>),
    result(change.objectStore('meta').get('cursor') as IDBRequest<string | undefined>),
    result(change.objectStore('meta').get('categories') as IDBRequest<Category[] | undefined>),
  ]);
  if (copy !== c) {
    c.db.close();
    return;
  }
  products.forEach((product) => c.byId.set(product.id, product));
  c.cursor = cursor ?? null;
  // What came from the server while the device was read is newer.
  if (categories && !c.categories) c.categories = categories;
  if (c.cursor !== null) setList(c);
  else emit();
}

// ---- The copy ----

/**
 * Only what the till needs. Cost stays on the server. Stock left is kept when the server gave it
 * (only to people who may see stock); screens show it only to them.
 */
function withoutCost(product: Product): Product {
  const variants = product.variants.map(
    (variant): Variant => ({
      id: variant.id,
      optionValues: variant.optionValues,
      price: variant.price,
      barcodes: variant.barcodes,
      units: variant.units,
      ...(variant.stockOnHand !== undefined ? { stockOnHand: variant.stockOnHand, checkShelf: variant.checkShelf ?? false } : {}),
    }),
  );
  return { ...product, variants };
}

/** True when `incoming` is not older than what the copy holds. The latest change by server time wins. */
function isNewer(c: Copy, incoming: Product): boolean {
  const held = c.byId.get(incoming.id);
  return !held || Date.parse(incoming.updatedAt) >= Date.parse(held.updatedAt);
}

function setList(c: Copy): void {
  c.list = [...c.byId.values()].sort((a, b) => byName.compare(a.name, b.name));
  indexOf(c.list);
  if (copy === c) emit();
}

const PULLED_FROM = 'jumlisha.pulledFrom.';

/**
 * When the last whole pull of this business's copy started, by the device clock, or 0. Everything the
 * server had saved before then is in the copy, so a sale it confirmed before then is in its stock left.
 */
export function copyPulledFrom(businessId: string): number {
  try {
    return Number(localStorage.getItem(PULLED_FROM + businessId) ?? 0);
  } catch {
    return 0;
  }
}

const pulledListeners = new Set<(businessId: string) => void>();

/** Called after each whole pull of a copy. For the stock left in sale-store.ts. */
export function onCopyPulled(listener: (businessId: string) => void): () => void {
  pulledListeners.add(listener);
  return () => pulledListeners.delete(listener);
}

async function pull(c: Copy): Promise<void> {
  await c.ready;
  const startedAt = Date.now();
  for (;;) {
    const page = await api.productPage(c.cursor ?? undefined);
    if (copy !== c) return;
    if (page.businessId !== c.businessId) throw new OtherBusiness();
    const products = page.products.map(withoutCost).filter((product) => isNewer(c, product));
    // On the device first, with its cursor, then in memory.
    await write(c, products, page.removed, page.cursor);
    if (copy !== c) return;
    products.forEach((product) => c.byId.set(product.id, product));
    page.removed.forEach((id) => c.byId.delete(id));
    c.cursor = page.cursor;
    if (!page.more) break;
  }
  c.failure = null;
  try {
    localStorage.setItem(PULLED_FROM + c.businessId, String(startedAt));
  } catch {
    // Without it, stock left counts this device's sent sales until the next pull.
  }
  setList(c);
  pulledListeners.forEach((listener) => listener(c.businessId));
}

/** Asks the server what changed, for example after this device's sales were saved there. Never throws. */
export function refreshProductCopy(): void {
  if (copy) quietly(refresh(copy));
}

/** Asks the server for what changed. Two asks at once become one ask, then one more. */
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
          // Dropped, nothing saved. Start over once; a second time it is a fault.
          if (!(error instanceof OtherBusiness) || ++tries > 1) throw error;
          c.again = true;
        }
      } while (c.again && copy === c);
    } catch (error) {
      if (copy === c) {
        c.failure = asFailure(error);
        emit();
      }
      throw error;
    } finally {
      c.pulling = null;
    }
  })();
  return c.pulling;
}

/** Asks the server for the categories, and keeps them on the device. */
function refreshCategories(c: Copy): Promise<void> {
  c.categoriesPulling ??= (async () => {
    try {
      const categories = [...(await api.categories())].sort((a, b) => a.position - b.position);
      if (copy !== c) return;
      c.categories = categories;
      c.categoriesFailure = null;
      emit();
      await c.ready;
      if (c.db && copy === c) {
        const change = c.db.transaction('meta', 'readwrite');
        const saved = done(change);
        change.objectStore('meta').put(categories, 'categories');
        await saved;
      }
    } catch (error) {
      if (copy === c) {
        c.categoriesFailure = asFailure(error);
        emit();
      }
      throw error;
    } finally {
      c.categoriesPulling = null;
    }
  })();
  return c.categoriesPulling;
}

const quietly = (work: Promise<void>) => void work.catch(() => undefined);


/**
 * Chooses whose products the device holds in memory: the session's current business, or null when
 * nobody is signed in or no business is chosen. Call it whenever the session changes. Idempotent.
 */
export function chooseProductCopy(businessId: string | null): void {
  if (copy?.businessId === businessId) return;
  const old = copy;
  copy = null;
  old?.db?.close();
  if (businessId !== null) {
    const c: Copy = {
      businessId,
      db: null,
      ready: Promise.resolve(),
      byId: new Map(),
      cursor: null,
      list: undefined,
      failure: null,
      pulling: null,
      again: false,
      categories: undefined,
      categoriesFailure: null,
      categoriesPulling: null,
    };
    copy = c;
    c.ready = readDevice(c).catch(() => undefined);
    void askLastingStorage();
    quietly(refresh(c));
    quietly(refreshCategories(c));
  }
  emit();
}

if (typeof window !== 'undefined') {
  addEventListener('online', () => {
    if (copy) {
      quietly(refresh(copy));
      quietly(refreshCategories(copy));
    }
  });
}

/** Every product of the business, by name, read from the server into the copy. Throws ApiFailure. */
export async function loadAllProducts(): Promise<Product[]> {
  const c = copy;
  if (!c) throw new ApiFailure('not_signed_in', 0);
  await refresh(c);
  return c.list ?? [];
}

/** Puts a product just saved or read into the copy at once, then asks the server what else changed. */
export function keepProduct(product: Product): void {
  const c = copy;
  if (!c) return;
  const kept = withoutCost(product);
  const held = c.byId.get(kept.id);
  if (held?.updatedAt === kept.updatedAt || !isNewer(c, kept)) return;
  c.byId.set(kept.id, kept);
  setList(c);
  quietly(c.ready.then(() => write(c, [kept], [])));
  quietly(refresh(c));
  // A category's product count may have changed.
  quietly(refreshCategories(c));
}

/** The products of the session's business, from the device first and the server after. Same shape as before. */
export function useProducts() {
  const { me } = useSession();
  const businessId = me?.current?.id ?? null;
  useEffect(() => chooseProductCopy(businessId), [businessId]);
  const seen = useSyncExternalStore(subscribe, () => snapshot);
  const mine = businessId !== null && seen.businessId === businessId;
  const load = useCallback(async () => {
    if (copy) await refresh(copy).catch(() => undefined);
  }, []);
  return { products: mine ? seen.products : undefined, failure: mine ? seen.failure : null, load };
}

/** The categories of the session's business, in position order, from the device first. Same shape as before. */
export function useCategories() {
  const { me } = useSession();
  const businessId = me?.current?.id ?? null;
  useEffect(() => chooseProductCopy(businessId), [businessId]);
  const seen = useSyncExternalStore(subscribe, () => snapshot);
  const mine = businessId !== null && seen.businessId === businessId;
  const load = useCallback(async () => {
    if (copy) await refreshCategories(copy).catch(() => undefined);
  }, []);
  return { categories: mine ? seen.categories : undefined, failure: mine ? seen.categoriesFailure : null, load };
}

/** Who has this barcode, or null when nobody does. Looks on the device first. `code` as readBarcode returns it. Throws ApiFailure. */
export async function findBarcode(code: string): Promise<BarcodeFound | null> {
  const c = copy;
  if (c) {
    await c.ready;
    const here = c.list ? barcodeIn(c.list, code) : null;
    if (here) return here;
  }
  try {
    const there = await api.barcode(code);
    // The server knows a code the device does not: the copy is behind.
    if (c && copy === c) quietly(refresh(c));
    return there;
  } catch (error) {
    if (error instanceof ApiFailure && error.code === 'not_found') return null;
    throw error;
  }
}

/** For Sell in phase 3: the product, variant and unit with this code, without waiting. Null when the device does not know it. */
export function findOnDevice(code: string): { product: Product; variant: Variant; unitId: string | null } | null {
  const list = copy?.list;
  const found = list ? barcodeIn(list, code) : null;
  const product = found ? copy?.byId.get(found.productId) : undefined;
  const variant = product?.variants.find((one) => one.id === found?.variantId);
  return found && product && variant ? { product, variant, unitId: found.unitId } : null;
}

/** One product from the copy, or undefined. */
export function productOnDevice(id: string): Product | undefined {
  return copy?.byId.get(id);
}

/** Every product of the copy by name, or undefined until the device or the server gave a whole list. Never another business's. */
export function productsOnDevice(businessId: string): Product[] | undefined {
  return copy?.businessId === businessId ? copy.list : undefined;
}
