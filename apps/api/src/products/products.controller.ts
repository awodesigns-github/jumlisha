import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import {
  type BarcodeFound, type BaseUnit, type Product, type ProductPage, type Role, type Variant, can, readBarcode,
} from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { Address, type Auth, Session, inBusiness, needRight } from '../auth/session.js';
import { audit } from '../people/me.js';
import {
  addBarcode, barcode, baseUnit, bool, changedProducts, list, loadProduct, loadProducts, readCursor, settleReady, money, nullable, optional, touchProduct,
  uniqueRefusal, whole,
} from './products.js';

const NAME_MAX = 120;
const TAX_MAX = 50;
interface NewVariant {
  id: string;
  optionValues: Record<string, string>;
  price: number;
  cost: number | null;
  barcode?: string;
}

interface NewUnit {
  id: string;
  name: string;
  contains: number;
  price: number;
  variantId: string;
  barcode?: string;
}

function optionValues(value: unknown): Record<string, string> {
  const input = check.object(value);
  const entries = Object.entries(input);
  if (entries.length === 0 || entries.length > 5) throw fail('invalid');
  const out: Record<string, string> = {};
  for (const [key, one] of entries) {
    const name = check.text(key, 30);
    if (name in out) throw fail('invalid');
    out[name] = check.text(one, 60);
  }
  return out;
}

const sameOptions = (a: Record<string, string>, b: Record<string, string>): boolean =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

interface ListedVariant {
  id: string;
  optionValues: Record<string, string>;
  price?: number;
  cost?: number | null;
}

interface ListedUnit {
  id: string;
  name: string;
  contains: number;
  price: number;
  variantId?: string;
}

/** The whole list of variants after a change. At least one remains. */
function readVariantList(value: unknown): ListedVariant[] {
  const raw = list(value, 100);
  if (raw.length === 0) throw fail('invalid');
  const out = raw.map((item): ListedVariant => {
    const one = check.object(item);
    const options = check.object(one.optionValues);
    return {
      id: check.uuid(one.id),
      optionValues: Object.keys(options).length === 0 ? {} : optionValues(options),
      price: optional(one.price, money),
      cost: optional(one.cost, nullable(money)),
    };
  });
  if (new Set(out.map((one) => one.id)).size !== out.length) throw fail('invalid');
  if (out.some((one, i) => out.findIndex((other) => sameOptions(one.optionValues, other.optionValues)) !== i)) throw fail('invalid');
  return out;
}

function readUnitList(value: unknown): ListedUnit[] {
  const out = list(value, 20).map((item): ListedUnit => {
    const one = check.object(item);
    return {
      id: check.uuid(one.id),
      name: check.text(one.name, 60),
      contains: whole(one.contains, 1),
      price: money(one.price),
      variantId: optional(one.variantId, check.uuid),
    };
  });
  if (new Set(out.map((one) => one.id)).size !== out.length) throw fail('invalid');
  return out;
}

@Controller()
export class ProductsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  // ---- Reading: everyone in the business. A cashier sells, so reads products. ----

  /** Pages for the device's copy, oldest change first. */
  @Get('products')
  async page(@Query('since') since: unknown, @Session() session: Auth): Promise<ProductPage> {
    const business = inBusiness(session);
    const cursor = readCursor(since);
    return this.database.inBusiness(business.id, async (db) => {
      const page = await changedProducts(db, cursor);
      const products = await loadProducts(db, page.ids, business.roles);
      // Removing products is not in phase 2, so nothing is ever removed.
      return { businessId: business.id, products, removed: [], cursor: page.cursor, more: page.more };
    });
  }

  @Get('products/:id')
  async one(@Param('id') param: string, @Session() session: Auth): Promise<Product> {
    const business = inBusiness(session);
    const id = check.uuid(param);
    return this.database.inBusiness(business.id, (db) => loadProduct(db, id, business.roles));
  }

  /** For a code the device does not know yet. */
  @Get('barcodes/:code')
  async findBarcode(@Param('code') param: string, @Session() session: Auth): Promise<BarcodeFound> {
    const business = inBusiness(session);
    const code = barcode(param);
    const { rows } = await this.database.inBusiness(business.id, (db) =>
      db.query<{ product_id: string; variant_id: string; unit_id: string | null }>(
        `select v.product_id, b.variant_id, b.unit_id from barcode b join variant v on v.id = b.variant_id
         left join unit u on u.id = b.unit_id
         where b.code = $1 and v.retired_at is null and u.retired_at is null`,
        [code],
      ),
    );
    const found = rows[0];
    if (!found) throw fail('not_found');
    return { productId: found.product_id, variantId: found.variant_id, unitId: found.unit_id };
  }

  // ---- E1 Add and change ----

  /**
   * Name and price are the only required fields. Sending the same id again adds nothing and
   * answers the product as it is.
   */
  @Post('products')
  @HttpCode(200)
  async add(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Product> {
    const business = needRight(session, 'add_products');
    const seeCost = can(business.roles, 'see_cost');
    const input = check.object(body);
    const id = check.uuid(input.id);
    const name = check.text(input.name, NAME_MAX);
    const categoryId = optional(input.categoryId, check.uuid);
    const unit: BaseUnit = optional(input.baseUnit, baseUnit) ?? 'piece';
    const isCounted = optional(input.isCounted, bool) ?? true;
    const lowAt = optional(input.lowAt, nullable((value) => whole(value, 0))) ?? null;
    const taxCategory = optional(input.taxCategory, nullable((value) => check.text(value, TAX_MAX))) ?? null;

    // Without options: one variant, with the price, cost and barcode of the product.
    // With options: each variant has its own, and the product has none.
    const variants: NewVariant[] = [];
    if (input.variants !== undefined && list(input.variants, 100).length > 0) {
      if (input.price !== undefined || input.cost !== undefined || input.barcode !== undefined) throw fail('invalid');
      for (const raw of list(input.variants, 100)) {
        const one = check.object(raw);
        variants.push({
          id: check.uuid(one.id),
          optionValues: optionValues(one.optionValues),
          price: money(one.price),
          cost: optional(one.cost, nullable(money)) ?? null,
          barcode: optional(one.barcode, barcode),
        });
      }
      if (new Set(variants.map((one) => one.id)).size !== variants.length) throw fail('invalid');
      if (variants.some((one, i) => variants.findIndex((other) => sameOptions(one.optionValues, other.optionValues)) !== i)) {
        throw fail('invalid');
      }
    } else {
      // The contract has no id for the only variant, so the server makes it.
      variants.push({
        id: crypto.randomUUID(),
        optionValues: {},
        price: money(input.price),
        cost: optional(input.cost, nullable(money)) ?? null,
        barcode: optional(input.barcode, barcode),
      });
    }
    const hasOptions = Object.keys(variants[0]!.optionValues).length > 0;

    const units: NewUnit[] = optional(input.units, (value) => list(value, 20))?.map((raw) => {
      const one = check.object(raw);
      const variantId = optional(one.variantId, check.uuid);
      if (hasOptions ? !variants.some((variant) => variant.id === variantId) : variantId !== undefined) throw fail('invalid');
      return {
        id: check.uuid(one.id),
        name: check.text(one.name, 60),
        contains: whole(one.contains, 1),
        price: money(one.price),
        variantId: variantId ?? variants[0]!.id,
        barcode: optional(one.barcode, barcode),
      };
    }) ?? [];
    if (new Set(units.map((one) => one.id)).size !== units.length) throw fail('invalid');

    // Cost is set only by someone who may see it.
    if (!seeCost && variants.some((one) => one.cost !== null)) throw fail('not_allowed');
    // Phase 4, decision 4: a helper only suggests prices. Their product waits as needs_price, with
    // no price until the owner accepts one, so nothing they type reaches the till. A unit is a
    // price too, so a helper adds none.
    const suggests = can(business.roles, 'suggest_price') && !can(business.roles, 'change_price');
    if (suggests && units.length > 0) throw fail('not_allowed');
    const codes = [...variants, ...units].flatMap((one) => (one.barcode ? [one.barcode] : []));
    if (new Set(codes).size !== codes.length) throw fail('invalid');

    return this.database
      .inBusiness(business.id, async (db) => {
        if (categoryId !== undefined) await this.needCategory(db, categoryId);
        const added = await db.query(
          `insert into product (id, business_id, name, category_id, base_unit, is_counted, low_at, tax_category, status, created_by, device_id)
           values ($1, current_business(), $2, coalesce($3, (select id from category where is_default)), $4, $5, $6, $7, $8, $9, $10)
           on conflict do nothing`,
          [id, name, categoryId ?? null, unit, isCounted, lowAt, taxCategory, suggests ? 'needs_price' : 'ready', session.personId, session.deviceId],
        );
        // Sent before, perhaps at this same moment: with no target, the insert waits for the other
        // copy and then adds nothing. The answer is the product as it is, to the same person only.
        // An id of another business, or of another person, is refused.
        if (!added.rowCount) {
          const mine = await db.query('select from product where id = $1 and created_by = $2', [id, session.personId]);
          if (!mine.rowCount) throw fail('invalid', 409);
          return loadProduct(db, id, business.roles);
        }
        for (const [position, variant] of variants.entries()) {
          await db.query(
            `insert into variant (id, business_id, product_id, option_values, price, cost, position, needs_price, created_by, device_id)
             values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9)`,
            [variant.id, id, JSON.stringify(variant.optionValues), suggests ? 0 : variant.price, variant.cost, position, suggests, session.personId, session.deviceId],
          );
          if (suggests) {
            await db.query(
              `insert into price_suggestion (id, business_id, variant_id, old_price, new_price, suggested_by)
               values ($1, current_business(), $2, null, $3, $4)`,
              [crypto.randomUUID(), variant.id, variant.price, session.personId],
            );
          }
        }
        for (const [position, one] of units.entries()) {
          await db.query(
            `insert into unit (id, business_id, variant_id, name, contains, price, position, created_by, device_id)
             values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8)`,
            [one.id, one.variantId, one.name, one.contains, one.price, position, session.personId, session.deviceId],
          );
        }
        for (const variant of variants) if (variant.barcode) await addBarcode(db, session, variant.barcode, variant.id, null, address);
        for (const one of units) if (one.barcode) await addBarcode(db, session, one.barcode, one.variantId, one.id, address);
        return loadProduct(db, id, business.roles);
      })
      .catch(uniqueRefusal);
  }

  /**
   * Everything but a variant's price. The latest change by server time wins; each one is in the
   * audit trail. `variants` and `units`, when sent, are the whole lists after the change: a known
   * id is kept, a new id is added, and a missing id stops being sold but stays, because sales
   * point at it. A unit's new price or size needs the right to change prices.
   */
  @Put('products/:id')
  async change(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Product> {
    const business = needRight(session, 'add_products');
    const seeCost = can(business.roles, 'see_cost');
    const id = check.uuid(param);
    const input = check.object(body);
    const change = {
      name: optional(input.name, (value) => check.text(value, NAME_MAX)),
      category_id: optional(input.categoryId, check.uuid),
      is_counted: optional(input.isCounted, bool),
      low_at: optional(input.lowAt, nullable((value) => whole(value, 0))),
      tax_category: optional(input.taxCategory, nullable((value) => check.text(value, TAX_MAX))),
    };
    const fields = Object.entries(change).filter(([, value]) => value !== undefined);
    const variantList = optional(input.variants, (value) => readVariantList(value));
    const unitList = optional(input.units, (value) => readUnitList(value));
    if (fields.length === 0 && !variantList && !unitList) throw fail('invalid');
    return this.database
      .inBusiness(business.id, async (db) => {
        const { rows } = await db.query<Record<string, unknown>>(
          'select name, category_id, is_counted, low_at, tax_category, created_by, status from product where id = $1 for update',
          [id],
        );
        const before = rows[0];
        if (!before) throw fail('not_found');
        // A helper changes only a product they added that still waits for its price.
        const helperOnly = can(business.roles, 'suggest_price') && !can(business.roles, 'change_price') && !can(business.roles, 'change_stock');
        if (helperOnly && (before.created_by !== session.personId || before.status !== 'needs_price')) throw fail('not_allowed');
        delete before.created_by;
        delete before.status;
        if (change.category_id !== undefined) await this.needCategory(db, change.category_id);
        const extra: { before: Record<string, unknown>; after: Record<string, unknown> } = { before: {}, after: {} };
        if (variantList || unitList) {
          await this.changeVariantsAndUnits(db, session, business.roles, id, variantList, unitList, seeCost, extra, helperOnly);
        }
        // Column names come from the fixed list above, never from the request.
        const sets = [...fields.map(([column], i) => `${column} = $${i + 2}`), 'updated_at = now()'].join(', ');
        await db.query(`update product set ${sets} where id = $1`, [id, ...fields.map(([, value]) => value)]);
        await audit(db, {
          action: 'product_changed', personId: session.personId, deviceId: session.deviceId, address, targetId: id,
          before: { ...Object.fromEntries(fields.map(([column]) => [column, before[column]])), ...extra.before },
          after: { ...Object.fromEntries(fields), ...extra.after },
        });
        // A waiting variant taken away may leave none that waits.
        await settleReady(db, id);
        return loadProduct(db, id, business.roles);
      })
      .catch(uniqueRefusal);
  }

  private async changeVariantsAndUnits(
    db: pg.PoolClient,
    session: Auth,
    roles: readonly Role[],
    productId: string,
    variantList: ListedVariant[] | undefined,
    unitList: ListedUnit[] | undefined,
    seeCost: boolean,
    extra: { before: Record<string, unknown>; after: Record<string, unknown> },
    helperOnly = false,
  ): Promise<void> {
    const { rows: variants } = await db.query<{ id: string; option_values: Record<string, string>; retired: boolean; needs_price: boolean }>(
      `select id, option_values, retired_at is not null as retired, needs_price from variant where product_id = $1
       order by position, created_at, id for update`,
      [productId],
    );
    // A helper changes only options that still wait for a price. A priced one stays as it is: not
    // retired, not renamed, and its units unchanged.
    if (helperOnly && variantList) {
      for (const priced of variants.filter((one) => !one.retired && !one.needs_price)) {
        const listed = variantList.find((one) => one.id === priced.id);
        if (!listed || !sameOptions(listed.optionValues, priced.option_values)) throw fail('not_allowed');
      }
    }
    if (helperOnly && unitList) {
      const { rows: units } = await db.query<{ id: string; variant_id: string; name: string; contains: number; price: number }>(
        `select u.id, u.variant_id, u.name, u.contains, u.price from unit u join variant v on v.id = u.variant_id
         where v.product_id = $1 and u.retired_at is null and v.retired_at is null`,
        [productId],
      );
      const same = units.length === unitList.length && units.every((unit) => {
        const listed = unitList.find((one) => one.id === unit.id);
        return listed && listed.name === unit.name && listed.contains === unit.contains && listed.price === unit.price
          && (listed.variantId === undefined || listed.variantId === unit.variant_id);
      });
      if (!same) throw fail('not_allowed');
    }
    let live = variants.filter((one) => !one.retired).map((one) => ({ id: one.id, optionValues: one.option_values }));

    if (variantList) {
      const hasOptions = Object.keys(variantList[0]!.optionValues).length > 0;
      // Without options there is exactly one; with options, none may be empty.
      if (hasOptions ? variantList.some((one) => Object.keys(one.optionValues).length === 0) : variantList.length !== 1) throw fail('invalid');
      const known = new Map(variants.map((one) => [one.id, one]));
      for (const [position, one] of variantList.entries()) {
        const old = known.get(one.id);
        if (old) {
          // One taken away never comes back: sales and old devices point at it as it was.
          if (old.retired) throw fail('invalid', 409);
          // A known id keeps its price and cost: those change through POST /api/variants/:id/price.
          await db.query('update variant set option_values = $2, position = $3 where id = $1', [
            one.id, JSON.stringify(one.optionValues), position,
          ]);
        } else {
          if (one.price === undefined) throw fail('invalid');
          // A new variant on a saved product sells at a new price, so it needs the right to set one.
          if (!can(roles, 'change_price')) throw fail('not_allowed');
          if (one.cost !== undefined && one.cost !== null && !seeCost) throw fail('not_allowed');
          await db.query(
            `insert into variant (id, business_id, product_id, option_values, price, cost, position, created_by, device_id)
             values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8)`,
            [one.id, productId, JSON.stringify(one.optionValues), one.price, one.cost ?? null, position, session.personId, session.deviceId],
          );
          await db.query(
            `insert into price_change (id, business_id, variant_id, old_price, new_price, new_cost, created_by, device_id)
             values ($1, current_business(), $2, null, $3, $4, $5, $6)`,
            [crypto.randomUUID(), one.id, one.price, one.cost ?? null, session.personId, session.deviceId],
          );
        }
      }
      const kept = new Set(variantList.map((one) => one.id));
      const retired = live.filter((one) => !kept.has(one.id)).map((one) => one.id);
      if (retired.length) {
        await db.query('update variant set retired_at = now() where id = any($1) and retired_at is null', [retired]);
        // A retired variant's units go with it.
        await db.query('update unit set retired_at = now() where variant_id = any($1) and retired_at is null', [retired]);
      }
      extra.before.variants = live;
      extra.after.variants = variantList.map((one) => ({ id: one.id, optionValues: one.optionValues }));
      live = variantList.map((one) => ({ id: one.id, optionValues: one.optionValues }));
    }

    if (unitList) {
      const hasOptions = live.some((one) => Object.keys(one.optionValues).length > 0);
      const liveIds = new Set(live.map((one) => one.id));
      const { rows: units } = await db.query<{ id: string; variant_id: string; name: string; contains: number; price: number; retired: boolean }>(
        `select u.id, u.variant_id, u.name, u.contains, u.price, u.retired_at is not null as retired
         from unit u join variant v on v.id = u.variant_id where v.product_id = $1 for update of u`,
        [productId],
      );
      const known = new Map(units.map((one) => [one.id, one]));
      const mayPrice = can(roles, 'change_price');
      for (const [position, one] of unitList.entries()) {
        const variantId = hasOptions ? one.variantId : live[0]!.id;
        if (hasOptions ? !variantId || !liveIds.has(variantId) : one.variantId !== undefined && one.variantId !== variantId) {
          throw fail('invalid');
        }
        const old = known.get(one.id);
        if (old) {
          if (old.retired || old.variant_id !== variantId) throw fail('invalid', 409);
          // A new size changes what a carton sells for, like a new price.
          if ((old.price !== one.price || old.contains !== one.contains) && !mayPrice) throw fail('not_allowed');
          await db.query('update unit set name = $2, position = $3 where id = $1', [one.id, one.name, position]);
          // Price and size change in one step, with a price_change row (migration 013).
          await db.query('select * from unit_change($1, $2, $3, null, $4, $5)', [one.id, one.price, one.contains, session.personId, session.deviceId]);
        } else {
          if (!mayPrice) throw fail('not_allowed');
          await db.query(
            `insert into unit (id, business_id, variant_id, name, contains, price, position, created_by, device_id)
             values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8)`,
            [one.id, variantId, one.name, one.contains, one.price, position, session.personId, session.deviceId],
          );
          await db.query(
            `insert into price_change (id, business_id, variant_id, unit_id, old_price, new_price, new_contains, created_by, device_id)
             values ($1, current_business(), $2, $3, null, $4, $5, $6, $7)`,
            [crypto.randomUUID(), variantId, one.id, one.price, one.contains, session.personId, session.deviceId],
          );
        }
      }
      const kept = new Set(unitList.map((one) => one.id));
      const retired = units.filter((one) => !one.retired && !kept.has(one.id)).map((one) => one.id);
      if (retired.length) await db.query('update unit set retired_at = now() where id = any($1) and retired_at is null', [retired]);
      extra.before.units = units.filter((one) => !one.retired).map(({ id, variant_id, name, contains, price }) => ({ id, variantId: variant_id, name, contains, price }));
      extra.after.units = unitList;
    }
  }

  /** Manager and owner. Adds a price_change and never edits an old one. The same price again adds nothing. */
  @Post('variants/:id/price')
  @HttpCode(200)
  async price(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth): Promise<Variant> {
    const business = needRight(session, 'change_price');
    const seeCost = can(business.roles, 'see_cost');
    const id = check.uuid(param);
    const input = check.object(body);
    const price = money(input.price);
    const cost = optional(input.cost, nullable(money));
    const reason = optional(input.reason, nullable((value) => check.text(value, 200))) ?? null;
    if (cost !== undefined && !seeCost) throw fail('not_allowed');
    return this.database.inBusiness(business.id, async (db) => {
      // The database changes the price and adds the price_change in one step (migration 009).
      const { rows } = await db.query<{ product_id: string; changed: boolean }>(
        'select * from variant_price_change($1, $2, $3, $4, $5, $6, $7)',
        [id, price, cost ?? null, cost === undefined, reason, session.personId, session.deviceId],
      );
      const old = rows[0];
      if (!old) throw fail('not_found');
      // This variant waits no more; the product is ready once none of its variants waits.
      await db.query('update variant set needs_price = false where id = $1 and needs_price', [id]);
      await settleReady(db, old.product_id);
      const product = await loadProduct(db, old.product_id, business.roles);
      return product.variants.find((variant) => variant.id === id)!;
    });
  }

  // ---- E2 Barcodes ----

  @Post('products/:id/barcodes')
  @HttpCode(200)
  async addCode(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Product> {
    const business = needRight(session, 'add_products');
    const id = check.uuid(param);
    const input = check.object(body);
    const code = barcode(input.code);
    const variantId = check.uuid(input.variantId);
    const unitId = optional(input.unitId, nullable(check.uuid)) ?? null;
    return this.database
      .inBusiness(business.id, async (db) => {
        const variant = await db.query('select from variant where id = $1 and product_id = $2 and retired_at is null', [variantId, id]);
        if (!variant.rowCount) throw fail('not_found');
        if (unitId !== null) {
          const unit = await db.query('select from unit where id = $1 and variant_id = $2 and retired_at is null', [unitId, variantId]);
          if (!unit.rowCount) throw fail('not_found');
        }
        await addBarcode(db, session, code, variantId, unitId, address);
        await touchProduct(db, id);
        return loadProduct(db, id, business.roles);
      })
      .catch(uniqueRefusal);
  }

  /**
   * Manager and owner: taking a code away and giving it to a new product would change what the
   * code sells for, so it needs the right to change prices. A code the product does not have is
   * already gone, so it answers the same.
   */
  @Delete('products/:id/barcodes/:code')
  @HttpCode(204)
  async removeCode(@Param('id') param: string, @Param('code') rawCode: string, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const business = needRight(session, 'change_price');
    const id = check.uuid(param);
    const code = readBarcode(rawCode);
    if (!code) throw fail('barcode_invalid');
    await this.database.inBusiness(business.id, async (db) => {
      const product = await db.query('select from product where id = $1 for update', [id]);
      if (!product.rowCount) throw fail('not_found');
      const removed = await db.query<{ variant_id: string; unit_id: string | null }>(
        `delete from barcode b using variant v where v.id = b.variant_id and v.product_id = $1 and b.code = $2
         returning b.variant_id, b.unit_id`,
        [id, code],
      );
      if (!removed.rowCount) return;
      await touchProduct(db, id);
      await audit(db, {
        action: 'barcode_removed', personId: session.personId, deviceId: session.deviceId, address, targetId: id,
        before: { code, variantId: removed.rows[0]!.variant_id, unitId: removed.rows[0]!.unit_id },
      });
    });
  }

  private async needCategory(db: pg.PoolClient, categoryId: string): Promise<void> {
    const { rowCount } = await db.query('select from category where id = $1 for key share', [categoryId]);
    if (!rowCount) throw fail('invalid');
  }
}
