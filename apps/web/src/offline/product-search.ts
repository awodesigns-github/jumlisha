/**
 * Search by name and barcode on the device. Pure, so it can be measured without a browser.
 *
 * Each product list gets an index once (folded name, its barcodes), kept in a WeakMap against that
 * very array. The device copy builds it when it loads, so the first letter typed does not pay for it.
 * A list that is not the device copy gets one the first time it is searched.
 */
import { readBarcode, type BarcodeFound, type Product } from '@jumlisha/shared';

interface Entry {
  product: Product;
  /** Lower case, accents taken off. */
  name: string;
  /** Every barcode, joined with spaces, for a search by part of a code. */
  codes: string;
}

export interface ProductIndex {
  entries: Entry[];
  /** Stored code (as readBarcode returns it) to where it is printed. */
  byCode: Map<string, BarcodeFound>;
}

const indexes = new WeakMap<readonly Product[], ProductIndex>();

export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function indexOf(products: readonly Product[]): ProductIndex {
  let index = indexes.get(products);
  if (!index) {
    const byCode = new Map<string, BarcodeFound>();
    const entries = products.map((product) => {
      const codes: string[] = [];
      for (const variant of product.variants) {
        for (const barcode of variant.barcodes) {
          codes.push(barcode.code);
          byCode.set(barcode.code, { productId: product.id, variantId: variant.id, unitId: barcode.unitId });
        }
      }
      return { product, name: fold(product.name), codes: codes.join(' ') };
    });
    index = { entries, byCode };
    indexes.set(products, index);
  }
  return index;
}

/**
 * Name and barcode search. Every word must be in the name, case and accents ignored.
 * A whole barcode (8, 12 or 13 digits) finds its product; 4 or more digits also find a barcode
 * that holds them, so a person can type the end of a code they cannot scan.
 * Same shape and order as before: the order of `products` is kept.
 */
export function searchProducts(products: readonly Product[], query: string, categoryId: string | null): Product[] {
  const { entries, byCode } = indexOf(products);
  const words = fold(query).split(/\s+/).filter(Boolean);
  const code = readBarcode(query);
  const exact = code === null ? undefined : byCode.get(code)?.productId;
  const digits = /^\d{4,13}$/.test(query.trim()) ? query.trim() : null;
  const found: Product[] = [];
  for (const entry of entries) {
    if (categoryId && entry.product.categoryId !== categoryId) continue;
    if (
      entry.product.id === exact ||
      (digits !== null && entry.codes.includes(digits)) ||
      words.every((word) => entry.name.includes(word))
    ) {
      found.push(entry.product);
    }
  }
  return found;
}

export function hasBarcode(product: Product, code: string): boolean {
  return product.variants.some((variant) => variant.barcodes.some((barcode) => barcode.code === code));
}

/** Who has this code in the list, or null. `code` as readBarcode returns it. */
export function barcodeIn(products: readonly Product[], code: string): BarcodeFound | null {
  return indexOf(products).byCode.get(code) ?? null;
}
