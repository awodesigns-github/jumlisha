/**
 * The open sale on the till and its sums. Pure: no IndexedDB, no network, so it can be tested alone.
 *
 * Money and quantities are whole numbers (rules.md, Money and numbers):
 * - A line is quantity × unit price ÷ pricedPer − its discount, with lineTotal. Weighed items are
 *   sold in grams or millilitres with a price per kilogram or litre (pricedPer 1000).
 * - The sale discount is shared over the lines' totals after their own discounts, with
 *   shareDiscount. A line's `discount` sent to the server is its own discount plus its share.
 * - Payments must equal the total. Only cash may be more, and the difference is the change.
 * - A swap (phase 5, decision 3) is a return plus this sale. The return's value pays for the sale
 *   first, as `credit`, up to its total; payments cover only total − credit, and what the return is
 *   worth beyond the total goes back to the customer as money out, which needs 'refund' approved.
 */
import {
  DISCOUNT_REASONS, MOBILE_MONEY_PROVIDERS, type DiscountReason, type MobileMoneyProvider,
  type Approval, type ApprovalAction, type ParkedSale, type Payment, type PaymentMethod, type Product, type Role, type Sale,
  type SaleLine, type Variant, lineTotal, percentOf, pricedPer, shareDiscount,
} from '@jumlisha/shared';
import { type ReturnDraft, returnTotalOf, withoutRefundApproval } from './return-math';

export interface DraftLine {
  id: string;
  productId: string;
  variantId: string;
  /** Null for the base unit. */
  unitId: string | null;
  /** In what is sold: pieces, cartons, or grams and millilitres for a weighed item. */
  quantity: number;
  /** For `pricedPer` of what is sold. */
  unitPrice: number;
  pricedPer: 1 | 1000;
  /** The line's own discount, in shillings. The share of the sale discount is added when sending. */
  ownDiscount: number;
  nameAtSale: string;
  taxCategory: string | null;
  /** Base units in one of what is sold: 1, or the unit's `contains`. */
  contains: number;
  /** Sold by weight or volume: quantity is grams or millilitres. */
  weighed: boolean;
}

export interface DraftPayment extends Payment {
  /**
   * For mobile money, card and bank: where the reference was used before, if anywhere, as far as
   * this device and (when it answered) the server know. Null when not used before.
   */
  usedBefore: { tillNumber: number; saleNumber: number } | null;
  /** The server answered the check. False means only this device was asked. */
  checkedOnline: boolean;
  /** Mobile money only: the network (Figma 4.2). Null for other methods. */
  provider?: MobileMoneyProvider | null;
}

/** The open sale. Kept on the device as it changes, so a closed app brings it back. */
export interface Draft {
  /** Becomes the sale's id. */
  id: string;
  businessId: string;
  personId: string;
  tillId: string;
  startedAt: string;
  /** A practice sale never touches stock, money or reports. */
  isPractice: boolean;
  lines: DraftLine[];
  /** Before it is shared over the lines. */
  saleDiscount: number;
  /** Why there is a discount: needed whenever any is given (line or sale). Left out by older drafts. */
  discountReason?: DiscountReason | null;
  /** Needed with 'other', at most 200 characters. */
  discountNote?: string | null;
  payments: DraftPayment[];
  approvals: Approval[];
  /** The parked sale it came from, if any. */
  parkedSaleId: string | null;
  /**
   * A swap: the return that pays for this sale in part. Saved with the sale in one transaction by
   * finishSwap. Left out by drafts kept before phase 5.
   */
  swap?: ReturnDraft | null;
}

export interface LineSums {
  id: string;
  /** Quantity × price, before any discount. */
  gross: number;
  /** Its share of the sale discount. */
  share: number;
  /** Own discount plus share. */
  discount: number;
  total: number;
}

export interface Totals {
  lines: LineSums[];
  /** The lines before any discount. */
  subtotal: number;
  /** The lines' own discounts together. */
  lineDiscounts: number;
  saleDiscount: number;
  /** Every discount: lineDiscounts + saleDiscount. */
  discount: number;
  total: number;
  /** A swap: the part of the total the return pays. 0 otherwise. */
  credit: number;
  /** What the payments must cover: total − credit. */
  due: number;
  /** A swap: what the return is worth beyond the total, given back to the customer. 0 otherwise. */
  moneyOut: number;
  paid: number;
  cashPaid: number;
  /** Still to pay, never below 0. */
  left: number;
  /** Cash taken minus the cash part of what is due. */
  change: number;
  /** Payments cover what is due, and only cash is more. */
  isPaid: boolean;
}

export function emptyDraft(at: { businessId: string; personId: string; tillId: string }, isPractice = false): Draft {
  return {
    id: crypto.randomUUID(),
    ...at,
    startedAt: new Date().toISOString(),
    isPractice,
    lines: [],
    saleDiscount: 0,
    discountReason: null,
    discountNote: null,
    payments: [],
    approvals: [],
    parkedSaleId: null,
    swap: null,
  };
}

/** The sums of the sale. Throws RangeError if a discount is more than what it is on. */
export function totalsOf(draft: Draft): Totals {
  const gross = draft.lines.map((line) => lineTotal({ quantity: line.quantity, unitPrice: line.unitPrice, pricedPer: line.pricedPer }));
  const afterOwn = draft.lines.map((line, i) => {
    if (line.ownDiscount > gross[i]!) throw new RangeError('Discount is more than the line');
    return gross[i]! - line.ownDiscount;
  });
  const shares = shareDiscount(afterOwn, draft.saleDiscount);
  const lines = draft.lines.map((line, i): LineSums => {
    const discount = line.ownDiscount + shares[i]!;
    return {
      id: line.id,
      gross: gross[i]!,
      share: shares[i]!,
      discount,
      total: lineTotal({ quantity: line.quantity, unitPrice: line.unitPrice, pricedPer: line.pricedPer, discount }),
    };
  });
  const subtotal = gross.reduce((a, b) => a + b, 0);
  const total = lines.reduce((a, b) => a + b.total, 0);
  const lineDiscounts = draft.lines.reduce((a, b) => a + b.ownDiscount, 0);
  const returned = draft.swap ? returnTotalOf(draft.swap) : 0;
  const credit = Math.min(returned, total);
  const due = total - credit;
  const paid = draft.payments.reduce((a, b) => a + b.amount, 0);
  const cashPaid = draft.payments.filter((one) => one.method === 'cash').reduce((a, b) => a + b.amount, 0);
  const notCash = paid - cashPaid;
  const isPaid = draft.lines.length > 0 && paid >= due && notCash <= due;
  return {
    lines,
    subtotal,
    lineDiscounts,
    saleDiscount: draft.saleDiscount,
    discount: lineDiscounts + draft.saleDiscount,
    total,
    credit,
    due,
    moneyOut: returned - credit,
    paid,
    cashPaid,
    left: Math.max(0, due - paid),
    change: isPaid ? paid - due : 0,
    isPaid,
  };
}

/**
 * The amount an approval of `action` on this draft is bound to (security review, phase 5): the
 * sale's whole discount; the payments whose reference was used before or twice; the money a swap
 * gives back. An approval whose amount is no longer this does not count, and is asked again.
 */
export function approvalAmountOf(draft: Draft, action: ApprovalAction, totals = totalsOf(draft)): number {
  switch (action) {
    case 'discount_above_limit':
      return totals.discount;
    case 'reference_used_before': {
      const references = draft.payments.flatMap((one) => (one.reference ? [one.reference] : []));
      const used = new Set([
        ...references.filter((one, i) => references.indexOf(one) !== i),
        ...draft.payments.flatMap((one) => (one.reference && one.usedBefore ? [one.reference] : [])),
      ]);
      return draft.payments.filter((one) => one.reference && used.has(one.reference)).reduce((a, b) => a + b.amount, 0);
    }
    case 'refund':
      return totals.moneyOut;
    case 'close_shift':
      return 0;
  }
}

/** The approvals of this draft that still hold: each for the amount it would be asked for now. */
function heldApprovals(draft: Draft, totals: Totals): Approval[] {
  return draft.approvals.filter((one) => one.amount === approvalAmountOf(draft, one.action, totals));
}

/**
 * The approvals the sale still needs. A cashier's discounts (line and sale together) above the
 * cashier's limit need a manager; a manager or owner gives any discount. A reference used before
 * needs a manager. The server checks both again.
 */
export function approvalsNeeded(draft: Draft, roles: readonly Role[], discountLimitPercent: number | null): ApprovalAction[] {
  const needed: ApprovalAction[] = [];
  const totals = totalsOf(draft);
  const held = heldApprovals(draft, totals);
  const has = (action: ApprovalAction) => held.some((one) => one.action === action);
  const unlimited = roles.includes('manager') || roles.includes('owner') || discountLimitPercent === null;
  if (!unlimited && totals.discount > percentOf(totals.subtotal, discountLimitPercent) && !has('discount_above_limit')) {
    needed.push('discount_above_limit');
  }
  const references = draft.payments.flatMap((one) => (one.reference ? [one.reference] : []));
  const twice = new Set(references).size !== references.length;
  if (!draft.isPractice && (twice || draft.payments.some((one) => one.usedBefore)) && !has('reference_used_before')) {
    needed.push('reference_used_before');
  }
  // A swap needs a manager or owner only when money goes out.
  if (draft.swap && totals.moneyOut > 0 && !draft.swap.approvals.some((one) => one.action === 'refund' && one.amount === totals.moneyOut)) needed.push('refund');
  return needed;
}

// ---- Changing the open sale. Each returns a new draft. ----

/**
 * Approvals of a discount no longer hold once the lines or discounts change. Nor does a swap's
 * refund approval: the money going out depends on the total.
 */
function withoutDiscountApproval(draft: Draft): Draft {
  return {
    ...draft,
    approvals: draft.approvals.filter((one) => one.action !== 'discount_above_limit'),
    ...(draft.swap ? { swap: withoutRefundApproval(draft.swap) } : {}),
  };
}

function whole(value: number, what: string, min = 0): void {
  if (!Number.isSafeInteger(value) || value < min) throw new RangeError(`${what} must be a whole number of at least ${min}`);
}

/** "Coca-Cola 500 ml · Carton". Copied onto the line so the slip never changes when the product does. */
export function nameOf(product: Product, variant: Variant, unitId: string | null): string {
  const options = Object.values(variant.optionValues).filter(Boolean).join(' ');
  const unit = unitId ? variant.units.find((one) => one.id === unitId) : undefined;
  return [product.name, options].filter(Boolean).join(' ') + (unit ? ` · ${unit.name}` : '');
}

export interface ItemToAdd {
  product: Product;
  variant: Variant;
  /** Null or left out for the base unit. */
  unitId?: string | null;
  /**
   * Pieces or units; for a weighed item in its base unit, grams or millilitres (1.5 kg is 1500).
   * Left out: 1 for pieces. Required for a weighed item.
   */
  quantity?: number;
}

/**
 * Adds an item. The same piece or unit again adds to its line, so scanning twice gives quantity 2.
 * A weighed item always gets its own line. Clears an approval of a discount.
 */
export function addItem(draft: Draft, { product, variant, unitId = null, quantity }: ItemToAdd): Draft {
  const unit = unitId ? variant.units.find((one) => one.id === unitId) : undefined;
  if (unitId && !unit) throw new RangeError('No such unit');
  const weighed = !unit && product.baseUnit !== 'piece';
  if (weighed && quantity === undefined) throw new RangeError('A weighed item needs its grams or millilitres');
  const amount = quantity ?? 1;
  whole(amount, 'Quantity', 1);
  if (!weighed) {
    const same = draft.lines.find((line) => line.variantId === variant.id && line.unitId === (unitId ?? null) && !line.weighed);
    if (same) return setQuantity(draft, same.id, same.quantity + amount);
  }
  const line: DraftLine = {
    id: crypto.randomUUID(),
    productId: product.id,
    variantId: variant.id,
    unitId: unit ? unit.id : null,
    quantity: amount,
    unitPrice: unit ? unit.price : variant.price,
    pricedPer: unit ? 1 : pricedPer(product.baseUnit),
    ownDiscount: 0,
    nameAtSale: nameOf(product, variant, unit ? unit.id : null),
    taxCategory: product.taxCategory,
    contains: unit ? unit.contains : 1,
    weighed,
  };
  return withoutDiscountApproval({ ...draft, lines: [...draft.lines, line] });
}

export function setQuantity(draft: Draft, lineId: string, quantity: number): Draft {
  whole(quantity, 'Quantity', 1);
  return withoutDiscountApproval({ ...draft, lines: draft.lines.map((line) => (line.id === lineId ? { ...line, quantity } : line)) });
}

export function removeLine(draft: Draft, lineId: string): Draft {
  return withoutDiscountApproval({ ...draft, lines: draft.lines.filter((line) => line.id !== lineId) });
}

/** In shillings. For a percentage, pass percentOf(line gross, percent). */
export function setLineDiscount(draft: Draft, lineId: string, discount: number): Draft {
  whole(discount, 'Discount');
  const next = withoutDiscountApproval({ ...draft, lines: draft.lines.map((line) => (line.id === lineId ? { ...line, ownDiscount: discount } : line)) });
  totalsOf(next);
  return next;
}

/** In shillings. For a percentage, pass percentOf(totals.subtotal − totals.lineDiscounts, percent). */
export function setSaleDiscount(draft: Draft, discount: number): Draft {
  whole(discount, 'Discount');
  const next = withoutDiscountApproval({ ...draft, saleDiscount: discount });
  totalsOf(next);
  return next;
}

/**
 * Why the sale has a discount, and a note (needed with 'other'). Does not touch approvals: the
 * discount's amount is what an approval is bound to. Throws RangeError for a reason not in
 * DISCOUNT_REASONS or a note over 200 characters.
 */
export function setDiscountReason(draft: Draft, reason: DiscountReason | null, note: string | null = null): Draft {
  if (reason !== null && !DISCOUNT_REASONS.includes(reason)) throw new RangeError('No such discount reason');
  const text = note?.trim() || null;
  if (text && text.length > 200) throw new RangeError('The note is longer than 200 characters');
  return { ...draft, discountReason: reason, discountNote: text };
}

/** 'reason_needed' when a discount is given without a reason, 'note_needed' for 'other' without a note. */
export function discountReasonProblem(draft: Draft, totals = totalsOf(draft)): 'reason_needed' | 'note_needed' | null {
  if (totals.discount === 0) return null;
  if (!draft.discountReason) return 'reason_needed';
  if (draft.discountReason === 'other' && !draft.discountNote) return 'note_needed';
  return null;
}

/** Upper case without spaces, as the server keeps it, so "qk12 ab34" and "QK12AB34" are one reference. */
export function normalReference(value: string): string | null {
  const normal = value.replace(/\s+/g, '').toUpperCase();
  return normal !== '' && normal.length <= 60 && /^[A-Z0-9._\-/#]+$/.test(normal) ? normal : null;
}

export type PaymentProblem =
  | 'amount' | 'reference_needed' | 'reference_invalid' | 'more_than_left' | 'already_paid' | 'too_many'
  /** Mobile money needs its network (MOBILE_MONEY_PROVIDERS). */
  | 'provider_needed';

/**
 * Checks a payment before it is added. Cash may be more than what is left (the rest is change);
 * mobile money, card and bank may not, and need a reference.
 */
export function paymentProblem(
  draft: Draft, method: PaymentMethod, amount: number, reference: string | null, provider: MobileMoneyProvider | null = null,
): PaymentProblem | null {
  if (!Number.isSafeInteger(amount) || amount < 1) return 'amount';
  if (method === 'mobile_money' && !(provider && MOBILE_MONEY_PROVIDERS.includes(provider))) return 'provider_needed';
  if (draft.payments.length >= 10) return 'too_many';
  const totals = totalsOf(draft);
  if (totals.left === 0) return 'already_paid';
  if (method !== 'cash') {
    if (!reference) return 'reference_needed';
    if (!normalReference(reference)) return 'reference_invalid';
    if (amount > totals.left) return 'more_than_left';
  }
  return null;
}

export function withPayment(draft: Draft, payment: DraftPayment): Draft {
  return { ...draft, payments: [...draft.payments, payment] };
}

/** Taking a payment off also takes off an approval of a reference. */
export function removePayment(draft: Draft, paymentId: string): Draft {
  return {
    ...draft,
    payments: draft.payments.filter((one) => one.id !== paymentId),
    approvals: draft.approvals.filter((one) => one.action !== 'reference_used_before'),
  };
}

/** A 'refund' approval on a swap belongs to its return; every other approval to the sale. */
export function withApproval(draft: Draft, approval: Approval): Draft {
  if (approval.action === 'refund' && draft.swap) {
    return { ...draft, swap: { ...draft.swap, approvals: [...draft.swap.approvals.filter((one) => one.action !== 'refund'), approval] } };
  }
  return { ...draft, approvals: [...draft.approvals.filter((one) => one.action !== approval.action), approval] };
}

/** The id an approval of `action` on this draft is signed for: the swap's return for 'refund', else the sale. */
export function approvalTargetOf(draft: Draft, action: ApprovalAction): string {
  return action === 'refund' && draft.swap ? draft.swap.id : draft.id;
}

// ---- What is sent ----

export function linesOf(draft: Draft, totals = totalsOf(draft)): SaleLine[] {
  return draft.lines.map((line, i) => ({
    id: line.id,
    variantId: line.variantId,
    unitId: line.unitId,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    pricedPer: line.pricedPer,
    discount: totals.lines[i]!.discount,
    total: totals.lines[i]!.total,
    taxCategory: line.taxCategory,
    // VFD is not connected yet. Kept on every line from the first sale.
    taxAmount: 0,
    nameAtSale: line.nameAtSale,
  }));
}

export function saleOf(draft: Draft, shiftId: string, number: number, deviceTime: string): Sale {
  const totals = totalsOf(draft);
  return {
    id: draft.id,
    tillId: draft.tillId,
    shiftId,
    number,
    deviceTime,
    isPractice: draft.isPractice,
    lines: linesOf(draft, totals),
    saleDiscount: draft.saleDiscount,
    total: totals.total,
    // The reason only with a discount: the server refuses one without.
    discountReason: totals.discount > 0 ? (draft.discountReason ?? null) : null,
    discountNote: totals.discount > 0 && draft.discountReason ? (draft.discountNote ?? null) : null,
    payments: draft.payments.map(({ id, method, amount, reference, provider }) => ({
      id, method, amount, reference, provider: method === 'mobile_money' ? (provider ?? null) : null,
    })),
    change: totals.change,
    // Only approvals that still hold for their amount are sent.
    approvals: heldApprovals(draft, totals).map(({ id, action, amount, approvedBy, method, token }) => ({ id, action, amount, approvedBy, method, token })),
    parkedSaleId: draft.parkedSaleId,
    // Sent only on a swap, so a plain sale stays as phase 3 sent it.
    ...(draft.swap ? { credit: { returnId: draft.swap.id, amount: totals.credit } } : {}),
  };
}

export function parkedOf(draft: Draft, id: string, name: string, deviceTime: string): ParkedSale {
  return { id, tillId: draft.tillId, name, lines: linesOf(draft), deviceTime };
}

/** Base units each line takes from stock: a carton of 24 takes 24. */
export function baseQuantity(line: DraftLine): number {
  return line.quantity * line.contains;
}
