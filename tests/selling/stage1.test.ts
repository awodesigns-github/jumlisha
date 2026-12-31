import { randomUUID } from 'node:crypto';
import type { Product, ReferenceUse } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Seat, type Team, addProduct, addStock, admin, approve, cleanUp, expectRefusedSale, makeSale, makeTeam, makeTill,
  seat, sell, send, signInOn, stockOf, stored,
} from './helpers.js';

// tests.md, Stage 1: Sell. Every money and stock line, against the real server.

let team: Team;
let businessId: string;
let cashier: Seat;
let manager: Seat;
let ownerAtTill: Seat;
/** A second till, on the manager's own device. */
let manager2: Seat;

beforeAll(async () => {
  team = await makeTeam();
  businessId = team.owner.me.current!.id;
  // The owner's own device becomes till 1. The cashier and the manager sign in on it.
  const till1 = await makeTill(team.owner.client);
  expect(till1.till.number).toBe(1);
  ownerAtTill = await seat(team.owner.client, till1);
  cashier = await seat(await signInOn(till1.deviceId, team.cashier), till1);
  manager = await seat(await signInOn(till1.deviceId, team.manager), till1);
  const till2 = await makeTill(team.manager.client);
  expect(till2.till.number).toBe(2);
  manager2 = await seat(team.manager.client, till2);
});
afterAll(cleanUp);

const counted = (more: Parameters<typeof addProduct>[1] = {}) => addProduct(team.owner.client, { isCounted: true, ...more });

describe('One item, cash', () => {
  test('one item at 2,500, 5,000 taken: change 2,500, saved, stock down by 1, and the next sale is ready', async () => {
    const water = await counted({ price: 2500, cost: 1800 });
    await addStock(businessId, water, 10);
    const sale = makeSale(cashier, { lines: [{ product: water }], payments: [{ method: 'cash', amount: 5000 }] });
    expect(sale.change).toBe(2500);
    expect(await send(cashier, sale)).toMatchObject({ status: 200, body: { saved: sale.id, flagged: false } });

    const kept = await stored(sale.id);
    expect(kept.sale).toHaveLength(1);
    expect(kept.sale[0]).toMatchObject({ total: 2500, subtotal: 2500, sale_discount: 0, change: 2500, is_practice: false, number: sale.number });
    expect(kept.sale[0].person_id).toBe(team.cashier.me.person.id);
    expect(kept.lines.map((one) => [one.quantity, one.base_quantity, one.unit_price, one.total])).toEqual([[1, 1, 2500, 2500]]);
    expect(kept.payments.map((one) => [one.method, one.amount, one.reference])).toEqual([['cash', 5000, null]]);
    expect(kept.movements.map((one) => [one.quantity, one.reason, one.variant_id])).toEqual([[-1, 'sale', water.variants[0]!.id]]);
    expect(await stockOf(team.owner.client, water)).toEqual({ stockOnHand: 9, checkShelf: false });

    // The next sale is ready: the next number on the same till.
    await sell(cashier, { lines: [{ product: water }], payments: [{ method: 'cash', amount: 2500 }] });
    expect(await stockOf(team.owner.client, water)).toEqual({ stockOnHand: 8, checkShelf: false });
  });
});

test('Units: one carton of 24 removes 24', async () => {
  const unitId = randomUUID();
  const soda = await counted({ price: 1200, cost: 900, units: [{ id: unitId, name: 'Carton', contains: 24, price: 26_000 }] });
  await addStock(businessId, soda, 48);
  const sale = await sell(cashier, { lines: [{ product: soda, unitId, quantity: 1 }] });
  expect(sale.total).toBe(26_000);
  const kept = await stored(sale.id);
  expect(kept.lines.map((one) => [one.unit_id, one.quantity, one.base_quantity, one.priced_per, one.total])).toEqual([[unitId, 1, 24, 1, 26_000]]);
  expect(kept.movements.map((one) => one.quantity)).toEqual([-24]);
  expect(await stockOf(team.owner.client, soda)).toEqual({ stockOnHand: 24, checkShelf: false });
});

describe('Weight', () => {
  let rice: Product;
  beforeAll(async () => {
    rice = await counted({ price: 2800, baseUnit: 'gram' });
    await addStock(businessId, rice, 10_000);
  });

  test('1.5 kg at 2,800 a kilogram is 4,200, and 1,500 g leave the stock', async () => {
    const sale = await sell(cashier, { lines: [{ product: rice, quantity: 1500 }] });
    expect(sale.lines[0]).toMatchObject({ quantity: 1500, unitPrice: 2800, pricedPer: 1000, total: 4200 });
    const kept = await stored(sale.id);
    expect(kept.lines[0]).toMatchObject({ total: 4200, priced_per: 1000, quantity: 1500 });
    expect(kept.sale[0].total).toBe(4200);
    expect(kept.movements.map((one) => one.quantity)).toEqual([-1500]);
    expect(await stockOf(team.owner.client, rice)).toEqual({ stockOnHand: 8500, checkShelf: false });
  });

  test('4,201 for 1.5 kg is refused, and so is a weighed item priced per gram', async () => {
    const wrong = makeSale(cashier, { lines: [{ product: rice, quantity: 1500 }] });
    wrong.lines[0]!.total = 4201;
    wrong.total = 4201;
    wrong.payments[0]!.amount = 4201;
    expectRefusedSale(await send(cashier, wrong), 422, 'invalid', 'line_total');

    const perGram = makeSale(cashier, { lines: [{ product: rice, quantity: 1500, unitPrice: 3, pricedPer: 1 }] });
    expectRefusedSale(await send(cashier, perGram), 422, 'invalid', 'priced_per');
    expect(await stockOf(team.owner.client, rice)).toEqual({ stockOnHand: 8500, checkShelf: false });
  });
});

describe('Discount above the limit', () => {
  let big: Product;
  beforeAll(async () => {
    big = await counted({ price: 35_500 });
  });

  test('the cashier limit is 5% of 35,500: 1,775 needs nobody, 1,776 and 2,000 need a manager', async () => {
    const atLimit = await sell(cashier, { lines: [{ product: big }], saleDiscount: 1775 });
    expect(atLimit.total).toBe(33_725);

    for (const saleDiscount of [1776, 2000]) {
      const sale = makeSale(cashier, { lines: [{ product: big }], saleDiscount });
      expectRefusedSale(await send(cashier, sale), 422, 'not_allowed', 'approval_needed:discount_above_limit');
      expect((await stored(sale.id)).sale).toHaveLength(0);
    }
    // A line's own discount counts the same.
    const lineDiscount = makeSale(cashier, { lines: [{ product: big, discount: 2000 }] });
    expectRefusedSale(await send(cashier, lineDiscount), 422, 'not_allowed', 'approval_needed:discount_above_limit');
    // A price lower than the server's counts towards the limit too.
    const cheaper = makeSale(cashier, { lines: [{ product: big, unitPrice: 33_500 }] });
    expectRefusedSale(await send(cashier, cheaper), 422, 'not_allowed', 'approval_needed:discount_above_limit');
  });

  test('2,000 goes through when a manager signs for that sale', async () => {
    const sale = makeSale(cashier, { lines: [{ product: big }], saleDiscount: 2000 });
    sale.approvals = [await approve(cashier, sale.id, 'discount_above_limit', team.manager, 2000)];
    expect(await send(cashier, sale)).toMatchObject({ status: 200, body: { saved: sale.id, flagged: false } });
    const kept = await stored(sale.id);
    expect(kept.sale[0]).toMatchObject({ total: 33_500, sale_discount: 2000, subtotal: 35_500 });
    expect(kept.approvals.map((one) => [one.action, one.method, one.approved_by, one.asked_by])).toEqual([
      ['discount_above_limit', 'online', team.manager.me.person.id, team.cashier.me.person.id],
    ]);
  });

  test('a manager gives 2,000 alone', async () => {
    await sell(manager, { lines: [{ product: big }], saleDiscount: 2000 });
  });

  test('the limit comes from the cashier role setting', async () => {
    expect((await team.owner.client.put('/roles/cashier', { discountLimitPercent: 10 })).status).toBe(200);
    try {
      await sell(cashier, { lines: [{ product: big }], saleDiscount: 2000 });
    } finally {
      expect((await team.owner.client.put('/roles/cashier', { discountLimitPercent: 5 })).status).toBe(200);
    }
    const sale = makeSale(cashier, { lines: [{ product: big }], saleDiscount: 2000 });
    expectRefusedSale(await send(cashier, sale), 422, 'not_allowed', 'approval_needed:discount_above_limit');
  });
});

describe('Split', () => {
  let big: Product;
  beforeAll(async () => {
    big = await counted({ price: 35_500 });
  });

  test('35,500 with 20,000 cash leaves 15,500 for mobile money', async () => {
    const reference = `QK${randomUUID().slice(0, 8).toUpperCase()}`;
    const sale = await sell(cashier, {
      lines: [{ product: big }],
      payments: [{ method: 'cash', amount: 20_000 }, { method: 'mobile_money', amount: 15_500, reference }],
    });
    expect(sale.change).toBe(0);
    const kept = await stored(sale.id);
    expect(kept.payments.map((one) => [one.method, one.amount, one.reference])).toEqual([
      ['cash', 20_000, null], ['mobile_money', 15_500, reference],
    ]);
  });

  test('cash may be more, and the difference is the change', async () => {
    const sale = await sell(cashier, {
      lines: [{ product: big }],
      payments: [{ method: 'cash', amount: 21_000 }, { method: 'mobile_money', amount: 15_500, reference: `QK${randomUUID().slice(0, 8)}` }],
    });
    expect(sale.change).toBe(1000);
    expect((await stored(sale.id)).sale[0].change).toBe(1000);
  });

  test('payments that do not equal the total are refused, and only cash may be more', async () => {
    const cases: [Parameters<typeof makeSale>[1]['payments'], number | undefined][] = [
      // 15,501 of mobile money with no change: paid is more than the total.
      [[{ method: 'cash', amount: 20_000 }, { method: 'mobile_money', amount: 15_501, reference: 'QK0000001' }], 0],
      // Too little.
      [[{ method: 'cash', amount: 20_000 }, { method: 'mobile_money', amount: 15_000, reference: 'QK0000002' }], 0],
      // A card for more than the total, with the rest as change.
      [[{ method: 'card', amount: 36_000, reference: 'CARD0003' }], undefined],
      // Mobile money alone for more than the total.
      [[{ method: 'mobile_money', amount: 36_000, reference: 'QK0000004' }], undefined],
    ];
    for (const [payments, change] of cases) {
      const sale = makeSale(cashier, { lines: [{ product: big }], payments });
      if (change !== undefined) sale.change = change;
      expectRefusedSale(await send(cashier, sale), 422, 'invalid', 'payments');
      expect((await stored(sale.id)).sale).toHaveLength(0);
    }
  });
});

describe('Reference used twice', () => {
  let item: Product;
  beforeAll(async () => {
    item = await counted({ price: 15_500 });
  });
  const mm = (reference: string, amount = 15_500) => [{ method: 'mobile_money' as const, amount, reference }];

  test('the second sale with the same reference needs a manager, written in any case or spacing', async () => {
    const reference = `QK${randomUUID().slice(0, 8).toUpperCase()}`;
    const first = await sell(cashier, { lines: [{ product: item }], payments: mm(reference) });
    const used = await cashier.client.get<ReferenceUse>(`/payments/reference/${encodeURIComponent(reference.toLowerCase())}`);
    expect(used).toMatchObject({ status: 200, body: { usedBy: { tillNumber: 1, saleNumber: first.number } } });

    const spaced = `${reference.slice(0, 4).toLowerCase()} ${reference.slice(4)}`;
    const second = makeSale(cashier, { lines: [{ product: item }], payments: mm(spaced) });
    expectRefusedSale(await send(cashier, second), 422, 'not_allowed', 'approval_needed:reference_used_before');
    // Also from the other till, and also by a manager.
    const other = makeSale(manager2, { lines: [{ product: item }], payments: mm(reference) });
    expectRefusedSale(await send(manager2, other), 422, 'not_allowed', 'approval_needed:reference_used_before');

    second.approvals = [await approve(cashier, second.id, 'reference_used_before', team.manager, 15_500)];
    expect((await send(cashier, second)).status).toBe(200);
  });

  test('the same reference twice in one sale needs a manager', async () => {
    const reference = `QK${randomUUID().slice(0, 8)}`;
    const sale = makeSale(cashier, { lines: [{ product: item }], payments: [...mm(reference, 10_000), ...mm(reference, 5500)] });
    expectRefusedSale(await send(cashier, sale), 422, 'not_allowed', 'approval_needed:reference_used_before');
  });

  test('a reference used only in a practice sale does not count', async () => {
    const reference = `QK${randomUUID().slice(0, 8)}`;
    await sell(cashier, { lines: [{ product: item }], payments: mm(reference), isPractice: true });
    expect((await cashier.client.get<ReferenceUse>(`/payments/reference/${reference}`)).body).toEqual({ usedBy: null });
    await sell(cashier, { lines: [{ product: item }], payments: mm(reference) });
  });

  test('two tills sending the same new reference at the same moment: one is kept, one needs a manager', async () => {
    for (let round = 0; round < 5; round++) {
      const reference = `QK${randomUUID().slice(0, 8)}`;
      const a = makeSale(cashier, { lines: [{ product: item }], payments: mm(reference) });
      const b = makeSale(manager2, { lines: [{ product: item }], payments: mm(reference) });
      const answers = await Promise.all([send(cashier, a), send(manager2, b)]);
      expect(answers.map((one) => one.status).sort()).toEqual([200, 422]);
      expect(answers.find((one) => one.status === 422)!.body).toEqual({ code: 'not_allowed', reason: 'approval_needed:reference_used_before' });
    }
  });
});

describe('Sent twice', () => {
  test('the same sale sent three times is counted once', async () => {
    const water = await counted({ price: 2500 });
    const sale = makeSale(cashier, { lines: [{ product: water }] });
    for (let i = 0; i < 3; i++) expect(await send(cashier, sale)).toMatchObject({ status: 200, body: { saved: sale.id, flagged: false } });
    const kept = await stored(sale.id);
    expect([kept.sale.length, kept.lines.length, kept.payments.length, kept.movements.length]).toEqual([1, 1, 1, 1]);
    expect(await stockOf(team.owner.client, water)).toEqual({ stockOnHand: -1, checkShelf: true });
  });

  test('three at the same moment are counted once, many times over', async () => {
    const water = await counted({ price: 2500 });
    const sales = Array.from({ length: 20 }, () => makeSale(cashier, { lines: [{ product: water }] }));
    for (const sale of sales) {
      const answers = await Promise.all([send(cashier, sale), send(cashier, sale), send(cashier, sale)]);
      expect(answers.map((one) => [one.status, one.body])).toEqual(Array(3).fill([200, { saved: sale.id, flagged: false }]));
    }
    const { rows } = await admin.query<{ sales: number; lines: number; payments: number; moved: number }>(
      `select (select count(*) from sale where id = any($1))::int sales,
              (select count(*) from sale_line where sale_id = any($1))::int lines,
              (select count(*) from payment where sale_id = any($1))::int payments,
              (select coalesce(sum(quantity), 0) from stock_movement where variant_id = $2)::int moved`,
      [sales.map((one) => one.id), water.variants[0]!.id],
    );
    expect(rows[0]).toEqual({ sales: 20, lines: 20, payments: 20, moved: -20 });
  });
});

describe('Last item', () => {
  test('two tills sell the last item: both stand, stock is -1 and Check shelf', async () => {
    const last = await counted({ price: 4000 });
    await addStock(businessId, last, 1);
    expect(await stockOf(team.owner.client, last)).toEqual({ stockOnHand: 1, checkShelf: false });
    // Both made while offline, then sent at the same moment.
    const a = makeSale(cashier, { lines: [{ product: last }] });
    const b = makeSale(manager2, { lines: [{ product: last }] });
    const answers = await Promise.all([send(cashier, a), send(manager2, b)]);
    expect(answers.map((one) => [one.status, one.body])).toEqual([
      [200, { saved: a.id, flagged: false }], [200, { saved: b.id, flagged: false }],
    ]);
    expect(await stockOf(team.owner.client, last)).toEqual({ stockOnHand: -1, checkShelf: true });
    expect(await stockOf(team.cashier.client, last)).toEqual({ stockOnHand: -1, checkShelf: true });
  });

  test('an item that is not counted goes below zero without Check shelf', async () => {
    const loose = await addProduct(team.owner.client, { price: 4000, isCounted: false });
    await sell(cashier, { lines: [{ product: loose }] });
    expect(await stockOf(team.owner.client, loose)).toEqual({ stockOnHand: -1, checkShelf: false });
  });
});

test('a practice sale is kept as practice and makes no stock movements', async () => {
  const water = await counted({ price: 2500 });
  await addStock(businessId, water, 5);
  const sale = await sell(ownerAtTill, { lines: [{ product: water, quantity: 3 }], isPractice: true });
  const kept = await stored(sale.id);
  expect(kept.sale[0].is_practice).toBe(true);
  expect(kept.movements).toEqual([]);
  const { rowCount } = await admin.query('select from stock_movement where variant_id = $1 and reason = $2', [water.variants[0]!.id, 'sale']);
  expect(rowCount).toBe(0);
  expect(await stockOf(team.owner.client, water)).toEqual({ stockOnHand: 5, checkShelf: false });
});
