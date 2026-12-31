/**
 * Phase 4: Stock and bringing in a shop. Shapes for E4, A2, B1 and A3.
 * Quantities are whole base units: pieces, grams or millilitres. Money is whole shillings.
 * Every id is a UUID made on the device; sending the same thing twice adds nothing twice.
 */

export type StockReason = 'sale' | 'return' | 'delivery' | 'count' | 'damage' | 'correction' | 'import' | 'opening';

// ---- E4 Stock ----

/** GET /api/stock?since= → StockPage. Stock left for each variant, for people who may see stock. */
export interface StockLevel {
  variantId: string;
  productId: string;
  onHand: number;
  checkShelf: boolean;
  /** At or below the product's low level. */
  isLow: boolean;
}

export interface StockPage {
  /** The business of the session, as in ProductPage. */
  businessId: string;
  levels: StockLevel[];
  cursor: string;
  more: boolean;
}

/** GET /api/stock/:variantId/movements → StockMovement[], newest first, for the product page. */
export interface StockMovement {
  id: string;
  variantId: string;
  quantity: number;
  reason: StockReason;
  deviceTime: string;
  byName: string;
}

/**
 * POST /api/deliveries → 204. Receiving needs internet in the MVP. A stock keeper sees and enters
 * cost while receiving (see_cost_when_receiving). Each line adds a delivery movement.
 */
export interface Delivery {
  id: string;
  supplierName: string | null;
  deviceTime: string;
  lines: { id: string; variantId: string; unitId: string | null; quantity: number; unitCost: number | null }[];
}

/**
 * POST /api/stock/corrections → 204. Damage or a correction by hand, with a reason.
 * Also used for "How many now" when a product is added (reason opening).
 */
export interface StockCorrection {
  id: string;
  variantId: string;
  /** Positive or negative, in base units. */
  quantity: number;
  reason: 'damage' | 'correction' | 'opening';
  note: string | null;
  deviceTime: string;
}

/**
 * A count works without internet. Lines are sent from the waiting list as they are counted.
 * POST /api/counts → 204 opens it; POST /api/counts/:id/lines → 204 adds or replaces lines;
 * POST /api/counts/:id/accept → CountResult, manager, owner or stock keeper.
 * Each line is compared with the stock at the moment that item was counted: the server takes the
 * movements up to the line's countedAt, so a sale during the count makes no false difference.
 */
export interface CountOpened {
  id: string;
  /** A category, or null for the whole shop. */
  categoryId: string | null;
  deviceTime: string;
}

export interface CountLine {
  id: string;
  variantId: string;
  counted: number;
  countedAt: string;
}

/**
 * After accepting, each difference is explained (drawn in Figma 7.5): POST /api/counts/:id/reasons → 204.
 * Shown only after accepting, so the count is never steered by the expected number.
 */
/** As drawn in Figma 7.5, plus the reasons the server already took. */
export const COUNT_REASONS = ['damaged', 'expired', 'stolen', 'used_in_shop', 'not_recorded', 'miscounted_before', 'unknown', 'other'] as const;
export type CountReason = (typeof COUNT_REASONS)[number];

export interface CountReasons {
  lines: { variantId: string; reason: CountReason; note: string | null }[];
}

/** GET /api/stock/:variantId/summary?days=30 → StockSummary: sums per reason (Figma 7.6). */
export interface StockSummary {
  variantId: string;
  days: number;
  byReason: { reason: StockReason; quantity: number }[];
}

export interface CountResult {
  id: string;
  lines: { variantId: string; expected: number; counted: number; difference: number }[];
}

// ---- A2 Bring the old product list ----

/**
 * The device reads the file (CSV or XLSX), the person matches the columns, and the rows are sent.
 * Barcodes stay text: a leading 0 is never lost.
 * POST /api/imports → ImportResult (owner, manager; needs internet; at most 10,000 rows and 5 MB).
 */
export interface ImportRow {
  /** The row number in the file, for "Needs a look". */
  row: number;
  name: string;
  /** As typed in the file. "1,500", "1 500", "TSh 1,500" and "1500.00" all mean 1,500 shillings; "1500.50" is not whole. */
  price: string;
  cost?: string;
  barcode?: string;
  category?: string;
  stock?: string;
}

export interface ImportNew {
  id: string;
  fileName: string;
  /** Which file column went to which field, kept for the record. */
  mapping: Record<string, string>;
  rows: ImportRow[];
}

export type ImportProblem =
  | 'name_missing'
  | 'price_missing'
  | 'price_not_whole'
  | 'barcode_invalid'
  | 'barcode_in_use'
  | 'barcode_twice_in_file'
  | 'stock_not_whole'
  | 'too_long';

export interface ImportResult {
  id: string;
  added: number;
  /** Rows that wait in "Needs a look". */
  waiting: { row: number; problem: ImportProblem; values: ImportRow }[];
}

/** GET /api/imports → ImportBatch[]. POST /api/imports/:id/undo → 204, refused after the first real sale. */
export interface ImportBatch {
  id: string;
  fileName: string;
  added: number;
  waiting: number;
  createdAt: string;
  undoneAt: string | null;
  canUndo: boolean;
}

/** POST /api/imports/:id/rows/:row → ImportResult. Fix one waiting row and bring it in. */

/** GET /api/imports/:id/waiting → ImportResult['waiting']. The rows of an import that still wait. */

/**
 * GET /api/products/export.csv → the product list as CSV. Barcodes are written as text so a leading
 * 0 is kept, and a cell that starts with = + - @ is made safe. Owner only (download data), audited.
 */

// ---- B1 Check the shelves ----

/**
 * POST /api/shelf-checks → ShelfCheckSaved. Works without internet, sent from the waiting list.
 * Known item: result right, or price_different with seenPrice. Unknown item: result new, with a
 * name and seenPrice, and the server adds the product as needs_price.
 * The price a helper sees is only a suggestion until the owner accepts it.
 */
export interface ShelfCheck {
  id: string;
  /** The shelf is a category. */
  categoryId: string;
  variantId: string | null;
  barcode: string | null;
  result: 'right' | 'price_different' | 'new';
  seenPrice: number | null;
  name: string | null;
  deviceTime: string;
}

export interface ShelfCheckSaved {
  /** Set when someone checked this item before: shown as "Checked by … at …". */
  checkedBefore: { byName: string; at: string } | null;
}

/** GET /api/shelf-checks?categoryId= → ShelfSummary. What was checked and what was not found. */
export interface ShelfSummary {
  categoryId: string;
  checked: { variantId: string; byName: string; at: string; result: ShelfCheck['result'] }[];
  notFound: { variantId: string; productName: string }[];
}

// ---- A3 Accept prices and switch ----

/** GET /api/price-suggestions → PriceSuggestion[] waiting. Owner. */
export interface PriceSuggestion {
  id: string;
  productId: string;
  variantId: string;
  productName: string;
  oldPrice: number | null;
  newPrice: number;
  suggestedBy: string;
  at: string;
}

/** POST /api/price-suggestions/:id → 204. Accepting writes a price_change; refusing keeps the old price. */
export interface PriceDecision {
  decision: 'accept' | 'refuse';
}

/** GET /api/switch → SwitchList. POST /api/switch/start → 204, refused until all five are done. Owner. */
export interface SwitchList {
  shelvesChecked: { done: boolean; checked: number; total: number };
  pricesAccepted: { done: boolean; waiting: number };
  staffSignedIn: { done: boolean; signedIn: number; total: number };
  practiceSaleMade: { done: boolean };
  stockCounted: { done: boolean };
  isLive: boolean;
}
