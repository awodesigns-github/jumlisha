import { randomUUID } from 'node:crypto';
import type { Member, Product, SaleDetail, SalesPage, Today } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Sale, type Seat, type Team, addProduct, addStaff, addStock, admin, approve, cleanUp, expectAnswer, giveBack, makeReturn, makeSale,
  makeTeam, makeTill, seat, sell, send, shopDate, signInOn, outOf,
} from './helpers.js';

// A5: Today and Sales, for the owner and managers. Profit only for those who may see it
// (rights.ts gives see_profit to managers and owners, the same people who may open Today).

let team: Team;
let businessId: string;
let cashier: Seat;
let owner: Seat;
let other: Seat;
let water: Product;
let shirt: Product;
let dress: Product;
let noCost: Product;
const reference = `QK${randomUUID().slice(0, 8).toUpperCase()}`;
const sales: Sale[] = [];
let returnId: string;

beforeAll(async () => {
  team = await makeTeam();
  businessId = team.owner.me.current!.id;
  const till = await makeTill(team.owner.client);
  owner = await seat(team.owner.client, till);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
  other = await seat(team.manager.client, await makeTill(team.manager.client));
  water = await addProduct(team.owner.client, { price: 2_500, cost: 1_800, isCounted: true });
  shirt = await addProduct(team.owner.client, { price: 18_000, cost: 12_000, isCounted: true });
  dress = await addProduct(team.owner.client, { price: 20_000, cost: 14_000, isCounted: true });
  noCost = await addProduct(team.owner.client, { price: 3_000, isCounted: true });
  for (const one of [water, shirt, dress, noCost]) await addStock(businessId, one, 50);

  // Two waters, 10,000 taken: 5,000 cash after 5,000 change.
  sales.push(await sell(cashier, { lines: [{ product: water, quantity: 2 }], payments: [{ method: 'cash', amount: 10_000 }] }));
  sales.push(await sell(cashier, { lines: [{ product: shirt }], payments: [{ method: 'mobile_money', amount: 18_000, reference }] }));
  // A dress with 1,000 off, by the owner: 9,000 cash and 10,000 card.
  sales.push(await sell(owner, { lines: [{ product: dress }], saleDiscount: 1_000, payments: [{ method: 'cash', amount: 9_000 }, { method: 'card', amount: 10_000, reference: 'Test-card-1' }] }));
  // Sold without a known cost: in the totals, not in profit.
  sales.push(await sell(other, { lines: [{ product: noCost }] }));
  // Practice is in nothing.
  await sell(cashier, { lines: [{ product: dress }], isPractice: true });
  // One water back: 2,500 in cash.
  const ret = makeReturn(cashier, { sale: sales[0]!, lines: [{ index: 0, quantity: 1 }] });
  ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
  await giveBack(cashier, ret);
  returnId = ret.id;
});
afterAll(cleanUp);

describe('Today', () => {
  test('totals, by method, returns, discounts and profit for the owner and a manager', async () => {
    for (const who of [team.owner.client, team.manager.client]) {
      const today = await who.get<Today>('/today');
      expect(today.status).toBe(200);
      expect(today.body).toMatchObject({
        date: shopDate(),
        sales: { total: 45_000, count: 4 },
        // Cash is taken less change, less the 2,500 given back in cash.
        byMethod: [{ method: 'card', amount: 10_000 }, { method: 'cash', amount: 14_500 }, { method: 'mobile_money', amount: 18_000 }],
        returns: { total: 2_500, count: 1 },
        discounts: 1_000,
        // (5,000 − 3,600) + (18,000 − 12,000) + (19,000 − 14,000), less the water back (2,500 − 1,800).
        profit: 11_700,
      });
      expect(today.body.tills.map((one) => [one.tillNumber, one.state])).toEqual([[1, 'open'], [2, 'open']]);
    }
  });

  test('another day is empty, and a date that is not one is refused', async () => {
    const today = await team.owner.client.get<Today>('/today?date=2026-01-02');
    expect(today.body).toMatchObject({ date: '2026-01-02', sales: { total: 0, count: 0 }, byMethod: [], returns: { total: 0, count: 0 }, discounts: 0, profit: 0, needsAttention: [] });
    for (const date of ['2026-02-30', '2026-13-01', 'yesterday', '2026-1-2']) expect((await team.owner.client.get(`/today?date=${date}`)).status).toBe(400);
  });

  test('a cashier, a stock keeper and a helper cannot open Today or Sales', async () => {
    for (const person of [team.cashier, team.stockKeeper, team.helper]) {
      const client = person === team.cashier ? cashier.client : person.client;
      for (const path of ['/today', '/sales', `/sales/${sales[0]!.id}`]) expectAnswer(await client.get(path), 403, { code: 'not_allowed' });
    }
  });

  test('needs your attention: a reference used twice and a sale by someone whose role was removed', async () => {
    const again = makeSale(owner, { lines: [{ product: shirt }], payments: [{ method: 'mobile_money', amount: 18_000, reference }] });
    again.approvals = [await approve(cashier, again.id, 'reference_used_before', team.manager, 18_000)];
    // The owner sells it on their till with the manager's approval asked on the same till.
    const sent = await send(cashier, { ...again, tillId: cashier.till.till.id, shiftId: cashier.shiftId });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);

    const leaving = await addStaff(team.owner, ['cashier']);
    const at = await seat(await signInOn(owner.till.deviceId, leaving), owner.till);
    const before = makeSale(at, { lines: [{ product: water }] });
    const changed = await team.owner.client.put<Member>(`/people/${leaving.membershipId}/roles`, { roles: ['stock_keeper'] });
    expect(changed.status).toBe(200);
    expect(await send(at, before)).toMatchObject({ status: 200, body: { flagged: true } });

    const today = await team.owner.client.get<Today>('/today');
    const kinds = today.body.needsAttention.map((one) => [one.kind, one.targetId]);
    expect(kinds).toContainEqual(['reference_used_before', again.id]);
    expect(kinds).toContainEqual(['role_removed_sale', before.id]);
    const removed = today.body.needsAttention.find((one) => one.kind === 'role_removed_sale')!;
    expect(removed).toMatchObject({ amount: 2_500, byName: leaving.me.person.fullName });
    // Newest first.
    const times = today.body.needsAttention.map((one) => one.at);
    expect([...times].sort().reverse()).toEqual(times);
  });
});

describe('Sales', () => {
  test('the list: newest first, without practice, with methods, returns and flags', async () => {
    const page = await team.manager.client.get<SalesPage>('/sales');
    expect(page.status).toBe(200);
    const ours = page.body.rows.filter((one) => sales.some((sale) => sale.id === one.id));
    expect(ours.map((one) => one.id)).toEqual([...sales].reverse().map((one) => one.id));
    const first = page.body.rows.find((one) => one.id === sales[0]!.id)!;
    expect(first).toMatchObject({ tillNumber: 1, number: sales[0]!.number, total: 5_000, methods: ['cash'], hasReturn: true, flagged: false, byName: team.cashier.me.person.fullName });
    expect(page.body.rows.find((one) => one.id === sales[2]!.id)!.methods).toEqual(['card', 'cash']);
    const times = page.body.rows.map((one) => one.deviceTime);
    expect([...times].sort().reverse()).toEqual(times);
    expect(page.body.rows.every((one) => typeof one.total === 'number')).toBe(true);
    const practice = await admin.query('select id from sale where business_id = $1 and is_practice', [businessId]);
    for (const row of practice.rows) expect(page.body.rows.map((one) => one.id)).not.toContain(row.id);
  });

  test('by till, and 50 at a time with a cursor, nothing twice and nothing missed', async () => {
    const byTill = await team.owner.client.get<SalesPage>(`/sales?tillId=${other.till.till.id}`);
    expect(byTill.body.rows.map((one) => one.id)).toEqual([sales[3]!.id]);
    // 60 more on till 2, with times a second apart.
    const start = Date.now() - 120_000;
    const made: string[] = [];
    for (let i = 0; i < 60; i++) {
      const sale = { ...makeSale(other, { lines: [{ product: noCost }] }), deviceTime: new Date(start + i * 1000).toISOString() };
      expect((await send(other, sale)).status).toBe(200);
      made.push(sale.id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const path: string = `/sales?tillId=${other.till.till.id}${cursor ? `&cursor=${cursor}` : ''}`;
      const page = await team.owner.client.get<SalesPage>(path);
      expect(page.status).toBe(200);
      expect(page.body.rows.length).toBeLessThanOrEqual(50);
      seen.push(...page.body.rows.map((one) => one.id));
      cursor = page.body.cursor;
      pages++;
    } while (cursor && pages < 5);
    expect(pages).toBe(2);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.sort()).toEqual([...made, sales[3]!.id].sort());
    expect((await team.owner.client.get('/sales?cursor=not-a-cursor')).status).toBe(400);
    expect((await team.owner.client.get('/sales?tillId=nope')).status).toBe(400);
  });

  test("a sale's detail: lines, payments, approvals and returns", async () => {
    const detail = await team.owner.client.get<SaleDetail>(`/sales/${sales[0]!.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      id: sales[0]!.id, tillNumber: 1, number: sales[0]!.number, total: 5_000, byName: team.cashier.me.person.fullName,
      lines: [{ id: sales[0]!.lines[0]!.id, quantity: 2, returned: 1, total: 5_000, pricedPer: 1, unitName: null }],
      payments: [{ method: 'cash', amount: 10_000, reference: null }],
      returns: [{ id: returnId, value: 2_500, byName: team.cashier.me.person.fullName }],
    });
    const withApproval = await team.owner.client.get<SaleDetail>(`/sales/${sales[1]!.id}`);
    expect(withApproval.body.approvals).toEqual([]);
    expect((await team.owner.client.get(`/sales/${randomUUID()}`)).status).toBe(404);
    // No cost is in any of it.
    expect(JSON.stringify(detail.body)).not.toMatch(/cost/i);
  });
});
