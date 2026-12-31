import type { PaymentMethod } from '@jumlisha/shared';
import type pg from 'pg';
import { refuse } from '../selling/sale-check.js';

/**
 * A sale, return or cash movement joins its shift only if it was made before the shift was
 * counted, by the device's clock. The device sends its waiting list in order, so what was made
 * before the count arrives before it; one that still comes later is kept and flagged
 * (after_count), and the difference it makes shows under "Needs your attention". Anything made at
 * or after the count is refused with shift_counted, and the device keeps it aside for the owner.
 */
export async function shiftTakes(db: pg.PoolClient, shiftId: string, tillId: string, madeAt: Date, flags: string[]): Promise<void> {
  await lockShift(db, shiftId);
  const { rows } = await db.query<{ counted_at: Date | null }>(
    `select (select c.device_time from shift_count c where c.shift_id = s.id) as counted_at
     from shift s where s.id = $1 and s.till_id = $2`,
    [shiftId, tillId],
  );
  const shift = rows[0];
  if (!shift) throw refuse('invalid', 'no_shift');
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

/** The other payments taken in the shift, by method, for the summary. */
export async function otherPayments(db: pg.PoolClient, shiftId: string): Promise<{ method: PaymentMethod; amount: number }[]> {
  const { rows } = await db.query<{ method: PaymentMethod; amount: string }>(
    `select p.method, sum(p.amount)::text as amount from payment p join sale x on x.id = p.sale_id
     where x.shift_id = $1 and not x.is_practice and p.method <> 'cash'
     group by p.method order by p.method`,
    [shiftId],
  );
  return rows.map((row) => ({ method: row.method, amount: Number(row.amount) }));
}
