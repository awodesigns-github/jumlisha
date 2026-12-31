/**
 * A return being made (phase 5, D3; decisions 2 and 3). Pure: no IndexedDB, no network, so it can be
 * tested alone. Money and quantities are whole numbers.
 *
 * - What is left to return on a line is what was sold less what came back before, as far as this
 *   device and (when it answered) the server know. The server checks it again.
 * - A returned line gives back what was really paid: returnValue() on the line's paid total (after
 *   its own discount and its share of the sale discount), counted on the running total, so returning
 *   a line in parts always adds up to exactly its total.
 * - Money going out needs a manager or owner to approve 'refund'. Changing what comes back drops an
 *   approval given before.
 */
import { type Approval, type BaseUnit, type Payment, type PaymentMethod, type ReturnLine, type ReturnNew, returnValue } from '@jumlisha/shared';

/** One line of a sale that can come back. */
export interface ReturnableLine {
  /** The sale line's id. */
  id: string;
  nameAtSale: string;
  /** Known for a sale made on this device; null for one found only on the server. */
  variantId: string | null;
  unitId: string | null;
  /** In the unit sold: pieces, cartons, or grams and millilitres. */
  quantity: number;
  /** What was really paid for the whole line. */
  total: number;
  /** Pieces, or grams and millilitres for a weighed line ('piece' when not known). For the slip. */
  measure: BaseUnit;
  /** Came back before, on this device or (when it answered) any other. */
  returned: number;
  /** Still to return: quantity − returned, never below 0. */
  left: number;
}

/** A sale found for a return. */
export interface SaleToReturn {
  id: string;
  tillNumber: number;
  number: number;
  deviceTime: string;
  total: number;
  lines: ReturnableLine[];
  /** Made on this device: it can come back without internet. */
  onDevice: boolean;
  /** The server answered, so returns made on other devices are counted in `returned`. */
  checkedOnline: boolean;
}

export interface ReturnDraftLine {
  saleLineId: string;
  quantity: number;
  goesTo: 'shelf' | 'damaged';
  /** returnValue() for these: what was really paid for them. */
  value: number;
}

/** A return being made. Its id becomes the return's id, and approvals are signed for it. */
export interface ReturnDraft {
  id: string;
  sale: SaleToReturn;
  reason: string;
  /** Only lines with something coming back. */
  lines: ReturnDraftLine[];
  approvals: Approval[];
}

export function newReturn(sale: SaleToReturn): ReturnDraft {
  return { id: crypto.randomUUID(), sale, reason: '', lines: [], approvals: [] };
}

/** An approval of money going out no longer holds once what comes back changes. */
export function withoutRefundApproval(ret: ReturnDraft): ReturnDraft {
  return ret.approvals.some((one) => one.action === 'refund') ? { ...ret, approvals: ret.approvals.filter((one) => one.action !== 'refund') } : ret;
}

/**
 * Sets how many of a sale line come back, and where they go. 0 takes the line off the return.
 * Throws RangeError for a quantity that is not whole, or more than is left.
 */
export function setReturnLine(ret: ReturnDraft, saleLineId: string, quantity: number, goesTo: 'shelf' | 'damaged' = 'shelf'): ReturnDraft {
  const line = ret.sale.lines.find((one) => one.id === saleLineId);
  if (!line) throw new RangeError('No such line in the sale');
  if (!Number.isSafeInteger(quantity) || quantity < 0) throw new RangeError('Quantity must be a whole number of 0 or more');
  if (quantity > line.left) throw new RangeError('More than is left to return');
  // In the order of the sale.
  const lines = ret.sale.lines.flatMap((one): ReturnDraftLine[] => {
    if (one.id !== saleLineId) return ret.lines.filter((kept) => kept.saleLineId === one.id);
    return quantity === 0 ? [] : [{ saleLineId, quantity, goesTo, value: returnValue(line.total, line.quantity, line.returned, quantity) }];
  });
  return withoutRefundApproval({ ...ret, lines });
}

/** Everything left on every line comes back to the shelf. */
export function returnEverything(ret: ReturnDraft, goesTo: 'shelf' | 'damaged' = 'shelf'): ReturnDraft {
  return ret.sale.lines.reduce((next, line) => (line.left > 0 ? setReturnLine(next, line.id, line.left, goesTo) : next), ret);
}

export function setReturnReason(ret: ReturnDraft, reason: string): ReturnDraft {
  return { ...ret, reason: reason.trim().slice(0, 200) };
}

/** What the return is worth: what was really paid for what comes back. */
export function returnTotalOf(ret: ReturnDraft): number {
  return ret.lines.reduce((a, b) => a + b.value, 0);
}

/** A refund as the screen gives it: cash, or mobile money, card or bank with the reference of the transfer. */
export interface RefundInput {
  method: PaymentMethod;
  amount: number;
  reference?: string | null;
}

export type RefundProblem = 'amount' | 'not_equal' | 'reference_needed' | 'too_many';

/** Refunds must add up to exactly the money going out, each a whole number of at least 1. */
export function refundProblem(refunds: readonly RefundInput[], moneyOut: number, normal: (reference: string) => string | null): RefundProblem | null {
  if (refunds.length > 10) return 'too_many';
  for (const one of refunds) {
    if (!Number.isSafeInteger(one.amount) || one.amount < 1) return 'amount';
    if (one.method !== 'cash' && !(one.reference && normal(one.reference))) return 'reference_needed';
  }
  return refunds.reduce((a, b) => a + b.amount, 0) === moneyOut ? null : 'not_equal';
}

/** The refunds to send: all in cash when the screen gave none. */
export function refundsOf(refunds: readonly RefundInput[] | undefined, moneyOut: number, normal: (reference: string) => string | null): Payment[] {
  const given = refunds ?? (moneyOut > 0 ? [{ method: 'cash' as const, amount: moneyOut }] : []);
  const problem = refundProblem(given, moneyOut, normal);
  if (problem) throw new RangeError(`Refunds: ${problem}`);
  return given.map((one) => ({
    id: crypto.randomUUID(),
    method: one.method,
    amount: one.amount,
    reference: one.method === 'cash' ? null : normal(one.reference!),
  }));
}

/** What is sent: POST /api/returns. */
export function returnOf(
  ret: ReturnDraft,
  at: { tillId: string; shiftId: string; deviceTime: string },
  swap: { credit: number; saleId: string } | null,
  refunds: Payment[],
): ReturnNew {
  const lines: ReturnLine[] = ret.lines.map((one) => ({
    id: crypto.randomUUID(),
    saleLineId: one.saleLineId,
    quantity: one.quantity,
    goesTo: one.goesTo,
    value: one.value,
  }));
  return {
    id: ret.id,
    originalSaleId: ret.sale.id,
    tillId: at.tillId,
    shiftId: at.shiftId,
    deviceTime: at.deviceTime,
    reason: ret.reason,
    lines,
    value: returnTotalOf(ret),
    swapCredit: swap?.credit ?? 0,
    swapSaleId: swap?.saleId ?? null,
    refunds,
    approvals: ret.approvals.map(({ id, action, approvedBy, method, token }) => ({ id, action, approvedBy, method, token })),
  };
}
