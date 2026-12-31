import { randomUUID } from 'node:crypto';
import type { Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Seat, type Team, acceptCount, addCategory, addLines, addProduct, admin, cleanUp, correct, countLine, expectReason, expectRefused,
  heldStock, makeSale, makeTeam, makeTill, movementsOf, openCount, seat, send, signInOn,
} from './helpers.js';

// E4 Counts. Stage 2 "Count while selling": count 10, sell 1 during the count, accept. Stock is 9,
// with no false difference. Each line is compared with the stock at the moment it was counted.

let team: Team;
let till: Seat;
let shelfId: string;

const at = (base: number, seconds: number) => new Date(base + seconds * 1000).toISOString();

async function product(stock: number, name = 'Test Hesabu'): Promise<Product> {
  const made = await addProduct(team.owner.client, { name: `${name} ${randomUUID().slice(0, 4)}`, price: 1000, categoryId: shelfId });
  if (stock) await correct(team.manager.client, made.variants[0]!.id, stock, 'opening');
  return made;
}

/** A real sale of one piece, made on the till at this device time. */
async function sellOne(item: Product, deviceTime: string, quantity = 1) {
  const sale = { ...makeSale(till, { lines: [{ product: item, quantity }] }), deviceTime };
  const answer = await send(till, sale);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
}

beforeAll(async () => {
  team = await makeTeam();
  shelfId = (await addCategory(team.owner.client)).id;
  const tillDevice = await makeTill(team.manager.client);
  // The cashier sells on the manager's till device, signed in there.
  const cashier = await signInOn(team.manager.client.deviceId, team.cashier);
  till = await seat(cashier, tillDevice);
});
afterAll(cleanUp);

describe('count while selling', () => {
  it('count 10, sell 1 during the count, accept: stock is 9, with no false difference', async () => {
    const item = await product(10);
    const v = item.variants[0]!.id;
    const start = Date.now();
    const count = await openCount(team.stockKeeper.client, shelfId);
    // Counted at +1 s; the sale is at +2 s, after the line, and arrives before the line does.
    const line = countLine(v, 10, at(start, 1));
    await sellOne(item, at(start, 2));
    await addLines(team.stockKeeper.client, count, [line]);
    const result = await acceptCount(team.manager.client, count);
    expect(result).toEqual({ id: count, lines: [{ variantId: v, expected: 10, counted: 10, difference: 0 }] });
    expect(await heldStock(v)).toBe(9);
    expect((await movementsOf(v)).filter((one) => one.reason === 'count')).toEqual([]);
  });

  it('a sale before the item was counted is in what was expected', async () => {
    const item = await product(10);
    const v = item.variants[0]!.id;
    const start = Date.now();
    const count = await openCount(team.stockKeeper.client, null);
    await sellOne(item, at(start, 1));
    await addLines(team.stockKeeper.client, count, [countLine(v, 9, at(start, 2))]);
    expect((await acceptCount(team.stockKeeper.client, count)).lines).toEqual([{ variantId: v, expected: 9, counted: 9, difference: 0 }]);
    expect(await heldStock(v)).toBe(9);
  });

  it('a real difference makes one count movement, at the time the item was counted', async () => {
    const item = await product(10);
    const other = await product(4);
    const start = Date.now();
    const count = await openCount(team.stockKeeper.client, shelfId);
    const line = countLine(item.variants[0]!.id, 7, at(start, 1));
    await addLines(team.stockKeeper.client, count, [line, countLine(other.variants[0]!.id, 6, at(start, 1))]);
    await sellOne(item, at(start, 2));
    const result = await acceptCount(team.owner.client, count);
    expect(result.lines).toEqual(expect.arrayContaining([
      { variantId: item.variants[0]!.id, expected: 10, counted: 7, difference: -3 },
      { variantId: other.variants[0]!.id, expected: 4, counted: 6, difference: 2 },
    ]));
    expect(result.lines).toHaveLength(2);
    expect(await heldStock(item.variants[0]!.id)).toBe(6);
    expect(await heldStock(other.variants[0]!.id)).toBe(6);
    const { rows } = await admin.query(`select quantity, device_time, source_id from stock_movement where variant_id = $1 and reason = 'count'`, [item.variants[0]!.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(-3);
    expect(rows[0].device_time.toISOString()).toBe(line.countedAt);
    expect(rows[0].source_id).toBe(line.id);
  });

  it('a counted item with no stock before is expected 0', async () => {
    const item = await product(0);
    const count = await openCount(team.manager.client);
    await addLines(team.manager.client, count, [countLine(item.variants[0]!.id, 3)]);
    expect((await acceptCount(team.manager.client, count)).lines).toEqual([{ variantId: item.variants[0]!.id, expected: 0, counted: 3, difference: 3 }]);
    expect(await heldStock(item.variants[0]!.id)).toBe(3);
  });
});

describe('accepting once', () => {
  it('accepting again, also at the same moment, answers the same and moves stock once', async () => {
    const item = await product(5);
    const v = item.variants[0]!.id;
    const count = await openCount(team.stockKeeper.client);
    await addLines(team.stockKeeper.client, count, [countLine(v, 2)]);
    const answers = await Promise.all([1, 2, 3].map(() => team.stockKeeper.client.post(`/counts/${count}/accept`)));
    expect(answers.map((one) => one.status)).toEqual([200, 200, 200]);
    for (const one of answers) expect(one.body).toEqual({ id: count, lines: [{ variantId: v, expected: 5, counted: 2, difference: -3 }] });
    expect(await acceptCount(team.owner.client, count)).toEqual(answers[0]!.body);
    expect(await heldStock(v)).toBe(2);
    expect((await movementsOf(v)).filter((one) => one.reason === 'count')).toHaveLength(1);
  });

  it('after accepting, the lines it had are answered the same and a new or changed line is refused count_accepted', async () => {
    const item = await product(5);
    const extra = await product(5);
    const count = await openCount(team.stockKeeper.client);
    const line = countLine(item.variants[0]!.id, 4);
    await addLines(team.stockKeeper.client, count, [line]);
    await acceptCount(team.stockKeeper.client, count);
    expect((await team.stockKeeper.client.post(`/counts/${count}/lines`, [line])).status).toBe(204);
    expectReason(await team.stockKeeper.client.post(`/counts/${count}/lines`, [{ ...line, counted: 1 }]), 409, 'invalid', 'count_accepted');
    expectReason(await team.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(extra.variants[0]!.id, 1)]), 409, 'invalid', 'count_accepted');
    const { rows } = await admin.query('select counted from count_line where count_id = $1', [count]);
    expect(rows).toEqual([{ counted: 4 }]);
    expect(await heldStock(item.variants[0]!.id)).toBe(4);
    expect(await heldStock(extra.variants[0]!.id)).toBe(5);
  });

  it('a count with no lines accepts with no lines and moves nothing', async () => {
    const count = await openCount(team.stockKeeper.client);
    expect(await acceptCount(team.stockKeeper.client, count)).toEqual({ id: count, lines: [] });
  });
});

describe('count lines: one for each variant, the later one wins', () => {
  it('a later countedAt replaces the line; an earlier one arriving late does not', async () => {
    const item = await product(10);
    const v = item.variants[0]!.id;
    const start = Date.now();
    const count = await openCount(team.stockKeeper.client);
    const later = countLine(v, 8, at(start, 5));
    const earlier = countLine(v, 3, at(start, 1));
    await addLines(team.stockKeeper.client, count, [later]);
    await addLines(team.stockKeeper.client, count, [earlier]);
    const { rows } = await admin.query('select id, counted from count_line where count_id = $1', [count]);
    expect(rows).toEqual([{ id: later.id, counted: 8 }]);
    const newest = countLine(v, 9, at(start, 9));
    await addLines(team.manager.client, count, [newest]);
    expect((await admin.query('select id, counted from count_line where count_id = $1', [count])).rows).toEqual([{ id: newest.id, counted: 9 }]);
    expect((await acceptCount(team.stockKeeper.client, count)).lines).toEqual([{ variantId: v, expected: 10, counted: 9, difference: -1 }]);
  });

  it('the body may be { lines }; a variant twice in one body, a negative or fractional count, or an unknown item are refused', async () => {
    const item = await product(1);
    const v = item.variants[0]!.id;
    const count = await openCount(team.stockKeeper.client);
    expect((await team.stockKeeper.client.post(`/counts/${count}/lines`, { lines: [countLine(v, 1)] })).status).toBe(204);
    expectRefused(await team.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(v, 1), countLine(v, 2)]), 400, 'invalid');
    expectRefused(await team.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(v, -1)]), 400, 'invalid');
    expectRefused(await team.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(v, 1.5)]), 400, 'invalid');
    expectRefused(await team.stockKeeper.client.post(`/counts/${count}/lines`, [{ ...countLine(v, 1), countedAt: 'leo' }]), 400, 'invalid');
    expectReason(await team.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(randomUUID(), 1)]), 422, 'invalid', 'unknown_item');
    expectRefused(await team.stockKeeper.client.post(`/counts/${randomUUID()}/lines`, [countLine(v, 1)]), 404, 'not_found');
    expectRefused(await team.stockKeeper.client.post(`/counts/${randomUUID()}/accept`), 404, 'not_found');
  });
});

describe('opening a count', () => {
  it('opening twice answers the same; an id someone else used, or a category of nobody, is refused', async () => {
    const id = randomUUID();
    await openCount(team.stockKeeper.client, shelfId, id);
    await openCount(team.stockKeeper.client, shelfId, id);
    expectRefused(await team.manager.client.post('/counts', { id, categoryId: null, deviceTime: new Date().toISOString() }), 409, 'invalid');
    expectRefused(await team.manager.client.post('/counts', { id: randomUUID(), categoryId: randomUUID(), deviceTime: new Date().toISOString() }), 400, 'invalid');
    const { rows } = await admin.query('select count(*)::int as n from stock_count where id = $1', [id]);
    expect(rows[0].n).toBe(1);
  });

  it('a cashier and a helper may not open, fill or accept a count', async () => {
    const item = await product(3);
    const count = await openCount(team.stockKeeper.client);
    for (const who of [team.cashier, team.helper]) {
      expectRefused(await who.client.post('/counts', { id: randomUUID(), categoryId: null, deviceTime: new Date().toISOString() }), 403, 'not_allowed');
      expectRefused(await who.client.post(`/counts/${count}/lines`, [countLine(item.variants[0]!.id, 0)]), 403, 'not_allowed');
      expectRefused(await who.client.post(`/counts/${count}/accept`), 403, 'not_allowed');
    }
    expect((await admin.query('select count(*)::int as n from count_line where count_id = $1', [count])).rows[0].n).toBe(0);
    expect(await heldStock(item.variants[0]!.id)).toBe(3);
  });
});
