import { Body, Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import { type ApprovalAction, type PaymentMethod, type ReturnSaved, type SaleForReturn, readBarcode, returnValue } from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { Address, type Auth, Session, needRight } from '../auth/session.js';
import { audit } from '../people/me.js';
import { list, money, nullable, optional, whole } from '../products/products.js';
import { checkApprovals, keepOfflineApprovals } from '../selling/approvals.js';
import { clashRefusal, deviceTill, seller } from '../selling/selling.controller.js';
import { type ApprovalIn, type PaymentIn, readApproval, readPayment, refuse } from '../selling/sale-check.js';
import { recentTime } from '../stock/common.js';
import { shiftTakes } from './cash.js';
import { saleWindow } from './time.js';

const FOUND_MAX = 20;

interface ReturnLineIn {
  id: string;
  saleLineId: string;
  quantity: number;
  goesTo: 'shelf' | 'damaged';
  value: number;
}

interface ReturnIn {
  id: string;
  originalSaleId: string;
  tillId: string;
  shiftId: string;
  deviceTime: Date;
  reason: string;
  lines: ReturnLineIn[];
  value: number;
  swapCredit: number;
  swapSaleId: string | null;
  refunds: PaymentIn[];
  approvals: ApprovalIn[];
}

function readReturn(body: unknown): ReturnIn {
  const input = check.object(body);
  const lines = list(input.lines, 500).map((item): ReturnLineIn => {
    const one = check.object(item);
    if (one.goesTo !== 'shelf' && one.goesTo !== 'damaged') throw fail('invalid');
    return { id: check.uuid(one.id), saleLineId: check.uuid(one.saleLineId), quantity: whole(one.quantity, 1), goesTo: one.goesTo, value: money(one.value) };
  });
  const given: ReturnIn = {
    id: check.uuid(input.id),
    originalSaleId: check.uuid(input.originalSaleId),
    tillId: check.uuid(input.tillId),
    shiftId: check.uuid(input.shiftId),
    deviceTime: recentTime(input.deviceTime),
    reason: check.text(input.reason, 200),
    lines,
    value: money(input.value),
    swapCredit: money(input.swapCredit),
    swapSaleId: optional(input.swapSaleId, nullable(check.uuid)) ?? null,
    refunds: list(input.refunds ?? [], 10).map(readPayment),
    approvals: list(input.approvals ?? [], 4).map((one) => readApproval(one, ['refund'])),
  };
  if (lines.length === 0) throw fail('invalid');
  const ids = [given.id, ...lines.map((one) => one.id), ...given.refunds.map((one) => one.id), ...given.approvals.map((one) => one.id)];
  if (new Set(ids).size !== ids.length || new Set(lines.map((one) => one.saleLineId)).size !== lines.length) throw fail('invalid');
  return given;
}

/** The sums a device must have made: the lines add up to the value, and the refunds to what goes out. */
function checkReturnSums(given: ReturnIn): number {
  const sum = given.lines.reduce((a, b) => a + b.value, 0);
  if (sum !== given.value) throw refuse('invalid', 'return_value');
  if (given.swapCredit > given.value || (given.swapCredit > 0) !== (given.swapSaleId !== null)) throw refuse('invalid', 'swap');
  if (given.swapSaleId === given.originalSaleId) throw refuse('invalid', 'swap');
  const out = given.value - given.swapCredit;
  if (given.refunds.reduce((a, b) => a + b.amount, 0) !== out) throw refuse('invalid', 'refunds');
  return out;
}

interface SoldLine {
  id: string;
  variant_id: string;
  product_id: string;
  quantity: number;
  base_quantity: number;
  total: number;
  returned: number;
}

@Controller()
export class ReturnsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /**
   * D3: a sale to return from, by till and slip number, by an item's barcode in a time, or by
   * time alone. Newest first, at most 20. Practice sales never come back.
   */
  @Get('sales/find')
  async find(@Query() query: Record<string, unknown>, @Session() session: Auth): Promise<SaleForReturn[]> {
    const business = needRight(session, 'start_return');
    let where: string;
    let values: unknown[];
    if (query.tillNumber !== undefined || query.saleNumber !== undefined) {
      values = [whole(Number(text(query.tillNumber)), 1), whole(Number(text(query.saleNumber)), 1)];
      where = 's.till_id = (select id from till where number = $1) and s.number = $2';
    } else {
      const { from, to } = saleWindow(query.from, query.to);
      values = [from, to];
      where = 's.device_time >= $1 and s.device_time < $2';
      if (query.barcode !== undefined) {
        const code = readBarcode(text(query.barcode));
        if (!code) throw fail('barcode_invalid');
        values.push(code);
        where += ` and exists (select from sale_line l join barcode b on b.variant_id = l.variant_id
                               where l.sale_id = s.id and b.code = $3)`;
      }
    }
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `select s.id from sale s where not s.is_practice and s.status = 'completed' and ${where}
         order by s.device_time desc, s.id desc limit ${FOUND_MAX}`,
        values,
      );
      return salesForReturn(db, rows.map((row) => row.id));
    });
  }

  /**
   * D3: keeps a return with its lines, refunds, approvals and stock movements. Sent from the
   * waiting list like a sale; the same return again answers the same. Each line may give back at
   * most what is left of its sale line, also when two returns of one sale arrive together.
   */
  @Post('returns')
  @HttpCode(200)
  async saveReturn(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<ReturnSaved> {
    const given = readReturn(body);
    const out = checkReturnSums(given);
    const who = await seller(this.database, session, 'start_return', given.deviceTime);
    return this.database.inBusiness(who.businessId, async (db) => {
      // Returns of one sale are checked one after the other, so two can never give back the same unit.
      await db.query('select pg_advisory_xact_lock(72170, hashtext($1))', [given.originalSaleId]);
      const known = await this.known(db, given, session.personId);
      if (known) return known;
      const { branchId } = await deviceTill(db, session.deviceId, given.tillId);
      const flags = [...who.flags];
      await shiftTakes(db, given.shiftId, given.tillId, given.deviceTime, flags);

      const { rows: sales } = await db.query<{ is_practice: boolean; status: string }>('select is_practice, status from sale where id = $1', [
        given.originalSaleId,
      ]);
      const sale = sales[0];
      if (!sale) throw refuse('invalid', 'no_sale');
      if (sale.is_practice || sale.status !== 'completed') throw refuse('invalid', 'not_returnable');
      const { rows: sold } = await db.query<SoldLine>(
        `select l.id, l.variant_id, v.product_id, l.quantity, l.base_quantity, l.total,
           coalesce((select sum(r.quantity) from return_line r where r.sale_line_id = l.id), 0)::int as returned
         from sale_line l join variant v on v.id = l.variant_id where l.sale_id = $1`,
        [given.originalSaleId],
      );
      const lines = given.lines.map((line) => {
        const soldLine = sold.find((one) => one.id === line.saleLineId);
        if (!soldLine) throw refuse('invalid', 'unknown_line');
        if (soldLine.returned + line.quantity > soldLine.quantity) throw refuse('invalid', 'more_than_left', 409);
        // What was really paid for these, after the line's discount and its share of the sale's.
        if (returnValue(soldLine.total, soldLine.quantity, soldLine.returned, line.quantity) !== line.value) throw refuse('invalid', 'return_value');
        // A unit's size is fixed on the sale line: base_quantity is quantity × contains.
        const contains = soldLine.base_quantity / soldLine.quantity;
        if (!Number.isSafeInteger(contains)) throw new Error('A sale line whose base quantity is not whole units');
        return { ...line, soldLine, baseQuantity: line.quantity * contains };
      });

      // Money going out needs a manager or owner; a swap with nothing going out needs nobody.
      const needed = new Set<ApprovalAction>(out > 0 ? ['refund'] : []);
      await checkApprovals(db, {
        targetId: given.id, approvals: given.approvals, businessId: who.businessId, askedBy: session.personId,
        deviceId: session.deviceId, needed, flags, amounts: { refund: out },
      });
      await this.checkRefundMethods(db, given);

      const added = await db.query(
        `insert into sale_return (id, business_id, original_sale_id, till_id, shift_id, person_id, reason, value, swap_credit,
                                  swap_sale_id, flags, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict do nothing`,
        [
          given.id, given.originalSaleId, given.tillId, given.shiftId, session.personId, given.reason, given.value, given.swapCredit,
          given.swapSaleId, flags, session.deviceId, given.deviceTime,
        ],
      );
      if (!added.rowCount) {
        const again = await this.known(db, given, session.personId);
        if (again) return again;
        throw refuse('invalid', 'id_used', 409);
      }
      for (const line of lines) {
        await db.query(
          `insert into return_line (id, business_id, return_id, sale_line_id, quantity, base_quantity, goes_to, value)
           values ($1, current_business(), $2, $3, $4, $5, $6, $7)`,
          [line.id, given.id, line.saleLineId, line.quantity, line.baseQuantity, line.goesTo, line.value],
        );
        // Back on the shelf adds stock. Damaged comes back and goes out again as damage, so stock
        // stays right and the loss is in the history.
        const movements: [number, 'return' | 'damage'][] = [[line.baseQuantity, 'return']];
        if (line.goesTo === 'damaged') movements.push([-line.baseQuantity, 'damage']);
        for (const [quantity, reason] of movements) {
          await db.query(
            `insert into stock_movement (id, business_id, branch_id, variant_id, quantity, reason, source_id, created_by, device_id, device_time)
             values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9)`,
            [crypto.randomUUID(), branchId, line.soldLine.variant_id, quantity, reason, line.id, session.personId, session.deviceId, given.deviceTime],
          );
        }
      }
      for (const refund of given.refunds) {
        await db.query(
          `insert into return_refund (id, business_id, return_id, method, amount, reference) values ($1, current_business(), $2, $3, $4, $5)`,
          [refund.id, given.id, refund.method, refund.amount, refund.reference],
        );
      }
      await keepOfflineApprovals(db, given.approvals, given.id, session.personId, session.deviceId, given.deviceTime);
      await db.query('update product set updated_at = now() where id = any($1)', [[...new Set(lines.map((one) => one.soldLine.product_id))]]);
      if (flags.length) {
        await audit(db, { action: 'return_flagged', personId: session.personId, deviceId: session.deviceId, address, targetId: given.id, after: { flags } });
      }
      return { saved: given.id, flagged: flags.length > 0 };
    }).catch(clashRefusal);
  }

  /**
   * Refunds go back the way the sale was paid: by each method at most what was paid with it (cash
   * less the change given), less what earlier returns of the sale gave back by that method. So a
   * mobile money sale never becomes cash from the till. Run under the sale's lock.
   */
  private async checkRefundMethods(db: pg.PoolClient, given: ReturnIn): Promise<void> {
    if (given.refunds.length === 0) return;
    const { rows } = await db.query<{ method: string; left: string }>(
      `select m.method, (
         coalesce((select sum(p.amount) from payment p where p.sale_id = $1 and p.method = m.method), 0)
         - case when m.method = 'cash' then (select change from sale where id = $1) else 0 end
         - coalesce((select sum(f.amount) from return_refund f join sale_return r on r.id = f.return_id
                     where r.original_sale_id = $1 and f.method = m.method), 0)
       )::text as left
       from unnest($2::text[]) as m(method)`,
      [given.originalSaleId, [...new Set(given.refunds.map((one) => one.method))]],
    );
    for (const row of rows) {
      const asked = given.refunds.filter((one) => one.method === row.method).reduce((a, b) => a + b.amount, 0);
      if (asked > Number(row.left)) throw refuse('invalid', 'refund_method');
    }
  }

  /** A return already kept with this id, of this sale, by this person. Another one's id is refused. */
  private async known(db: pg.PoolClient, given: ReturnIn, personId: string): Promise<ReturnSaved | null> {
    const { rows } = await db.query<{ original_sale_id: string; person_id: string; flags: string[] }>(
      'select original_sale_id, person_id, flags from sale_return where id = $1',
      [given.id],
    );
    const row = rows[0];
    if (!row) return null;
    if (row.original_sale_id !== given.originalSaleId || row.person_id !== personId) throw refuse('invalid', 'id_used', 409);
    return { saved: given.id, flagged: row.flags.length > 0 };
  }
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.length > 40) throw fail('invalid');
  return value;
}

/** The sales with their lines and what has come back of each, in the order of the ids. */
export async function salesForReturn(db: pg.PoolClient, ids: string[]): Promise<SaleForReturn[]> {
  if (ids.length === 0) return [];
  const { rows: sales } = await db.query<{ id: string; till_number: number; number: number; device_time: Date; total: number }>(
    `select s.id, t.number as till_number, s.number, s.device_time, s.total from sale s join till t on t.id = s.till_id where s.id = any($1)`,
    [ids],
  );
  const { rows: lines } = await db.query<{
    id: string; sale_id: string; name_at_sale: string; quantity: number; total: number; returned: number; priced_per: 1 | 1000; unit_name: string | null;
  }>(
    `select l.id, l.sale_id, l.name_at_sale, l.quantity, l.total, l.priced_per, u.name as unit_name,
       coalesce((select sum(r.quantity) from return_line r where r.sale_line_id = l.id), 0)::int as returned
     from sale_line l left join unit u on u.id = l.unit_id where l.sale_id = any($1) order by l.sale_id, l.position`,
    [ids],
  );
  const paid = await paidByMethod(db, ids);
  return ids.flatMap((id) => {
    const sale = sales.find((one) => one.id === id);
    if (!sale) return [];
    return [{
      id, tillNumber: sale.till_number, number: sale.number, deviceTime: sale.device_time.toISOString(), total: sale.total,
      lines: lines.filter((line) => line.sale_id === id).map((line) => ({
        id: line.id, nameAtSale: line.name_at_sale, quantity: line.quantity, total: line.total, returned: line.returned,
        pricedPer: line.priced_per, unitName: line.unit_name,
      })),
      payments: paid.filter((row) => row.sale_id === id).map((row) => ({ method: row.method, paid: Number(row.paid), refunded: Number(row.refunded) })),
    }];
  });
}

/**
 * How each sale was paid, by method (cash less the change given), and what its returns gave back by
 * each method. Refunds by a method never go over paid − refunded.
 */
export async function paidByMethod(db: pg.PoolClient, ids: string[]): Promise<{ sale_id: string; method: PaymentMethod; paid: string; refunded: string }[]> {
  const { rows } = await db.query<{ sale_id: string; method: PaymentMethod; paid: string; refunded: string }>(
    `select p.sale_id, p.method,
       (sum(p.amount) - case when p.method = 'cash' then max(s.change) else 0 end)::text as paid,
       coalesce((select sum(f.amount) from return_refund f join sale_return r on r.id = f.return_id
                 where r.original_sale_id = p.sale_id and f.method = p.method), 0)::text as refunded
     from payment p join sale s on s.id = p.sale_id where p.sale_id = any($1)
     group by p.sale_id, p.method order by p.sale_id, p.method`,
    [ids],
  );
  return rows;
}
