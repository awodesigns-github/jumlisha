import {
  type ApiError, type ApprovalAction, type ErrorCode, PAYMENT_METHODS, type PaymentMethod, lineTotal, shareDiscount,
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
}

export interface ApprovalIn {
  id: string;
  action: ApprovalAction;
  approvedBy: string;
  method: 'online' | 'offline';
  token: string | null;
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
  total: number;
  payments: PaymentIn[];
  change: number;
  approvals: ApprovalIn[];
  parkedSaleId: string | null;
}

export const APPROVAL_ACTIONS: readonly ApprovalAction[] = ['discount_above_limit', 'reference_used_before'];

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

function readPayment(value: unknown): PaymentIn {
  const one = check.object(value);
  if (!PAYMENT_METHODS.includes(one.method as PaymentMethod)) throw fail('invalid');
  const method = one.method as PaymentMethod;
  const ref = one.reference === undefined || one.reference === null || one.reference === '' ? null : reference(one.reference);
  if (method === 'cash' && ref !== null) throw fail('invalid');
  return { id: check.uuid(one.id), method, amount: whole(one.amount, 1), reference: ref };
}

function readApproval(value: unknown): ApprovalIn {
  const one = check.object(value);
  if (!APPROVAL_ACTIONS.includes(one.action as ApprovalAction)) throw fail('invalid');
  if (one.method !== 'online' && one.method !== 'offline') throw fail('invalid');
  const token = one.token === undefined || one.token === null ? null : one.token;
  if (token !== null && (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(token))) throw fail('invalid');
  if (one.method === 'online' && token === null) throw fail('invalid');
  return {
    id: check.uuid(one.id),
    action: one.action as ApprovalAction,
    approvedBy: check.uuid(one.approvedBy),
    method: one.method,
    token: token as string | null,
  };
}

export function readSale(body: unknown): SaleIn {
  const input = check.object(body);
  if (typeof input.isPractice !== 'boolean') throw fail('invalid');
  const payments = list(input.payments, 10).map(readPayment);
  const approvals = list(input.approvals ?? [], 4).map(readApproval);
  const sale: SaleIn = {
    id: check.uuid(input.id),
    tillId: check.uuid(input.tillId),
    shiftId: check.uuid(input.shiftId),
    number: whole(input.number, 1),
    deviceTime: deviceTime(input.deviceTime),
    isPractice: input.isPractice,
    lines: readLines(input.lines),
    saleDiscount: money(input.saleDiscount),
    total: money(input.total),
    payments,
    change: money(input.change),
    approvals,
    parkedSaleId: optional(input.parkedSaleId, nullable(check.uuid)) ?? null,
  };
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

  const paid = sale.payments.reduce((a, b) => a + b.amount, 0);
  const notCash = sale.payments.filter((one) => one.method !== 'cash').reduce((a, b) => a + b.amount, 0);
  // Only cash may be more than the total, and the difference is the change.
  if (notCash > sale.total || paid - sale.total !== sale.change || sale.change < 0) throw refuse('invalid', 'payments');
  if (!Number.isSafeInteger(subtotal) || subtotal > 2_147_483_647) throw refuse('invalid', 'line_total');
  return { subtotal, discount: subtotal - sale.total };
}

/**
 * The share of the sale discount in each line. A line's discount is its own discount plus its
 * share, and the share was worked out from the line's total after its own discount, which the
 * device does not send. That total is the line's total plus its share, so the shares are the ones
 * that shareDiscount gives back unchanged. Null when there are none within the line discounts.
 */
export function findShares(totals: readonly number[], discounts: readonly number[], saleDiscount: number): number[] | null {
  if (saleDiscount === 0) return totals.map(() => 0);
  const sum = totals.reduce((a, b) => a + b, 0);
  if (sum === 0) {
    // Every line is fully discounted: any split within the line discounts gives itself back.
    let left = saleDiscount;
    const shares = discounts.map((discount) => {
      const share = Math.min(discount, left);
      left -= share;
      return share;
    });
    return left === 0 ? shares : null;
  }
  const give = (shares: readonly number[]): number[] | null => {
    try {
      return shareDiscount(totals.map((total, i) => total + shares[i]!), saleDiscount);
    } catch {
      return null;
    }
  };
  // Start from each line's part of the sale discount, then settle.
  let shares: number[] | null = totals.map((total) => Number((BigInt(total) * BigInt(saleDiscount)) / BigInt(sum)));
  for (let i = 0; shares && i < 50; i++) {
    const next: number[] | null = give(shares);
    if (!next) return null;
    if (next.every((one, j) => one === shares![j])) return shares.every((one, j) => one <= discounts[j]!) ? shares : null;
    shares = next;
  }
  return null;
}

// ---- Approval tokens ----

function tokenText(approvalId: string, businessId: string, action: ApprovalAction, saleId: string, approvedBy: string): string {
  return ['v1', approvalId, businessId, action, saleId, approvedBy].join('|');
}

/** Bound to one approval, one business, one action, one sale and one approver. */
export function approvalToken(approvalId: string, businessId: string, action: ApprovalAction, saleId: string, approvedBy: string): string {
  return createHmac('sha256', settings.approvalSecret).update(tokenText(approvalId, businessId, action, saleId, approvedBy)).digest('base64url');
}

export function tokenMatches(token: string, approvalId: string, businessId: string, action: ApprovalAction, saleId: string, approvedBy: string): boolean {
  const expected = Buffer.from(approvalToken(approvalId, businessId, action, saleId, approvedBy));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
