import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  COUNT_REASONS, type CountReason, type CountResult, type StockLevel, type StockMovement, type StockPage, type StockReason,
  type StockSummary, can, pricedPer,
} from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { type Auth, Session, needRight } from '../auth/session.js';
import { changedProducts, list, money, nullable, optional, readCursor } from '../products/products.js';
import { refuse } from '../selling/sale-check.js';
import {
  MAX_STOCK, branchOf, clash, needShelfCheck, recentTime, seesStock, stockQuantity, touchVariants,
} from './common.js';

const MOVEMENTS_SHOWN = 200;

interface LevelRow {
  variant_id: string;
  product_id: string;
  on_hand: string;
  is_counted: boolean;
  low_at: number | null;
}

/** Stock of the live variants of these products, or of one category's. */
async function levels(db: pg.PoolClient, where: { productIds?: string[]; categoryId?: string }): Promise<StockLevel[]> {
  const { rows } = await db.query<LevelRow>(
    `select v.id as variant_id, v.product_id, p.is_counted, p.low_at,
       coalesce((select sum(m.quantity) from stock_movement m where m.variant_id = v.id), 0)::text as on_hand
     from variant v join product p on p.id = v.product_id
     where v.retired_at is null and ($1::uuid[] is null or p.id = any($1)) and ($2::uuid is null or p.category_id = $2)
     order by p.updated_at, p.id, v.position, v.created_at, v.id`,
    [where.productIds ?? null, where.categoryId ?? null],
  );
  return rows.map((row) => {
    const onHand = Number(row.on_hand);
    return {
      variantId: row.variant_id,
      productId: row.product_id,
      onHand,
      // Stock may go below zero: the sale goes ahead and the shelf is checked.
      checkShelf: row.is_counted && onHand < 0,
      isLow: row.is_counted && row.low_at !== null && onHand <= row.low_at,
    };
  });
}

interface DeliveryLineIn {
  id: string;
  variantId: string;
  unitId: string | null;
  quantity: number;
  unitCost: number | null;
}

interface CountLineIn {
  id: string;
  variantId: string;
  counted: number;
  /** As sent; checked against the count's own time. */
  countedAt: unknown;
}

@Controller()
export class StockController {
  constructor(@Inject(Database) private readonly database: Database) {}

  // ---- E4 Reading stock ----

  /**
   * People who may see stock get pages like GET /api/products. An onboarding helper sees stock only
   * during a shelf check: only with `categoryId`, the shelf being checked, and the whole of it at once.
   */
  @Get('stock')
  async page(@Query('since') since: unknown, @Query('categoryId') category: unknown, @Session() session: Auth): Promise<StockPage> {
    const business = session?.business && seesStock(session.business.roles) ? needRight(session, 'see_stock') : needShelfCheck(session);
    const cursor = readCursor(since);
    const categoryId = category === undefined || category === '' ? undefined : check.uuid(category);
    if (!seesStock(business.roles)) {
      if (!categoryId) throw fail('not_allowed');
      return this.database.inBusiness(business.id, async (db) => {
        const known = await db.query('select from category where id = $1', [categoryId]);
        if (!known.rowCount) throw fail('not_found');
        return { businessId: business.id, levels: await levels(db, { categoryId }), cursor: cursor.text, more: false };
      });
    }
    return this.database.inBusiness(business.id, async (db) => {
      if (categoryId) return { businessId: business.id, levels: await levels(db, { categoryId }), cursor: cursor.text, more: false };
      const page = await changedProducts(db, cursor);
      return { businessId: business.id, levels: await levels(db, { productIds: page.ids }), cursor: page.cursor, more: page.more };
    });
  }

  /** Newest first, for the product page. Not for a helper. */
  @Get('stock/:variantId/movements')
  async movements(@Param('variantId') param: string, @Session() session: Auth): Promise<StockMovement[]> {
    const business = needRight(session, 'see_stock');
    const variantId = check.uuid(param);
    return this.database.inBusiness(business.id, async (db) => {
      const known = await db.query('select from variant where id = $1', [variantId]);
      if (!known.rowCount) throw fail('not_found');
      const { rows } = await db.query<{ id: string; quantity: number; reason: StockReason; at: Date; by_name: string | null }>(
        `select m.id, m.quantity, m.reason, coalesce(m.device_time, m.created_at) as at, p.full_name as by_name
         from stock_movement m left join person p on p.id = m.created_by
         where m.variant_id = $1 order by coalesce(m.device_time, m.created_at) desc, m.created_at desc, m.id limit $2`,
        [variantId, MOVEMENTS_SHOWN],
      );
      return rows.map((row) => ({
        id: row.id, variantId, quantity: row.quantity, reason: row.reason, deviceTime: row.at.toISOString(), byName: row.by_name ?? '',
      }));
    });
  }

  // ---- E4 Receiving ----

  /**
   * Each line adds a delivery movement. A line's unit cost becomes the variant's cost, through
   * variant_price_change, so it is in the price history like any other change of cost. The same
   * delivery sent again adds nothing.
   */
  @Post('deliveries')
  @HttpCode(204)
  async delivery(@Body() body: unknown, @Session() session: Auth): Promise<void> {
    const business = needRight(session, 'change_stock');
    const input = check.object(body);
    const id = check.uuid(input.id);
    const supplierName = optional(input.supplierName, nullable((value) => check.text(value, 120))) ?? null;
    const time = recentTime(input.deviceTime);
    const raw = list(input.lines, 500);
    if (raw.length === 0) throw fail('invalid');
    const lines = raw.map((item): DeliveryLineIn => {
      const one = check.object(item);
      return {
        id: check.uuid(one.id),
        variantId: check.uuid(one.variantId),
        unitId: optional(one.unitId, nullable(check.uuid)) ?? null,
        quantity: stockQuantity(one.quantity, 1),
        unitCost: optional(one.unitCost, nullable(money)) ?? null,
      };
    });
    if (new Set(lines.map((one) => one.id)).size !== lines.length) throw fail('invalid');
    // A stock keeper enters cost while receiving, and only then.
    if (lines.some((one) => one.unitCost !== null) && !can(business.roles, 'see_cost_when_receiving')) throw fail('not_allowed');

    await this.database.inBusiness(business.id, async (db) => {
      const branchId = await branchOf(db, session.deviceId);
      const added = await db.query(
        `insert into delivery (id, business_id, branch_id, supplier_name, created_by, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6) on conflict do nothing`,
        [id, branchId, supplierName, session.personId, session.deviceId, time],
      );
      if (!added.rowCount) {
        // Sent before, perhaps at this same moment, by the same person: the same answer.
        const mine = await db.query('select from delivery where id = $1 and created_by = $2', [id, session.personId]);
        if (!mine.rowCount) throw fail('invalid', 409);
        return;
      }
      const facts = await this.items(db, lines);
      const costs = new Map<string, number>();
      for (const line of lines) {
        const { contains, perPrice } = facts(line);
        const base = line.quantity * contains;
        if (base > MAX_STOCK) throw fail('invalid');
        await db.query(
          `insert into delivery_line (id, business_id, delivery_id, variant_id, unit_id, quantity, base_quantity, unit_cost)
           values ($1, current_business(), $2, $3, $4, $5, $6, $7)`,
          [line.id, id, line.variantId, line.unitId, line.quantity, base, line.unitCost],
        );
        await db.query(
          `insert into stock_movement (id, business_id, branch_id, variant_id, quantity, reason, source_id, created_by, device_id, device_time)
           values ($1, current_business(), $2, $3, $4, 'delivery', $5, $6, $7, $8)`,
          [crypto.randomUUID(), branchId, line.variantId, base, line.id, session.personId, session.deviceId, time],
        );
        // The cost is for the same amount as the price: a piece, or a kilogram or litre. A carton's
        // cost is shared over what it holds, rounded to the shilling, halves up.
        if (line.unitCost !== null) {
          costs.set(line.variantId, line.unitId ? Math.floor((2 * line.unitCost * perPrice + contains) / (2 * contains)) : line.unitCost);
        }
      }
      for (const [variantId, cost] of costs) {
        await db.query(
          `select * from variant_price_change($1, (select price from variant where id = $1), $2, false, 'delivery', $3, $4)`,
          [variantId, cost, session.personId, session.deviceId],
        );
      }
      await touchVariants(db, [...new Set(lines.map((one) => one.variantId))]);
    }).catch(clash);
  }

  /** Each line's variant and unit, still sold, in this business. */
  private async items(db: pg.PoolClient, lines: { variantId: string; unitId: string | null }[]) {
    const { rows: variants } = await db.query<{ id: string; base_unit: 'piece' | 'gram' | 'millilitre' }>(
      `select v.id, p.base_unit from variant v join product p on p.id = v.product_id where v.id = any($1) and v.retired_at is null`,
      [lines.map((one) => one.variantId)],
    );
    const unitIds = lines.flatMap((one) => (one.unitId ? [one.unitId] : []));
    const { rows: units } = await db.query<{ id: string; variant_id: string; contains: number }>(
      'select id, variant_id, contains from unit where id = any($1) and retired_at is null',
      [unitIds],
    );
    return (line: { variantId: string; unitId: string | null }) => {
      const variant = variants.find((one) => one.id === line.variantId);
      const unit = line.unitId ? units.find((one) => one.id === line.unitId && one.variant_id === line.variantId) : undefined;
      if (!variant || (line.unitId && !unit)) throw refuse('invalid', 'unknown_item');
      return { contains: unit?.contains ?? 1, perPrice: pricedPer(variant.base_unit) };
    };
  }

  // ---- E4 Corrections, and "How many now" ----

  /**
   * Damage takes away, a correction goes either way, and an opening is the first stock of a variant,
   * once, by someone who may add products. The id is the movement's; the same one again adds nothing.
   */
  @Post('stock/corrections')
  @HttpCode(204)
  async correction(@Body() body: unknown, @Session() session: Auth): Promise<void> {
    const input = check.object(body);
    const reason = input.reason;
    if (reason !== 'damage' && reason !== 'correction' && reason !== 'opening') throw fail('invalid');
    // An opening by someone who may not change stock: only for a product they added, before it has any stock.
    const business = needRight(session, reason === 'opening' ? 'add_products' : 'change_stock');
    const changesStock = can(business.roles, 'change_stock');
    const id = check.uuid(input.id);
    const variantId = check.uuid(input.variantId);
    const quantity = stockQuantity(input.quantity, -MAX_STOCK);
    const note = optional(input.note, nullable((value) => check.text(value, 200))) ?? null;
    const time = recentTime(input.deviceTime);
    if (quantity === 0 || (reason === 'damage' && quantity > 0) || (reason === 'opening' && quantity < 0)) throw fail('invalid');

    await this.database.inBusiness(business.id, async (db) => {
      const variant = await db.query<{ created_by: string | null; moved: boolean }>(
        `select p.created_by, exists (select from stock_movement m where m.variant_id = v.id) as moved
         from variant v join product p on p.id = v.product_id where v.id = $1 and v.retired_at is null for update of v`,
        [variantId],
      );
      if (!variant.rows[0]) throw fail('not_found');
      const same = await db.query(
        'select from stock_movement where id = $1 and variant_id = $2 and quantity = $3 and reason = $4 and created_by = $5',
        [id, variantId, quantity, reason, session.personId],
      );
      if (same.rowCount) return;
      if (!changesStock && (variant.rows[0].created_by !== session.personId || variant.rows[0].moved)) throw fail('not_allowed');
      const branchId = await branchOf(db, session.deviceId);
      const added = await db.query(
        `insert into stock_movement (id, business_id, branch_id, variant_id, quantity, reason, note, created_by, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing`,
        [id, branchId, variantId, quantity, reason, note, session.personId, session.deviceId, time],
      );
      if (added.rowCount) {
        await touchVariants(db, [variantId]);
        return;
      }
      const opened = await db.query(`select from stock_movement where variant_id = $1 and reason = 'opening'`, [variantId]);
      if (reason === 'opening' && opened.rowCount) throw refuse('invalid', 'opening_done', 409);
      throw fail('invalid', 409);
    }).catch(clash);
  }

  // ---- E4 Counts: they work without internet, so each step can arrive twice ----

  @Post('counts')
  @HttpCode(204)
  async openCount(@Body() body: unknown, @Session() session: Auth): Promise<void> {
    const business = needRight(session, 'change_stock');
    const input = check.object(body);
    const id = check.uuid(input.id);
    const categoryId = optional(input.categoryId, nullable(check.uuid)) ?? null;
    const time = recentTime(input.deviceTime);
    await this.database.inBusiness(business.id, async (db) => {
      if (categoryId) {
        const known = await db.query('select from category where id = $1', [categoryId]);
        if (!known.rowCount) throw fail('invalid');
      }
      const added = await db.query(
        `insert into stock_count (id, business_id, category_id, opened_by, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5) on conflict do nothing`,
        [id, categoryId, session.personId, session.deviceId, time],
      );
      if (added.rowCount) return;
      const mine = await db.query('select from stock_count where id = $1 and opened_by = $2', [id, session.personId]);
      if (!mine.rowCount) throw fail('invalid', 409);
    }).catch(clash);
  }

  /**
   * Adds lines, or replaces the line of the same variant. The line counted later wins, so lines
   * that arrive out of order end the same. The body is CountLine[], or { lines: CountLine[] }.
   */
  @Post('counts/:id/lines')
  @HttpCode(204)
  async countLines(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth): Promise<void> {
    const business = needRight(session, 'change_stock');
    const countId = check.uuid(param);
    const rawLines = list(Array.isArray(body) ? body : check.object(body).lines, 1000);
    const raw = rawLines.map((item): CountLineIn => {
      const one = check.object(item);
      return { id: check.uuid(one.id), variantId: check.uuid(one.variantId), counted: stockQuantity(one.counted, 0), countedAt: one.countedAt };
    });
    if (new Set(raw.map((one) => one.id)).size !== raw.length) throw fail('invalid');
    if (new Set(raw.map((one) => one.variantId)).size !== raw.length) throw fail('invalid');
    await this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ accepted_at: Date | null; device_time: Date }>(
        'select accepted_at, device_time from stock_count where id = $1 for update',
        [countId],
      );
      if (!rows[0]) throw fail('not_found');
      const opened = rows[0].device_time;
      const lines = raw.map((one) => ({ ...one, countedAt: recentTime(one.countedAt, opened) }));
      if (rows[0].accepted_at) {
        // Lines the count already had are answered the same; anything new comes too late.
        const { rowCount } = await db.query(
          `select from count_line l join unnest($2::uuid[], $3::integer[], $4::timestamptz[]) as s(id, counted, counted_at)
             on l.id = s.id and l.counted = s.counted and l.counted_at = s.counted_at
           where l.count_id = $1`,
          [countId, lines.map((one) => one.id), lines.map((one) => one.counted), lines.map((one) => one.countedAt)],
        );
        if (rowCount !== lines.length) throw refuse('invalid', 'count_accepted', 409);
        return;
      }
      const variants = await db.query('select from variant where id = any($1)', [lines.map((one) => one.variantId)]);
      if (variants.rowCount !== lines.length) throw refuse('invalid', 'unknown_item');
      for (const line of lines) {
        await db.query(
          `insert into count_line (id, business_id, count_id, variant_id, counted, counted_at, created_by, device_id)
           values ($1, current_business(), $2, $3, $4, $5, $6, $7)
           on conflict (count_id, variant_id) do update
             set id = excluded.id, counted = excluded.counted, counted_at = excluded.counted_at,
                 created_by = excluded.created_by, device_id = excluded.device_id
             where count_line.counted_at <= excluded.counted_at`,
          [line.id, countId, line.variantId, line.counted, line.countedAt, session.personId, session.deviceId],
        );
      }
    }).catch(clash);
  }

  /**
   * Figma 7.5: why each difference was found, asked only after the count was accepted, so the count
   * is never steered. Only variants whose line had a difference, once each; the same reason again
   * answers the same, another one is refused. Stock keeper, manager or owner.
   */
  @Post('counts/:id/reasons')
  @HttpCode(204)
  async countReasons(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth): Promise<void> {
    const business = needRight(session, 'change_stock');
    const countId = check.uuid(param);
    const given = list(check.object(body).lines, 1000).map((item) => {
      const one = check.object(item);
      if (!COUNT_REASONS.includes(one.reason as CountReason)) throw fail('invalid');
      const note = optional(one.note, nullable((value) => (value === '' ? null : check.text(value, 200)))) ?? null;
      if (one.reason === 'other' && note === null) throw fail('invalid');
      return { variantId: check.uuid(one.variantId), reason: one.reason as CountReason, note };
    });
    if (given.length === 0 || new Set(given.map((one) => one.variantId)).size !== given.length) throw fail('invalid');
    await this.database.inBusiness(business.id, async (db) => {
      const { rows: counts } = await db.query<{ accepted_at: Date | null }>('select accepted_at from stock_count where id = $1', [countId]);
      if (!counts[0]) throw fail('not_found');
      if (!counts[0].accepted_at) throw refuse('invalid', 'count_not_accepted', 409);
      const { rows: lines } = await db.query<{ id: string; variant_id: string; difference: number; reason: string | null; note: string | null }>(
        `select l.id, l.variant_id, l.counted - l.expected as difference, r.reason, r.note
         from count_line l left join count_reason r on r.count_line_id = l.id
         where l.count_id = $1 and l.variant_id = any($2)`,
        [countId, given.map((one) => one.variantId)],
      );
      for (const one of given) {
        const line = lines.find((row) => row.variant_id === one.variantId);
        if (!line || line.difference === 0) throw refuse('invalid', 'no_difference');
        if (line.reason !== null) {
          if (line.reason !== one.reason || line.note !== one.note) throw refuse('invalid', 'reason_given', 409);
          continue;
        }
        const added = await db.query(
          `insert into count_reason (id, business_id, count_line_id, reason, note, given_by, device_id)
           values ($1, current_business(), $2, $3, $4, $5, $6) on conflict (business_id, count_line_id) do nothing`,
          [crypto.randomUUID(), line.id, one.reason, one.note, session.personId, session.deviceId],
        );
        if (!added.rowCount) {
          const { rows } = await db.query<{ reason: string; note: string | null }>('select reason, note from count_reason where count_line_id = $1', [line.id]);
          if (rows[0]?.reason !== one.reason || rows[0]?.note !== one.note) throw refuse('invalid', 'reason_given', 409);
        }
      }
    }).catch(clash);
  }

  /**
   * Figma 7.6: how an item's stock moved in the last `days` days (1 to 365, 30 when not given), as
   * sums per reason, by the time each movement was made. Those who may see stock.
   */
  @Get('stock/:variantId/summary')
  async summary(@Param('variantId') param: string, @Query('days') daysParam: unknown, @Session() session: Auth): Promise<StockSummary> {
    const business = needRight(session, 'see_stock');
    const variantId = check.uuid(param);
    const days = daysParam === undefined || daysParam === '' ? 30 : typeof daysParam === 'string' && /^\d{1,3}$/.test(daysParam) ? Number(daysParam) : NaN;
    if (!Number.isInteger(days) || days < 1 || days > 365) throw fail('invalid');
    return this.database.inBusiness(business.id, async (db) => {
      const known = await db.query('select from variant where id = $1', [variantId]);
      if (!known.rowCount) throw fail('not_found');
      const { rows } = await db.query<{ reason: StockReason; quantity: string }>(
        `select reason, sum(quantity)::text as quantity from stock_movement
         where variant_id = $1 and coalesce(device_time, created_at) >= now() - make_interval(days => $2)
         group by reason order by reason`,
        [variantId, days],
      );
      return { variantId, days, byReason: rows.map((row) => ({ reason: row.reason, quantity: Number(row.quantity) })) };
    });
  }

  /**
   * Each line is compared with the stock at the moment it was counted: the movements whose device
   * time is at or before the line's. One count movement for each difference, once. Accepting again
   * answers the same.
   */
  @Post('counts/:id/accept')
  @HttpCode(200)
  async accept(@Param('id') param: string, @Session() session: Auth): Promise<CountResult> {
    const business = needRight(session, 'change_stock');
    const countId = check.uuid(param);
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ accepted_at: Date | null }>('select accepted_at from stock_count where id = $1 for update', [countId]);
      if (!rows[0]) throw fail('not_found');
      if (!rows[0].accepted_at) {
        const branchId = await branchOf(db, session.deviceId);
        const { rows: lines } = await db.query<{ id: string; variant_id: string; counted: number; counted_at: Date; expected: string }>(
          `select l.id, l.variant_id, l.counted, l.counted_at,
             coalesce((select sum(m.quantity) from stock_movement m
                       where m.variant_id = l.variant_id and coalesce(m.device_time, m.created_at) <= l.counted_at), 0)::text as expected
           from count_line l where l.count_id = $1`,
          [countId],
        );
        for (const line of lines) {
          const expected = Number(line.expected);
          if (Math.abs(expected) > 2_147_483_647) throw fail('invalid');
          await db.query('update count_line set expected = $2 where id = $1', [line.id, expected]);
          const difference = line.counted - expected;
          if (difference !== 0) {
            await db.query(
              `insert into stock_movement (id, business_id, branch_id, variant_id, quantity, reason, source_id, created_by, device_id, device_time)
               values ($1, current_business(), $2, $3, $4, 'count', $5, $6, $7, $8)`,
              [crypto.randomUUID(), branchId, line.variant_id, difference, line.id, session.personId, session.deviceId, line.counted_at],
            );
          }
        }
        await db.query('update stock_count set accepted_by = $2, accepted_at = now() where id = $1', [countId, session.personId]);
        await touchVariants(db, lines.map((one) => one.variant_id));
      }
      const { rows: result } = await db.query<{ variant_id: string; expected: number; counted: number }>(
        'select variant_id, expected, counted from count_line where count_id = $1 order by created_at, id',
        [countId],
      );
      return {
        id: countId,
        lines: result.map((one) => ({ variantId: one.variant_id, expected: one.expected, counted: one.counted, difference: one.counted - one.expected })),
      };
    });
  }
}
