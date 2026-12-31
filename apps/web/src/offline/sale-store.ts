/**
 * The sale on the device (phase 3, task 6; rules.md, Working without internet).
 *
 * One IndexedDB database per business, `sales-<business id>`, holding:
 * - meta: this device's till (POST /api/tills/this-device, once, with internet) and how many tills the shop has.
 * - shift, sale, movement: only ever added. A sale holds its lines and payments as sent.
 * - waiting: what is still to send, in order: shifts, sales, parked sales, counts, count lines and shelf checks.
 * - aside: what the server refused, with its reason, for the owner. Never dropped.
 * - confirmed: when the server confirmed each sale, for the stock left.
 * - draft: the open sale of each person, written on every change, so a closed app brings it back.
 * - parked: parked sales of this device.
 * - count, countLine: counts made on this device and their lines (count-store.ts).
 * - shelfCheck: shelf checks made on this device, with the server's answer once sent (shelf-store.ts).
 *
 * Practice sales count on their own (phase 4, decision 6): P1, P2 … on each till, from the
 * `practice` index, and never use a number of the real counter (`real` index). Version 1 kept one
 * counter for both; the sales it numbered stay on the real counter, so no real number is used twice.
 *
 * Finishing a sale writes the sale, its stock movements, one waiting entry and the end of the
 * draft in ONE transaction with strict durability, before anything else happens. Sending comes after.
 *
 * Only the person who made an entry sends it, because the server records the sale under the
 * session's person. Another person's entries wait until they sign in on this device again.
 */
import {
  can, type Approval, type ApprovalAction, type ApprovalToken, type CountLine, type CountResult, type Me, type PaymentMethod, type Product,
  type ReferenceUse, type Role, type Sale, type SaleSaved, type ShelfCheckSaved, type ShiftOpened, type Till, type Variant,
} from '@jumlisha/shared';
import { useSyncExternalStore } from 'react';
import { deviceId } from '../screens/api';
import { done, openDatabase, result, strict } from './idb';
import { checkApproverOffline, rememberApprover } from './offline-sign-in';
import { copyPulledFrom, onCopyPulled, productOnDevice, refreshProductCopy } from './products-copy';
import {
  type Draft, type DraftPayment, type ItemToAdd, type PaymentProblem, type Totals,
  addItem as addItemTo, approvalsNeeded as needsOf, baseQuantity, emptyDraft, normalReference, parkedOf, paymentProblem,
  removeLine as removeLineFrom, removePayment as removePaymentFrom, saleOf, setLineDiscount as setLineDiscountOf,
  setQuantity as setQuantityOf, setSaleDiscount as setSaleDiscountOf, totalsOf, withApproval, withPayment,
} from './sale-math';
import { ask, reasonOf, subscribeOnline, onlineLabel, type Answered } from './server';
import { askLastingStorage } from './storage';
import { chooseStockCopy, levelOnDevice, onStockPulled, refreshStock, stockPulledFrom } from './stock-copy';

export type { Draft, DraftLine, DraftPayment, ItemToAdd, PaymentProblem, Totals } from './sale-math';
export { percentOf } from '@jumlisha/shared';

// ---- What is kept ----

interface KeptShift extends ShiftOpened {
  personId: string;
}

interface KeptSale {
  id: string;
  sale: Sale;
  personId: string;
  /** References of a real sale's payments, for "used before". Empty for a practice sale. */
  refs: string[];
  /** [till, number] on the real counter. Set for real sales, and for practice sales numbered by version 1. */
  realKey?: [string, number];
  /** [till, number] on the practice counter: P1, P2 … */
  practiceKey?: [string, number];
}

interface Movement {
  id: string;
  saleId: string;
  variantId: string;
  /** Base units, below zero for a sale. */
  quantity: number;
  deviceTime: string;
}

export type WaitingKind = 'shift' | 'sale' | 'parked' | 'count' | 'countLines' | 'shelfCheck';

/** One entry of the waiting list. For count-store.ts and shelf-store.ts in this folder. */
export interface Waiting {
  position?: number;
  kind: WaitingKind;
  id: string;
  personId: string;
  body: unknown;
}

/** An entry the server refused. Shown to the owner; never dropped. */
export interface SetAside {
  position: number;
  kind: WaitingKind;
  id: string;
  personId: string;
  body: unknown;
  /** ApiError.reason when given, such as approval_needed:discount_above_limit, no_shift, number_used; else ApiError.code. */
  reason: string;
  status: number;
  at: string;
}

interface KeptParked {
  id: string;
  personId: string;
  name: string;
  deviceTime: string;
  /** To bring it back exactly as it was. */
  draft: Draft;
}

/** A parked sale, for the list of parked sales on Sell. */
export interface ParkedOnDevice {
  id: string;
  name: string;
  deviceTime: string;
  personId: string;
  lineCount: number;
  total: number;
}

// ---- The store of the chosen business ----

interface Store {
  businessId: string;
  personId: string;
  roles: Role[];
  discountLimitPercent: number | null;
  db: IDBDatabase | null;
  ready: Promise<void>;
  till: Till | null;
  tillCount: number;
  shift: KeptShift | null;
  draft: Draft;
  /** Variant id to base units of this device's sales (and accepted counts) the products copy does not count yet. */
  pending: Map<string, number>;
  /** The same for the stock copy (stock-copy.ts), which is pulled at other times. */
  pendingStock: Map<string, number>;
  waiting: number;
  aside: number;
  parked: ParkedOnDevice[];
  /** Draft writes, one after another. */
  writing: Promise<void>;
  finished: Set<string>;
}

export interface SaleSnapshot {
  businessId: string | null;
  /** Resolves once the device was read. Until then `ready` is false. */
  ready: boolean;
  till: Till | null;
  /** Show the till on slips. */
  tillCount: number;
  shift: KeptShift | null;
  draft: Draft | null;
  /** Null when a discount is more than what it is on (cannot happen through the functions here). */
  totals: Totals | null;
  /** Approvals the open sale still needs before it can be finished. */
  needs: ApprovalAction[];
  /** Entries of everyone on this device still to send. */
  waiting: number;
  /** Entries the server refused, kept for the owner. */
  aside: number;
  parked: ParkedOnDevice[];
}

let store: Store | null = null;
const EMPTY: SaleSnapshot = {
  businessId: null, ready: false, till: null, tillCount: 0, shift: null, draft: null, totals: null, needs: [], waiting: 0, aside: 0, parked: [],
};
let snapshot: SaleSnapshot = EMPTY;
let readyFlag = false;
const listeners = new Set<() => void>();

function emit(): void {
  const s = store;
  if (!s) {
    snapshot = EMPTY;
  } else {
    let totals: Totals | null;
    let needs: ApprovalAction[] = [];
    try {
      totals = totalsOf(s.draft);
      needs = needsOf(s.draft, s.roles, s.discountLimitPercent);
    } catch {
      totals = null;
    }
    snapshot = {
      businessId: s.businessId, ready: readyFlag, till: s.till, tillCount: s.tillCount, shift: s.shift, draft: s.draft, totals, needs,
      waiting: s.waiting, aside: s.aside, parked: s.parked,
    };
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const BUSINESSES = 'jumlisha.saleBusinesses';

function knownBusinesses(): string[] {
  try {
    return JSON.parse(localStorage.getItem(BUSINESSES) ?? '[]') as string[];
  } catch {
    return [];
  }
}

function openSales(businessId: string): Promise<IDBDatabase> {
  const known = knownBusinesses();
  if (!known.includes(businessId)) localStorage.setItem(BUSINESSES, JSON.stringify([...known, businessId]));
  return openDatabase(`sales-${businessId}`, 2, (db, from, change) => {
    if (from < 1) {
      db.createObjectStore('meta');
      db.createObjectStore('shift', { keyPath: 'id' }).createIndex('person', 'personId');
      const sales = db.createObjectStore('sale', { keyPath: 'id' });
      sales.createIndex('number', ['sale.tillId', 'sale.number'], { unique: true });
      sales.createIndex('refs', 'refs', { multiEntry: true });
      db.createObjectStore('movement', { keyPath: 'id' }).createIndex('sale', 'saleId');
      db.createObjectStore('waiting', { keyPath: 'position', autoIncrement: true });
      db.createObjectStore('aside', { keyPath: 'position' });
      db.createObjectStore('confirmed', { keyPath: 'id' }).createIndex('at', 'at');
      db.createObjectStore('draft', { keyPath: 'personId' });
      db.createObjectStore('parked', { keyPath: 'id' });
    }
    if (from < 2) {
      // Phase 4: practice sales get their own counter. Every sale already kept stays on the real one.
      const sales = change.objectStore('sale');
      sales.deleteIndex('number');
      sales.createIndex('real', 'realKey', { unique: true });
      sales.createIndex('practice', 'practiceKey', { unique: true });
      const walk = sales.openCursor();
      walk.onsuccess = () => {
        const cursor = walk.result;
        if (!cursor) return;
        const kept = cursor.value as KeptSale;
        cursor.update({ ...kept, realKey: [kept.sale.tillId, kept.sale.number] } satisfies KeptSale);
        cursor.continue();
      };
      db.createObjectStore('count', { keyPath: 'id' }).createIndex('person', 'personId');
      const lines = db.createObjectStore('countLine', { keyPath: 'id' });
      lines.createIndex('count', 'countId');
      lines.createIndex('countVariant', ['countId', 'variantId'], { unique: true });
      db.createObjectStore('shelfCheck', { keyPath: 'id' }).createIndex('category', 'check.categoryId');
    }
  });
}

function needDb(s: Store): IDBDatabase {
  if (!s.db) throw new SaleStoreError('no_storage');
  return s.db;
}

/** Thrown by the functions here. `code` picks the text to show. */
export class SaleStoreError extends Error {
  constructor(
    readonly code:
      | 'no_business'
      | 'no_storage'
      | 'no_till'
      | 'no_shift'
      | 'offline'
      | 'not_allowed'
      | 'empty'
      | 'not_paid'
      | 'approval_needed'
      | 'server',
  ) {
    super(code);
  }
}

function current(): Store {
  if (!store) throw new SaleStoreError('no_business');
  return store;
}

function parkedView(kept: KeptParked): ParkedOnDevice {
  let total = 0;
  try {
    total = totalsOf(kept.draft).total;
  } catch {
    // Shown without a total.
  }
  return { id: kept.id, name: kept.name, deviceTime: kept.deviceTime, personId: kept.personId, lineCount: kept.draft.lines.length, total };
}

async function readDevice(s: Store): Promise<void> {
  try {
    s.db = await openSales(s.businessId);
  } catch {
    s.db = null;
    return;
  }
  const db = s.db;
  const change = db.transaction(['meta', 'shift', 'draft', 'waiting', 'aside', 'parked', 'sale']);
  const [till, tillCount, shifts, draft, waiting, aside, parked] = await Promise.all([
    result(change.objectStore('meta').get('till') as IDBRequest<Till | undefined>),
    result(change.objectStore('meta').get('tillCount') as IDBRequest<number | undefined>),
    result(change.objectStore('shift').index('person').getAll(s.personId) as IDBRequest<KeptShift[]>),
    result(change.objectStore('draft').get(s.personId) as IDBRequest<Draft | undefined>),
    result(change.objectStore('waiting').count()),
    result(change.objectStore('aside').count()),
    result(change.objectStore('parked').getAll() as IDBRequest<KeptParked[]>),
  ]);
  // A draft whose sale was finished (a write raced the finish) is not brought back.
  const finished = draft ? await result(change.objectStore('sale').getKey(draft.id)) : undefined;
  if (store !== s) return;
  s.till = till ?? null;
  s.tillCount = tillCount ?? (till ? 1 : 0);
  s.shift = (till && shifts.filter((one) => one.tillId === till.id).sort((a, b) => a.deviceTime.localeCompare(b.deviceTime)).pop()) || null;
  if (draft && finished === undefined && draft.businessId === s.businessId) s.draft = draft;
  else if (s.till) s.draft = { ...s.draft, tillId: s.till.id };
  s.waiting = waiting;
  s.aside = aside;
  s.parked = parked.map(parkedView).sort((a, b) => a.deviceTime.localeCompare(b.deviceTime));
  await loadPending(s);
}

/**
 * Chooses whose sales the device works with: the session's current business and person, or nobody.
 * Call it whenever the session changes, next to chooseProductCopy (session.tsx setMe and signOut).
 * Idempotent. The hooks below also call it.
 */
export function chooseSaleStore(me: Me | null): void {
  const businessId = me?.current?.id ?? null;
  const personId = me?.person.id ?? null;
  if (store && store.businessId === businessId && store.personId === personId) {
    // Roles or the cashier's limit may have changed.
    store.roles = me!.current!.roles;
    store.discountLimitPercent = me!.current!.discountLimitPercent;
    chooseStockCopy(businessId, store.roles);
    emit();
    return;
  }
  chooseStockCopy(businessId, me?.current?.roles ?? []);
  const old = store;
  store = null;
  readyFlag = false;
  old?.db?.close();
  if (businessId && personId) {
    const s: Store = {
      businessId,
      personId,
      roles: me!.current!.roles,
      discountLimitPercent: me!.current!.discountLimitPercent,
      db: null,
      ready: Promise.resolve(),
      till: null,
      tillCount: 0,
      shift: null,
      draft: emptyDraft({ businessId, personId, tillId: '' }),
      pending: new Map(),
      pendingStock: new Map(),
      waiting: 0,
      aside: 0,
      parked: [],
      writing: Promise.resolve(),
      finished: new Set(),
    };
    store = s;
    s.ready = readDevice(s)
      .catch(() => undefined)
      .finally(() => {
        if (store !== s) return;
        readyFlag = true;
        emit();
        kick();
      });
    void askLastingStorage();
  }
  emit();
}

/** Resolves when the chosen business's sales were read from the device. */
export async function saleStoreReady(): Promise<void> {
  await current().ready;
}

// ---- Till and shift ----

/**
 * Makes this device a till of the business, once, with internet: POST /api/tills/this-device.
 * Manager or owner. Kept on the device; later calls answer from it. Throws SaleStoreError
 * 'offline' or 'not_allowed'.
 */
export async function openTill(name?: string): Promise<Till> {
  const s = current();
  await s.ready;
  if (s.till) return s.till;
  const answer = await ask('POST', '/tills/this-device', { deviceId: deviceId(), ...(name ? { name } : {}) }, 15_000);
  if (!answer.answered) throw new SaleStoreError('offline');
  if (answer.status !== 200) throw new SaleStoreError(answer.status === 403 ? 'not_allowed' : 'server');
  const till = answer.body as Till;
  const tills = await ask('GET', '/tills', undefined, 8_000);
  const count = tills.answered && tills.status === 200 && Array.isArray(tills.body) ? tills.body.length : 1;
  const change = strict(needDb(s), ['meta']);
  const saved = done(change);
  change.objectStore('meta').put(till, 'till');
  change.objectStore('meta').put(count, 'tillCount');
  await saved;
  if (store !== s) return till;
  s.till = till;
  s.tillCount = count;
  s.draft = { ...s.draft, tillId: till.id };
  emit();
  return till;
}

/** Asks the server again how many tills the shop has, for the slip. Quietly does nothing offline. */
export async function refreshTillCount(): Promise<void> {
  const s = current();
  await s.ready;
  const tills = await ask('GET', '/tills', undefined, 8_000);
  if (!tills.answered || tills.status !== 200 || !Array.isArray(tills.body) || !s.db) return;
  const change = s.db.transaction('meta', 'readwrite');
  change.objectStore('meta').put(tills.body.length, 'tillCount');
  await done(change);
  s.tillCount = tills.body.length;
  emit();
}

/**
 * Opens a shift for the signed-in person on this till. Made on the device and put in the waiting
 * list; works without internet. Closing comes in phase 5. Throws SaleStoreError 'no_till'.
 */
export async function openShift(openingCash: number): Promise<ShiftOpened> {
  const s = current();
  await s.ready;
  if (!s.till) throw new SaleStoreError('no_till');
  if (!Number.isSafeInteger(openingCash) || openingCash < 0) throw new RangeError('Opening cash must be a whole number');
  const shift: ShiftOpened = { id: crypto.randomUUID(), tillId: s.till.id, openingCash, deviceTime: new Date().toISOString() };
  const kept: KeptShift = { ...shift, personId: s.personId };
  const change = strict(needDb(s), ['shift', 'waiting']);
  const saved = done(change);
  change.objectStore('shift').add(kept);
  change.objectStore('waiting').add({ kind: 'shift', id: shift.id, personId: s.personId, body: shift } satisfies Waiting);
  await saved;
  if (store === s) {
    s.shift = kept;
    s.waiting++;
    emit();
  }
  kick();
  return shift;
}

// ---- The open sale ----

function change(next: Draft): Draft {
  const s = current();
  s.draft = next;
  emit();
  const id = next.id;
  s.writing = s.writing.then(async () => {
    if (!s.db || s.finished.has(id) || store !== s) return;
    const write = s.db.transaction('draft', 'readwrite');
    const saved = done(write);
    write.objectStore('draft').put(next);
    await saved;
  }).catch(() => undefined);
  return next;
}

/** A new, empty open sale. A practice sale never touches stock, money or reports. Drops the open one. */
export function startSale(options: { practice?: boolean } = {}): Draft {
  const s = current();
  return change(emptyDraft({ businessId: s.businessId, personId: s.personId, tillId: s.till?.id ?? '' }, options.practice ?? false));
}

/** Adds an item, from a scan or a tap. Throws RangeError for a weighed item without its quantity. */
export function addItem(item: ItemToAdd): Draft {
  return change(addItemTo(current().draft, item));
}

export function setQuantity(lineId: string, quantity: number): Draft {
  return change(setQuantityOf(current().draft, lineId, quantity));
}

export function removeLine(lineId: string): Draft {
  return change(removeLineFrom(current().draft, lineId));
}

/** Shillings. Throws RangeError if more than the line. */
export function setLineDiscount(lineId: string, discount: number): Draft {
  return change(setLineDiscountOf(current().draft, lineId, discount));
}

/** Shillings, shared over the lines when sent. Throws RangeError if more than the sale. */
export function setSaleDiscount(discount: number): Draft {
  return change(setSaleDiscountOf(current().draft, discount));
}

export type PaymentResult =
  | { ok: true; payment: DraftPayment; draft: Draft }
  | { ok: false; problem: PaymentProblem };

/**
 * Where a mobile money, card or bank reference was used before: by this device's real sales, by
 * the open sale, and when our server answers within 4 seconds, by any till. Null when not used.
 */
export async function checkReference(reference: string): Promise<{ usedBy: ReferenceUse['usedBy']; checkedOnline: boolean } | null> {
  const s = current();
  await s.ready;
  const ref = normalReference(reference);
  if (!ref) return null;
  let usedBy: ReferenceUse['usedBy'] = null;
  if (s.draft.payments.some((one) => one.reference === ref)) usedBy = { tillNumber: s.till?.number ?? 0, saleNumber: 0 };
  if (!usedBy && s.db) {
    const kept = await result(s.db.transaction('sale').objectStore('sale').index('refs').get(ref) as IDBRequest<KeptSale | undefined>);
    if (kept) usedBy = { tillNumber: s.till?.number ?? 0, saleNumber: kept.sale.number };
  }
  const answer = await ask('GET', `/payments/reference/${encodeURIComponent(ref)}`, undefined, 4_000);
  const checkedOnline = answer.answered && answer.status === 200;
  if (checkedOnline && !usedBy) usedBy = (answer.body as ReferenceUse).usedBy;
  return { usedBy, checkedOnline };
}

/**
 * Adds a payment. Cash may be more than what is left; the rest is change. Mobile money, card and
 * bank need a reference, which is checked with checkReference: when `payment.usedBefore` is set, a
 * manager must approve 'reference_used_before' before the sale can finish.
 */
export async function addPayment(method: PaymentMethod, amount: number, reference: string | null = null): Promise<PaymentResult> {
  const s = current();
  const problem = paymentProblem(s.draft, method, amount, reference);
  if (problem) return { ok: false, problem };
  const ref = method === 'cash' ? null : normalReference(reference!);
  const checked = ref && !s.draft.isPractice ? await checkReference(ref) : null;
  // The open sale may have changed while the server was asked.
  const again = paymentProblem(s.draft, method, amount, reference);
  if (again) return { ok: false, problem: again };
  const payment: DraftPayment = {
    id: crypto.randomUUID(),
    method,
    amount,
    reference: ref,
    usedBefore: checked?.usedBy ?? null,
    checkedOnline: checked?.checkedOnline ?? false,
  };
  return { ok: true, payment, draft: change(withPayment(s.draft, payment)) };
}

export function removePayment(paymentId: string): Draft {
  return change(removePaymentFrom(current().draft, paymentId));
}

/** What the open sale still needs approved before it can finish. */
export function approvalsNeeded(): ApprovalAction[] {
  const s = current();
  return needsOf(s.draft, s.roles, s.discountLimitPercent);
}

export type ApprovalResult =
  | { ok: true; approval: Approval; method: 'online' | 'offline' }
  /**
   * wrong_sign_in: wrong person or password (same message for both). paused: too many tries online.
   * not_allowed: not a manager or owner here, or a manager approving their own sale.
   * locked: 5 wrong tries offline, needs internet. expired: 14 days without internet.
   * unknown_offline: offline, and that manager has not signed in on this device.
   */
  | { ok: false; why: 'wrong_sign_in' | 'paused' | 'not_allowed' | 'locked' | 'expired' | 'unknown_offline' };

/**
 * A manager or owner signs for one action on the open sale. Online through POST /api/approvals.
 * Only when our server gives no answer at all (no network, or no answer in 10 seconds) is the
 * password checked on the device, against the sealed DeviceKey of a manager who signed in or
 * approved here before; the approval is then signed with that key for the server to check.
 * A refusal is final. A server error throws SaleStoreError('server'), and nothing is checked offline.
 * It never changes who is signed in.
 */
export async function askApproval(action: ApprovalAction, login: string, password: string): Promise<ApprovalResult> {
  const s = current();
  const saleId = s.draft.id;
  const answer = await ask('POST', '/approvals', { action, saleId, login, password }, 10_000);
  if (answer.answered) {
    if (answer.status === 200) {
      const token = answer.body as ApprovalToken;
      if (token.deviceKey) void rememberApprover(token.deviceKey, login, s.businessId, password);
      const approval: Approval = { id: token.approvalId, action, approvedBy: token.approvedBy, method: 'online', token: token.token };
      if (store === s && s.draft.id === saleId) change(withApproval(s.draft, approval));
      return { ok: true, approval, method: 'online' };
    }
    const code = (answer.body as { code?: string }).code;
    if (code === 'paused') return { ok: false, why: 'paused' };
    if (code === 'not_allowed') return { ok: false, why: 'not_allowed' };
    if (code === 'wrong_sign_in') return { ok: false, why: 'wrong_sign_in' };
    throw new SaleStoreError('server');
  }
  const checked = await checkApproverOffline(login, password, s.businessId);
  if (!checked.ok) {
    const why = checked.why === 'none' ? 'unknown_offline' : checked.why === 'wrong' ? 'wrong_sign_in' : checked.why === 'ended' ? 'not_allowed' : checked.why;
    return { ok: false, why };
  }
  if (checked.personId === s.personId && !checked.isOwner) return { ok: false, why: 'not_allowed' };
  const id = crypto.randomUUID();
  const token = await checked.sign(`${id}|${saleId}|${action}|${checked.personId}|${deviceId()}`);
  const approval: Approval = { id, action, approvedBy: checked.personId, method: 'offline', token };
  if (store === s && s.draft.id === saleId) change(withApproval(s.draft, approval));
  return { ok: true, approval, method: 'offline' };
}

// ---- Finishing ----

export interface Finished {
  sale: Sale;
  /** For the slip: business name comes from Me, the rest is here. */
  till: Till;
  tillCount: number;
}

/**
 * Finishes the open sale: the sale, its lines and payments, its stock movements, one waiting entry
 * and the end of the open sale, in ONE transaction with strict durability. Resolves only when it is
 * on the device. Sending happens after, without waiting. The next sale is ready at once.
 * Throws SaleStoreError 'empty', 'not_paid', 'approval_needed', 'no_till' or 'no_shift'.
 */
export async function finishSale(): Promise<Finished> {
  const s = current();
  await s.ready;
  const draft = s.draft;
  if (!s.till) throw new SaleStoreError('no_till');
  if (!s.shift) throw new SaleStoreError('no_shift');
  if (draft.lines.length === 0) throw new SaleStoreError('empty');
  if (!totalsOf(draft).isPaid) throw new SaleStoreError('not_paid');
  if (needsOf(draft, s.roles, s.discountLimitPercent).length) throw new SaleStoreError('approval_needed');
  const till = s.till;
  const shiftId = s.shift.id;
  const fixed: Draft = { ...draft, tillId: till.id };
  // Nothing written for this draft after this point.
  s.finished.add(draft.id);
  await s.writing;

  const db = needDb(s);
  const write = strict(db, ['sale', 'movement', 'waiting', 'draft', 'parked']);
  const saved = done(write);
  const sales = write.objectStore('sale');
  // A practice sale counts on its own: P1, P2 … It never uses up a real slip number.
  const counter = fixed.isPractice ? 'practice' : 'real';
  const last = await result(sales.index(counter).openKeyCursor(IDBKeyRange.bound([till.id, 0], [till.id, Infinity]), 'prev'));
  const number = last ? (last.key as [string, number])[1] + 1 : 1;
  const deviceTime = new Date().toISOString();
  const sale = saleOf(fixed, shiftId, number, deviceTime);
  const refs = sale.isPractice ? [] : [...new Set(sale.payments.flatMap((one) => (one.reference ? [one.reference] : [])))];
  const key: [string, number] = [till.id, number];
  sales.add({ id: sale.id, sale, personId: s.personId, refs, ...(sale.isPractice ? { practiceKey: key } : { realKey: key }) } satisfies KeptSale);
  const movements: Movement[] = sale.isPractice
    ? []
    : fixed.lines.map((line) => ({ id: crypto.randomUUID(), saleId: sale.id, variantId: line.variantId, quantity: -baseQuantity(line), deviceTime }));
  const moves = write.objectStore('movement');
  movements.forEach((one) => moves.add(one));
  write.objectStore('waiting').add({ kind: 'sale', id: sale.id, personId: s.personId, body: sale } satisfies Waiting);
  write.objectStore('draft').delete(s.personId);
  try {
    await saved;
  } catch (error) {
    s.finished.delete(draft.id);
    throw error;
  }

  if (store === s) {
    for (const one of movements) {
      s.pending.set(one.variantId, (s.pending.get(one.variantId) ?? 0) + one.quantity);
      s.pendingStock.set(one.variantId, (s.pendingStock.get(one.variantId) ?? 0) + one.quantity);
    }
    s.waiting++;
    s.draft = emptyDraft({ businessId: s.businessId, personId: s.personId, tillId: till.id });
    emit();
  }
  kick();
  return { sale, till, tillCount: s.tillCount };
}

// ---- Parking ----

/**
 * Parks the open sale under a name (a customer's name, or "Sale 3"). Kept on the device and sent for
 * the record. The next sale is ready at once.
 */
export async function parkSale(name: string): Promise<ParkedOnDevice> {
  const s = current();
  await s.ready;
  if (!s.till) throw new SaleStoreError('no_till');
  const draft = { ...s.draft, tillId: s.till.id };
  if (draft.lines.length === 0) throw new SaleStoreError('empty');
  const id = crypto.randomUUID();
  const deviceTime = new Date().toISOString();
  const body = parkedOf(draft, id, name.trim().slice(0, 60) || 'Sale', deviceTime);
  const kept: KeptParked = { id, personId: s.personId, name: body.name, deviceTime, draft };
  s.finished.add(draft.id);
  await s.writing;
  const write = strict(needDb(s), ['parked', 'waiting', 'draft']);
  const saved = done(write);
  write.objectStore('parked').add(kept);
  write.objectStore('waiting').add({ kind: 'parked', id, personId: s.personId, body } satisfies Waiting);
  write.objectStore('draft').delete(s.personId);
  await saved;
  const view = parkedView(kept);
  if (store === s) {
    s.parked = [...s.parked, view];
    s.waiting++;
    s.draft = emptyDraft({ businessId: s.businessId, personId: s.personId, tillId: s.till.id });
    emit();
  }
  kick();
  return view;
}

/**
 * Brings a parked sale back as the open sale. Its lines keep their prices; payments and approvals
 * start again. Park the open sale first if it has lines: this replaces it.
 */
export async function resumeParked(parkedId: string): Promise<Draft> {
  const s = current();
  await s.ready;
  const db = needDb(s);
  const kept = await result(db.transaction('parked').objectStore('parked').get(parkedId) as IDBRequest<KeptParked | undefined>);
  if (!kept) throw new SaleStoreError('empty');
  const draft: Draft = {
    ...emptyDraft({ businessId: s.businessId, personId: s.personId, tillId: s.till?.id ?? kept.draft.tillId }, kept.draft.isPractice),
    // New line ids: a line id belongs to one sale.
    lines: kept.draft.lines.map((line) => ({ ...line, id: crypto.randomUUID() })),
    saleDiscount: kept.draft.saleDiscount,
    parkedSaleId: kept.id,
  };
  await s.writing;
  const write = db.transaction(['parked', 'draft'], 'readwrite');
  const saved = done(write);
  write.objectStore('parked').delete(parkedId);
  write.objectStore('draft').put(draft);
  await saved;
  if (store === s) {
    s.parked = s.parked.filter((one) => one.id !== parkedId);
    s.draft = draft;
    emit();
  }
  return draft;
}

// ---- Stock left ----

/** An accepted count as count-store.ts keeps it: only what stock left needs here. */
interface AcceptedCount {
  acceptedAtMs: number | null;
  result: CountResult | null;
}

async function loadPending(s: Store): Promise<void> {
  if (!s.db) return;
  const productsFrom = copyPulledFrom(s.businessId);
  // Before the stock copy was ever pulled it holds nothing, so it needs nothing older than the products copy.
  const stockFrom = stockPulledFrom(s.businessId) || productsFrom;
  const read = s.db.transaction(['waiting', 'aside', 'confirmed', 'movement', 'count']);
  const [waiting, aside, recent, counts] = await Promise.all([
    result(read.objectStore('waiting').getAll() as IDBRequest<Waiting[]>),
    result(read.objectStore('aside').getAll() as IDBRequest<SetAside[]>),
    result(read.objectStore('confirmed').index('at').getAll(IDBKeyRange.lowerBound(Math.min(productsFrom, stockFrom), true)) as IDBRequest<{ id: string; at: number }[]>),
    result(read.objectStore('count').getAll() as IDBRequest<AcceptedCount[]>),
  ]);
  // Not on the server, or saved there after the copy was pulled: Infinity means "after both".
  const when = new Map<string, number>();
  for (const one of [...waiting, ...aside]) if (one.kind === 'sale') when.set(one.id, Infinity);
  for (const one of recent) if (!when.has(one.id)) when.set(one.id, one.at);
  const moves = read.objectStore('movement').index('sale');
  const lists = await Promise.all([...when.keys()].map((id) => result(moves.getAll(id) as IDBRequest<Movement[]>)));
  const pending = new Map<string, number>();
  const pendingStock = new Map<string, number>();
  const add = (map: Map<string, number>, variantId: string, quantity: number) => map.set(variantId, (map.get(variantId) ?? 0) + quantity);
  for (const one of lists.flat()) {
    const at = when.get(one.saleId) ?? 0;
    if (at > productsFrom) add(pending, one.variantId, one.quantity);
    if (at > stockFrom) add(pendingStock, one.variantId, one.quantity);
  }
  // A count accepted after the last pull: its differences are on the server, not yet in the copy.
  for (const count of counts) {
    if (count.acceptedAtMs === null || !count.result) continue;
    for (const line of count.result.lines) {
      if (count.acceptedAtMs > productsFrom) add(pending, line.variantId, line.difference);
      if (count.acceptedAtMs > stockFrom) add(pendingStock, line.variantId, line.difference);
    }
  }
  if (store !== s) return;
  s.pending = pending;
  s.pendingStock = pendingStock;
  emit();
}

export interface StockLeft {
  /** Base units: pieces, grams or millilitres. */
  left: number;
  /** A counted product below zero. */
  checkShelf: boolean;
  /** A counted product at or below its low level. */
  isLow: boolean;
}

/**
 * Stock left of a variant: the device's stock copy (or, before it came, the products copy), plus this
 * device's sales the server has not counted there yet, plus counts accepted since. Null for a person
 * who may not see stock (a helper), or when the device holds no stock for it.
 */
export function stockLeft(product: Product, variant: Variant): StockLeft | null {
  const s = store;
  if (!s || !can(s.roles, 'see_stock')) return null;
  const level = levelOnDevice(s.businessId, variant.id);
  const counted = product.isCounted;
  const low = (left: number) => counted && product.lowAt !== null && left <= product.lowAt;
  if (level) {
    const change = s.pendingStock.get(variant.id) ?? 0;
    const left = level.onHand + change;
    return {
      left,
      checkShelf: (counted && left < 0) || (change === 0 && level.checkShelf),
      isLow: product.lowAt !== null ? low(left) : change === 0 && level.isLow,
    };
  }
  if (variant.stockOnHand === undefined) return null;
  const left = variant.stockOnHand + (s.pending.get(variant.id) ?? 0);
  return { left, checkShelf: counted && left < 0, isLow: low(left) };
}

/** The same by variant id, looking the product up in the device copy. */
export function stockLeftOf(productId: string, variantId: string): StockLeft | null {
  const product = productOnDevice(productId);
  const variant = product?.variants.find((one) => one.id === variantId);
  return product && variant ? stockLeft(product, variant) : null;
}

onCopyPulled((businessId) => {
  if (store?.businessId === businessId) void loadPending(store).catch(() => undefined);
});
onStockPulled((businessId) => {
  if (store?.businessId === businessId) void loadPending(store).catch(() => undefined);
});

/** Reads again what the device adds to stock left, after count-store.ts kept an accepted count. */
export function reloadPending(): Promise<void> {
  return store ? loadPending(store).catch(() => undefined) : Promise.resolve();
}

// ---- Sending ----

type Outcome =
  | { kind: 'saved'; flagged: boolean; answer?: unknown }
  | { kind: 'refused'; reason: string; status: number }
  | { kind: 'later' };

function refusedOrLater(answer: Answered): Outcome {
  // Only our server's own refusals set an entry aside. Anything else is tried again.
  const isOurs = typeof (answer.body as { code?: unknown } | undefined)?.code === 'string';
  if (isOurs && [400, 403, 409, 422].includes(answer.status)) return { kind: 'refused', reason: reasonOf(answer), status: answer.status };
  return { kind: 'later' };
}

const PATHS: Record<Exclude<WaitingKind, 'countLines'>, string> = {
  sale: '/sales', shift: '/shifts', parked: '/parked-sales', count: '/counts', shelfCheck: '/shelf-checks',
};

/** The body of a countLines entry: one line of one count. */
export interface CountLineBody {
  countId: string;
  line: CountLine;
}

async function sendOne(entry: Waiting, batch: Waiting[]): Promise<Outcome> {
  if (entry.kind === 'countLines') {
    // Consecutive lines of one count go together. A line counted again replaces the earlier one.
    const lines = new Map<string, CountLine>();
    for (const one of batch) lines.set((one.body as CountLineBody).line.id, (one.body as CountLineBody).line);
    const countId = (entry.body as CountLineBody).countId;
    const answer = await ask('POST', `/counts/${encodeURIComponent(countId)}/lines`, { lines: [...lines.values()] });
    if (!answer.answered) return { kind: 'later' };
    return answer.status === 204 ? { kind: 'saved', flagged: false } : refusedOrLater(answer);
  }
  const answer = await ask('POST', PATHS[entry.kind], entry.body);
  if (!answer.answered) return { kind: 'later' };
  if (entry.kind === 'sale' && answer.status === 200) {
    // A Wi-Fi sign-in page also answers 200. Only our server names the sale it saved.
    const body = answer.body as Partial<SaleSaved>;
    return body.saved === entry.id ? { kind: 'saved', flagged: Boolean(body.flagged) } : { kind: 'later' };
  }
  if (entry.kind === 'shelfCheck' && answer.status === 200) {
    const body = answer.body as Partial<ShelfCheckSaved> | undefined;
    return body && 'checkedBefore' in body ? { kind: 'saved', flagged: false, answer: { checkedBefore: body.checkedBefore ?? null } } : { kind: 'later' };
  }
  if (entry.kind !== 'sale' && entry.kind !== 'shelfCheck' && answer.status === 204) return { kind: 'saved', flagged: false };
  return refusedOrLater(answer);
}

/** Lines of the same count by the same person right after `entry`, it included. At most 500. */
async function batchOf(db: IDBDatabase, entry: Waiting & { position: number }): Promise<(Waiting & { position: number })[]> {
  if (entry.kind !== 'countLines') return [entry];
  const next = (await result(
    db.transaction('waiting').objectStore('waiting').getAll(IDBKeyRange.lowerBound(entry.position), 500) as IDBRequest<(Waiting & { position: number })[]>,
  ));
  const countId = (entry.body as CountLineBody).countId;
  const batch: (Waiting & { position: number })[] = [];
  for (const one of next) {
    if (one.kind !== 'countLines' || one.personId !== entry.personId || (one.body as CountLineBody).countId !== countId) break;
    batch.push(one);
  }
  return batch.length ? batch : [entry];
}

export interface SentEntry {
  kind: WaitingKind;
  id: string;
  /** For a shelf check: ShelfCheckSaved. */
  answer?: unknown;
  refused?: string;
}
const sentListeners = new Set<(sent: SentEntry) => void>();

/** Called after an entry was confirmed or set aside. For shelf-store.ts and count-store.ts. */
export function onSent(listener: (sent: SentEntry) => void): () => void {
  sentListeners.add(listener);
  return () => sentListeners.delete(listener);
}

/** 'empty': nothing of this person is left to send. 'later': stopped at an unclear answer. 'busy': another window is sending. */
type Round = 'empty' | 'later' | 'busy';

async function sendRound(s: Store): Promise<Round> {
  const db = s.db;
  if (!db) return 'empty';
  let after: number | null = null;
  let savedSale = false;
  let savedCount = false;
  try {
    for (;;) {
      if (store !== s) return 'busy';
      const range: IDBKeyRange | undefined = after === null ? undefined : IDBKeyRange.lowerBound(after, true);
      const cursor = await result(db.transaction('waiting').objectStore('waiting').openCursor(range));
      if (!cursor) return 'empty';
      const entry = cursor.value as Waiting & { position: number };
      after = entry.position;
      // Only the person who made it sends it. The rest wait for them.
      if (entry.personId !== s.personId) continue;
      const batch = await batchOf(db, entry);
      const outcome = await sendOne(entry, batch);
      if (outcome.kind === 'later') return 'later';
      const at = new Date().toISOString();
      const write = strict(db, ['waiting', 'aside', 'confirmed', 'shelfCheck']);
      const saved = done(write);
      for (const one of batch) {
        if (outcome.kind === 'refused') {
          write.objectStore('aside').add({ ...one, reason: outcome.reason, status: outcome.status, at } satisfies SetAside);
        } else if (one.kind === 'sale') {
          write.objectStore('confirmed').put({ id: one.id, at: Date.now(), flagged: outcome.flagged });
          savedSale = true;
        } else if (one.kind === 'countLines' || one.kind === 'count') {
          savedCount = true;
        }
        if (one.kind === 'shelfCheck') {
          const checks = write.objectStore('shelfCheck');
          const kept = checks.get(one.id);
          kept.onsuccess = () => {
            if (!kept.result) return;
            checks.put(
              outcome.kind === 'refused'
                ? { ...kept.result, sentAt: null, refused: outcome.reason }
                : { ...kept.result, sentAt: at, checkedBefore: (outcome.answer as ShelfCheckSaved).checkedBefore },
            );
          };
        }
        write.objectStore('waiting').delete(one.position);
      }
      await saved;
      after = batch[batch.length - 1]?.position ?? entry.position;
      if (store === s) {
        s.waiting = Math.max(0, s.waiting - batch.length);
        if (outcome.kind === 'refused') s.aside += batch.length;
        emit();
      }
      for (const one of batch) {
        const sent: SentEntry = { kind: one.kind, id: one.id };
        if (outcome.kind === 'refused') sent.refused = outcome.reason;
        else if (outcome.answer !== undefined) sent.answer = outcome.answer;
        sentListeners.forEach((listener) => listener(sent));
      }
    }
  } finally {
    // The server's stock now has these sales; fetch it, so the device copies catch up.
    if (savedSale) refreshProductCopy();
    if (savedSale || savedCount) void refreshStock();
  }
}

let sending: Promise<void> | null = null;
let again = false;
let retry: ReturnType<typeof setTimeout> | null = null;
let backoff = 2_000;

/** Sends what waits, in order. One sender at a time, also across windows. Never throws. */
export function sendNow(): Promise<void> {
  if (sending) {
    again = true;
    return sending;
  }
  const s = store;
  if (!s) return Promise.resolve();
  if (retry) clearTimeout(retry);
  retry = null;
  sending = (async () => {
    let round: Round;
    try {
      await s.ready;
      do {
        again = false;
        const run = () => sendRound(s);
        round = navigator.locks
          ? await navigator.locks.request(`jumlisha-send-${s.businessId}`, { ifAvailable: true }, (lock) => (lock ? run() : ('busy' as const)))
          : await run();
      } while (again && round === 'empty');
    } catch {
      round = 'later';
    } finally {
      sending = null;
    }
    // Try again later while something of this person waits: soon after an unclear answer, then less often.
    if (store === s && round !== 'empty') {
      retry = setTimeout(() => void sendNow(), backoff);
      backoff = Math.min(backoff * 2, 30_000);
    } else {
      backoff = 2_000;
    }
  })();
  return sending;
}

function kick(): void {
  backoff = 2_000;
  void sendNow();
}

// ---- For count-store.ts and shelf-store.ts ----

/** The chosen business and person, once the device was read, with the open database. */
export interface DeviceWork {
  businessId: string;
  personId: string;
  roles: Role[];
  db: IDBDatabase;
}

/** Throws SaleStoreError 'no_business' or 'no_storage'. */
export async function deviceWork(): Promise<DeviceWork> {
  const s = current();
  await s.ready;
  return { businessId: s.businessId, personId: s.personId, roles: s.roles, db: needDb(s) };
}

/** After `added` entries were put in the waiting list in a transaction that is on the disk: count them and send. */
export function queued(work: DeviceWork, added: number): void {
  if (store?.db === work.db) {
    store.waiting += added;
    emit();
  }
  kick();
}

if (typeof window !== 'undefined') {
  addEventListener('online', kick);
  subscribeOnline(() => {
    if (onlineLabel() === 'online') kick();
  });
}

// ---- What is kept aside, and what waits ----

/** Entries the server refused, oldest first, for the owner to look at. */
export async function setAsideList(): Promise<SetAside[]> {
  const s = current();
  await s.ready;
  if (!s.db) return [];
  return result(s.db.transaction('aside').objectStore('aside').getAll() as IDBRequest<SetAside[]>);
}

/**
 * Entries still to send on this device, of everyone in every business here, or of one person.
 * Signing out or resetting the device with this above 0 needs a clear warning (rules.md, Working
 * without internet 8). Another person's entries wait until they sign in on this device again.
 */
export async function unsentCount(personId?: string): Promise<number> {
  let count = 0;
  for (const businessId of knownBusinesses()) {
    const own = store?.businessId === businessId ? store.db : null;
    let db: IDBDatabase | null = own;
    try {
      db ??= await openSales(businessId);
      const all = await result(db.transaction('waiting').objectStore('waiting').getAll() as IDBRequest<Waiting[]>);
      count += personId ? all.filter((one) => one.personId === personId).length : all.length;
    } catch {
      // A database that cannot be opened holds nothing we can count.
    } finally {
      if (db && db !== own) db.close();
    }
  }
  return count;
}

/** The finished sales of this till on the device, real and practice, newest first, for the slip again and later for returns. */
export async function salesOnDevice(limit = 50): Promise<Sale[]> {
  const s = current();
  await s.ready;
  if (!s.db || !s.till) return [];
  const read = s.db.transaction('sale');
  const range = IDBKeyRange.bound([s.till.id, 0], [s.till.id, Infinity]);
  const newest = async (name: 'real' | 'practice') => {
    const found: Sale[] = [];
    let cursor = await result(read.objectStore('sale').index(name).openCursor(range, 'prev'));
    while (cursor && found.length < limit) {
      found.push((cursor.value as KeptSale).sale);
      cursor.continue();
      cursor = await result(cursor.request as IDBRequest<IDBCursorWithValue | null>);
    }
    return found;
  };
  const [real, practice] = await Promise.all([newest('real'), newest('practice')]);
  return [...real, ...practice].sort((a, b) => b.deviceTime.localeCompare(a.deviceTime)).slice(0, limit);
}

/** The number to show for a sale: "P3" for a practice sale, "12" for a real one. */
export function saleNumberText(sale: Pick<Sale, 'number' | 'isPractice'>): string {
  return sale.isPractice ? `P${sale.number}` : String(sale.number);
}

/** For tests and the offline trial: how many sales are on the device, and how many wait or were refused. */
export async function counts(): Promise<{ sales: number; waiting: number; aside: number }> {
  const s = current();
  await s.ready;
  if (!s.db) return { sales: 0, waiting: 0, aside: 0 };
  const read = s.db.transaction(['sale', 'waiting', 'aside']);
  const [sales, waiting, aside] = await Promise.all([
    result(read.objectStore('sale').count()),
    result(read.objectStore('waiting').count()),
    result(read.objectStore('aside').count()),
  ]);
  return { sales, waiting, aside };
}

// ---- For React ----

/** What useSaleStore shows, for code outside React. */
export function saleSnapshot(): SaleSnapshot {
  return snapshot;
}

/** Everything Sell and Pay show. Chooses the session's business and person; re-renders on change. */
export function useSaleStore(me: Me | null | undefined): SaleSnapshot {
  if (me !== undefined) chooseSaleStoreOnce(me);
  return useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
}

let lastChosen: Me | null | undefined;
function chooseSaleStoreOnce(me: Me | null): void {
  if (lastChosen === me) return;
  lastChosen = me;
  // Outside render: choosing emits, and React must not see a store change mid-render.
  queueMicrotask(() => chooseSaleStore(me));
}
