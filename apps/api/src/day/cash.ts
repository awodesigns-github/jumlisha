import type { PaymentMethod } from '@jumlisha/shared';
import type pg from 'pg';
import { refuse } from '../selling/sale-check.js';

/**
 * A sale, return or cash movement joins its shift only while the shift takes it. A closed shift
 * takes nothing, whatever the device time (shift_closed). A counted one takes only what was made
 * before the count by the device's clock, on the till's own device (the callers check the device is
 * this till's), and flags it after_count, so the difference it makes shows under "Needs your
 * attention". Anything made at or after the count is refused with shift_counted, and the device
 * keeps it aside for the owner.
 */
export async function shiftTakes(db: pg.PoolClient, shiftId: string, tillId: string, madeAt: Date, flags: string[]): Promise<void> {
  await lockShift(db, shiftId);
  const { rows } = await db.query<{ counted_at: Date | null; closed: boolean }>(
    `select (select c.device_time from shift_count c where c.shift_id = s.id) as counted_at,
       exists (select from shift_close z where z.shift_id = s.id) as closed
     from shift s where s.id = $1 and s.till_id = $2`,
    [shiftId, tillId],
  );
  const shift = rows[0];
  if (!shift) throw refuse('invalid', 'no_shift');
  if (shift.closed) throw refuse('invalid', 'shift_closed', 409);
  if (!shift.counted_at) return;
  if (madeAt.getTime() >= shift.counted_at.getTime()) throw refuse('invalid', 'shift_counted', 409);
  flags.push('after_count');
}

/**
 * What joins a shift, its count and its close happen one after the other, so a count never misses
 * a sale or a cash movement saved at the same moment.
 */
export async function lockShift(db: pg.PoolClient, shiftId: string): Promise<void> {
  await db.query('select pg_advisory_xact_lock(72171, hashtext($1))', [shiftId]);
}

/**
 * Rules, Money: expected cash = opening cash + cash sales + cash added − cash refunds − cash taken
 * out. Cash sales are the cash taken less the change given. Practice sales never touch money.
 * Only ever read after the count is saved, and never sent before it.
 */
export async function expectedCash(db: pg.PoolClient, shiftId: string): Promise<number> {
  const { rows } = await db.query<{ expected: string }>(
    `select (
       s.opening_cash
       + coalesce((select sum(p.amount) from payment p join sale x on x.id = p.sale_id
                   where x.shift_id = s.id and not x.is_practice and p.method = 'cash'), 0)
       - coalesce((select sum(x.change) from sale x where x.shift_id = s.id and not x.is_practice), 0)
       + coalesce((select sum(m.amount) from cash_movement m where m.shift_id = s.id and m.direction = 'in'), 0)
       - coalesce((select sum(m.amount) from cash_movement m where m.shift_id = s.id and m.direction = 'out'), 0)
       - coalesce((select sum(f.amount) from return_refund f join sale_return r on r.id = f.return_id
                   where r.shift_id = s.id and f.method = 'cash'), 0)
     )::text as expected
     from shift s where s.id = $1`,
    [shiftId],
  );
  const expected = Number(rows[0]!.expected);
  if (!Number.isSafeInteger(expected)) throw new Error('Expected cash out of range');
  return expected;
}

/**
 * The other payments taken in the shift by method, less what returns made in this shift gave back
 * by that method, for the summary. Cash is the expected amount.
 */
export async function otherPayments(db: pg.PoolClient, shiftId: string): Promise<{ method: PaymentMethod; amount: number }[]> {
  const { rows } = await db.query<{ method: PaymentMethod; amount: string }>(
    `select method, sum(amount)::text as amount from (
       select p.method, p.amount from payment p join sale x on x.id = p.sale_id
       where x.shift_id = $1 and not x.is_practice and p.method <> 'cash'
       union all
       select f.method, -f.amount from return_refund f join sale_return r on r.id = f.return_id
       where r.shift_id = $1 and f.method <> 'cash'
     ) m group by method having sum(amount) <> 0 order by method`,
    [shiftId],
  );
  return rows.map((row) => ({ method: row.method, amount: Number(row.amount) }));
}
