import { Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  type AttentionItem, type MobileMoneyProvider, type PaymentMethod, type SaleDetail, type SaleRow, type SalesPage, type Today, can,
} from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { Address, type Auth, Session, inBusiness } from '../auth/session.js';
import { audit } from '../people/me.js';
import { optional } from '../products/products.js';
import { expectedCash } from './cash.js';
import { salesForReturn } from './returns.controller.js';
import { saleWindow, shopDay } from './time.js';

const PAGE = 50;
/** The row behind each kind of attention item, as attention() lists it. */
const ATTENTION_ROW: Record<AttentionItem['kind'], string> = {
  offline_approval: `select from approval where id = $1 and method = 'offline'`,
  own_refund: `select from sale_return where id = $1 and 'own_refund' = any(flags)`,
  role_removed_sale: `select from sale where id = $1 and 'seller_lost_role' = any(flags)`,
  closing_difference: 'select from shift_close where id = $1 and counted <> expected',
  count_difference: 'select from shift_count where id = $1',
  reference_used_before: `select from approval where id = $1 and action = 'reference_used_before'`,
};
const ATTENTION_KINDS: readonly AttentionItem['kind'][] = [
  'offline_approval', 'own_refund', 'role_removed_sale', 'closing_difference', 'count_difference', 'reference_used_before',
];
const LIST_DAYS = 7;

/** Today and Sales are for the owner and managers. With one branch, a manager sees the whole shop. */
function needManager(auth: Auth | undefined): { auth: Auth; id: string; roles: readonly string[]; profit: boolean } {
  const business = inBusiness(auth);
  if (!business.roles.includes('owner') && !business.roles.includes('manager')) throw fail('not_allowed');
  return { ...business, profit: can(business.roles, 'see_profit') };
}

/**
 * The cost of what a line sold, in whole shillings: cost_at_sale is for the same amount as the
 * price, a piece or a kilogram or litre, so weighed items divide by 1000, halves up. Lines sold
 * without a known cost are left out of profit, on both sides.
 */
const LINE_COST = `(2::bigint * l.cost_at_sale * $Q + p_per) / (2 * p_per)`;
const lineCost = (quantity: string) => LINE_COST.replace('$Q', quantity).replaceAll('p_per', `(case when p.base_unit = 'piece' then 1 else 1000 end)`);

function readCursor(value: unknown): { at: Date; id: string } | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 120) throw fail('invalid');
  const [at, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  const time = new Date(at ?? '');
  if (Number.isNaN(time.getTime())) throw fail('invalid');
  return { at: time, id: check.uuid(id) };
}

@Controller()
export class ReportsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** A5: the shop's day, by the time on each record. Profit only for those who may see it. */
  @Get('today')
  async today(@Query('date') date: unknown, @Query('includeSeen') includeSeen: unknown, @Session() session: Auth): Promise<Today> {
    const business = needManager(session);
    // Seen items leave the list; ?includeSeen=true shows them too, with who saw them.
    const withSeen = includeSeen === 'true';
    const day = shopDay(date);
    const window = [day.from, day.to];
    return this.database.inBusiness(business.id, async (db) => {
      const { rows: [sales] } = await db.query<{ count: number; total: string; discounts: string }>(
        `select count(*)::int as count, coalesce(sum(total), 0)::text as total, coalesce(sum(subtotal - total), 0)::text as discounts
         from sale where not is_practice and status = 'completed' and device_time >= $1 and device_time < $2`,
        window,
      );
      const { rows: methods } = await db.query<{ method: PaymentMethod; amount: string }>(
        // Money taken by each method (cash less change), less what the day's returns gave back by it.
        `with day_sale as (select id, change from sale where not is_practice and status = 'completed' and device_time >= $1 and device_time < $2)
         select method, sum(amount)::text as amount from (
           select p.method, p.amount from payment p join day_sale s on s.id = p.sale_id
           union all
           select 'cash', -change from day_sale where change > 0
           union all
           select f.method, -f.amount from return_refund f join sale_return r on r.id = f.return_id
           where r.device_time >= $1 and r.device_time < $2
         ) m group by method having sum(amount) <> 0 order by method`,
        window,
      );
      const { rows: [returns] } = await db.query<{ count: number; total: string }>(
        `select count(*)::int as count, coalesce(sum(value), 0)::text as total from sale_return where device_time >= $1 and device_time < $2`,
        window,
      );
      return {
        date: day.date,
        sales: { total: Number(sales!.total), count: sales!.count },
        byMethod: methods.map((row) => ({ method: row.method, amount: Number(row.amount) })),
        returns: { total: Number(returns!.total), count: returns!.count },
        discounts: Number(sales!.discounts),
        profit: business.profit ? await this.profit(db, day.from, day.to) : null,
        tills: await this.tills(db, day.to),
        needsAttention: await this.attention(db, day.from, day.to, withSeen),
        sellingMost: await this.sellingMost(db, day.from, day.to),
        notMoving: await this.notMoving(db, day.to),
      };
    });
  }

  /** Figma 9.3: the five products that took the most money that day, practice excluded. Quantity in base units. */
  private async sellingMost(db: pg.PoolClient, from: Date, to: Date): Promise<Today['sellingMost']> {
    const { rows } = await db.query<{ product_id: string; name: string; quantity: string; total: string }>(
      `select p.id as product_id, p.name, sum(l.base_quantity)::text as quantity, sum(l.total)::text as total
       from sale_line l join sale s on s.id = l.sale_id join variant v on v.id = l.variant_id join product p on p.id = v.product_id
       where not s.is_practice and s.status = 'completed' and s.device_time >= $1 and s.device_time < $2
       group by p.id, p.name order by sum(l.total) desc, p.name, p.id limit 5`,
      [from, to],
    );
    return rows.map((row) => ({ productId: row.product_id, name: row.name, quantity: Number(row.quantity), total: Number(row.total) }));
  }

  /**
   * Figma 9.3: counted products with stock on hand and no real sale in the 30 days before the end of
   * the day, at most 10, never sold first, then the longest since their last sale.
   */
  private async notMoving(db: pg.PoolClient, to: Date): Promise<Today['notMoving']> {
    const { rows } = await db.query<{ product_id: string; name: string; on_hand: string; last_sold_at: Date | null }>(
      `select * from (
         select p.id as product_id, p.name,
           coalesce((select sum(m.quantity) from stock_movement m join variant v on v.id = m.variant_id where v.product_id = p.id), 0)::text as on_hand,
           (select max(s.device_time) from sale s join sale_line l on l.sale_id = s.id join variant v on v.id = l.variant_id
            where v.product_id = p.id and not s.is_practice and s.status = 'completed' and s.device_time < $1) as last_sold_at
         from product p
         where p.is_counted and p.status = 'ready' and exists (select from variant v where v.product_id = p.id and v.retired_at is null)
       ) x
       where x.on_hand::bigint > 0 and (x.last_sold_at is null or x.last_sold_at < $1::timestamptz - interval '30 days')
       order by x.last_sold_at asc nulls first, x.name, x.product_id limit 10`,
      [to],
    );
    return rows.map((row) => ({
      productId: row.product_id, name: row.name, onHand: Number(row.on_hand), lastSoldAt: row.last_sold_at?.toISOString() ?? null,
    }));
  }

  /** What the day's sales made over their cost, less the same for what came back. */
  private async profit(db: pg.PoolClient, from: Date, to: Date): Promise<number> {
    const { rows } = await db.query<{ profit: string }>(
      `select (
         coalesce((select sum(l.total - ${lineCost('l.base_quantity')})
                   from sale_line l join sale s on s.id = l.sale_id join variant v on v.id = l.variant_id join product p on p.id = v.product_id
                   where not s.is_practice and s.status = 'completed' and s.device_time >= $1 and s.device_time < $2
                     and l.cost_at_sale is not null), 0)
       - coalesce((select sum(r.value - ${lineCost('r.base_quantity')})
                   from return_line r join sale_return x on x.id = r.return_id join sale_line l on l.id = r.sale_line_id
                     join variant v on v.id = l.variant_id join product p on p.id = v.product_id
                   where x.device_time >= $1 and x.device_time < $2 and l.cost_at_sale is not null), 0)
       )::text as profit`,
      [from, to],
    );
    return Number(rows[0]!.profit);
  }

  /** Each till and its latest shift opened before the end of the day. The difference only once counted. */
  private async tills(db: pg.PoolClient, to: Date): Promise<Today['tills']> {
    const { rows } = await db.query<{
      id: string; number: number; name: string | null; shift_id: string | null;
      count_diff: number | null; close_diff: number | null; closed: boolean; counted: boolean; device_removed: boolean;
    }>(
      `select t.id, t.number, t.name, s.id as shift_id,
         exists (select from device d where d.till_id = t.id and d.removed_at is not null)
           and not exists (select from device d where d.till_id = t.id and d.removed_at is null) as device_removed,
         c.counted - c.expected as count_diff, z.counted - z.expected as close_diff,
         z.id is not null as closed, c.id is not null as counted
       from till t
       left join lateral (select id from shift where till_id = t.id and coalesce(device_time, created_at) < $1
                          order by coalesce(device_time, created_at) desc, created_at desc limit 1) s on true
       left join shift_count c on c.shift_id = s.id
       left join shift_close z on z.shift_id = s.id
       order by t.number`,
      [to],
    );
    return rows.map((row) => ({
      tillId: row.id,
      tillNumber: row.number,
      name: row.name ?? '',
      state: !row.shift_id ? 'idle' : row.closed ? 'closed' : row.counted ? 'counted' : 'open',
      // The expected amount is never in an answer before the count is saved.
      difference: row.closed ? row.close_diff : row.counted ? row.count_diff : null,
      // The shift still to finish: open or counted.
      shiftId: row.shift_id && !row.closed ? row.shift_id : null,
      deviceRemoved: row.device_removed,
    }));
  }

  /** "Needs your attention": the kinds in day.ts, for what was made that day. */
  private async attention(db: pg.PoolClient, from: Date, to: Date, withSeen: boolean): Promise<AttentionItem[]> {
    const items: AttentionItem[] = [];
    const add = (kind: AttentionItem['kind'], rows: { id: string; at: Date; by_name: string | null; target_id: string; amount: number | null }[]) => {
      for (const row of rows) {
        items.push({
          id: `${kind}:${row.id}`, kind, at: row.at.toISOString(), byName: row.by_name ?? '', targetId: row.target_id, amount: row.amount, seen: null,
        });
      }
    };
    type Row = { id: string; at: Date; by_name: string | null; target_id: string; amount: number | null };
    const window = [from, to];
    add('offline_approval', (await db.query<Row>(
      `select a.id, coalesce(a.device_time, a.created_at) as at, p.full_name as by_name, a.target_id, null::int as amount
       from approval a left join person p on p.id = a.approved_by
       where a.method = 'offline' and coalesce(a.device_time, a.created_at) >= $1 and coalesce(a.device_time, a.created_at) < $2`,
      window,
    )).rows);
    add('own_refund', (await db.query<Row>(
      `select r.id, r.device_time as at, p.full_name as by_name, r.id as target_id, r.value - r.swap_credit as amount
       from sale_return r left join person p on p.id = r.person_id
       where 'own_refund' = any(r.flags) and r.device_time >= $1 and r.device_time < $2`,
      window,
    )).rows);
    add('role_removed_sale', (await db.query<Row>(
      `select s.id, s.device_time as at, p.full_name as by_name, s.id as target_id, s.total as amount
       from sale s left join person p on p.id = s.person_id
       where 'seller_lost_role' = any(s.flags) and s.device_time >= $1 and s.device_time < $2`,
      window,
    )).rows);
    add('closing_difference', (await db.query<Row>(
      `select z.id, z.device_time as at, p.full_name as by_name, z.shift_id as target_id, z.counted - z.expected as amount
       from shift_close z left join person p on p.id = z.closed_by
       where z.counted <> z.expected and z.device_time >= $1 and z.device_time < $2`,
      window,
    )).rows);
    // The device's own expected differed from the server's, or something made before the count
    // arrived after it. Amount: the server's expected now less the one the count was shown.
    const { rows: counts } = await db.query<Row & { shift_id: string; expected: number; device_expected: number | null }>(
      `select c.id, c.device_time as at, p.full_name as by_name, c.id as target_id, null::int as amount, c.shift_id, c.expected, c.device_expected
       from shift_count c left join person p on p.id = c.counted_by
       where c.device_time >= $1 and c.device_time < $2`,
      window,
    );
    const differing = [];
    for (const row of counts) {
      const now = await expectedCash(db, row.shift_id);
      const shown = row.device_expected ?? row.expected;
      if (now !== shown || row.expected !== shown) differing.push({ ...row, amount: now - shown });
    }
    add('count_difference', differing);
    add('reference_used_before', (await db.query<Row>(
      `select a.id, coalesce(a.device_time, a.created_at) as at, p.full_name as by_name, a.target_id, s.total as amount
       from approval a join sale s on s.id = a.target_id left join person p on p.id = s.person_id
       where a.action = 'reference_used_before' and s.device_time >= $1 and s.device_time < $2`,
      window,
    )).rows);
    const { rows: seen } = await db.query<{ item_id: string; by_name: string | null; at: Date }>(
      `select a.item_id, p.full_name as by_name, a.created_at as at from attention_seen a left join person p on p.id = a.seen_by
       where a.item_id = any($1)`,
      [items.map((one) => one.id)],
    );
    for (const item of items) {
      const row = seen.find((one) => one.item_id === item.id);
      if (row) item.seen = { byName: row.by_name ?? '', at: row.at.toISOString() };
    }
    return items
      .filter((item) => withSeen || item.seen === null)
      .sort((a, b) => (a.at === b.at ? a.id.localeCompare(b.id) : a.at < b.at ? 1 : -1));
  }

  /**
   * "Mark as seen" and "Mark as checked": recorded once, never changed, and the item leaves
   * Today's list. Owner and managers. The same again answers the same.
   */
  @Post('attention/:id/seen')
  @HttpCode(204)
  async seen(@Param('id') param: string, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const business = needManager(session);
    const match = /^([a-z_]+):([0-9a-f-]{36})$/.exec(typeof param === 'string' ? param.toLowerCase() : '');
    if (!match || !ATTENTION_KINDS.includes(match[1] as AttentionItem['kind'])) throw fail('invalid');
    const kind = match[1] as AttentionItem['kind'];
    const rowId = check.uuid(match[2]);
    const itemId = `${kind}:${rowId}`;
    await this.database.inBusiness(business.id, async (db) => {
      // Only an item this business really has.
      const { rowCount } = await db.query(ATTENTION_ROW[kind], [rowId]);
      if (!rowCount) throw fail('not_found');
      const added = await db.query(
        `insert into attention_seen (id, business_id, item_id, seen_by, device_id) values ($1, current_business(), $2, $3, $4)
         on conflict (business_id, item_id) do nothing`,
        [crypto.randomUUID(), itemId, session.personId, session.deviceId],
      );
      if (added.rowCount) await audit(db, { action: 'attention_seen', personId: session.personId, deviceId: session.deviceId, address, after: { itemId } });
    });
  }

  /** A5: the sales, newest first, 50 at a time. The last 7 days without from and to. */
  @Get('sales')
  async sales(@Query() query: Record<string, unknown>, @Session() session: Auth): Promise<SalesPage> {
    const business = needManager(session);
    const { from, to } = saleWindow(query.from, query.to, LIST_DAYS);
    const tillId = optional(query.tillId === '' ? undefined : query.tillId, check.uuid) ?? null;
    const cursor = readCursor(query.cursor);
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{
        id: string; till_number: number; number: number; device_time: Date; by_name: string | null; total: number;
        methods: PaymentMethod[]; has_return: boolean; flagged: boolean;
      }>(
        `select s.id, t.number as till_number, s.number, s.device_time, p.full_name as by_name, s.total,
           array(select distinct y.method from payment y where y.sale_id = s.id order by y.method) as methods,
           exists (select from sale_return r where r.original_sale_id = s.id) as has_return,
           cardinality(s.flags) > 0 as flagged
         from sale s join till t on t.id = s.till_id left join person p on p.id = s.person_id
         where not s.is_practice and s.device_time >= $1 and s.device_time < $2 and ($3::uuid is null or s.till_id = $3)
           and ($4::timestamptz is null or (s.device_time, s.id) < ($4, $5::uuid))
         order by s.device_time desc, s.id desc limit ${PAGE + 1}`,
        [from, to, tillId, cursor?.at ?? null, cursor?.id ?? null],
      );
      const page = rows.slice(0, PAGE);
      const last = page.at(-1);
      const out: SaleRow[] = page.map((row) => ({
        id: row.id, tillNumber: row.till_number, number: row.number, deviceTime: row.device_time.toISOString(), byName: row.by_name ?? '',
        total: row.total, methods: row.methods, hasReturn: row.has_return, flagged: row.flagged,
      }));
      return {
        rows: out,
        cursor: rows.length > PAGE && last ? Buffer.from(`${last.device_time.toISOString()}|${last.id}`).toString('base64url') : null,
      };
    });
  }

  /** A5: one sale with its payments, approvals and returns. */
  @Get('sales/:id')
  async sale(@Param('id') param: string, @Session() session: Auth): Promise<SaleDetail> {
    const business = needManager(session);
    const id = check.uuid(param);
    return this.database.inBusiness(business.id, async (db) => {
      const [sale] = await salesForReturn(db, [id]);
      if (!sale) throw fail('not_found');
      const { rows: [who] } = await db.query<{ by_name: string | null }>(
        'select p.full_name as by_name from sale s left join person p on p.id = s.person_id where s.id = $1',
        [id],
      );
      const { rows: payments } = await db.query<{ id: string; method: PaymentMethod; amount: number; reference: string | null; provider: MobileMoneyProvider | null }>(
        'select id, method, amount, reference, provider from payment where sale_id = $1 order by created_at, id',
        [id],
      );
      const { rows: approvals } = await db.query<{ action: string; approved_by: string | null; method: 'online' | 'offline' }>(
        `select a.action, p.full_name as approved_by, a.method from approval a left join person p on p.id = a.approved_by
         where a.target_id = $1 order by a.created_at, a.id`,
        [id],
      );
      const { rows: returns } = await db.query<{ id: string; device_time: Date; value: number; by_name: string | null }>(
        `select r.id, r.device_time, r.value, p.full_name as by_name from sale_return r left join person p on p.id = r.person_id
         where r.original_sale_id = $1 order by r.device_time, r.id`,
        [id],
      );
      const { payments: refundable, ...rest } = sale;
      return {
        ...rest,
        byName: who?.by_name ?? '',
        payments,
        refundable,
        approvals: approvals.map((row) => ({ action: row.action, approvedBy: row.approved_by ?? '', method: row.method })),
        returns: returns.map((row) => ({ id: row.id, deviceTime: row.device_time.toISOString(), value: row.value, byName: row.by_name ?? '' })),
      };
    });
  }
}
