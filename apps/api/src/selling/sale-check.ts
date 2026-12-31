import {
  type ApiError, type ApprovalAction, DISCOUNT_REASONS, type DiscountReason, type ErrorCode, MOBILE_MONEY_PROVIDERS,
  type MobileMoneyProvider, PAYMENT_METHODS, type PaymentMethod, lineTotal, shareDiscount,
} from '@jumlisha/shared';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiException, fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { list, money, nullable, optional, whole } from '../products/products.js';
import { settings } from '../settings.js';

/**
 * A sale the server will not keep. The device keeps it aside and shows it to the owner. `reason`
 * says which check failed; it is not in ApiError yet (reported to the Lead).
 */
export function refuse(code: ErrorCode, reason: string, status = 422): ApiException {
  return new ApiException({ code, reason } as ApiError & { reason: string }, status);
}

// ---- Reading what the device sends ----

export interface LineIn {
  id: string;
  variantId: string;
  unitId: string | null;
  quantity: number;
  unitPrice: number;
  pricedPer: 1 | 1000;
  discount: number;
  total: number;
  taxCategory: string | null;
  taxAmount: number;
  nameAtSale: string;
}

export interface PaymentIn {
  id: string;
  method: PaymentMethod;
  amount: number;
  reference: string | null;
  /** Mobile money only. Null when a device that does not send it yet made the sale. */
  provider: MobileMoneyProvider | null;
}

export interface ApprovalIn {
  id: string;
  action: ApprovalAction;
  /** As in ApprovalAsk: bound into the token and the offline signature. */
  amount: number;
  approvedBy: string;
  method: 'online' | 'offline';
  token: string;
}

export interface SaleIn {
  id: string;
  tillId: string;
  shiftId: string;
  number: number;
  deviceTime: Date;
  isPractice: boolean;
  lines: LineIn[];
  saleDiscount: number;
  /** Null when a device that does not send it yet made the sale; checked against the discount in checkSums. */
  discountReason: DiscountReason | null;
  discountNote: string | null;
  total: number;
  payments: PaymentIn[];
  change: number;
  approvals: ApprovalIn[];
  parkedSaleId: string | null;
  /** The swap's return that pays part of this sale. The payments cover total − amount. */
  credit: { returnId: string; amount: number } | null;
}

/** Every action a manager or owner may approve at a till. */
export const APPROVAL_ACTIONS: readonly ApprovalAction[] = ['discount_above_limit', 'reference_used_before', 'refund', 'close_shift'];
/** The ones a sale carries. */
export const SALE_APPROVAL_ACTIONS: readonly ApprovalAction[] = ['discount_above_limit', 'reference_used_before'];

/**
 * What an approval is for, as a whole number. Only a closing difference may be below zero.
 */
export function approvalAmount(value: unknown, action: ApprovalAction): number {
  const min = action === 'close_shift' ? -2_147_483_647 : 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > 2_147_483_647) throw fail('invalid');
  return value;
}

/** A time the device wrote, as an ISO text. */
export function deviceTime(value: unknown): Date {
  const time = typeof value === 'string' && value.length <= 40 ? new Date(value) : new Date(NaN);
  if (Number.isNaN(time.getTime())) throw fail('invalid');
  return time;
}

/** Upper case without spaces, so "qk12 ab34" and "QK12AB34" are the same reference. */
export function reference(value: unknown): string {
  if (typeof value !== 'string') throw fail('invalid');
  const normal = value.replace(/\s+/g, '').toUpperCase();
  if (normal === '' || normal.length > 60 || !/^[A-Z0-9._\-/#]+$/.test(normal)) throw fail('invalid');
  return normal;
}

export function readLine(value: unknown): LineIn {
  const one = check.object(value);
  const pricedPer = one.pricedPer;
  if (pricedPer !== 1 && pricedPer !== 1000) throw fail('invalid');
  return {
    id: check.uuid(one.id),
    variantId: check.uuid(one.variantId),
    unitId: nullable(check.uuid)(one.unitId ?? null),
    quantity: whole(one.quantity, 1),
    unitPrice: money(one.unitPrice),
    pricedPer,
    discount: money(one.discount),
    total: money(one.total),
    taxCategory: optional(one.taxCategory, nullable((v) => check.text(v, 50))) ?? null,
    taxAmount: optional(one.taxAmount, money) ?? 0,
    nameAtSale: check.text(one.nameAtSale, 200),
  };
}

export function readLines(value: unknown): LineIn[] {
  const lines = list(value, 500).map(readLine);
  if (lines.length === 0 || new Set(lines.map((line) => line.id)).size !== lines.length) throw fail('invalid');
  return lines;
}

export function readPayment(value: unknown): PaymentIn {
  const one = check.object(value);
  if (!PAYMENT_METHODS.includes(one.method as PaymentMethod)) throw fail('invalid');
  const method = one.method as PaymentMethod;
  const ref = one.reference === undefined || one.reference === null || one.reference === '' ? null : reference(one.reference);
  if (method === 'cash' && ref !== null) throw fail('invalid');
  // Missing is accepted, as sales still wait on devices that do not send it; a wrong one is refused.
  const provider = one.provider === undefined || one.provider === null ? null : one.provider;
  if (provider !== null && (method !== 'mobile_money' || !MOBILE_MONEY_PROVIDERS.includes(provider as MobileMoneyProvider))) throw fail('invalid');
  return { id: check.uuid(one.id), method, amount: whole(one.amount, 1), reference: ref, provider: provider as MobileMoneyProvider | null };
}

export function readApproval(value: unknown, allowed: readonly ApprovalAction[]): ApprovalIn {
  const one = check.object(value);
  if (!allowed.includes(one.action as ApprovalAction)) throw fail('invalid');
  if (one.method !== 'online' && one.method !== 'offline') throw fail('invalid');
  // Checked with the sale: one that is missing or does not verify refuses it with approval_invalid.
  const token = typeof one.token === 'string' && one.token.length <= 128 ? one.token : '';
  return {
    id: check.uuid(one.id),
    action: one.action as ApprovalAction,
    amount: approvalAmount(one.amount, one.action as ApprovalAction),
    approvedBy: check.uuid(one.approvedBy),
    method: one.method,
    token,
  };
}

function readDiscountReason(value: unknown): DiscountReason | null {
  if (value === undefined || value === null) return null;
  if (!DISCOUNT_REASONS.includes(value as DiscountReason)) throw fail('invalid');
  return value as DiscountReason;
}

export function readSale(body: unknown): SaleIn {
  const input = check.object(body);
  if (typeof input.isPractice !== 'boolean') throw fail('invalid');
  const payments = list(input.payments, 10).map(readPayment);
  const approvals = list(input.approvals ?? [], 4).map((one) => readApproval(one, SALE_APPROVAL_ACTIONS));
  let credit: SaleIn['credit'] = null;
  if (input.credit !== undefined && input.credit !== null) {
    const given = check.object(input.credit);
    credit = { returnId: check.uuid(given.returnId), amount: whole(given.amount, 1) };
  }
  const sale: SaleIn = {
    id: check.uuid(input.id),
    tillId: check.uuid(input.tillId),
    shiftId: check.uuid(input.shiftId),
    number: whole(input.number, 1),
    deviceTime: deviceTime(input.deviceTime),
    isPractice: input.isPractice,
    lines: readLines(input.lines),
    saleDiscount: money(input.saleDiscount),
    discountReason: readDiscountReason(input.discountReason),
    discountNote: optional(input.discountNote, nullable((value) => (value === '' ? null : check.text(value, 200)))) ?? null,
    total: money(input.total),
    payments,
    change: money(input.change),
    approvals,
    parkedSaleId: optional(input.parkedSaleId, nullable(check.uuid)) ?? null,
    credit,
  };
  // A practice sale is never paid from a return.
  if (credit && sale.isPractice) throw fail('invalid');
  const ids = [sale.id, ...sale.lines.map((one) => one.id), ...payments.map((one) => one.id), ...approvals.map((one) => one.id)];
  if (new Set(ids).size !== ids.length) throw fail('invalid');
  return sale;
}

// ---- The sums ----

export interface Sums {
  /** The lines before any discount. */
  subtotal: number;
  /** Every discount on the sale: the lines' own and the sale discount. */
  discount: number;
}

/**
 * Checks the sale's numbers, as the device should have made them: each line with lineTotal, the
 * sale discount shared with shareDiscount, payments that equal the total, where only cash may be
 * more and the difference is the change.
 */
export function checkSums(sale: SaleIn): Sums {
  let subtotal = 0;
  for (const line of sale.lines) {
    try {
      if (lineTotal(line) !== line.total) throw refuse('invalid', 'line_total');
      subtotal += lineTotal({ ...line, discount: 0 });
    } catch (error) {
      if (error instanceof ApiException) throw error;
      throw refuse('invalid', 'line_total');
    }
  }
  const totals = sale.lines.map((line) => line.total);
  const sum = totals.reduce((a, b) => a + b, 0);
  if (sum !== sale.total) throw refuse('invalid', 'sale_total');
  const shares = findShares(totals, sale.lines.map((line) => line.discount), sale.saleDiscount);
  if (!shares) throw refuse('invalid', 'sale_discount');

  // A swap's sale is paid in part from its return: the payments cover what is left.
  const credit = sale.credit?.amount ?? 0;
  if (credit > sale.total) throw refuse('invalid', 'credit');
  const due = sale.total - credit;
  const paid = sale.payments.reduce((a, b) => a + b.amount, 0);
  const notCash = sale.payments.filter((one) => one.method !== 'cash').reduce((a, b) => a + b.amount, 0);
  // Only cash may be more than what is due, and the difference is the change.
  if (notCash > due || paid - due !== sale.change || sale.change < 0) throw refuse('invalid', 'payments');
  if (!Number.isSafeInteger(subtotal) || subtotal > 2_147_483_647) throw refuse('invalid', 'line_total');
  const discount = subtotal - sale.total;
  // A reason goes with a discount, and a note with 'other'. A sale without a reason is still kept: it
  // may have waited on a device that does not send one yet.
  if (sale.discountReason !== null && discount === 0) throw refuse('invalid', 'discount_reason');
  if (sale.discountNote !== null && sale.discountReason === null) throw refuse('invalid', 'discount_reason');
  if (sale.discountReason === 'other' && sale.discountNote === null) throw refuse('invalid', 'discount_reason');
  if (sale.discountReason !== 'other' && sale.discountNote !== null) throw refuse('invalid', 'discount_reason');
  return { subtotal, discount };
}

/**
 * The share of the sale discount in each line, worked out as the device does: shareDiscount over
 * each line's total after its own discount. A line carries its own discount plus its share, and the
 * device does not send them apart. Each line's total after its own discount is its total plus its
 * share, so the right shares are the ones shareDiscount gives back unchanged from those totals.
 * Tried first: no line has its own discount, so the shares come from the lines before any
 * discount. Then, for lines with their own discount, settling from there. Null when no shares fit.
 */
export function findShares(totals: readonly number[], discounts: readonly number[], saleDiscount: number): number[] | null {
  if (saleDiscount === 0) return totals.map(() => 0);
  const give = (from: readonly number[]): number[] | null => {
    try {
      return shareDiscount(from, saleDiscount);
    } catch {
      return null;
    }
  };
  const fits = (shares: readonly number[]): boolean => {
    if (shares.some((share, i) => share > discounts[i]!)) return false;
    const back = give(totals.map((total, i) => total + shares[i]!));
    return back !== null && back.every((share, i) => share === shares[i]);
  };
  let shares = give(totals.map((total, i) => total + discounts[i]!));
  const seen = new Set<string>();
  for (let i = 0; shares && i < 50; i++) {
    if (fits(shares)) return shares;
    const key = shares.join(',');
    if (seen.has(key)) return null;
    seen.add(key);
    shares = give(totals.map((total, j) => total + shares![j]!));
  }
  return null;
}

// ---- Approval tokens ----

function tokenText(approvalId: string, businessId: string, action: ApprovalAction, saleId: string, approvedBy: string, amount: number): string {
  return ['v2', approvalId, businessId, action, saleId, approvedBy, String(amount)].join('|');
}

/** Bound to one approval, one business, one action, one target, one approver and one amount. */
export function approvalToken(approvalId: string, businessId: string, action: ApprovalAction, saleId: string, approvedBy: string, amount: number): string {
  return createHmac('sha256', settings.approvalSecret).update(tokenText(approvalId, businessId, action, saleId, approvedBy, amount)).digest('base64url');
}

export function tokenMatches(
  token: string, approvalId: string, businessId: string, action: ApprovalAction, saleId: string, approvedBy: string, amount: number,
): boolean {
  const expected = Buffer.from(approvalToken(approvalId, businessId, action, saleId, approvedBy, amount));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
