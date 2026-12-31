/**
 * Phase 3: Selling. The shapes the app and the server agree on for D1, D2 and the practice sale of A1.
 * A sale is made and saved on the device first, then sent. Every id is a UUID made on the device,
 * so sending the same thing again adds nothing twice. Money is whole shillings.
 */

export const PAYMENT_METHODS = ['cash', 'mobile_money', 'card', 'bank'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Mobile money networks in Tanzania, recorded with a mobile money payment (drawn in Figma 4.2). */
export const MOBILE_MONEY_PROVIDERS = ['mpesa', 'mixx', 'airtel_money', 'halopesa', 'other'] as const;
export type MobileMoneyProvider = (typeof MOBILE_MONEY_PROVIDERS)[number];

/** Why a discount was given (drawn in Figma), required with any sale discount or line discount. */
export const DISCOUNT_REASONS = ['regular_customer', 'damaged_item', 'bulk', 'price_match', 'other'] as const;
export type DiscountReason = (typeof DISCOUNT_REASONS)[number];

// ---- Tills ----

/**
 * GET /api/tills → Till[]. POST /api/tills/this-device → Till: makes this device a till, or returns
 * the till it already is. Needs internet once, before the first sale on a device. Manager or owner.
 * POST /api/devices/:id/till → Till: the same for another device of the business, from the Devices
 * list (manager or owner; body { name? }). GET /api/tills/this-device → { till: Till | null }: whether this
 * device is a till, for anyone who may sell, so a cashier can start on a device set up from afar.
 */
export interface Till {
  id: string;
  /** Shown on slips when the shop has more than one till. */
  number: number;
  name: string;
}

export interface ThisDeviceTill {
  deviceId: string;
  name?: string;
}

// ---- Shifts ----

/** POST /api/shifts → 204. Made on the device and sent like a sale. Closing comes in phase 5. */
export interface ShiftOpened {
  id: string;
  tillId: string;
  openingCash: number;
  deviceTime: string;
}

// ---- Approvals ----

/**
 * A manager or owner signs on the till for one action, one time. It never changes who is signed in.
 * Online: POST /api/approvals → ApprovalToken, checked by the server when the sale arrives.
 * Offline: the device checks the password against what it keeps for a manager who has signed in on
 * it before; the server records it as `offline` and shows it to the owner.
 */
export type ApprovalAction = 'discount_above_limit' | 'reference_used_before' | 'refund' | 'close_shift';

export interface ApprovalAsk {
  action: ApprovalAction;
  /** The sale it is for; for 'refund' the return id, for 'close_shift' the shift id. */
  saleId: string;
  /**
   * What is approved, bound into the token: for 'discount_above_limit' the sale's total discount, for
   * 'reference_used_before' the payment amount, for 'refund' the money going out, for 'close_shift' the
   * difference (counted − expected). The server refuses a sale, return or close whose amount differs.
   */
  amount: number;
  login: string;
  password: string;
}

export interface ApprovalToken {
  approvalId: string;
  approvedBy: string;
  token: string;
  /**
   * The approver's key for this device, so they can approve here offline later. Never sent in the
   * clear to another person's session: sealed by the server under the approver's password.
   */
  sealedKey: SealedDeviceKey;
}

/**
 * A DeviceKey sealed by the server with AES-256-GCM under PBKDF2-SHA-256(password, salt, 600,000
 * rounds, 32 bytes), the same way the device seals keys itself, so only the approver's password opens it.
 * All binary values are base64url. The plaintext is the 32 key bytes.
 */
export interface SealedDeviceKey {
  personId: string;
  deviceId: string;
  salt: string;
  iv: string;
  data: string;
}

export interface Approval {
  id: string;
  action: ApprovalAction;
  /** As in ApprovalAsk; bound into the token. */
  amount: number;
  approvedBy: string;
  method: 'online' | 'offline';
  /**
   * Online: the token from POST /api/approvals.
   * Offline: hex HMAC-SHA256 with the approver's device key over
   * `${approval.id}|${saleId}|${action}|${approvedBy}|${deviceId}|${amount}`, where saleId and amount are
   * as in ApprovalAsk (a return id or shift id for refunds and closes). The server checks it and refuses
   * a sale whose offline approval does not verify, or whose approver may not approve it.
   */
  token: string;
}

/**
 * POST /api/device-key → DeviceKey. For a manager or owner signed in on this device (and returned by
 * POST /api/approvals for the approver). The device keeps it only encrypted with a key derived from the
 * person's password (PBKDF2 then AES-GCM), so it also serves to check the password offline.
 * A new key replaces the old one for that person and device. Removing the device or the person's
 * manager and owner roles makes it useless.
 */
export interface DeviceKey {
  personId: string;
  deviceId: string;
  /** 32 random bytes, base64url. */
  key: string;
}

// ---- Sales ----

export interface SaleLine {
  id: string;
  variantId: string;
  /** Null for the base unit. */
  unitId: string | null;
  /** In the unit sold: pieces, cartons, or grams and millilitres for weighed items. */
  quantity: number;
  /** For `pricedPer` of the unit: 1, or 1000 for a price per kilogram or litre. */
  unitPrice: number;
  pricedPer: 1 | 1000;
  /** The line's own discount plus its share of the sale discount. */
  discount: number;
  /** lineTotal() of the above. */
  total: number;
  taxCategory: string | null;
  taxAmount: number;
  /** Copied so the slip never changes when the product does. Cost is added by the server. */
  nameAtSale: string;
}

export interface Payment {
  id: string;
  method: PaymentMethod;
  amount: number;
  /** For mobile money, card and bank: the number on the message or the card machine's slip. */
  reference: string | null;  /** For mobile money only: which network. Null for other methods. */
  provider?: MobileMoneyProvider | null;
}

/**
 * POST /api/sales → SaleSaved. Sent from the device's waiting list, oldest first.
 * The server checks the totals, the rights and the approvals, adds the stock movements, and answers
 * the same way to a sale it already has. A refused sale answers 409 or 422 and the device keeps it aside.
 */
export interface Sale {
  id: string;
  tillId: string;
  shiftId: string;
  /** Counts up on each till. A sale is found by till and number. */
  number: number;
  deviceTime: string;
  /** A practice sale never touches stock, money or reports. */
  isPractice: boolean;
  lines: SaleLine[];
  /** The sale discount before it is shared over the lines. */
  saleDiscount: number;
  /** Needed when any discount is given; `discountNote` is needed with 'other'. */
  discountReason?: DiscountReason | null;
  discountNote?: string | null;
  total: number;
  payments: Payment[];
  /** Cash taken minus the cash part of the total. */
  change: number;
  approvals: Approval[];
  /** The parked sale it came from, if any. */
  parkedSaleId: string | null;
  /** The new sale of a swap: the return it is paid from in part (phase 5). Payments cover total − credit. */
  credit?: import('./day.js').SaleCredit | null;
}

export interface SaleSaved {
  saved: string;
  /** The server found something the owner should look at, such as an offline approval. */
  flagged: boolean;
}

/** GET /api/payments/reference/:reference → { usedBy: { tillNumber, saleNumber } | null }. */
export interface ReferenceUse {
  usedBy: { tillNumber: number; saleNumber: number } | null;
}

/** POST /api/parked-sales → 204. Kept on the device and sent for the record. */
export interface ParkedSale {
  id: string;
  tillId: string;
  name: string;
  lines: SaleLine[];
  deviceTime: string;
}

/**
 * Splits a sale discount over the lines in proportion to their totals, so a return gives back
 * what was really paid. Implemented in money.ts as shareDiscount().
 */
export type ShareDiscount = (lineTotals: readonly number[], saleDiscount: number) => number[];
