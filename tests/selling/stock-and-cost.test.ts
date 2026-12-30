import { randomUUID } from 'node:crypto';
import type { Product, ProductPage } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, type Seat, type Team, addProduct, addStock, admin, cleanUp, hasCost, makeSale, makeTeam, makeTill, seat, sell, send, signInOn,
  stored,
} from './helpers.js';

// cost_at_sale is kept with each line and never reaches a cashier. Stock left and Check shelf are
// only for people who may see stock: everyone but the onboarding helper.

let team: Team;
let cashier: Seat;
let businessId: string;

beforeAll(async () => {
  team = await makeTeam();
  businessId = team.owner.me.current!.id;
  const till = await makeTill(team.owner.client);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
});
afterAll(cleanUp);

describe('cost at sale', () => {
  test('is the cost per piece, per kilogram or of the base unit, and is kept after the cost changes', async () => {
    const unitId = randomUUID();
    const soda = await addProduct(team.owner.client, { price: 1200, cost: 900, units: [{ id: unitId, name: 'Carton', contains: 24, price: 26_000 }] });
    const rice = await addProduct(team.owner.client, { price: 2800, cost: 2100, baseUnit: 'gram' });
    const free = await addProduct(team.owner.client, { price: 500 });
    const sale = await sell(cashier, { lines: [{ product: soda }, { product: soda, unitId }, { product: rice, quantity: 1500 }, { product: free }] });
    expect((await stored(sale.id)).lines.map((one) => one.cost_at_sale)).toEqual([900, 900, 2100, null]);

    const changed = await team.owner.client.post(`/variants/${soda.variants[0]!.id}/price`, { price: 1300, cost: 1000 });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect((await stored(sale.id)).lines.map((one) => one.cost_at_sale)).toEqual([900, 900, 2100, null]);
  });

  test('a cost sent by the device is ignored', async () => {
    const tea = await addProduct(team.owner.client, { price: 1000, cost: 600 });
    const sale = makeSale(cashier, { lines: [{ product: tea }] });
    (sale.lines[0] as unknown as Record<string, unknown>).costAtSale = 1;
    (sale.lines[0] as unknown as Record<string, unknown>).cost = 1;
    expect((await send(cashier, sale)).status).toBe(200);
    expect((await stored(sale.id)).lines[0].cost_at_sale).toBe(600);
  });

  test('never reaches a cashier through any selling or product answer', async () => {
    const tea = await addProduct(team.owner.client, { price: 1000, cost: 600 });
    const sale = makeSale(cashier, { lines: [{ product: tea }] });
    const answers = [
      await send(cashier, sale),
      await send(cashier, sale),
      await cashier.client.get('/tills'),
      await cashier.client.get(`/products/${tea.id}`),
      await cashier.client.get('/products'),
      await cashier.client.post('/tills/this-device', { deviceId: cashier.client.deviceId }),
    ];
    for (const answer of answers) {
      expect(hasCost(answer.body), JSON.stringify(answer.body)).toBe(false);
      expect(JSON.stringify(answer.body ?? '')).not.toMatch(/cost_?at_?sale|"600"/i);
    }
  });
});

describe('stock left', () => {
  let item: Product;
  beforeAll(async () => {
    item = await addProduct(team.owner.client, { price: 1000, isCounted: true });
    await addStock(businessId, item, 3);
    await sell(cashier, { lines: [{ product: item, quantity: 4 }] });
  });

  const people: [string, (team: Team) => Person, boolean][] = [
    ['cashier', (t) => t.cashier, true],
    ['stock keeper', (t) => t.stockKeeper, true],
    ['manager', (t) => t.manager, true],
    ['owner', (t) => t.owner, true],
    ['onboarding helper', (t) => t.helper, false],
  ];

  test.each(people)('%s', async (_label, person, sees) => {
    const client = person(team).client;
    const one = await client.get<Product>(`/products/${item.id}`);
    const page = await client.get<ProductPage>('/products');
    expect(one.status).toBe(200);
    const fromPage = page.body.products.find((product) => product.id === item.id)!;
    for (const variant of [one.body.variants[0]!, fromPage.variants[0]!]) {
      if (sees) {
        expect([variant.stockOnHand, variant.checkShelf]).toEqual([-1, true]);
      } else {
        expect('stockOnHand' in variant || 'checkShelf' in variant).toBe(false);
      }
    }
    if (!sees) expect(JSON.stringify(page.body)).not.toMatch(/stockOnHand|checkShelf/);
  });

  test('is the sum of the stock movements', async () => {
    const { rows } = await admin.query<{ sum: number }>('select sum(quantity)::int as sum from stock_movement where variant_id = $1', [item.variants[0]!.id]);
    expect(rows[0]!.sum).toBe(-1);
  });

  test('a sale makes the product new to devices that fetch changes since their cursor', async () => {
    const before = await team.owner.client.get<ProductPage>('/products');
    let cursor = before.body.cursor;
    let more = before.body.more;
    while (more) {
      const next = await team.owner.client.get<ProductPage>(`/products?since=${encodeURIComponent(cursor)}`);
      cursor = next.body.cursor;
      more = next.body.more;
    }
    await sell(cashier, { lines: [{ product: item }] });
    const after = await team.owner.client.get<ProductPage>(`/products?since=${encodeURIComponent(cursor)}`);
    const changed = after.body.products.find((product) => product.id === item.id);
    expect(changed?.variants[0]!.stockOnHand).toBe(-2);
  });
});
