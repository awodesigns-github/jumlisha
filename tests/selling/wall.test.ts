import { randomUUID } from 'node:crypto';
import type { Product, ReferenceUse, Till } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, type Sale, type Seat, addProduct, admin, approve, cleanUp, deviceKey, offlineApproval, expectRefused, expectRefusedSale, makeSale, makeTill,
  registerOwner, seat, sell, send, stored,
} from './helpers.js';

// Business A can never read or change anything of business B: tills, shifts, sales, references,
// approvals and parked sales. B is signed in and works in its own business with its own till.

let a: Person;
let b: Person;
let atA: Seat;
let atB: Seat;
let itemA: Product;
let itemB: Product;
let saleA: Sale;
const referenceA = `QK${randomUUID().slice(0, 8).toUpperCase()}`;
const parkedA = randomUUID();

beforeAll(async () => {
  a = await registerOwner('Test Duka A');
  b = await registerOwner('Test Duka B');
  atA = await seat(a.client, await makeTill(a.client));
  atB = await seat(b.client, await makeTill(b.client));
  itemA = await addProduct(a.client, { price: 1000, isCounted: true });
  itemB = await addProduct(b.client, { price: 1000, isCounted: true });
  saleA = await sell(atA, { lines: [{ product: itemA }], payments: [{ method: 'mobile_money', amount: 1000, reference: referenceA }] });
  const parked = await a.client.post('/parked-sales', { id: parkedA, tillId: atA.till.till.id, name: 'Mama A', lines: saleA.lines, deviceTime: new Date().toISOString() });
  expect(parked.status).toBe(204);
});
afterAll(cleanUp);

/** A's rows, unchanged by anything B tries. */
async function aUnchanged() {
  const kept = await stored(saleA.id);
  expect(kept.sale).toHaveLength(1);
  expect(kept.sale[0].business_id).toBe(a.me.current!.id);
  expect(kept.lines.map((one) => [one.business_id, one.total])).toEqual([[a.me.current!.id, 1000]]);
  expect(kept.payments.map((one) => [one.business_id, one.reference])).toEqual([[a.me.current!.id, referenceA]]);
  const parked = await admin.query('select business_id, name from parked_sale where id = $1', [parkedA]);
  expect(parked.rows).toEqual([{ business_id: a.me.current!.id, name: 'Mama A' }]);
}

describe('B cannot reach A', () => {
  test("B's tills are only its own", async () => {
    const tills = await b.client.get<Till[]>('/tills');
    expect(tills.status).toBe(200);
    expect(tills.body.map((one) => one.id)).not.toContain(atA.till.till.id);
    expect(tills.body.every((one) => one.number >= 1)).toBe(true);
  });

  test("a sale on A's till, with A's shift or with A's item is refused", async () => {
    const onTillA = makeSale({ ...atA, client: b.client }, { lines: [{ product: itemB }] });
    expectRefusedSale(await send({ ...atA, client: b.client }, onTillA), 422, 'not_allowed', 'not_this_till');
    const withShiftA = { ...makeSale(atB, { lines: [{ product: itemB }] }), shiftId: atA.shiftId };
    expectRefusedSale(await send(atB, withShiftA), 422, 'invalid', 'no_shift');
    const withItemA = makeSale(atB, { lines: [{ product: itemA }] });
    expectRefusedSale(await send(atB, withItemA), 422, 'invalid', 'unknown_item');
    for (const sale of [onTillA, withShiftA, withItemA]) expect((await stored(sale.id)).sale).toEqual([]);
    await aUnchanged();
  });

  test("a sale with the id of A's sale, line or payment is refused and A's stays as it was", async () => {
    const sameSale = { ...makeSale(atB, { lines: [{ product: itemB }] }), id: saleA.id };
    const answer = await send(atB, sameSale);
    // Refused as an id used elsewhere, without saying whose it is.
    expectRefusedSale(answer, 409, 'invalid', 'id_used');
    const sameLine = makeSale(atB, { lines: [{ product: itemB }] });
    sameLine.lines[0]!.id = saleA.lines[0]!.id;
    expect((await send(atB, sameLine)).status).toBe(409);
    const samePayment = makeSale(atB, { lines: [{ product: itemB }] });
    samePayment.payments[0]!.id = saleA.payments[0]!.id;
    expect((await send(atB, samePayment)).status).toBe(409);
    expect(JSON.stringify(answer.body)).not.toContain(a.me.current!.id);
    await aUnchanged();
  });

  test("A's reference is unknown to B, and does not need B's manager", async () => {
    expect((await b.client.get<ReferenceUse>(`/payments/reference/${referenceA}`)).body).toEqual({ usedBy: null });
    await sell(atB, { lines: [{ product: itemB }], payments: [{ method: 'mobile_money', amount: 1000, reference: referenceA }] });
    expect((await a.client.get<ReferenceUse>(`/payments/reference/${referenceA}`)).body).toEqual({ usedBy: { tillNumber: 1, saleNumber: saleA.number } });
  });

  test("a shift or parked sale on A's till, or with A's parked sale id, is refused", async () => {
    const shift = randomUUID();
    expect((await b.client.post('/shifts', { id: shift, tillId: atA.till.till.id, openingCash: 0, deviceTime: new Date().toISOString() })).status).toBeGreaterThanOrEqual(400);
    expect((await admin.query('select from shift where id = $1', [shift])).rowCount).toBe(0);
    const reuse = await b.client.post('/shifts', { id: atA.shiftId, tillId: atB.till.till.id, openingCash: 0, deviceTime: new Date().toISOString() });
    expect(reuse.status).toBeGreaterThanOrEqual(400);

    const parked = randomUUID();
    expect((await b.client.post('/parked-sales', { id: parked, tillId: atA.till.till.id, name: 'B', lines: saleA.lines, deviceTime: new Date().toISOString() })).status).toBeGreaterThanOrEqual(400);
    expect((await admin.query('select from parked_sale where id = $1', [parked])).rowCount).toBe(0);
    const takeOver = await b.client.post('/parked-sales', { id: parkedA, tillId: atB.till.till.id, name: 'Taken', lines: saleA.lines, deviceTime: new Date().toISOString() });
    expect(takeOver.status).toBeGreaterThanOrEqual(400);
    await aUnchanged();
  });

  test("A's owner cannot approve in B, and A's approval token does not work in B", async () => {
    const saleB = makeSale(atB, { lines: [{ product: itemB }] });
    expectRefused(await b.client.post('/approvals', { action: 'reference_used_before', saleId: saleB.id, amount: 1000, login: a.email, password: a.password }), 403, 'not_allowed');

    // A token A's owner really got, for a sale id B then uses.
    const tokenA = await approve(atA, saleB.id, 'reference_used_before', a, 1000);
    const reference = `QK${randomUUID().slice(0, 8)}`;
    await sell(atB, { lines: [{ product: itemB }], payments: [{ method: 'mobile_money', amount: 1000, reference }] });
    const again = makeSale(atB, { lines: [{ product: itemB }], payments: [{ method: 'mobile_money', amount: 1000, reference }], id: saleB.id });
    again.approvals = [tokenA];
    expectRefusedSale(await send(atB, again), 422, 'not_allowed', 'approval_token');
    // Nor as an offline approval by A's owner, signed with A's real key: for A's device, and as if for B's.
    const keyA = await deviceKey(a.client);
    again.approvals = [offlineApproval(keyA, saleB.id, 'reference_used_before', 1000)];
    expectRefusedSale(await send(atB, again), 422, 'not_allowed', 'approval_invalid');
    again.approvals = [offlineApproval(keyA, saleB.id, 'reference_used_before', 1000, { deviceId: b.client.deviceId })];
    expectRefusedSale(await send(atB, again), 422, 'not_allowed', 'approval_invalid');
    expect((await stored(saleB.id)).sale).toEqual([]);
  });

  test("B's stock and products never show A's sale", async () => {
    expectRefused(await b.client.get(`/products/${itemA.id}`), 404, 'not_found');
    const own = await b.client.get<Product>(`/products/${itemB.id}`);
    expect(own.body.variants[0]!.stockOnHand).toBeLessThanOrEqual(0);
    const mine = await a.client.get<Product>(`/products/${itemA.id}`);
    expect(mine.body.variants[0]!.stockOnHand).toBe(-1);
  });
});

test('the app database user sees only the business of its transaction in every selling table', async () => {
  const pg = (await import('pg')).default;
  const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await app.connect();
  try {
    await app.query('begin');
    await app.query(`select set_config('app.business_id', $1, true)`, [b.me.current!.id]);
    for (const table of ['shift', 'approval', 'sale', 'sale_line', 'payment', 'stock_movement', 'parked_sale']) {
      const { rows } = await app.query<{ others: number }>(`select count(*)::int as others from ${table} where business_id <> $1`, [b.me.current!.id]);
      expect([table, rows[0]!.others]).toEqual([table, 0]);
    }
    expect((await app.query('select from sale where id = $1', [saleA.id])).rowCount).toBe(0);
    // B's own rows are there, so the zeros above mean something.
    expect((await app.query('select from sale')).rowCount).toBeGreaterThan(0);
    await app.query('rollback');
  } finally {
    await app.end();
  }
});
