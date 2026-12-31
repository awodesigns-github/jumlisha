import pg from 'pg';
import { randomUUID } from 'node:crypto';
import type { Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, type Seat, addProduct, admin, approve, cleanUp, closeBody, closeShift, counted, giveBack, makeReturn, makeTill, moveCash,
  registerOwner, seat, sell, outOf,
} from './helpers.js';

// rules.md: returns, refunds, cash movements, counts and closes are only ever added, like sales.
// Checked through every address and with the app's own database user. A shift is never updated.

let owner: Person;
let at: Seat;
let item: Product;
let ids: { ret: string; line: string; refund: string; cash: string; count: string; close: string; shift: string; sale: string };

const TABLES = ['sale_return', 'return_line', 'return_refund', 'cash_movement', 'shift_count', 'shift_close', 'shift', 'sale', 'approval'];

async function snapshot() {
  const out: Record<string, unknown[]> = {};
  for (const table of TABLES) out[table] = (await admin.query(`select * from ${table} where business_id = $1 order by id`, [owner.me.current!.id])).rows;
  return out;
}

beforeAll(async () => {
  owner = await registerOwner();
  at = await seat(owner.client, await makeTill(owner.client));
  item = await addProduct(owner.client, { price: 1_000, isCounted: true });
  const sale = await sell(at, { lines: [{ product: item, quantity: 2 }] });
  const ret = makeReturn(at, { sale, lines: [{ index: 0, quantity: 1 }] });
  ret.approvals = [await approve(at, ret.id, 'refund', owner, outOf(ret))];
  await giveBack(at, ret, true);
  const cash = randomUUID();
  await moveCash(at, 'in', 3_000, { id: cash });
  await counted(owner.client, at.shiftId, 2_000);
  const approval = await approve(at, at.shiftId, 'close_shift', owner, -2_000);
  expect((await closeShift(owner.client, at.shiftId, closeBody([approval], 'Test: short'))).status).toBe(204);
  const one = async (sql: string) => (await admin.query(sql, [owner.me.current!.id])).rows[0].id as string;
  ids = {
    ret: ret.id, line: ret.lines[0]!.id, refund: ret.refunds[0]!.id, cash, shift: at.shiftId, sale: sale.id,
    count: await one('select id from shift_count where business_id = $1'),
    close: await one('select id from shift_close where business_id = $1'),
  };
});
afterAll(cleanUp);

describe('no address edits or deletes', () => {
  const paths = () => [
    `/returns/${ids.ret}`, `/returns/${ids.ret}/lines/${ids.line}`, `/returns`, `/refunds/${ids.refund}`, `/cash-movements/${ids.cash}`, '/cash-movements',
    `/shifts/${ids.shift}`, `/shifts/${ids.shift}/count`, `/shifts/${ids.shift}/close`, `/shifts/${ids.shift}/counts/${ids.count}`,
    `/sales/${ids.sale}`, `/sales/${ids.sale}/returns`, '/today', '/sales', '/business',
  ];

  test.each(['PUT', 'PATCH', 'DELETE'])('%s on every money address', async (method) => {
    const before = await snapshot();
    for (const path of paths()) {
      // PUT /business is the one change allowed; it is checked in business.test.ts.
      if (method === 'PUT' && path === '/business') continue;
      const answer = await owner.client.call(method, path, { value: 0, amount: 1, counted: 999_999, expected: 0, explanation: 'x', reason: 'x' });
      expect([method, path, answer.status >= 400 && answer.status < 500]).toEqual([method, path, true]);
    }
    expect(await snapshot()).toEqual(before);
  });

  test('sending a count or close again, or cash again, changes nothing', async () => {
    const before = await snapshot();
    expect((await owner.client.post(`/shifts/${ids.shift}/count`, { byNote: [{ note: 2000, count: 1 }], counted: 2_000, deviceTime: new Date().toISOString() })).status).toBe(200);
    expect((await closeShift(owner.client, ids.shift, closeBody([], null))).status).toBe(204);
    expect(await snapshot()).toEqual(before);
  });
});

describe('the app database user', () => {
  let app: pg.Client;
  beforeAll(async () => {
    app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
  });
  afterAll(() => app.end());

  async function tryAsApp(sql: string, values: unknown[] = []): Promise<string> {
    await app.query('begin');
    try {
      await app.query(`select set_config('app.business_id', $1, true)`, [owner.me.current!.id]);
      await app.query(sql, values);
      return 'done';
    } catch (error) {
      return (error as Error).message;
    } finally {
      await app.query('rollback');
    }
  }

  const UPDATES: [string, string, () => string][] = [
    ['sale_return', 'value = 0', () => ids.ret],
    ['sale_return', `flags = '{}'`, () => ids.ret],
    ['sale_return', 'swap_credit = 0', () => ids.ret],
    ['return_line', 'quantity = 2', () => ids.line],
    ['return_line', `goes_to = 'damaged'`, () => ids.line],
    ['return_refund', 'amount = 1', () => ids.refund],
    ['cash_movement', 'amount = 1', () => ids.cash],
    ['cash_movement', `direction = 'out'`, () => ids.cash],
    ['shift_count', 'counted = expected', () => ids.count],
    ['shift_count', 'expected = counted', () => ids.count],
    ['shift_close', 'expected = counted', () => ids.close],
    ['shift_close', 'explanation = null', () => ids.close],
    ['shift', 'opening_cash = 0', () => ids.shift],
    ['sale', 'credit_amount = 0', () => ids.sale],
    ['sale', 'credit_return_id = null', () => ids.sale],
  ];

  test.each(UPDATES)('cannot update %s (%s)', async (table, set, id) => {
    expect(await tryAsApp(`update ${table} set ${set} where id = $1`, [id()])).toMatch(/permission denied/);
  });

  test.each(['sale_return', 'return_line', 'return_refund', 'cash_movement', 'shift_count', 'shift_close'])('cannot delete or truncate %s', async (table) => {
    expect(await tryAsApp(`delete from ${table}`)).toMatch(/permission denied/);
    expect(await tryAsApp(`truncate ${table} cascade`)).toMatch(/permission denied/);
  });

  test('the device removal function works only for a device the business removed', async () => {
    expect(await tryAsApp('select device_remove_access($1)', [owner.client.deviceId])).toMatch(/not removed/);
    // And it never reaches another business's device: there it is not removed either.
    expect(await tryAsApp('select device_remove_access($1)', [randomUUID()])).toMatch(/not removed/);
  });
});
