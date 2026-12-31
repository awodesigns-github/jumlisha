import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { type PriceSuggestion, type ShelfCheckSaved, type ShelfSummary, type SwitchList, can } from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { ApiException, fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { Address, type Auth, Session, needRight } from '../auth/session.js';
import { audit } from '../people/me.js';
import { barcode, money, nullable, optional } from '../products/products.js';
import { deviceTime, refuse } from '../selling/sale-check.js';
import { clash, needShelfCheck } from './common.js';

/** Audit actions that mean the person signed in to the business at least once. */
const SIGNED_IN = ['sign_in', 'register', 'join', 'password_reset'];

@Controller()
export class OnboardingController {
  constructor(@Inject(Database) private readonly database: Database) {}

  // ---- B1 Check the shelves: works without internet, so a check can arrive twice ----

  /**
   * Known item: right, or price_different with the price seen, which waits for the owner as a
   * suggestion. Unknown item: new, and the server adds it to the shelf as needs_price with a
   * suggestion, so it cannot be sold before the owner accepts a price. Someone who may change
   * prices adds it ready, at that price. Nothing a helper does changes a price.
   */
  @Post('shelf-checks')
  @HttpCode(200)
  async add(@Body() body: unknown, @Session() session: Auth): Promise<ShelfCheckSaved> {
    const business = needShelfCheck(session);
    const input = check.object(body);
    const id = check.uuid(input.id);
    const categoryId = check.uuid(input.categoryId);
    const result = input.result;
    if (result !== 'right' && result !== 'price_different' && result !== 'new') throw fail('invalid');
    let variantId = optional(input.variantId, nullable(check.uuid)) ?? null;
    const code = optional(input.barcode, nullable(barcode)) ?? null;
    const seenPrice = optional(input.seenPrice, nullable(money)) ?? null;
    const name = optional(input.name, nullable((value) => check.text(value, 120))) ?? null;
    const time = deviceTime(input.deviceTime);
    if (result === 'new' ? !name || seenPrice === null : !variantId) throw fail('invalid');
    if (result === 'price_different' && seenPrice === null) throw fail('invalid');

    return this.database.inBusiness(business.id, async (db) => {
      // The same check sent twice at the same moment: one after the other.
      await db.query('select pg_advisory_xact_lock(72171, hashtext($1))', [id]);
      const { rows: known } = await db.query<{ variant_id: string | null; checked_by: string }>(
        'select variant_id, checked_by from shelf_check where id = $1',
        [id],
      );
      if (known[0]) {
        if (known[0].checked_by !== session.personId) throw fail('invalid', 409);
        return { checkedBefore: await this.before(db, known[0].variant_id, id) };
      }
      const shelf = await db.query('select from category where id = $1', [categoryId]);
      if (!shelf.rowCount) throw fail('invalid');

      let suggestFor: { variantId: string; oldPrice: number | null; newPrice: number } | null = null;
      if (result === 'new') {
        // An item another check already added, by its barcode: the same item, checked before.
        const holder = code
          ? (await db.query<{ variant_id: string }>('select variant_id from barcode where code = $1', [code])).rows[0]
          : undefined;
        if (holder) variantId = holder.variant_id;
        else {
          const ready = can(business.roles, 'change_price');
          const productId = crypto.randomUUID();
          variantId = crypto.randomUUID();
          await db.query(
            `insert into product (id, business_id, name, category_id, status, created_by, device_id, device_time)
             values ($1, current_business(), $2, $3, $4, $5, $6, $7)`,
            [productId, name, categoryId, ready ? 'ready' : 'needs_price', session.personId, session.deviceId, time],
          );
          // A product waiting for its price has none yet: 0 until the owner accepts one.
          await db.query(
            `insert into variant (id, business_id, product_id, price, created_by, device_id, device_time)
             values ($1, current_business(), $2, $3, $4, $5, $6)`,
            [variantId, productId, ready ? seenPrice : 0, session.personId, session.deviceId, time],
          );
          if (code) {
            await db.query(
              `insert into barcode (id, business_id, code, variant_id, created_by, device_id, device_time)
               values (gen_random_uuid(), current_business(), $1, $2, $3, $4, $5)`,
              [code, variantId, session.personId, session.deviceId, time],
            );
          }
          if (!ready) suggestFor = { variantId, oldPrice: null, newPrice: seenPrice! };
        }
      } else {
        const { rows } = await db.query<{ price: number }>('select price from variant where id = $1 and retired_at is null', [variantId]);
        if (!rows[0]) throw fail('not_found');
        if (result === 'price_different' && seenPrice !== rows[0].price) suggestFor = { variantId: variantId!, oldPrice: rows[0].price, newPrice: seenPrice! };
      }
      const checkedBefore = await this.before(db, variantId, id);
      await db.query(
        `insert into shelf_check (id, business_id, category_id, variant_id, barcode, result, seen_price, name, checked_by, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, categoryId, variantId, code, result, seenPrice, name, session.personId, session.deviceId, time],
      );
      if (suggestFor) {
        await db.query(
          `insert into price_suggestion (id, business_id, shelf_check_id, variant_id, old_price, new_price, suggested_by)
           values ($1, current_business(), $2, $3, $4, $5, $6)`,
          [crypto.randomUUID(), id, suggestFor.variantId, suggestFor.oldPrice, suggestFor.newPrice, session.personId],
        );
      }
      return { checkedBefore };
    }).catch(clash);
  }

  /** The latest other check of the item before this one: "Checked by … at …". */
  private async before(db: pg.PoolClient, variantId: string | null, id: string): Promise<ShelfCheckSaved['checkedBefore']> {
    if (!variantId) return null;
    const { rows } = await db.query<{ by_name: string; at: Date }>(
      `select p.full_name as by_name, c.device_time as at from shelf_check c join person p on p.id = c.checked_by
       where c.variant_id = $1 and c.id <> $2
         and c.created_at <= coalesce((select created_at from shelf_check where id = $2), now())
       order by c.created_at desc, c.id limit 1`,
      [variantId, id],
    );
    return rows[0] ? { byName: rows[0].by_name, at: rows[0].at.toISOString() } : null;
  }

  /** What was checked on a shelf, and what of its list nobody has found. */
  @Get('shelf-checks')
  async summary(@Query('categoryId') param: unknown, @Session() session: Auth): Promise<ShelfSummary> {
    const business = needShelfCheck(session);
    const categoryId = check.uuid(param);
    return this.database.inBusiness(business.id, async (db) => {
      const shelf = await db.query('select from category where id = $1', [categoryId]);
      if (!shelf.rowCount) throw fail('not_found');
      const { rows: checked } = await db.query<{ variant_id: string; by_name: string; at: Date; result: 'right' | 'price_different' | 'new' }>(
        `select distinct on (c.variant_id) c.variant_id, p.full_name as by_name, c.device_time as at, c.result
         from shelf_check c join person p on p.id = c.checked_by
         where c.category_id = $1 and c.variant_id is not null order by c.variant_id, c.created_at desc, c.id`,
        [categoryId],
      );
      const { rows: notFound } = await db.query<{ variant_id: string; product_name: string }>(
        `select v.id as variant_id, p.name as product_name from variant v join product p on p.id = v.product_id
         where p.category_id = $1 and v.retired_at is null and not exists (select from shelf_check c where c.variant_id = v.id)
         order by p.name, p.id, v.position, v.id`,
        [categoryId],
      );
      return {
        categoryId,
        checked: checked.map((one) => ({ variantId: one.variant_id, byName: one.by_name, at: one.at.toISOString(), result: one.result })),
        notFound: notFound.map((one) => ({ variantId: one.variant_id, productName: one.product_name })),
      };
    });
  }

  // ---- A3 Accept prices ----

  @Get('price-suggestions')
  async suggestions(@Session() session: Auth): Promise<PriceSuggestion[]> {
    const business = needRight(session, 'run_business');
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{
        id: string; product_id: string; variant_id: string; product_name: string; old_price: number | null; new_price: number; by_name: string; at: Date;
      }>(
        `select s.id, v.product_id, s.variant_id, p.name as product_name, s.old_price, s.new_price, pe.full_name as by_name, s.created_at as at
         from price_suggestion s join variant v on v.id = s.variant_id join product p on p.id = v.product_id
         join person pe on pe.id = s.suggested_by
         where s.decision is null order by s.created_at, s.id`,
      );
      return rows.map((one) => ({
        id: one.id, productId: one.product_id, variantId: one.variant_id, productName: one.product_name,
        oldPrice: one.old_price, newPrice: one.new_price, suggestedBy: one.by_name, at: one.at.toISOString(),
      }));
    });
  }

  /**
   * Accepting writes a price_change through variant_price_change and makes a product that waited
   * for its price ready. Refusing keeps the old price. A suggestion decided already answers the
   * same for the same decision.
   */
  @Post('price-suggestions/:id')
  @HttpCode(204)
  async decide(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const business = needRight(session, 'run_business');
    const id = check.uuid(param);
    const decision = check.object(body).decision;
    if (decision !== 'accept' && decision !== 'refuse') throw fail('invalid');
    await this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ variant_id: string; new_price: number; decision: string | null }>(
        'select variant_id, new_price, decision from price_suggestion where id = $1 for update',
        [id],
      );
      const one = rows[0];
      if (!one) throw fail('not_found');
      if (one.decision) {
        if (one.decision !== decision) throw refuse('invalid', 'decided', 409);
        return;
      }
      if (decision === 'accept') {
        const { rows: changed } = await db.query<{ product_id: string }>(
          `select * from variant_price_change($1, $2, null, true, 'shelf check', $3, $4)`,
          [one.variant_id, one.new_price, session.personId, session.deviceId],
        );
        const productId = changed[0]!.product_id;
        // Ready once no variant of it waits for a price.
        await db.query(
          `update product set status = 'ready', updated_at = now() where id = $1 and status = 'needs_price'
             and not exists (select from price_suggestion s join variant v on v.id = s.variant_id
                             where v.product_id = $1 and v.retired_at is null and s.decision is null and s.id <> $2)`,
          [productId, id],
        );
      }
      await db.query('update price_suggestion set decision = $2, decided_by = $3, decided_at = now() where id = $1', [id, decision, session.personId]);
      await audit(db, {
        action: 'price_suggestion_decided', personId: session.personId, deviceId: session.deviceId, address, targetId: id,
        after: { decision, variantId: one.variant_id, price: one.new_price },
      });
    });
  }

  // ---- A3 The switch ----

  @Get('switch')
  async list(@Session() session: Auth): Promise<SwitchList> {
    const business = needRight(session, 'run_business');
    return this.database.inBusiness(business.id, (db) => switchList(db));
  }

  /** Turns is_live on, only when all five are done. Live already answers the same. */
  @Post('switch/start')
  @HttpCode(204)
  async start(@Session() session: Auth, @Address() address: string | null): Promise<void> {
    const business = needRight(session, 'run_business');
    await this.database.inBusiness(business.id, async (db) => {
      await db.query('select from business for update');
      const state = await switchList(db);
      if (state.isLive) return;
      const done = state.shelvesChecked.done && state.pricesAccepted.done && state.staffSignedIn.done && state.practiceSaleMade.done && state.stockCounted.done;
      if (!done) throw new ApiException({ code: 'not_allowed', reason: 'switch_not_ready' }, 409);
      await db.query('update business set is_live = true');
      await audit(db, { action: 'went_live', personId: session.personId, deviceId: session.deviceId, address, after: state });
    });
  }
}

/**
 * The five steps of decision 7. Shelves: every category with a product still sold has a shelf
 * check. Prices: no suggestion waits and no product needs a price. Staff: every active member has
 * signed in to the business at least once. Stock: a count was accepted after the last import.
 */
async function switchList(db: pg.PoolClient): Promise<SwitchList> {
  const { rows } = await db.query<{
    shelves: number; checked: number; waiting: number; needs_price: number; members: number; signed_in: number;
    practice: boolean; counted: boolean; is_live: boolean;
  }>(
    `with shelves as (
       select distinct p.category_id as id from product p join variant v on v.product_id = p.id where v.retired_at is null
     ), members as (
       select m.person_id from membership m where m.status = 'active' and (m.ends_at is null or m.ends_at > now())
     ), last_import as (
       select max(greatest(b.created_at, (select max(r.fixed_at) from import_row r where r.batch_id = b.id))) as at
       from import_batch b where b.undone_at is null
     )
     select
       (select count(*) from shelves)::integer as shelves,
       (select count(*) from shelves s where exists (select from shelf_check c where c.category_id = s.id))::integer as checked,
       (select count(*) from price_suggestion where decision is null)::integer as waiting,
       (select count(*) from product where status = 'needs_price')::integer as needs_price,
       (select count(*) from members)::integer as members,
       (select count(*) from members m where exists (select from audit_event e where e.created_by = m.person_id and e.action = any($1)))::integer as signed_in,
       exists (select from sale where is_practice) as practice,
       exists (select from stock_count c where c.accepted_at is not null
               and c.accepted_at > coalesce((select at from last_import), '-infinity')) as counted,
       (select is_live from business) as is_live`,
    [SIGNED_IN],
  );
  const row = rows[0]!;
  return {
    shelvesChecked: { done: row.shelves > 0 && row.checked === row.shelves, checked: row.checked, total: row.shelves },
    pricesAccepted: { done: row.waiting === 0 && row.needs_price === 0, waiting: row.waiting },
    staffSignedIn: { done: row.signed_in === row.members, signedIn: row.signed_in, total: row.members },
    practiceSaleMade: { done: row.practice },
    stockCounted: { done: row.counted },
    isLive: row.is_live,
  };
}
