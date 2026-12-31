/**
 * "Scan or find the next item", shared by a delivery, a count and a shelf check: a search field that
 * a USB scanner types into, a camera button, and the first matches by name under it.
 */
import { readBarcode, type Product, type Variant } from '@jumlisha/shared';
import { useMemo, useState } from 'react';
import { SearchField } from '../ui/field';
import { CardList, CardRow } from '../ui/screen';
import { useText } from '../ui/text';
import type { ScanProblemKind } from './scan';
import { ScanSheet } from './products';
import { searchProducts, useProducts } from './products-data';
import { itemName } from './stock-parts';

const SHOWN = 8;

export interface Picked {
  product: Product;
  variant: Variant;
  unitId: string | null;
}

export function ItemFinder({ label, categoryId = null, onPick, onCode, onProblem, filter }: {
  label: string;
  /** Only this shelf's items in the matches. A scan still finds any item. */
  categoryId?: string | null;
  onPick: (picked: Picked) => void;
  /** A barcode typed, scanned with the camera, or sent by a USB scanner into the field. */
  onCode: (code: string) => void;
  onProblem: (kind: ScanProblemKind) => void;
  filter?: (product: Product) => boolean;
}) {
  const { t } = useText();
  const { products } = useProducts();
  const [query, setQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const matches = useMemo(() => {
    if (!products || !query.trim() || readBarcode(query)) return [];
    return searchProducts(products, query, categoryId)
      .filter((product) => !filter || filter(product))
      .flatMap((product) => product.variants.map((variant) => ({ product, variant })))
      .slice(0, SHOWN);
  }, [products, query, categoryId, filter]);

  return (
    <div className="flex flex-col gap-8">
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (readBarcode(query)) {
            onCode(query);
            setQuery('');
          }
        }}
      >
        <SearchField label={label} value={query} onChange={(event) => setQuery(event.target.value)} onScan={() => setScanning(true)} scanLabel={t.stock.scan} />
      </form>
      {matches.length > 0 && (
        <CardList label={label}>
          {matches.map(({ product, variant }) => (
            <CardRow
              key={variant.id}
              title={itemName(product, variant)}
              onClick={() => {
                setQuery('');
                onPick({ product, variant, unitId: null });
              }}
            />
          ))}
        </CardList>
      )}
      <ScanSheet
        open={scanning}
        onClose={() => setScanning(false)}
        onCode={(code) => {
          setScanning(false);
          onCode(code);
        }}
        onProblem={(kind) => {
          setScanning(false);
          onProblem(kind);
        }}
      />
    </div>
  );
}
