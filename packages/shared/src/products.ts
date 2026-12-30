/**
 * Phase 2: Products. The shapes the app and the server agree on for E1, E2 and E3.
 * Money is whole shillings. Quantities are whole pieces, grams or millilitres.
 * Every record id is a UUID made on the device, so sending twice adds nothing twice.
 */

export type BaseUnit = 'piece' | 'gram' | 'millilitre';
export type ProductStatus = 'ready' | 'needs_price' | 'not_found';

/** A price for a weighed item is per kilogram or litre; for pieces it is per piece. */
export function pricedPer(unit: BaseUnit): 1 | 1000 {
  return unit === 'piece' ? 1 : 1000;
}

// Errors use ApiError from people.ts: barcode_invalid, barcode_in_use (with productId and
// productName, so the screen names the product that has it), category_name_in_use,
// default_category (the default cannot be deleted) and not_found.

// ---- E3 Categories ----

/** GET /api/categories → Category[], in position order. Exactly one is the default, "Other". */
export interface Category {
  id: string;
  name: string;
  position: number;
  isDefault: boolean;
  productCount: number;
}

/** POST /api/categories → Category. */
export interface CategoryNew {
  id: string;
  name: string;
}

/** PUT /api/categories/:id → Category. Name or place. The default can be renamed but not deleted. */
export interface CategoryChange {
  name?: string;
  position?: number;
}

/** DELETE /api/categories/:id → 204. Its products move to the default. Refused for the default. */

// ---- E1 Products ----

export interface Unit {
  id: string;
  /** "Carton", "Pack of 6". */
  name: string;
  /** How many base units it holds: a carton of 24 has 24. */
  contains: number;
  price: number;
}

export interface Variant {
  id: string;
  /** Empty for a product without options. For example { Size: "500 ml" }. */
  optionValues: Record<string, string>;
  price: number;
  /** Left out of every answer to someone who may not see cost. */
  cost?: number | null;
  barcodes: Barcode[];
  units: Unit[];
  /** Sum of stock movements, in base units. Only for people who may see stock. */
  stockOnHand?: number;
  /** Stock is below zero on a counted product. Only for people who may see stock. */
  checkShelf?: boolean;
}

export interface Barcode {
  /** Stored as readBarcode returns it: text, 8 or 13 digits. */
  code: string;
  /** Null for the base unit, or the unit the code is printed on. */
  unitId: string | null;
}

/** GET /api/products/:id → Product. GET /api/products?since=<cursor> → ProductPage, for the device's copy. */
export interface Product {
  id: string;
  name: string;
  categoryId: string;
  baseUnit: BaseUnit;
  isCounted: boolean;
  lowAt: number | null;
  taxCategory: string | null;
  status: ProductStatus;
  /** A product without options has exactly one variant. */
  variants: Variant[];
  updatedAt: string;
}

export interface ProductPage {
  /** The business of the session that fetched it. The device saves the page only into that business's copy. */
  businessId: string;
  products: Product[];
  /** Ids of products removed since the cursor. */
  removed: string[];
  /** Pass as `since` next time. */
  cursor: string;
  /** More pages wait. */
  more: boolean;
}

/**
 * POST /api/products → Product. Name and price are the only required fields.
 * With no category it goes to the default. With a barcode, it is checked as in E2.
 */
export interface ProductNew {
  id: string;
  name: string;
  /** For a product without options. */
  price?: number;
  cost?: number | null;
  categoryId?: string;
  baseUnit?: BaseUnit;
  isCounted?: boolean;
  lowAt?: number | null;
  taxCategory?: string | null;
  barcode?: string;
  /** For a product with options. Each has its own id, price and optional barcode. */
  variants?: { id: string; optionValues: Record<string, string>; price: number; cost?: number | null; barcode?: string }[];
  units?: (Unit & { variantId?: string; barcode?: string })[];
}

/**
 * PUT /api/products/:id → Product. Latest change by server time wins.
 * Options and units can change after saving, decided by Joseph on 31 December 2026.
 */
export interface ProductChange {
  name?: string;
  categoryId?: string;
  isCounted?: boolean;
  lowAt?: number | null;
  taxCategory?: string | null;
  /**
   * The whole list of variants after the change. A known id keeps its price (prices change only
   * through POST /api/variants/:id/price); a new id is added with its price; a missing id stops
   * being sold but stays in the history, because sales point at it. At least one must remain.
   */
  variants?: { id: string; optionValues: Record<string, string>; price?: number; cost?: number | null }[];
  /**
   * The whole list of units after the change, as in ProductNew. A changed unit price needs the right
   * to change prices, like any other price.
   */
  units?: (Unit & { variantId?: string })[];
}

/** POST /api/variants/:id/price → Variant. Adds a price_change; never edits an old one. Manager and owner. */
export interface PriceChange {
  price: number;
  cost?: number | null;
  reason?: string;
}

// ---- E2 Barcodes ----

/** POST /api/products/:id/barcodes → Product. Refused with barcode_invalid or barcode_in_use. */
export interface BarcodeNew {
  code: string;
  variantId: string;
  unitId?: string | null;
}

/** DELETE /api/products/:id/barcodes/:code → 204. */

/**
 * GET /api/barcodes/:code → BarcodeFound, or 404 not_found. The app looks on the device first;
 * this is for a code the device does not know yet.
 */
export interface BarcodeFound {
  productId: string;
  variantId: string;
  unitId: string | null;
}
