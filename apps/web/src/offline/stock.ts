/**
 * Stock left for the screens (E4 Stock, the product page, Sell): one view of the stock copy
 * (stock-copy.ts), the products copy, and what this device sold or counted that the server has not
 * counted yet (sale-store.ts stockLeft). Works without internet.
 *
 * Only for people who may see stock: a helper gets no rows at all.
 */
import type { Product, Variant } from '@jumlisha/shared';
import { useMemo, useSyncExternalStore } from 'react';
import { useSession } from '../screens/session';
import { useProducts } from './products-copy';
import { stockLeft, useSaleStore } from './sale-store';
import { refreshStock, stockCopyState, stockCopyVersion, subscribeStockCopy, type StockCopyState } from './stock-copy';

export { refreshStock } from './stock-copy';
export { stockLeft, stockLeftOf, type StockLeft } from './sale-store';

export interface StockRow {
  product: Product;
  variant: Variant;
  /** Base units: pieces, grams or millilitres. */
  left: number;
  /** A counted product below zero. */
  checkShelf: boolean;
  /** A counted product at or below its low level. */
  isLow: boolean;
}

export interface StockView extends StockCopyState {
  /** Every variant with stock, by product name. Undefined until the products copy is read, or for a person who may not see stock. */
  rows: StockRow[] | undefined;
  /** Rows marked "Check shelf". */
  checkShelf: StockRow[];
  /** Rows at or below their low level. */
  low: StockRow[];
  /** Asks the server what changed: after a delivery or a correction. Never throws. */
  refresh: () => Promise<void>;
}

/** Stock left of every item of the session's business, from the device first. Re-renders on any change. */
export function useStock(): StockView {
  const { me } = useSession();
  const businessId = me?.current?.id ?? null;
  const { products } = useProducts();
  // Chooses the business and person on the device too, as Sell does.
  const sales = useSaleStore(me);
  const version = useSyncExternalStore(subscribeStockCopy, stockCopyVersion, () => 0);
  const state = stockCopyState(businessId);
  const rows = useMemo(() => {
    if (!products || sales.businessId !== businessId) return undefined;
    const all: StockRow[] = [];
    for (const product of products) {
      for (const variant of product.variants) {
        const one = stockLeft(product, variant);
        if (one) all.push({ product, variant, ...one });
      }
    }
    return all;
    // `version` and `sales` change when the stock copy or this device's unsent sales change.
  }, [products, sales, version, businessId]);
  const shown = state.held || rows?.length ? rows : undefined;
  return {
    ...state,
    rows: shown,
    checkShelf: shown?.filter((row) => row.checkShelf) ?? [],
    low: shown?.filter((row) => row.isLow) ?? [],
    refresh: refreshStock,
  };
}
