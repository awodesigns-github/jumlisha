import { randomUUID } from 'node:crypto';
import type { DeviceRow, Product, SaleForReturn, SalesPage, Today } from '@jumlisha/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, type Sale, type Seat, addProduct, admin, approve, cashBody, cleanUp, closeBody, countBody, counted, download, expectAnswer,
  expectRefusedSale, giveBack, makeReturn, makeTill, moveCash, registerOwner, seat, sell, send, sendReturn, shopDate, swapSale, unzip, outOf,
} from './helpers.js';

// Business B can never read or change anything of business A's returns, refunds, cash, counts,
// closes, sales list, details, devices or download. B is signed in and works in its own business.

let a: Person;
let b: Person;
let atA: Seat;
let atB: Seat;
let itemA: Product;
let itemB: Product;
let saleA: Sale;
let returnA: ReturnType<typeof makeReturn>;
let countedShiftA: string;
const cashA = randomUUID();

beforeAll(async () => {
  a = await registerOwner('Test Duka A');
  b = await registerOwner('Test Duka B');
  atA = await seat(a.client, await makeTill(a.client));
  atB = await seat(b.client, await makeTill(b.client));
  itemA = await addProduct(a.client, { name: 'Test Bidhaa ya A', price: 1_000, cost: 600, isCounted: true });
  itemB = await addProduct(b.client, { price: 1_000, isCounted: true });
  saleA = await sell(atA, { lines: [{ product: itemA, quantity: 3 }] });
  returnA = makeReturn(atA, { sale: saleA, lines: [{ index: 0, quantity: 1 }], swapCredit: 1_000, swapSaleId: randomUUID(), refunds: [] });
  await giveBack(atA, returnA);
  await moveCash(atA, 'in', 5_000, { id: cashA });
  await a.client.put('/business', { name: 'Test Duka A', taxNumber: '111-222-333', slipFooter: 'Asante A' });
  // A second shift of A, counted.
  countedShiftA = (await seat(a.client, atA.till)).shiftId;
  await counted(a.client, countedShiftA, 0);
});
afterAll(cleanUp);

/** A's rows, unchanged by anything B tries. */
async function aUnchanged() {
  const business = a.me.current!.id;
  const returns = await admin.query('select business_id, value from sale_return where original_sale_id = $1', [saleA.id]);
  expect(returns.rows).toEqual([{ business_id: business, value: 1_000 }]);
  const cash = await admin.query('select business_id, amount from cash_movement where shift_id = $1', [atA.shiftId]);
  expect(cash.rows).toEqual([{ business_id: business, amount: 5_000 }]);
  expect((await admin.query('select from shift_count where shift_id = $1', [atA.shiftId])).rowCount).toBe(0);
  expect((await admin.query('select from shift_close where shift_id = any($1)', [[atA.shiftId, countedShiftA]])).rowCount).toBe(0);
  expect((await admin.query('select from sale where credit_return_id = $1', [returnA.id])).rowCount).toBe(0);
  expect((await admin.query('select name, tin from business where id = $1', [business])).rows[0]).toEqual({ name: 'Test Duka A', tin: '111-222-333' });
  expect((await admin.query('select removed_at from device where id = $1', [a.client.deviceId])).rows[0].removed_at).toBeNull();
}

describe('B cannot reach A', () => {
  test("finding a sale to return never finds A's", async () => {
    const date = shopDate();
    for (const path of [`/sales/find?tillNumber=1&saleNumber=${saleA.number}`, `/sales/find?from=${date}&to=${date}`]) {
      const found = await b.client.get<SaleForReturn[]>(path);
      expect(found.status).toBe(200);
      expect(found.body.map((one) => one.id)).not.toContain(saleA.id);
    }
  });

  test("a return of A's sale or line, or with A's till or shift, is refused", async () => {
    const ofA = makeReturn(atB, { sale: saleA, lines: [{ index: 0, quantity: 1 }] });
    ofA.approvals = [await approve(atB, ofA.id, 'refund', b, outOf(ofA))];
    expectAnswer(await sendReturn(atB, ofA), 422, { code: 'invalid', reason: 'no_sale' });
    const saleB = await sell(atB, { lines: [{ product: itemB }] });
    const lineOfA = makeReturn(atB, { sale: saleB, lines: [{ index: 0, quantity: 1 }] });
    lineOfA.lines[0]!.saleLineId = saleA.lines[0]!.id;
    lineOfA.approvals = [await approve(atB, lineOfA.id, 'refund', b, outOf(lineOfA))];
    expectAnswer(await sendReturn(atB, lineOfA), 422, { code: 'invalid', reason: 'unknown_line' });
    const onTillA = { ...makeReturn(atB, { sale: saleB, lines: [{ index: 0, quantity: 1 }] }), tillId: atA.till.till.id };
    onTillA.approvals = [await approve(atB, onTillA.id, 'refund', b, outOf(onTillA))];
    expectAnswer(await sendReturn(atB, onTillA), 422, { code: 'not_allowed', reason: 'not_this_till' });
    const onShiftA = { ...makeReturn(atB, { sale: saleB, lines: [{ index: 0, quantity: 1 }] }), shiftId: atA.shiftId };
    onShiftA.approvals = [await approve(atB, onShiftA.id, 'refund', b, outOf(onShiftA))];
    expectAnswer(await sendReturn(atB, onShiftA), 422, { code: 'invalid', reason: 'no_shift' });
    // A's return id for B's own return is refused, not merged.
    const sameId = makeReturn(atB, { sale: saleB, lines: [{ index: 0, quantity: 1 }], id: returnA.id });
    sameId.approvals = [await approve(atB, sameId.id, 'refund', b, outOf(sameId))];
    expect((await sendReturn(atB, sameId)).status).toBe(409);
    await aUnchanged();
  });

  test("B's sale cannot be paid from A's return", async () => {
    const steal = { ...swapSale(atB, returnA, { lines: [{ product: itemB }] }), id: returnA.swapSaleId! };
    expectRefusedSale(await send(atB, steal), 422, 'invalid', 'no_return');
    await aUnchanged();
  });

  test("cash, counting and closing A's shifts are refused", async () => {
    expectAnswer(await b.client.post('/cash-movements', cashBody(atA, 'out', 5_000)), 404, { code: 'not_found' });
    expect((await b.client.post('/cash-movements', { ...cashBody(atB, 'in', 1), id: cashA })).status).toBe(409);
    expectAnswer(await b.client.post(`/shifts/${atA.shiftId}/count`, countBody(5_000)), 404, { code: 'not_found' });
    expectAnswer(await b.client.post(`/shifts/${countedShiftA}/close`, closeBody([await approve(atB, countedShiftA, 'close_shift', b, 0)], null)), 404, { code: 'not_found' });
    await aUnchanged();
  });

  test("Today, Sales and a sale's detail show nothing of A", async () => {
    const today = await b.client.get<Today>('/today');
    expect(today.body.sales).toEqual({ total: 1_000, count: 1 });
    expect(today.body.returns.count).toBe(0);
    expect(today.body.tills.map((one) => one.tillId)).toEqual([atB.till.till.id]);
    expect(JSON.stringify(today.body)).not.toContain(saleA.id);
    const page = await b.client.get<SalesPage>('/sales');
    expect(page.body.rows.map((one) => one.id)).not.toContain(saleA.id);
    expect((await b.client.get(`/sales?tillId=${atA.till.till.id}`)).body).toEqual({ rows: [], cursor: null });
    expectAnswer(await b.client.get(`/sales/${saleA.id}`), 404, { code: 'not_found' });
  });

  test("business details, devices and the download are B's own", async () => {
    expect((await b.client.get<{ name: string }>('/business')).body.name).not.toBe('Test Duka A');
    const devices = await b.client.get<DeviceRow[]>('/devices');
    expect(devices.body.map((one) => one.id)).toEqual([b.client.deviceId]);
    expectAnswer(await b.client.call('DELETE', `/devices/${a.client.deviceId}`), 404, { code: 'not_found' });
    const zip = await download(b.client, '/export.zip');
    expect(zip.status).toBe(200);
    const all = [...unzip(zip.bytes).values()].map((one) => one.toString('utf8')).join('\n');
    for (const of of [saleA.id, returnA.id, cashA, itemA.id, 'Test Bidhaa ya A', a.me.person.id, a.email, '111-222-333', atA.shiftId]) expect(all).not.toContain(of);
    await aUnchanged();
  });
});

describe('the database keeps them apart too', () => {
  let app: pg.Client;
  beforeAll(async () => {
    app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
  });
  afterAll(() => app.end());

  async function asB<T>(work: () => Promise<T>): Promise<T | string> {
    await app.query('begin');
    try {
      await app.query(`select set_config('app.business_id', $1, true)`, [b.me.current!.id]);
      return await work();
    } catch (error) {
      return (error as Error).message;
    } finally {
      await app.query('rollback');
    }
  }

  test.each(['sale_return', 'return_line', 'return_refund', 'cash_movement', 'shift_count', 'shift_close'])('B reads no row of A in %s', async (table) => {
    const seen = await asB(async () => (await app.query(`select business_id from ${table}`)).rows.map((row) => row.business_id as string));
    expect(Array.isArray(seen), String(seen)).toBe(true);
    expect((seen as string[]).filter((one) => one !== b.me.current!.id)).toEqual([]);
    const ofA = await admin.query(`select count(*)::int as n from ${table} where business_id = $1`, [a.me.current!.id]);
    if (['sale_return', 'return_line', 'cash_movement', 'shift_count'].includes(table)) expect(ofA.rows[0].n).toBeGreaterThan(0);
  });

  test("B cannot add a row into A's business, or point a row of its own at A's", async () => {
    const result = await asB(() =>
      app.query(
        `insert into cash_movement (id, business_id, shift_id, direction, amount, reason, person_id, device_id, device_time)
         values ($1, $2, $3, 'in', 1, 'Test', $4, $5, now())`,
        [randomUUID(), a.me.current!.id, atA.shiftId, b.me.person.id, b.client.deviceId],
      ),
    );
    expect(String(result)).toMatch(/row-level security/);
    const pointing = await asB(() =>
      app.query(
        `insert into cash_movement (id, business_id, shift_id, direction, amount, reason, person_id, device_id, device_time)
         values ($1, $2, $3, 'in', 1, 'Test', $4, $5, now())`,
        [randomUUID(), b.me.current!.id, atA.shiftId, b.me.person.id, b.client.deviceId],
      ),
    );
    expect(String(pointing)).toMatch(/foreign key|violates/);
    const business = await asB(() => app.query(`update business set name = 'Test Taken' where id = $1`, [a.me.current!.id]));
    expect(typeof business === 'string' || business.rowCount === 0).toBe(true);
    await aUnchanged();
  });
});
