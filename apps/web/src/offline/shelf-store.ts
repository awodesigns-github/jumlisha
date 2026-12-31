/**
 * Shelf checks on the device (phase 4, decisions 1 and 4; B1). They work without internet:
 *
 * - checkItem (a known item: right, or price_different with the price seen) and checkNewItem (an
 *   unknown item: name and price seen) save on the device first, with an entry in the same waiting
 *   list as sales, sent in order as POST /api/shelf-checks.
 * - The server's answer (checkedBefore: who checked it before, and when) is kept with the check.
 *   whenSent waits a few seconds for it, so an online screen can say "Checked by … at …" at once.
 * - What this device checked is kept per shelf (a shelf is a category): checksOnDevice.
 * - shelfSummary asks GET /api/shelf-checks?categoryId= when online, and adds what this device has
 *   not sent yet. Offline it is made from this device's checks and the products copy, and says so.
 * - A price a helper sees is only a suggestion; the server keeps it for the owner.
 * - Onboarding helper, stock keeper, manager or owner (the same people as add_products). An onboarding
 *   helper whose end date has passed is refused, also offline: ShelfError 'not_allowed' with `ended`
 *   true (offline-sign-in.ts keeps the end date; a clock set back does not extend it).
 */
import { can, readBarcode, type ShelfCheck, type ShelfCheckSaved, type ShelfSummary } from '@jumlisha/shared';
import { done, result, strict } from './idb';
import { accessEnded } from './offline-sign-in';
import { productsOnDevice } from './products-copy';
import { deviceWork, onSent, queued, SaleStoreError, type DeviceWork, type Waiting } from './sale-store';
import { ask } from './server';

export interface ShelfCheckOnDevice {
  id: string;
  check: ShelfCheck;
  personId: string;
  /** When the server confirmed it, or null while it waits (or was refused). */
  sentAt: string | null;
  /** From the server's answer: undefined until sent, null when nobody checked it before. */
  checkedBefore?: ShelfCheckSaved['checkedBefore'];
  /** The server's reason when it refused the check, else null. */
  refused: string | null;
}

export type ShelfErrorCode = 'no_business' | 'no_storage' | 'not_allowed' | 'price_not_whole' | 'name_missing' | 'barcode_invalid' | 'item_missing';

export class ShelfError extends Error {
  constructor(
    readonly code: ShelfErrorCode,
    /** With 'not_allowed': the onboarding helper's time is over (show "Your time as a helper has ended"). */
    readonly ended = false,
  ) {
    super(ended ? 'helper_ended' : code);
  }
}

const NAME_MAX = 120;

async function work(): Promise<DeviceWork> {
  let w: DeviceWork;
  try {
    w = await deviceWork();
  } catch (error) {
    if (error instanceof SaleStoreError && (error.code === 'no_business' || error.code === 'no_storage')) throw new ShelfError(error.code);
    throw error;
  }
  if (!can(w.roles, 'check_shelves')) throw new ShelfError('not_allowed');
  if (await accessEnded(w.businessId, w.personId)) throw new ShelfError('not_allowed', true);
  return w;
}

function wholePrice(price: number): number {
  if (!Number.isSafeInteger(price) || price <= 0) throw new ShelfError('price_not_whole');
  return price;
}

function barcodeOf(code: string | null | undefined): string | null {
  if (code === null || code === undefined || code.trim() === '') return null;
  const read = readBarcode(code);
  if (!read) throw new ShelfError('barcode_invalid');
  return read;
}

async function save(check: ShelfCheck): Promise<ShelfCheckOnDevice> {
  const w = await work();
  const kept: ShelfCheckOnDevice = { id: check.id, check, personId: w.personId, sentAt: null, refused: null };
  const write = strict(w.db, ['shelfCheck', 'waiting']);
  const saved = done(write);
  write.objectStore('shelfCheck').add(kept);
  write.objectStore('waiting').add({ kind: 'shelfCheck', id: check.id, personId: w.personId, body: check } satisfies Waiting);
  await saved;
  queued(w, 1);
  return kept;
}

/**
 * A known item on the shelf. `right`: the price on the shelf is the price in the list. `price_different`:
 * give the price seen, in whole shillings. Works without internet.
 */
export async function checkItem(input: {
  categoryId: string;
  variantId: string;
  /** The code scanned or typed, if any. */
  barcode?: string | null;
  result: 'right' | 'price_different';
  seenPrice?: number | null;
}): Promise<ShelfCheckOnDevice> {
  if (!input.variantId) throw new ShelfError('item_missing');
  const seenPrice = input.result === 'price_different' ? wholePrice(input.seenPrice ?? NaN) : null;
  return save({
    id: crypto.randomUUID(),
    categoryId: input.categoryId,
    variantId: input.variantId,
    barcode: barcodeOf(input.barcode),
    result: input.result,
    seenPrice,
    name: null,
    deviceTime: new Date().toISOString(),
  });
}

/** An item that is not in the list: its name and the price seen. The server adds it as needs_price. Works without internet. */
export async function checkNewItem(input: { categoryId: string; barcode?: string | null; name: string; seenPrice: number }): Promise<ShelfCheckOnDevice> {
  const name = input.name.trim();
  if (!name) throw new ShelfError('name_missing');
  return save({
    id: crypto.randomUUID(),
    categoryId: input.categoryId,
    variantId: null,
    barcode: barcodeOf(input.barcode),
    result: 'new',
    seenPrice: wholePrice(input.seenPrice),
    name: name.slice(0, NAME_MAX),
    deviceTime: new Date().toISOString(),
  });
}

const waiters = new Map<string, ((answer: ShelfCheckSaved | null) => void)[]>();

onSent((sent) => {
  if (sent.kind !== 'shelfCheck') return;
  const answer = sent.refused ? null : ((sent.answer as ShelfCheckSaved | undefined) ?? null);
  waiters.get(sent.id)?.forEach((resolve) => resolve(answer));
  waiters.delete(sent.id);
});

/**
 * The server's answer for a check, when it comes within `waitMs`: { checkedBefore } to show "Checked
 * by … at …". Null when it was not sent in time (offline) or was refused; the check is still kept and sent later.
 */
export async function whenSent(checkId: string, waitMs = 4_000): Promise<ShelfCheckSaved | null> {
  const w = await work();
  const answer = new Promise<ShelfCheckSaved | null>((resolve) => {
    const list = waiters.get(checkId) ?? [];
    list.push(resolve);
    waiters.set(checkId, list);
    setTimeout(() => resolve(null), waitMs);
  });
  const kept = await result(w.db.transaction('shelfCheck').objectStore('shelfCheck').get(checkId) as IDBRequest<ShelfCheckOnDevice | undefined>);
  if (kept?.sentAt) return { checkedBefore: kept.checkedBefore ?? null };
  if (kept?.refused) return null;
  return answer;
}

/** Every check made on this device for this shelf, by anyone, newest first. */
export async function checksOnDevice(categoryId: string): Promise<ShelfCheckOnDevice[]> {
  const w = await work();
  const checks = await result(
    w.db.transaction('shelfCheck').objectStore('shelfCheck').index('category').getAll(categoryId) as IDBRequest<ShelfCheckOnDevice[]>,
  );
  return checks.sort((a, b) => b.check.deviceTime.localeCompare(a.check.deviceTime));
}

/** The latest check of this item on this device, or null: "You checked this at …" without internet. */
export async function checkedHere(categoryId: string, variantId: string): Promise<ShelfCheckOnDevice | null> {
  return (await checksOnDevice(categoryId)).find((one) => one.check.variantId === variantId) ?? null;
}

export interface ShelfView {
  categoryId: string;
  /** True when the server answered; false when made from this device alone. */
  online: boolean;
  /** byName is null for what this device has not sent yet (or when offline): show "This device". */
  checked: { variantId: string; byName: string | null; at: string; result: ShelfCheck['result'] }[];
  /** New items this device found on the shelf, not sent yet. */
  newHere: { checkId: string; name: string; seenPrice: number; at: string }[];
  notFound: { variantId: string; productName: string }[];
}

/**
 * Finishing a shelf: what was checked and what was not found. From the server when it answers in 8
 * seconds, with this device's unsent checks added; otherwise from this device and its products copy.
 */
export async function shelfSummary(categoryId: string): Promise<ShelfView> {
  const w = await work();
  const here = await checksOnDevice(categoryId);
  const unsent = here.filter((one) => !one.sentAt && !one.refused);
  const newHere = unsent
    .filter((one) => one.check.result === 'new')
    .map((one) => ({ checkId: one.id, name: one.check.name ?? '', seenPrice: one.check.seenPrice ?? 0, at: one.check.deviceTime }));
  const answer = await ask('GET', `/shelf-checks?categoryId=${encodeURIComponent(categoryId)}`, undefined, 8_000);
  const fromServer = answer.answered && answer.status === 200 ? (answer.body as ShelfSummary) : null;
  if (fromServer && Array.isArray(fromServer.checked) && Array.isArray(fromServer.notFound)) {
    const local = unsent.filter((one) => one.check.variantId !== null);
    const seen = new Set(local.map((one) => one.check.variantId!));
    const checked = [
      ...local.map((one) => ({ variantId: one.check.variantId!, byName: null, at: one.check.deviceTime, result: one.check.result })),
      ...fromServer.checked.filter((one) => !seen.has(one.variantId)),
    ];
    const covered = new Set(checked.map((one) => one.variantId));
    return { categoryId, online: true, checked, newHere, notFound: fromServer.notFound.filter((one) => !covered.has(one.variantId)) };
  }
  // Offline: this device's checks against the products copy.
  const latest = new Map<string, ShelfCheckOnDevice>();
  for (const one of here) if (one.check.variantId && !one.refused && !latest.has(one.check.variantId)) latest.set(one.check.variantId, one);
  const checked = [...latest.values()].map((one) => ({ variantId: one.check.variantId!, byName: null, at: one.check.deviceTime, result: one.check.result }));
  const notFound: ShelfView['notFound'] = [];
  for (const product of productsOnDevice(w.businessId) ?? []) {
    if (product.categoryId !== categoryId) continue;
    for (const variant of product.variants) {
      if (latest.has(variant.id)) continue;
      const options = Object.values(variant.optionValues).join(' ');
      notFound.push({ variantId: variant.id, productName: options ? `${product.name} ${options}` : product.name });
    }
  }
  return { categoryId, online: false, checked, newHere, notFound };
}
