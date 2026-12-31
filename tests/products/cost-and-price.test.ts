import { randomUUID } from 'node:crypto';
import type { BarcodeFound, Product, ProductPage, Variant } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type Team, addProduct, admin, cleanUp, ean13, expectRefused, hasCost, makeTeam } from './helpers.js';

// Phase 2 decision 2: cost is left out of every answer to someone who may not see it (rules.md:
// only manager and owner; a stock keeper only while receiving, which comes later). Decision 4:
// a price changes only through its own address, by a manager or owner, and adds a price_change
// row that is never edited or deleted.

let team: Team;
let product: Product;
const COST = 7919;
const code = ean13();

beforeAll(async () => {
  team = await makeTeam();
  product = await addProduct(team.owner.client, { name: 'Test Gharama Siri', price: 12000, cost: COST, barcode: code });
});
afterAll(cleanUp);

describe('cost', () => {
  test('is in the answer for the owner and the manager', async () => {
    expect(product.variants[0]!.cost).toBe(COST);
    expect((await team.manager.client.get<Product>(`/products/${product.id}`)).body.variants[0]!.cost).toBe(COST);
  });

  test.each(['cashier', 'stockKeeper', 'helper'] as const)('is in no answer to the %s', async (who) => {
    const client = team[who].client;
    const one = await client.get<Product>(`/products/${product.id}`);
    expect(one.status).toBe(200);
    expect(one.body.variants[0]).not.toHaveProperty('cost');
    expect(hasCost(one.body)).toBe(false);
    expect(JSON.stringify(one.body)).not.toContain(String(COST));

    const page = await client.get<ProductPage>('/products');
    expect(page.status).toBe(200);
    expect(page.body.products.map((p) => p.id)).toContain(product.id);
    expect(hasCost(page.body)).toBe(false);
    expect(JSON.stringify(page.body)).not.toContain(String(COST));

    const found = await client.get<BarcodeFound>(`/barcodes/${code}`);
    expect(found.status).toBe(200);
    expect(hasCost(found.body)).toBe(false);
    expect(JSON.stringify(found.body)).not.toContain(String(COST));
  });

  test.each(['stockKeeper', 'helper'] as const)('is not in the answers to changes by the %s', async (who) => {
    const client = team[who].client;
    const added = await client.post<Product>('/products', { id: randomUUID(), name: 'Test Bila Gharama', price: 500 });
    expect(added.status).toBe(200);
    expect(hasCost(added.body)).toBe(false);
    // Since the phase 4 review a helper changes only a product they added that still waits for its price.
    const target = who === 'helper' ? added.body : product;
    const changed = await client.put<Product>(`/products/${target.id}`, { lowAt: 3 });
    expect(changed.status).toBe(200);
    expect(hasCost(changed.body)).toBe(false);
    const coded = await client.post<Product>(`/products/${product.id}/barcodes`, { code: ean13(), variantId: product.variants[0]!.id });
    expect(coded.status).toBe(200);
    expect(hasCost(coded.body)).toBe(false);
    expect(JSON.stringify([changed.body, coded.body])).not.toContain(String(COST));
  });

  test.each(['stockKeeper', 'helper'] as const)('cannot be set by the %s', async (who) => {
    const id = randomUUID();
    expectRefused(await team[who].client.post('/products', { id, name: 'Test', price: 500, cost: 300 }), 403, 'not_allowed');
    expectRefused(await team[who].client.post('/products', {
      id, name: 'Test', variants: [{ id: randomUUID(), optionValues: { Size: 'S' }, price: 500, cost: 300 }],
    }), 403, 'not_allowed');
    expect((await admin.query('select from product where id = $1', [id])).rowCount).toBe(0);
  });
});

describe('a price change', () => {
  test('by a manager sets the price and adds one price_change row', async () => {
    const item = await addProduct(team.owner.client, { price: 1000, cost: 600 });
    const variantId = item.variants[0]!.id;
    const changed = await team.manager.client.post<Variant>(`/variants/${variantId}/price`, { price: 1100, reason: 'Test bei mpya' });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ id: variantId, price: 1100, cost: 600 });
    const { rows } = await admin.query(
      'select old_price, new_price, old_cost, new_cost, reason, created_by from price_change where variant_id = $1',
      [variantId],
    );
    expect(rows).toEqual([{ old_price: 1000, new_price: 1100, old_cost: 600, new_cost: 600, reason: 'Test bei mpya', created_by: team.manager.me.person.id }]);
    expect((await team.cashier.client.get<Product>(`/products/${item.id}`)).body.variants[0]!.price).toBe(1100);
  });

  test('the same price again adds nothing; each new one adds a row and keeps the old ones', async () => {
    const item = await addProduct(team.owner.client, { price: 1000 });
    const variantId = item.variants[0]!.id;
    for (const price of [1200, 1200, 1300]) {
      expect((await team.owner.client.post(`/variants/${variantId}/price`, { price })).status).toBe(200);
    }
    const { rows } = await admin.query('select old_price, new_price from price_change where variant_id = $1 order by created_at', [variantId]);
    expect(rows).toEqual([{ old_price: 1000, new_price: 1200 }, { old_price: 1200, new_price: 1300 }]);
  });

  test('also changes the cost, for an owner', async () => {
    const item = await addProduct(team.owner.client, { price: 1000, cost: 500 });
    const changed = await team.owner.client.post<Variant>(`/variants/${item.variants[0]!.id}/price`, { price: 1000, cost: 550 });
    expect(changed.body).toMatchObject({ price: 1000, cost: 550 });
    const { rows } = await admin.query('select old_cost, new_cost from price_change where variant_id = $1', [item.variants[0]!.id]);
    expect(rows).toEqual([{ old_cost: 500, new_cost: 550 }]);
  });

  test.each(['cashier', 'stockKeeper', 'helper'] as const)('by the %s is refused and adds no row', async (who) => {
    const item = await addProduct(team.owner.client, { price: 1000 });
    const variantId = item.variants[0]!.id;
    expectRefused(await team[who].client.post(`/variants/${variantId}/price`, { price: 1 }), 403, 'not_allowed');
    expect((await admin.query('select from price_change where variant_id = $1', [variantId])).rowCount).toBe(0);
    expect((await team.owner.client.get<Product>(`/products/${item.id}`)).body.variants[0]!.price).toBe(1000);
  });

  test.each([10.5, -1, '1000', null])('of %j is refused', async (price) => {
    expectRefused(await team.owner.client.post(`/variants/${product.variants[0]!.id}/price`, { price }), 400, 'invalid');
  });

  test('for an unknown variant is not found', async () => {
    expectRefused(await team.owner.client.post(`/variants/${randomUUID()}/price`, { price: 1 }), 404, 'not_found');
  });
});

describe('price_change rows', () => {
  test('no address edits or deletes one', async () => {
    const item = await addProduct(team.owner.client, { price: 1000 });
    const variantId = item.variants[0]!.id;
    await team.owner.client.post(`/variants/${variantId}/price`, { price: 900 });
    const { rows } = await admin.query<{ id: string }>('select id from price_change where variant_id = $1', [variantId]);
    const id = rows[0]!.id;
    for (const [method, path] of [
      ['PUT', `/variants/${variantId}/price`], ['DELETE', `/variants/${variantId}/price`], ['PATCH', `/variants/${variantId}/price`],
      ['GET', `/price-changes/${id}`], ['PUT', `/price-changes/${id}`], ['DELETE', `/price-changes/${id}`],
      ['PUT', `/price_changes/${id}`], ['DELETE', `/price_changes/${id}`],
    ] as const) {
      const answer = await team.owner.client.call(method, path, method === 'DELETE' || method === 'GET' ? undefined : { price: 1 });
      expect({ method, path, status: answer.status }).toEqual({ method, path, status: 404 });
    }
    expect((await admin.query('select old_price, new_price from price_change where id = $1', [id])).rows).toEqual([{ old_price: 1000, new_price: 900 }]);
  });

  test("the server's database user cannot update or delete one", async () => {
    const item = await addProduct(team.owner.client, { price: 1000 });
    await team.owner.client.post(`/variants/${item.variants[0]!.id}/price`, { price: 900 });
    const { Database } = await import('../../apps/api/dist/database.js');
    const database = new Database();
    try {
      const asApp = (sql: string) => database.inBusiness(team.owner.me.current!.id, (db) => db.query(sql, [item.variants[0]!.id]));
      await expect(asApp('update price_change set new_price = 1 where variant_id = $1')).rejects.toThrow(/permission denied/);
      await expect(asApp('delete from price_change where variant_id = $1')).rejects.toThrow(/permission denied/);
    } finally {
      await database.onApplicationShutdown();
    }
  });
});
