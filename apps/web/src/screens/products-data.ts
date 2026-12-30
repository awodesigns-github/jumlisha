/**
 * Where the screens get products and categories from. For now it reads the server.
 * Kept thin so the Offline and devices agent can swap it for the device copy (phase 2, task 5).
 */
import { readBarcode, type BarcodeFound, type Category, type Product } from '@jumlisha/shared';
import { useCallback, useEffect, useState } from 'react';
import { api, asFailure, ApiFailure } from './api';

/** The last list read, shown at once on the next screen while a fresh one is fetched. */
let kept: Product[] | undefined;
let keptCategories: Category[] | undefined;

export async function loadAllProducts(): Promise<Product[]> {
  const byId = new Map<string, Product>();
  let since: string | undefined;
  for (;;) {
    const page = await api.productPage(since);
    page.products.forEach((product) => byId.set(product.id, product));
    page.removed.forEach((id) => byId.delete(id));
    since = page.cursor;
    if (!page.more) break;
  }
  kept = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  return kept;
}

/** Puts a product just saved into the kept list, so the next screen shows it at once. */
export function keepProduct(product: Product): void {
  if (!kept) return;
  kept = [...kept.filter((other) => other.id !== product.id), product].sort((a, b) => a.name.localeCompare(b.name));
}

export function useProducts() {
  const [products, setProducts] = useState<Product[] | undefined>(kept);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const load = useCallback(async () => {
    try {
      setProducts(await loadAllProducts());
      setFailure(null);
    } catch (error) {
      setFailure(asFailure(error));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { products, failure, load };
}

export function useCategories() {
  const [categories, setCategories] = useState<Category[] | undefined>(keptCategories);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const load = useCallback(async () => {
    try {
      keptCategories = [...(await api.categories())].sort((a, b) => a.position - b.position);
      setCategories(keptCategories);
      setFailure(null);
    } catch (error) {
      setFailure(asFailure(error));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { categories, failure, load };
}

/** Name and barcode search, in the shop's own words. Letters only, case and accents ignored. */
export function searchProducts(products: readonly Product[], query: string, categoryId: string | null): Product[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const code = readBarcode(query);
  return products.filter((product) => {
    if (categoryId && product.categoryId !== categoryId) return false;
    if (code && hasBarcode(product, code)) return true;
    const name = fold(product.name);
    return words.every((word) => name.includes(word));
  });
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function hasBarcode(product: Product, code: string): boolean {
  return product.variants.some((variant) => variant.barcodes.some((barcode) => barcode.code === code));
}

/** Who has this barcode, or null when nobody does. `code` is as readBarcode returns it. */
export async function findBarcode(code: string): Promise<BarcodeFound | null> {
  try {
    return await api.barcode(code);
  } catch (error) {
    if (error instanceof ApiFailure && error.code === 'not_found') return null;
    throw error;
  }
}
