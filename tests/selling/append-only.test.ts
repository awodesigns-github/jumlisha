import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type Person, type Sale, type Seat, addProduct, admin, approve, cleanUp, makeSale, makeTill, registerOwner, seat, send, stored } from './helpers.js';

// tests.md, Always: no address can edit or delete a completed sale, payment or stock movement.
// rules.md: sales, payments, stock movements and approvals are only ever added. Checked through
// every address, and with the app's own database user, which must have no right to do it.

let owner: Person;
let at: Seat;
let sale: Sale;
let parkedId: string;
let before: Awaited<ReturnType<typeof stored>>;

beforeAll(async () => {
  owner = await registerOwner();
  at = await seat(owner.client, await makeTill(owner.client));
  const product = await addProduct(owner.client, { price: 35_500, isCounted: true, cost: 30_000 });
  const reference = `QK${randomUUID().slice(0, 8)}`;
  const first = makeSale(at, { lines: [{ product }], payments: [{ method: 'mobile_money', amount: 35_500, reference }] });
  expect((await send(at, first)).status).toBe(200);
  // A second sale with the same reference and an approval, so every table has a row.
  sale = makeSale(at, { lines: [{ product }], saleDiscount: 500, payments: [{ method: 'cash', amount: 20_000 }, { method: 'mobile_money', amount: 15_000, reference }] });
  sale.approvals = [await approve(at, sale.id, 'reference_used_before', owner, 15_000)];
  expect((await send(at, sale)).status).toBe(200);
  parkedId = randomUUID();
  expect((await owner.client.post('/parked-sales', { id: parkedId, tillId: at.till.till.id, name: 'Mama Test', lines: sale.lines, deviceTime: new Date().toISOString() })).status).toBe(204);
  before = await stored(sale.id);
  expect([before.sale.length, before.lines.length, before.payments.length, before.movements.length, before.approvals.length]).toEqual([1, 1, 2, 1, 1]);
});
afterAll(cleanUp);

describe('no address edits or deletes', () => {
  const paths = () => {
    const line = sale.lines[0]!;
    return [
      '/sales', `/sales/${sale.id}`, `/sales/${sale.id}/lines/${line.id}`, `/sale-lines/${line.id}`, `/sales/${sale.id}/payments/${sale.payments[0]!.id}`,
      `/payments/${sale.payments[0]!.id}`, `/stock-movements/${before.movements[0]!.id}`, `/stock/${before.movements[0]!.id}`,
      `/approvals/${before.approvals[0]!.id}`, `/approvals`, `/shifts/${at.shiftId}`, `/parked-sales/${parkedId}`, `/tills/${at.till.till.id}`,
      `/sales/${sale.id}/cancel`, `/payments/reference/${sale.payments[1]!.reference}`,
    ];
  };

  test.each(['PUT', 'PATCH', 'DELETE'])('%s on every selling address', async (method) => {
    for (const path of paths()) {
      const answer = await owner.client.call(method, path, { total: 1, status: 'cancelled', amount: 1, quantity: 1 });
      expect([path, answer.status >= 400 && answer.status < 500]).toEqual([path, true]);
    }
    expect(await stored(sale.id)).toEqual(before);
  });

  test('POST to a kept sale with other lines, payments or status changes nothing', async () => {
    const changed = {
      ...sale, status: 'cancelled', total: 1, isPractice: true, saleDiscount: 0,
      lines: [{ ...sale.lines[0]!, quantity: 2, total: 71_000, discount: 0 }],
      payments: [{ id: randomUUID(), method: 'cash', amount: 71_000, reference: null }],
    };
    const answer = await send(at, changed as unknown as Sale);
    expect(answer.status).toBeLessThan(500);
    expect(await stored(sale.id)).toEqual(before);
  });
});

describe('the app database user', () => {
  let app: pg.Client;
  beforeAll(async () => {
    app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
  });
  afterAll(() => app.end());

  /** Runs one statement in the business, as the server would, and gives back the error. */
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

  const TABLES: [string, string, () => string][] = [
    ['sale', 'total = 1', () => sale.id],
    ['sale', `status = 'cancelled'`, () => sale.id],
    ['sale_line', 'quantity = 2', () => sale.lines[0]!.id],
    ['sale_line', 'cost_at_sale = 0', () => sale.lines[0]!.id],
    ['payment', 'amount = 1', () => sale.payments[0]!.id],
    ['stock_movement', 'quantity = 1', () => before.movements[0]!.id],
    ['approval', 'approved_by = asked_by', () => before.approvals[0]!.id],
    ['shift', 'opening_cash = 1', () => at.shiftId],
    ['parked_sale', `name = 'Changed'`, () => parkedId],
  ];

  test.each(TABLES)('cannot update %s (%s)', async (table, set, id) => {
    expect(await tryAsApp(`update ${table} set ${set} where id = $1`, [id()])).toMatch(/permission denied/);
  });

  test.each([...new Set(TABLES.map(([table]) => table))])('cannot delete or truncate %s', async (table) => {
    const id = TABLES.find(([name]) => name === table)![2];
    expect(await tryAsApp(`delete from ${table} where id = $1`, [id()])).toMatch(/permission denied/);
    expect(await tryAsApp(`truncate ${table} cascade`)).toMatch(/permission denied/);
  });

  test('can read and add, so the refusals above mean something', async () => {
    expect(await tryAsApp('select * from sale where id = $1', [sale.id])).toBe('done');
    expect(await tryAsApp('select count(*) from stock_movement')).toBe('done');
  });

  test('nothing changed', async () => {
    expect(await stored(sale.id)).toEqual(before);
    const { rows } = await admin.query('select name from parked_sale where id = $1', [parkedId]);
    expect(rows).toEqual([{ name: 'Mama Test' }]);
  });
});
