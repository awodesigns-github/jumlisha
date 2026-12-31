/**
 * Phase 5: Money control. Shapes for D3 (return or swap), D4 (close the day), A5 (the day from
 * anywhere) and A6 (looking after the business). Money is whole shillings. Every id is a UUID made on
 * the device; sending the same thing twice adds nothing twice. Like sales, these are only ever added.
 */
import type { Approval, Payment, PaymentMethod } from './sales.js';

// ---- D3 Return or swap ----

/**
 * Returns of sales made on this device work without internet; a sale from another device needs it.
 * GET /api/sales/find?tillNumber=&saleNumber= | ?barcode=&from=&to= | ?from=&to= → SaleForReturn[].
 */
export interface SaleForReturn {
  id: string;
  tillNumber: number;
  number: number;
  deviceTime: string;
  total: number;
  lines: {
    id: string;
    nameAtSale: string;
    /** In the unit sold: pieces, or grams and millilitres when pricedPer is 1000. */
    quantity: number;
    pricedPer: 1 | 1000;
    /** The unit's name, such as a carton; null for the base unit. */
    unitName: string | null;
    total: number;
    /** Already returned from this line, in the unit sold. */
    returned: number;
  }[];  /** How it was paid, less earlier refunds by each method, so refunds go back the same way. */
  payments: { method: PaymentMethod; paid: number; refunded: number }[];
}

export interface ReturnLine {
  id: string;
  saleLineId: string;
  /** In the unit sold; at most what is left to return on that line. */
  quantity: number;
  goesTo: 'shelf' | 'damaged';
  /** returnValue() for this line: what was really paid for these, after discounts. */
  value: number;
}

/**
 * POST /api/returns → ReturnSaved. Sent from the device's waiting list like a sale.
 * value = the sum of the lines' values. Money going out = value − swapCredit, paid as `refunds`.
 * A swap is this return plus a new sale with `credit` pointing here: the customer pays or gets back
 * only the difference, and the first sale never changes.
 * A manager or owner must approve (action 'refund') when any money goes out. A manager may not approve
 * a return they started; an owner may, and it is flagged under "Needs your attention".
 */
export interface ReturnNew {
  id: string;
  originalSaleId: string;
  tillId: string;
  shiftId: string;
  deviceTime: string;
  reason: string;
  lines: ReturnLine[];
  value: number;
  /** The part of the value used for the swap sale; 0 when it is not a swap. */
  swapCredit: number;
  /** The new sale of a swap, sent through POST /api/sales with `credit`. */
  swapSaleId: string | null;
  /** Money going out. Cash refunds lower the till's expected cash. */
  refunds: Payment[];
  approvals: Approval[];
}

export interface ReturnSaved {
  saved: string;
  flagged: boolean;
}

/** The sale of a swap carries this, on Sale.credit. The payments then cover total − amount. */
export interface SaleCredit {
  returnId: string;
  amount: number;
}

// ---- D4 Cash and closing the day ----

/** Tanzanian notes and coins, largest first, for counting a till by note. */
export const DENOMINATIONS = [10000, 5000, 2000, 1000, 500, 200, 100, 50] as const;

/** POST /api/cash-movements → 204. Recorded when it happens; works without internet. */
export interface CashMovement {
  id: string;
  shiftId: string;
  direction: 'in' | 'out';
  amount: number;
  reason: string;
  deviceTime: string;
}

/**
 * Closing works without internet. The count is saved first; only then is the expected amount shown.
 * Expected cash = opening cash + cash sales + cash added − cash refunds − cash taken out.
 * POST /api/shifts/:id/count → ShiftCounted. The server never sends an expected amount before this.
 */
export interface ShiftCount {
  /** Number of each note or coin. */
  byNote: { note: (typeof DENOMINATIONS)[number]; count: number }[];
  counted: number;
  deviceTime: string;
  /** The device's own expected figure, sent after the count is saved; a different server figure raises count_difference. */
  expected?: number;
}

/**
 * GET /api/shifts/:id → ShiftState, for the till's cashier, managers and the owner. The expected amount
 * appears only once the shift is counted.
 */
export interface ShiftState {
  id: string;
  tillNumber: number;
  openedBy: string;
  openedAt: string;
  state: 'open' | 'counted' | 'closed';
  /** Set once counted. */
  count: ShiftCounted | null;
}

export interface ShiftCounted {
  expected: number;
  counted: number;
  /** counted − expected: below 0 is missing, above 0 is extra. */
  difference: number;
  /** Other payments taken in this shift, for the summary. */
  byMethod: { method: PaymentMethod; amount: number }[];
}

/**
 * POST /api/shifts/:id/close → 204. A manager or owner approves (action 'close_shift'); a difference
 * needs an explanation. A cashier may close their own till (run_own_shift) but not approve it.
 */
export interface ShiftClose {
  explanation: string | null;
  deviceTime: string;
  approvals: Approval[];
}

// ---- A5 The day from anywhere ----

/** GET /api/today?date= → Today, for the owner and managers. Profit only with see_profit. */
export interface Today {
  date: string;
  sales: { total: number; count: number };
  byMethod: { method: PaymentMethod; amount: number }[];
  returns: { total: number; count: number };
  discounts: number;
  profit: number | null;
  tills: {
    tillId: string;
    tillNumber: number;
    name: string;
    state: 'open' | 'counted' | 'closed' | 'idle';
    difference: number | null;
    /** The shift that is open or counted, so the owner can finish it. */
    shiftId: string | null;
    /** The till's device was removed: only the owner can count and close its shift. */
    deviceRemoved: boolean;
  }[];
  needsAttention: AttentionItem[];
  /** Figma 9.3: the five best sellers today by money taken. */
  sellingMost: { productId: string; name: string; quantity: number; total: number }[];
  /** Figma 9.3: counted products with stock and no sale in the last 30 days, at most 10, longest first. */
  notMoving: { productId: string; name: string; onHand: number; lastSoldAt: string | null }[];
}

export interface AttentionItem {
  id: string;
  kind:
    | 'offline_approval'
    | 'own_refund'
    | 'role_removed_sale'
    | 'closing_difference'
    | 'count_difference'
    | 'reference_used_before';
  at: string;
  byName: string;
  /** What to open: a sale, return, shift or count id. */
  targetId: string;
  amount: number | null;
  /**
   * Figma "Mark as seen" (flags) and "Mark as checked" (differences): POST /api/attention/:id/seen → 204,
   * owner and managers, kept as a record. A seen item leaves the list and stays in the history.
   */
  seen: { byName: string; at: string } | null;
}

/** GET /api/sales?from=&to=&tillId=&cursor= → SalesPage, newest first. */
export interface SaleRow {
  id: string;
  tillNumber: number;
  number: number;
  deviceTime: string;
  byName: string;
  total: number;
  methods: PaymentMethod[];
  hasReturn: boolean;
  flagged: boolean;
}

export interface SalesPage {
  rows: SaleRow[];
  cursor: string | null;
}

/** GET /api/sales/:id → SaleDetail: the sale, its payments, approvals and returns. */
export interface SaleDetail extends Omit<SaleForReturn, 'payments'> {
  byName: string;
  payments: Payment[];
  /** What may still go back by each method, as in SaleForReturn.payments. */
  refundable: SaleForReturn['payments'];
  /** approvedBy is the approver's name. */
  approvals: { action: string; approvedBy: string; method: 'online' | 'offline' }[];
  returns: { id: string; deviceTime: string; value: number; byName: string }[];
}

// ---- A6 Looking after the business ----

/** GET /api/business → BusinessDetails. PUT /api/business → 204 (owner). */
export interface BusinessDetails {
  name: string;
  phone: string | null;
  address: string | null;
  /** TIN, printed on the slip when set. */
  taxNumber: string | null;
  /** Printed at the bottom of the slip. */
  slipFooter: string | null;
}

/** GET /api/devices → DeviceRow[] (owner and managers). POST /api/devices/:id/till makes one a till (see sales.ts). DELETE /api/devices/:id → 204 (owner; audited). */
export interface DeviceRow {
  id: string;
  name: string;
  /** The system it runs, from its browser, such as "Android 14, Chrome". Null when unknown. */
  system: string | null;
  /** When it was made a till; null when it is not a till. */
  tillSince: string | null;
  lastSeen: string;
  tillNumber: number | null;
  /** Sales still to arrive cannot be known; this is the last sale the server has from it. */
  lastSaleAt: string | null;
  isThisDevice: boolean;
}

/**
 * Figma 9.8: each file can also be downloaded alone, GET /api/export/:file.csv where file is one of
 * EXPORT_FILES (owner; audited).
 */
export const EXPORT_FILES = ['products', 'stock', 'sales', 'sale-lines', 'payments', 'returns', 'shifts', 'cash-movements', 'people'] as const;
export type ExportFile = (typeof EXPORT_FILES)[number];
/** Figma 9.8: `?from=&to=` (dates, Dar es Salaam time) limits the dated files to a period, such as this month or this year. Products, stock and people are always whole. */

/**
 * GET /api/export.zip → everything the business has, as CSV files in one zip (owner; audited):
 * products, stock, sales, sale lines, payments, returns, shifts, cash movements, people (no passwords).
 */

/** "How it looks" is kept on the device for each person: language, light or dark, text size. */
export interface HowItLooks {
  language: 'en' | 'sw';
  theme: 'light' | 'dark' | 'device';
  textSize: 'normal' | 'large';
}
