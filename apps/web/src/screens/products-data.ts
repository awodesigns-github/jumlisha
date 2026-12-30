/**
 * Where the screens get products and categories from. Products come from the device copy
 * (apps/web/src/offline/products-copy.ts); categories still come from the server.
 */
import type { Category } from '@jumlisha/shared';
import { useCallback, useEffect, useState } from 'react';
import { api, asFailure, ApiFailure } from './api';

export { loadAllProducts, keepProduct, useProducts, searchProducts, hasBarcode, findBarcode } from '../offline/products-copy';

let keptCategories: Category[] | undefined;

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
