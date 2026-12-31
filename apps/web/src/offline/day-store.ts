/**
 * Returns, cash in and out, and closing a shift on the device (phase 5, D3 and D4; decisions 1 to 5).
 * The API for the screens. Everything here saves on the device first, in the same waiting list as
 * the sales (sale-store.ts), so it works without internet and is sent in order.
 *
 * Returns (D3)
 *   findSales(query)            Finds sales by till and number, by a barcode in them, or by time: this
 *                               device's own first, then GET /api/sales/find when our server answers.
 *                               Each line says what is `left` to return.
 *   newReturn(sale)             A return of that sale (pure). Then setReturnLine, returnEverything,
 *                               setReturnReason and returnTotalOf, from return-math.ts.
 *   askReturnApproval(ret, …)   A manager or owner approves 'refund' (needed when money goes out).
 *   finishReturn(ret, {refunds}) Saves the return (sale-store.ts). All cash when refunds is left out.
 *   beginSwap(ret)              Starts a swap: a new open sale paid in part by the return. Sell and Pay
 *                               work as usual; Totals shows credit, due and moneyOut, and askApproval
 *                               asks 'refund' when money goes out. finishSale (or finishSwap with
 *                               non-cash refunds) saves the return and the sale together.
 *   cancelSwap()                Gives the swap up.
 *
 * Cash (D4)
 *   recordCash(direction, amount, reason)  Cash put in or taken out, when it happens.
 *   cashOfShift()                          Those of the open shift.
 *
 * Closing (D4)
 *   saveCount(byNote)           Saves the count by note on the device, and ONLY THEN works out what
 *                               was expected from this device's own records of the shift. It is the
 *                               only way to get an expected amount: nothing here gives one before the
 *                               count is saved, and a shift is counted once.
 *   closingOfShift()            The open shift's closing: 'not_counted' (no amounts), or the count
 *                               with the device's and, once it answered, the server's numbers.
 *   useClosing()                The same for React, read again when the server answers.
 *   askCloseApproval(…)         A manager or owner approves 'close_shift'.
 *   closeShift({explanation, approval})  Closes it. A difference needs an explanation.
 *
 * Errors are SaleStoreError with a code (sale-store.ts); bad amounts are RangeError.
 * Once a shift is counted, nothing more is sold, returned or moved in it.
 */
import {
  can, DENOMINATIONS, type CashMovement, type PaymentMethod, type SaleForReturn, type ShiftClose, type ShiftCount, type ShiftCounted,
  type BaseUnit, type Approval,
} from '@jumlisha/shared';
import { useCallback, useEffect, useState } from 'react';
import { done, result, strict } from './idb';
import { findOnDevice, productsOnDevice } from './products-copy';
import { type ReturnDraft, type ReturnableLine, type SaleToReturn, returnTotalOf } from './return-math';
import {
  dayWork, onSent, queued, returnedHere, SaleStoreError, shiftMoved, signApproval,
  type ApprovalResult, type DayWork, type KeptReturn, type KeptSale, type KeptShift, type KeptShiftCount,
  type ShiftCloseBody, type ShiftCountBody, type Waiting,
} from './sale-store';
import { ask } from './server';

export {
  defaultRefunds, newReturn, refundChoices, refundProblem, returnEverything, returnTotalOf, setReturnLine, setReturnReason,
  type RefundInput, type RefundProblem, type ReturnableLine, type ReturnDraft, type ReturnDraftLine, type SaleToReturn,
} from './return-math';
export { beginSwap, cancelSwap, finishReturn, finishSwap, type ReturnFinished } from './sale-store';

const listeners = new Set<() => void>();
function changed(): void {
  listeners.forEach((listener) => listener());
}

/** Called after a return, a cash movement, a count or a close is saved, and when the server answers one. */
export function subscribeDay(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

onSent((sent) => {
  if (sent.kind === 'return' || sent.kind === 'cash' || sent.kind === 'shiftCount' || sent.kind === 'shiftClose') changed();
});

function openShiftOf(w: DayWork): KeptShift {
  if (!w.till) throw new SaleStoreError('no_till');
  if (!w.shift) throw new SaleStoreError('no_shift');
  return w.shift;
}

// ---- Finding a sale ----

export type SaleQuery =
  /** The number on the slip. `tillNumber` may be left null in a shop with one till: this till. */
  | { by: 'number'; tillNumber: number | null; saleNumber: number }
  /** A barcode of an item in the sale, between two ISO times. */
  | { by: 'barcode'; barcode: string; from: string; to: string }
  /** Every sale between two ISO times. */
  | { by: 'time'; from: string; to: string };

export interface FoundSales {
  /** Newest first. At most 50. */
  sales: SaleToReturn[];
  /** Our server answered. When false, only this device's sales were searched: a sale from another device needs internet. */
  checkedOnline: boolean;
}

const MOST = 50;

function measureOf(businessId: string, variantId: string, pricedPer: number): BaseUnit {
  if (pricedPer !== 1000) return 'piece';
  for (const product of productsOnDevice(businessId) ?? []) {
    if (product.variants.some((one) => one.id === variantId)) return product.baseUnit;
  }
  return 'gram';
}

async function onDeviceFor(w: DayWork, query: SaleQuery): Promise<KeptSale[]> {
  if (!w.till) return [];
  const read = w.db.transaction('sale');
  const sales = read.objectStore('sale');
  if (query.by === 'number') {
    if (query.tillNumber !== null && query.tillNumber !== w.till.number) return [];
    const kept = await result(sales.index('real').get([w.till.id, query.saleNumber]) as IDBRequest<KeptSale | undefined>);
    return kept && !kept.sale.isPractice ? [kept] : [];
  }
  const variantId = query.by === 'barcode' ? findOnDevice(query.barcode)?.variant.id : undefined;
  if (query.by === 'barcode' && !variantId) return [];
  // Newest first: the real counter counts up with time on this till.
  const found: KeptSale[] = [];
  let cursor = await result(sales.index('real').openCursor(IDBKeyRange.bound([w.till.id, 0], [w.till.id, Infinity]), 'prev'));
  while (cursor && found.length < MOST) {
    const kept = cursor.value as KeptSale;
    const at = kept.sale.deviceTime;
    if (!kept.sale.isPractice && at >= query.from && at <= query.to && (!variantId || kept.sale.lines.some((line) => line.variantId === variantId))) {
      found.push(kept);
    }
    cursor.continue();
    cursor = await result(cursor.request as IDBRequest<IDBCursorWithValue | null>);
  }
  return found;
}

function findPath(query: SaleQuery, w: DayWork): string | null {
  const params = new URLSearchParams();
  if (query.by === 'number') {
    const till = query.tillNumber ?? w.till?.number;
    if (till === undefined) return null;
    params.set('tillNumber', String(till));
    params.set('saleNumber', String(query.saleNumber));
  } else {
    if (query.by === 'barcode') params.set('barcode', query.barcode);
    params.set('from', query.from);
    params.set('to', query.to);
  }
  return `/sales/find?${params.toString()}`;
}

/**
 * What may go back by each method as the server says it was paid, less its refunds, less this
 * device's refunds it may not have yet (if one reached it unconfirmed, it counts twice: the safe side).
 */
function serverRefundable(sale: SaleForReturn, unconfirmed: Map<PaymentMethod, number>): { method: PaymentMethod; most: number }[] {
  return sale.payments.map((pay) => ({ method: pay.method, most: Math.max(0, pay.paid - pay.refunded - (unconfirmed.get(pay.method) ?? 0)) }));
}

function isSaleForReturn(value: unknown): value is SaleForReturn {
  const one = value as Partial<SaleForReturn> | null;
  return Boolean(one && typeof one.id === 'string' && Number.isSafeInteger(one.number) && Array.isArray(one.lines));
}

/**
 * Finds sales to return. This device's own sales always (without internet too); when our server
 * answers within 8 seconds, every till's, and the returns made on other devices. Practice sales
 * are never found. What is left on each line is what was sold less every return known here.
 * Throws SaleStoreError 'not_allowed' (may not start a return), 'no_business' or 'no_storage'.
 */
export async function findSales(query: SaleQuery): Promise<FoundSales> {
  const w = await dayWork();
  if (!can(w.roles, 'start_return')) throw new SaleStoreError('not_allowed');
  if (query.by === 'number' && (!Number.isSafeInteger(query.saleNumber) || query.saleNumber < 1)) return { sales: [], checkedOnline: false };
  const path = findPath(query, w);
  const [here, answer] = await Promise.all([onDeviceFor(w, query), path ? ask('GET', path, undefined, 8_000) : Promise.resolve(null)]);
  const checkedOnline = Boolean(answer?.answered && answer.status === 200 && Array.isArray(answer.body));
  const there = checkedOnline ? (answer!.answered ? (answer!.body as unknown[]) : []).filter(isSaleForReturn) : [];
  const serverOf = new Map(there.map((one) => [one.id, one]));

  // Read after the server answered, so a return it already counts is never missed here.
  const read = w.db.transaction(['return', 'confirmed']);
  const fromDevice = await Promise.all(
    here.map(async (kept): Promise<SaleToReturn> => {
      const { all, unconfirmed, refunded, refundedUnconfirmed } = await returnedHere(read, kept.id);
      const server = serverOf.get(kept.id);
      const lines = kept.sale.lines.map((line): ReturnableLine => {
        const serverLine = server?.lines.find((one) => one.id === line.id);
        // The server counts every device's returns it has; this device's not yet confirmed are added.
        const returned = Math.min(line.quantity, Math.max(all.get(line.id) ?? 0, (serverLine?.returned ?? 0) + (unconfirmed.get(line.id) ?? 0)));
        return {
          id: line.id, nameAtSale: line.nameAtSale, variantId: line.variantId, unitId: line.unitId, quantity: line.quantity, total: line.total,
          measure: measureOf(w.businessId, line.variantId, line.pricedPer), returned, left: line.quantity - returned,
        };
      });
      // Back the way it was paid: by each method what was paid with it (cash less the change), less earlier refunds.
      const paid = new Map<PaymentMethod, number>();
      for (const one of kept.sale.payments) paid.set(one.method, (paid.get(one.method) ?? 0) + one.amount);
      if (paid.has('cash')) paid.set('cash', paid.get('cash')! - kept.sale.change);
      // When the server answered, it also knows refunds of this sale made on other devices.
      const there = server && Array.isArray(server.payments) ? serverRefundable(server, refundedUnconfirmed) : null;
      const refundable = [...paid].map(([method, amount]) => {
        const here = Math.max(0, amount - (refunded.get(method) ?? 0));
        const most = there ? Math.min(here, there.find((one) => one.method === method)?.most ?? 0) : here;
        return { method, most };
      });
      return {
        id: kept.id, tillNumber: w.till!.number, number: kept.sale.number, deviceTime: kept.sale.deviceTime, total: kept.sale.total, lines,
        onDevice: true, checkedOnline, refundable,
      };
    }),
  );
  const mine = new Set(here.map((one) => one.id));
  const fromServer = await Promise.all(
    there
      .filter((one) => !mine.has(one.id))
      .map(async (one): Promise<SaleToReturn> => {
        // A sale of another device may have come back here already, offline.
        const { unconfirmed, refundedUnconfirmed } = await returnedHere(read, one.id);
        const lines = one.lines.map((line): ReturnableLine => {
          const returned = Math.min(line.quantity, line.returned + (unconfirmed.get(line.id) ?? 0));
          return {
            id: line.id, nameAtSale: line.nameAtSale, variantId: null, unitId: null, quantity: line.quantity, total: line.total,
            // Grams or millilitres are not told apart here: grams, as on the sale's slip.
            measure: line.pricedPer === 1000 ? 'gram' : 'piece',
            returned, left: line.quantity - returned,
          };
        });
        const refundable = Array.isArray(one.payments) ? serverRefundable(one, refundedUnconfirmed) : null;
        return {
          id: one.id, tillNumber: one.tillNumber, number: one.number, deviceTime: one.deviceTime, total: one.total, lines, onDevice: false, checkedOnline,
          refundable,
        };
      }),
  );
  const sales = [...fromDevice, ...fromServer].sort((a, b) => b.deviceTime.localeCompare(a.deviceTime)).slice(0, MOST);
  return { sales, checkedOnline };
}

export type ReturnApprovalResult = Exclude<ApprovalResult, { ok: true }> | (Extract<ApprovalResult, { ok: true }> & { ret: ReturnDraft });

/**
 * A manager or owner approves the money going out of this return ('refund'), for its value, online or offline.
 * A manager may not approve a return they started; an owner may, and the server flags it. A cashier
 * never approves. On success, `ret` is the return with the approval: keep it. Changing what comes
 * back afterwards drops the approval.
 */
export async function askReturnApproval(ret: ReturnDraft, login: string, password: string): Promise<ReturnApprovalResult> {
  const answer = await signApproval('refund', ret.id, returnTotalOf(ret), login, password);
  if (!answer.ok) return answer;
  return { ...answer, ret: { ...ret, approvals: [...ret.approvals.filter((one) => one.action !== 'refund'), answer.approval] } };
}

/** The returns of the open shift on this device, newest first, for the list and the slips again. */
export async function returnsOfShift(): Promise<KeptReturn[]> {
  const w = await dayWork();
  if (!w.shift) return [];
  const kept = await result(w.db.transaction('return').objectStore('return').index('shift').getAll(w.shift.id) as IDBRequest<KeptReturn[]>);
  return kept.sort((a, b) => b.ret.deviceTime.localeCompare(a.ret.deviceTime));
}

// ---- Cash in and out ----

interface KeptCash extends CashMovement {
  personId: string;
}

/**
 * Records cash put in or taken out of the till, when it happens. Saved on the device first and sent
 * in order; works without internet. Never checks against what the till should hold: that would show
 * the expected amount before the count. Throws SaleStoreError 'no_till', 'no_shift', 'counted' or
 * 'not_allowed', and RangeError for an amount that is not a whole number of at least 1 or no reason.
 */
export async function recordCash(direction: 'in' | 'out', amount: number, reason: string): Promise<CashMovement> {
  const w = await dayWork();
  if (!can(w.roles, 'run_own_shift')) throw new SaleStoreError('not_allowed');
  const shift = openShiftOf(w);
  if (w.shiftCounted) throw new SaleStoreError('counted');
  if (!Number.isSafeInteger(amount) || amount < 1) throw new RangeError('Amount must be a whole number of at least 1');
  const why = reason.trim().slice(0, 200);
  if (!why) throw new RangeError('A reason is needed');
  const body: CashMovement = { id: crypto.randomUUID(), shiftId: shift.id, direction, amount, reason: why, deviceTime: new Date().toISOString() };
  const write = strict(w.db, ['cash', 'waiting']);
  const saved = done(write);
  write.objectStore('cash').add({ ...body, personId: w.personId } satisfies KeptCash);
  write.objectStore('waiting').add({ kind: 'cash', id: body.id, personId: w.personId, body } satisfies Waiting);
  await saved;
  queued(w, 1);
  changed();
  return body;
}

/** Cash put in and taken out in the open shift, oldest first. */
export async function cashOfShift(): Promise<CashMovement[]> {
  const w = await dayWork();
  if (!w.shift) return [];
  const kept = await result(w.db.transaction('cash').objectStore('cash').index('shift').getAll(w.shift.id) as IDBRequest<KeptCash[]>);
  return kept.map((one): CashMovement => ({ id: one.id, shiftId: one.shiftId, direction: one.direction, amount: one.amount, reason: one.reason, deviceTime: one.deviceTime })).sort((a, b) => a.deviceTime.localeCompare(b.deviceTime));
}

// ---- Closing ----

export type NoteCount = ShiftCount['byNote'][number];

export interface Counted {
  shiftId: string;
  count: ShiftCount;
  /** From this device's own records of the shift: opening + cash sales + cash in − cash refunds − cash out. */
  device: { expected: number; difference: number; byMethod: { method: PaymentMethod; amount: number }[] };
  /** The server's answer once the count reached it. Its numbers win. */
  server: ShiftCounted | null;
  /** The server answered with another expected amount than the device's: show both, it is on "Needs your attention". */
  serverDiffers: boolean;
  /** The server's when it answered, else the device's. */
  expected: number;
  /** counted − expected: below 0 is missing, above 0 is extra. */
  difference: number;
  byMethod: { method: PaymentMethod; amount: number }[];
  /** The server refused the count (it is with what was set aside), with its reason. */
  refused: string | null;
  /** The close is saved on the device. */
  closed: boolean;
}

export type Closing =
  | { state: 'no_shift' }
  /** Count first: nothing about what is expected is known here yet. */
  | { state: 'not_counted'; shift: KeptShift }
  | ({ state: 'counted' } & Counted);

/** The expected cash of a shift from the device's own records. Only called once its count is saved. */
async function expectedOnDevice(read: IDBTransaction, shift: KeptShift): Promise<Counted['device']> {
  const [sales, returns, cash] = await Promise.all([
    result(read.objectStore('sale').index('shift').getAll(shift.id) as IDBRequest<KeptSale[]>),
    result(read.objectStore('return').index('shift').getAll(shift.id) as IDBRequest<KeptReturn[]>),
    result(read.objectStore('cash').index('shift').getAll(shift.id) as IDBRequest<KeptCash[]>),
  ]);
  let expected = shift.openingCash;
  const other = new Map<PaymentMethod, number>();
  for (const { sale } of sales) {
    if (sale.isPractice) continue;
    for (const payment of sale.payments) {
      if (payment.method === 'cash') expected += payment.amount;
      else other.set(payment.method, (other.get(payment.method) ?? 0) + payment.amount);
    }
    // Change is given in cash.
    expected -= sale.change;
  }
  for (const { ret } of returns) {
    for (const refund of ret.refunds) {
      if (refund.method === 'cash') expected -= refund.amount;
      else other.set(refund.method, (other.get(refund.method) ?? 0) - refund.amount);
    }
  }
  for (const one of cash) expected += one.direction === 'in' ? one.amount : -one.amount;
  const byMethod = [...other].map(([method, amount]) => ({ method, amount }));
  return { expected, difference: 0, byMethod };
}

async function countedOf(w: DayWork, shift: KeptShift, kept: KeptShiftCount): Promise<Counted> {
  const device = await expectedOnDevice(w.db.transaction(['sale', 'return', 'cash']), shift);
  device.difference = kept.count.counted - device.expected;
  const closed = (await result(w.db.transaction('shiftClose').objectStore('shiftClose').getKey(shift.id))) !== undefined;
  const server = kept.server;
  return {
    shiftId: shift.id,
    count: kept.count,
    device,
    server,
    serverDiffers: server !== null && server.expected !== device.expected,
    expected: server?.expected ?? device.expected,
    difference: server?.difference ?? device.difference,
    byMethod: server?.byMethod ?? device.byMethod,
    refused: kept.refused,
    closed,
  };
}

/**
 * Saves the count of the open shift by note, on the device, with strict durability, and puts it in
 * the waiting list after everything of the shift. Only then is the expected amount worked out from
 * this device's own records, and returned. A shift is counted once: counting again throws 'counted'
 * (closingOfShift gives the count kept). Works without internet.
 * Throws SaleStoreError 'no_till', 'no_shift', 'counted' or 'not_allowed', and RangeError for a note
 * that is not Tanzanian money, a count that is not whole, or a note given twice.
 */
export async function saveCount(byNote: readonly NoteCount[]): Promise<Counted> {
  const w = await dayWork();
  if (!can(w.roles, 'run_own_shift')) throw new SaleStoreError('not_allowed');
  const shift = openShiftOf(w);
  if (w.shiftCounted) throw new SaleStoreError('counted');
  const seen = new Set<number>();
  for (const one of byNote) {
    if (!(DENOMINATIONS as readonly number[]).includes(one.note)) throw new RangeError('Not a Tanzanian note or coin');
    if (!Number.isSafeInteger(one.count) || one.count < 0) throw new RangeError('A count must be a whole number of 0 or more');
    if (seen.has(one.note)) throw new RangeError('A note is given twice');
    seen.add(one.note);
  }
  const notes = DENOMINATIONS.map((note) => ({ note, count: byNote.find((one) => one.note === note)?.count ?? 0 }));
  const counted = notes.reduce((a, b) => a + b.note * b.count, 0);
  const deviceTime = new Date().toISOString();

  // One transaction: the count is written first, then the device's expected figure is read for the
  // server (ShiftCount.expected), and none of it is shown before the whole is on the disk.
  const write = strict(w.db, ['shiftCount', 'waiting', 'sale', 'return', 'cash']);
  const saved = done(write);
  let kept: KeptShiftCount;
  try {
    const counts = write.objectStore('shiftCount');
    // add, not put: a second window counting the same shift fails here.
    counts.add({ shiftId: shift.id, personId: w.personId, count: { byNote: notes, counted, deviceTime }, server: null, refused: null } satisfies KeptShiftCount);
    const { expected } = await expectedOnDevice(write, shift);
    const count: ShiftCount = { byNote: notes, counted, deviceTime, expected };
    kept = { shiftId: shift.id, personId: w.personId, count, server: null, refused: null };
    counts.put(kept);
    write.objectStore('waiting').add({ kind: 'shiftCount', id: shift.id, personId: w.personId, body: { shiftId: shift.id, count } satisfies ShiftCountBody } satisfies Waiting);
    await saved;
  } catch (error) {
    await saved.catch(() => undefined);
    const name = (error as DOMException | null)?.name;
    if (name === 'ConstraintError' || (name === 'AbortError' && write.error?.name === 'ConstraintError')) throw new SaleStoreError('counted');
    throw error;
  }
  shiftMoved(w, shift.id, 'counted');
  queued(w, 1);
  changed();
  // The count is on the device. Only now is the expected amount worked out.
  return countedOf(w, shift, kept);
}

/** The closing of the open shift. Gives no amount until its count is saved. */
export async function closingOfShift(): Promise<Closing> {
  const w = await dayWork();
  if (!w.till || !w.shift) return { state: 'no_shift' };
  const shift = w.shift;
  const kept = await result(w.db.transaction('shiftCount').objectStore('shiftCount').get(shift.id) as IDBRequest<KeptShiftCount | undefined>);
  if (!kept) return { state: 'not_counted', shift };
  return { state: 'counted', ...(await countedOf(w, shift, kept)) };
}

/** closingOfShift for React: read again whenever something of the day is saved, sent or answered. Null while reading. */
export function useClosing(): { closing: Closing | null; problem: string | null; reload: () => void } {
  const [closing, setClosing] = useState<Closing | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  useEffect(() => {
    let open = true;
    const read = () =>
      void closingOfShift()
        .then((next) => open && (setClosing(next), setProblem(null)))
        .catch((error: unknown) => open && setProblem(error instanceof SaleStoreError ? error.code : 'server'));
    read();
    const stop = subscribeDay(read);
    return () => {
      open = false;
      stop();
    };
  }, [turn]);
  return { closing, problem, reload };
}

/**
 * A manager or owner approves closing the open shift ('close_shift'), online or offline, after the
 * count was saved. A cashier never approves; a manager may not approve their own shift, an owner may.
 * Pass the approval to closeShift. Throws SaleStoreError 'no_shift' or 'not_counted'.
 */
export async function askCloseApproval(login: string, password: string): Promise<ApprovalResult> {
  const w = await dayWork();
  const shift = openShiftOf(w);
  const kept = await result(w.db.transaction('shiftCount').objectStore('shiftCount').get(shift.id) as IDBRequest<KeptShiftCount | undefined>);
  if (!kept) throw new SaleStoreError('not_counted');
  // Bound to the difference as known now: the server's when it answered, else the device's.
  const { difference } = await countedOf(w, shift, kept);
  return signApproval('close_shift', shift.id, difference, login, password);
}

/**
 * Closes the open shift: saved on the device and sent after its count. A difference (the server's
 * when it answered, else the device's) needs an explanation. Then a new shift can be opened.
 * Throws SaleStoreError 'no_till', 'no_shift', 'not_counted', 'approval_needed' or 'explanation_needed'.
 */
export async function closeShift(options: { explanation: string | null; approval: Approval }): Promise<Counted> {
  const w = await dayWork();
  const shift = openShiftOf(w);
  const kept = await result(w.db.transaction('shiftCount').objectStore('shiftCount').get(shift.id) as IDBRequest<KeptShiftCount | undefined>);
  if (!kept) throw new SaleStoreError('not_counted');
  const summary = await countedOf(w, shift, kept);
  // The approval holds for the difference it was given for. If the server's answer changed it since, ask again.
  if (options.approval.action !== 'close_shift' || options.approval.amount !== summary.difference) throw new SaleStoreError('approval_needed');
  const explanation = options.explanation?.trim().slice(0, 500) || null;
  if (summary.difference !== 0 && !explanation) throw new SaleStoreError('explanation_needed');
  const { id, action, amount, approvedBy, method, token } = options.approval;
  const close: ShiftClose = { explanation, deviceTime: new Date().toISOString(), approvals: [{ id, action, amount, approvedBy, method, token }] };
  const write = strict(w.db, ['shiftClose', 'waiting']);
  const saved = done(write);
  write.objectStore('shiftClose').add({ shiftId: shift.id, personId: w.personId, close });
  write.objectStore('waiting').add({ kind: 'shiftClose', id: shift.id, personId: w.personId, body: { shiftId: shift.id, close } satisfies ShiftCloseBody } satisfies Waiting);
  await saved;
  shiftMoved(w, shift.id, 'closed');
  queued(w, 1);
  changed();
  return { ...summary, closed: true };
}
