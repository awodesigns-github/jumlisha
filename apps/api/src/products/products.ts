import type { BaseUnit, Barcode, Category, Product, ProductStatus, Role, Unit, Variant } from '@jumlisha/shared';
import { can, readBarcode } from '@jumlisha/shared';
import type pg from 'pg';
import { ApiException, fail } from '../common/errors.js';
import type { Auth } from '../auth/session.js';
import { audit } from '../people/me.js';

// ---- Checking what a request sends ----

/** The largest amount an integer column holds. Money and quantities are whole numbers. */
const MAX_WHOLE = 2_147_483_647;

/** Whole shillings, never negative, never a fraction. */
export function money(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_WHOLE) throw fail('invalid');
  return value;
}

/** A whole number from `min`. */
export function whole(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > MAX_WHOLE) throw fail('invalid');
  return value;
}

export function optional<T>(value: unknown, read: (value: unknown) => T): T | undefined {
  return value === undefined ? undefined : read(value);
}

export function nullable<T>(read: (value: unknown) => T): (value: unknown) => T | null {
  return (value) => (value === null ? null : read(value));
}

export function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') throw fail('invalid');
  return value;
}

export function baseUnit(value: unknown): BaseUnit {
  if (value !== 'piece' && value !== 'gram' && value !== 'millilitre') throw fail('invalid');
  return value;
}

/** As readBarcode stores it, or barcode_invalid. */
export function barcode(value: unknown): string {
  const code = typeof value === 'string' && value.length <= 20 ? readBarcode(value) : null;
  if (!code) throw fail('barcode_invalid');
  return code;
}

export function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw fail('invalid');
  return value;
}

// ---- Reading products back ----

interface ProductRow {
  id: string;
  name: string;
  category_id: string;
  base_unit: BaseUnit;
  is_counted: boolean;
  low_at: number | null;
  tax_category: string | null;
  status: ProductStatus;
  updated_at: Date;
}

interface VariantRow {
  id: string;
  product_id: string;
  option_values: Record<string, string>;
  price: number;
  cost: number | null;
}

interface UnitRow extends Unit {
  variant_id: string;
}

interface BarcodeRow {
  code: string;
  variant_id: string;
  unit_id: string | null;
}

/**
 * Stock left, for someone who may see stock. Phase 3: the Lead adds these two to Variant in
 * packages/shared. `stockOnHand` is in base units: pieces, grams or millilitres.
 */
export type VariantWithStock = Variant & { stockOnHand?: number; checkShelf?: boolean };

/**
 * Products of the transaction's business, in the order of `ids`. Ids it does not have are left
 * out. Cost is in the answer only for someone who may see it, and stock left only for someone
 * who may see stock. Variants and units that stopped being sold are left out.
 */
export async function loadProducts(db: pg.PoolClient, ids: string[], roles: readonly Role[]): Promise<Product[]> {
  if (ids.length === 0) return [];
  const seeCost = can(roles, 'see_cost');
  const seeStock = can(roles, 'see_stock');
  // One after another: one client runs one query at a time.
  const products = await db.query<ProductRow>(
    `select id, name, category_id, base_unit, is_counted, low_at, tax_category, status, updated_at
     from product where id = any($1)`,
    [ids],
    );
  const variants = await db.query<VariantRow>(
    `select id, product_id, option_values, price, cost from variant
     where product_id = any($1) and retired_at is null order by position, created_at, id`,
    [ids],
    );
  const units = await db.query<UnitRow>(
    `select u.id, u.variant_id, u.name, u.contains, u.price from unit u join variant v on v.id = u.variant_id
     where v.product_id = any($1) and v.retired_at is null and u.retired_at is null order by u.position, u.created_at, u.id`,
    [ids],
    );
  const barcodes = await db.query<BarcodeRow>(
    `select b.code, b.variant_id, b.unit_id from barcode b join variant v on v.id = b.variant_id
     left join unit u on u.id = b.unit_id
     where v.product_id = any($1) and v.retired_at is null and u.retired_at is null order by b.created_at, b.code`,
    [ids],
    );
  const stock = seeStock
    ? await db.query<{ variant_id: string; on_hand: string }>(
        `select m.variant_id, sum(m.quantity)::text as on_hand from stock_movement m join variant v on v.id = m.variant_id
         where v.product_id = any($1) group by m.variant_id`,
        [ids],
      )
    : null;
  const onHand = new Map(stock?.rows.map((row) => [row.variant_id, Number(row.on_hand)]));
  const byId = new Map(products.rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const product: Product = {
      id: row.id,
      name: row.name,
      categoryId: row.category_id,
      baseUnit: row.base_unit,
      isCounted: row.is_counted,
      lowAt: row.low_at,
      taxCategory: row.tax_category,
      status: row.status,
      variants: variants.rows
        .filter((variant) => variant.product_id === id)
        .map((variant): VariantWithStock => {
          const one: VariantWithStock = toVariant(variant, units.rows, barcodes.rows, seeCost);
          if (seeStock) {
            one.stockOnHand = onHand.get(variant.id) ?? 0;
            // Stock may go below zero: the sale goes ahead and the shelf is checked.
            one.checkShelf = row.is_counted && one.stockOnHand < 0;
          }
          return one;
        }),
      updatedAt: row.updated_at.toISOString(),
    };
    return [product];
  });
}

function toVariant(row: VariantRow, units: UnitRow[], barcodes: BarcodeRow[], seeCost: boolean): Variant {
  const variant: Variant = {
    id: row.id,
    optionValues: row.option_values,
    price: row.price,
    barcodes: barcodes
      .filter((one) => one.variant_id === row.id)
      .map((one): Barcode => ({ code: one.code, unitId: one.unit_id })),
    units: units
      .filter((one) => one.variant_id === row.id)
      .map((one): Unit => ({ id: one.id, name: one.name, contains: one.contains, price: one.price })),
  };
  // Left out, not set to null, for someone who may not see cost.
  if (seeCost) variant.cost = row.cost;
  return variant;
}

export async function loadProduct(db: pg.PoolClient, id: string, roles: readonly Role[]): Promise<Product> {
  const [product] = await loadProducts(db, [id], roles);
  if (!product) throw fail('not_found');
  return product;
}

/** The product changed, so the device copies fetch it again. */
export async function touchProduct(db: pg.PoolClient, productId: string): Promise<void> {
  await db.query('update product set updated_at = now() where id = $1', [productId]);
}

// ---- Pages of changed products, for the device's copies ----

const PAGE_SIZE = 500;
/**
 * A change is written at the time its transaction starts, and may become visible a little later.
 * The cursor never moves past this many seconds ago, so a late one is still sent.
 */
const SETTLE_SECONDS = 10;
const START_CURSOR = '0_00000000-0000-0000-0000-000000000000';
/** Microseconds since 1970, then the last product id. */
const CURSOR = /^(0|[1-9]\d{0,16})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
/** The year 3000 in microseconds: any cursor past it was never given out. */
const CURSOR_MAX = 32_503_680_000_000_000n;

export interface Cursor {
  text: string;
  micros: string;
  lastId: string;
}

/** The `since` of a page request, or a refusal. */
export function readCursor(since: unknown): Cursor {
  const start = since === undefined || since === '' ? START_CURSOR : since;
  if (typeof start !== 'string') throw fail('invalid');
  const match = CURSOR.exec(start);
  if (!match || BigInt(match[1]!) > CURSOR_MAX) throw fail('invalid');
  return { text: start, micros: match[1]!, lastId: match[2]! };
}

/**
 * Ids of the products changed after the cursor, oldest change first, and the next cursor. Every
 * change of a product, its prices and its stock touches updated_at, so the stock page uses it too.
 */
export async function changedProducts(
  db: pg.PoolClient, cursor: Cursor, pageSize = PAGE_SIZE,
): Promise<{ ids: string[]; cursor: string; more: boolean }> {
  const { rows } = await db.query<{ id: string; at: string; settled: string }>(
    `select id, (extract(epoch from updated_at) * 1000000)::bigint::text as at,
       (extract(epoch from now() - make_interval(secs => $4)) * 1000000)::bigint::text as settled
     from product
     where (updated_at, id) > (timestamptz 'epoch' + $1::bigint * interval '1 microsecond', $2::uuid)
     order by updated_at, id limit $3`,
    [cursor.micros, cursor.lastId, pageSize + 1, SETTLE_SECONDS],
  );
  const more = rows.length > pageSize;
  const page = rows.slice(0, pageSize);
  const last = page.at(-1);
  let next = cursor.text;
  if (last && more) next = `${last.at}_${last.id}`;
  else if (last) {
    next = BigInt(last.at) < BigInt(last.settled) ? `${last.at}_${last.id}` : `${last.settled}_${START_CURSOR.slice(2)}`;
  }
  return { ids: page.map((row) => row.id), cursor: next, more };
}

// ---- Barcodes ----

/**
 * Gives a code to a variant, or a unit of it. The same code sent again for the same place adds
 * nothing. A code another place has is refused, naming the product that has it.
 */
export async function addBarcode(
  db: pg.PoolClient,
  auth: Auth,
  code: string,
  variantId: string,
  unitId: string | null,
  address: string | null,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const added = await db.query(
      `insert into barcode (id, business_id, code, variant_id, unit_id, created_by, device_id)
       values (gen_random_uuid(), current_business(), $1, $2, $3, $4, $5)
       on conflict (business_id, code) do nothing`,
      [code, variantId, unitId, auth.personId, auth.deviceId],
    );
    if (added.rowCount) {
      await audit(db, {
        action: 'barcode_added', personId: auth.personId, deviceId: auth.deviceId, address, targetId: variantId,
        after: { code, variantId, unitId },
      });
      return;
    }
    const { rows } = await db.query<{ variant_id: string; unit_id: string | null; product_id: string; name: string }>(
      `select b.variant_id, b.unit_id, v.product_id, p.name from barcode b
       join variant v on v.id = b.variant_id join product p on p.id = v.product_id
       where b.code = $1`,
      [code],
    );
    const holder = rows[0];
    // Removed between the two steps: try once more.
    if (!holder) continue;
    if (holder.variant_id === variantId && holder.unit_id === unitId) return;
    throw new ApiException({ code: 'barcode_in_use', productId: holder.product_id, productName: holder.name });
  }
  throw fail('barcode_in_use');
}

// ---- Categories ----

interface CategoryRow {
  id: string;
  name: string;
  position: number;
  is_default: boolean;
  product_count: number;
}

export async function loadCategories(db: pg.PoolClient, id?: string): Promise<Category[]> {
  const { rows } = await db.query<CategoryRow>(
    `select c.id, c.name, c.position, c.is_default,
       (select count(*) from product p where p.category_id = c.id)::integer as product_count
     from category c where $1::uuid is null or c.id = $1
     order by c.position, c.created_at, c.id`,
    [id ?? null],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    position: row.position,
    isDefault: row.is_default,
    productCount: row.product_count,
  }));
}

/** Turns a broken unique rule into the answer the app understands. */
export function uniqueRefusal(error: unknown): never {
  const failure = error as { code?: string; constraint?: string };
  if (failure.code === '23505' && failure.constraint === 'category_name') throw fail('category_name_in_use');
  // An id the device made that is already used, perhaps by another business.
  if (failure.code === '23505') throw fail('invalid', 409);
  // A category deleted while a product was being added to it.
  if (failure.code === '23503') throw fail('invalid', 409);
  // A rule of the tables, such as one variant for a product without options.
  if (failure.code === '23514') throw fail('invalid');
  throw error;
}

/**
 * A product that waited for its price is ready once none of its live variants still waits.
 * Each variant waits on its own (variant.needs_price, migration 017).
 */
export async function settleReady(db: pg.PoolClient, productId: string): Promise<void> {
  await db.query(
    `update product set status = 'ready', updated_at = now() where id = $1 and status = 'needs_price'
       and not exists (select from variant v where v.product_id = $1 and v.retired_at is null and v.needs_price)`,
    [productId],
  );
}
