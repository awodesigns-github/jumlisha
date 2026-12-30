import { randomUUID } from 'node:crypto';
import type { Product, ProductPage } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Client, type Person, addProduct, admin, cleanUp, ean13, expectRefused, other, registerOwner,
} from './helpers.js';

// E1: name and price are the only required fields. Money is whole shillings, never negative.
// Every id is made on the device, so the same POST twice adds nothing twice. The device copy
// comes from GET /api/products?since= in pages.

let owner: Person;

beforeAll(async () => {
  owner = await registerOwner();
});
afterAll(cleanUp);

describe('adding a product', () => {
  test('name and price are enough, and the rest has its default', async () => {
    const id = randomUUID();
    const answer = await owner.client.post<Product>('/products', { id, name: 'Test Mkate', price: 1500 });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      id, name: 'Test Mkate', categoryId: (await other(owner.client)).id, baseUnit: 'piece', isCounted: true,
      lowAt: null, taxCategory: null, status: 'ready',
    });
    expect(answer.body.variants).toHaveLength(1);
    expect(answer.body.variants[0]).toMatchObject({ optionValues: {}, price: 1500, barcodes: [], units: [] });
  });

  test.each([
    ['no name', { price: 1500 }],
    ['an empty name', { name: '  ', price: 1500 }],
    ['no price', { name: 'Test Bila Bei' }],
    ['no id', { id: undefined, name: 'Test', price: 1 }],
    ['an id that is not a UUID', { id: '12', name: 'Test', price: 1 }],
  ])('with %s is refused', async (_label, body) => {
    const id = randomUUID();
    const answer = await owner.client.post('/products', { id, ...body });
    expectRefused(answer, 400, 'invalid');
    expect((await admin.query('select from product where id = $1', [id])).rowCount).toBe(0);
  });

  test('a price of 0 is allowed', async () => {
    expect((await addProduct(owner.client, { price: 0 })).variants[0]!.price).toBe(0);
  });

  test.each([1500.5, 0.1, -1, -0.5, '1500', null, 1e10, Number.MAX_SAFE_INTEGER + 2, true])('a price of %j is refused', async (price) => {
    const id = randomUUID();
    expectRefused(await owner.client.post('/products', { id, name: 'Test Bei', price }), 400, 'invalid');
    expect((await admin.query('select from product where id = $1', [id])).rowCount).toBe(0);
  });

  test.each([800.5, -1, '800'])('a cost of %j is refused', async (cost) => {
    expectRefused(await owner.client.post('/products', { id: randomUUID(), name: 'Test Gharama', price: 1000, cost }), 400, 'invalid');
  });

  test.each([
    ['a unit price with a fraction', { units: [{ id: randomUUID(), name: 'Carton', contains: 24, price: 99.5 }] }],
    ['a negative unit price', { units: [{ id: randomUUID(), name: 'Carton', contains: 24, price: -5 }] }],
    ['a unit holding a fraction', { units: [{ id: randomUUID(), name: 'Carton', contains: 2.5, price: 100 }] }],
    ['a unit holding nothing', { units: [{ id: randomUUID(), name: 'Carton', contains: 0, price: 100 }] }],
    ['a low mark with a fraction', { lowAt: 1.5 }],
    ['a negative low mark', { lowAt: -1 }],
    ['a variant price with a fraction', { price: undefined, variants: [{ id: randomUUID(), optionValues: { Size: 'S' }, price: 10.5 }] }],
  ])('%s is refused', async (_label, more) => {
    const id = randomUUID();
    const answer = await owner.client.post('/products', { id, name: 'Test Namba', price: 100, ...more });
    expectRefused(answer, 400, 'invalid');
    expect((await admin.query('select from product where id = $1', [id])).rowCount).toBe(0);
  });

  test('a weighed item keeps its price per kilogram as a whole number', async () => {
    const product = await addProduct(owner.client, { baseUnit: 'gram', price: 3200 });
    expect(product).toMatchObject({ baseUnit: 'gram' });
    expect(product.variants[0]!.price).toBe(3200);
  });

  test('a product with options has a variant for each, and no product price', async () => {
    const [s, m] = [randomUUID(), randomUUID()];
    const product = await addProduct(owner.client, {
      price: undefined,
      variants: [
        { id: s, optionValues: { Size: 'S' }, price: 1000 },
        { id: m, optionValues: { Size: 'M' }, price: 1200 },
      ],
    });
    expect(product.variants.map((one) => [one.id, one.price])).toEqual([[s, 1000], [m, 1200]]);
    // Price and variants together, and two variants with the same options, are refused.
    expect((await owner.client.post('/products', {
      id: randomUUID(), name: 'Test', price: 5, variants: [{ id: randomUUID(), optionValues: { Size: 'S' }, price: 1 }],
    })).status).toBe(400);
    expect((await owner.client.post('/products', {
      id: randomUUID(), name: 'Test', variants: [
        { id: randomUUID(), optionValues: { Size: 'S' }, price: 1 }, { id: randomUUID(), optionValues: { Size: 'S' }, price: 2 },
      ],
    })).status).toBe(400);
  });
});

describe('the same POST twice', () => {
  test('adds the product, its variant, units and barcode once', async () => {
    const body = {
      id: randomUUID(), name: 'Test Mafuta', price: 4500, barcode: ean13(),
      units: [{ id: randomUUID(), name: 'Carton', contains: 12, price: 50000, barcode: ean13() }],
    };
    const first = await owner.client.post<Product>('/products', body);
    const second = await owner.client.post<Product>('/products', body);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body).toEqual(first.body);
    const counts = await admin.query<{ variants: number; units: number; barcodes: number; products: number }>(
      `select (select count(*)::int from product where id = $1) as products,
              (select count(*)::int from variant where product_id = $1) as variants,
              (select count(*)::int from unit u join variant v on v.id = u.variant_id where v.product_id = $1) as units,
              (select count(*)::int from barcode b join variant v on v.id = b.variant_id where v.product_id = $1) as barcodes`,
      [body.id],
    );
    expect(counts.rows[0]).toEqual({ products: 1, variants: 1, units: 1, barcodes: 2 });
  });

  test('at the same moment, five times, adds it once and answers each with success (20 rounds)', async () => {
    // A device that sends again while the first send is still on its way must not be refused.
    for (let round = 1; round <= 20; round += 1) {
      const body = { id: randomUUID(), name: 'Test Chumvi', price: 800, barcode: ean13() };
      const answers = await Promise.all(Array.from({ length: 5 }, () => owner.client.post<Product>('/products', body)));
      expect({ round, statuses: answers.map((answer) => answer.status) }).toEqual({ round, statuses: [200, 200, 200, 200, 200] });
      expect(new Set(answers.map((answer) => JSON.stringify(answer.body))).size).toBe(1);
      expect((await admin.query('select from variant where product_id = $1', [body.id])).rowCount).toBe(1);
    }
  });

  test('with other content changes nothing', async () => {
    const product = await addProduct(owner.client, { name: 'Test Asili', price: 1000 });
    const again = await owner.client.post<Product>('/products', { id: product.id, name: 'Test Badiliko', price: 1 });
    expect(again.status).toBe(200);
    expect(again.body.name).toBe('Test Asili');
    expect(again.body.variants[0]!.price).toBe(1000);
    expect((await admin.query('select from price_change where variant_id = $1', [product.variants[0]!.id])).rowCount).toBe(0);
  });
});

describe('changing a product', () => {
  test('changes the name, and never the price', async () => {
    const product = await addProduct(owner.client, { price: 2000 });
    const changed = await owner.client.put<Product>(`/products/${product.id}`, { name: 'Test Jina Jipya', price: 1, cost: 1 });
    expect(changed.status).toBe(200);
    expect(changed.body.name).toBe('Test Jina Jipya');
    expect(changed.body.variants[0]!.price).toBe(2000);
    expect((await admin.query('select from price_change where variant_id = $1', [product.variants[0]!.id])).rowCount).toBe(0);
    expectRefused(await owner.client.put(`/products/${product.id}`, { price: 1 }), 400, 'invalid');
  });

  test('an unknown product is not found', async () => {
    expectRefused(await owner.client.put(`/products/${randomUUID()}`, { name: 'Test' }), 404, 'not_found');
    expectRefused(await owner.client.get(`/products/${randomUUID()}`), 404, 'not_found');
  });
});

/** Pages through the device copy from the start, or from a cursor. */
async function sync(client: Client, since = ''): Promise<{ ids: string[]; cursor: string; pages: number; products: Product[] }> {
  const ids: string[] = [];
  const products: Product[] = [];
  let cursor = since;
  let pages = 0;
  for (;;) {
    const answer = await client.get<ProductPage>(`/products?since=${encodeURIComponent(cursor)}`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    pages += 1;
    ids.push(...answer.body.products.map((one) => one.id));
    products.push(...answer.body.products);
    expect(answer.body.removed).toEqual([]);
    cursor = answer.body.cursor;
    if (!answer.body.more) return { ids, cursor, pages, products };
    if (pages > 50) throw new Error('More than 50 pages');
  }
}

describe('the device page', () => {
  let shop: Person;
  let all: string[];

  beforeAll(async () => {
    shop = await registerOwner();
    // 1,234 products made in one statement, so all share one updated_at: more than two pages.
    // They are a minute old: changes from the last 10 seconds are sent again on purpose.
    const businessId = shop.me.current!.id;
    const { rows } = await admin.query<{ id: string }>(
      `insert into product (id, business_id, name, updated_at)
       select gen_random_uuid(), $1, 'Test Wingi ' || n, now() - interval '1 minute' from generate_series(1, 1234) n returning id`,
      [businessId],
    );
    await admin.query(
      `insert into variant (id, business_id, product_id, price) select gen_random_uuid(), $1, id, 100 from unnest($2::uuid[]) id`,
      [businessId, rows.map((row) => row.id)],
    );
    all = rows.map((row) => row.id);
    all.push((await addProduct(shop.client)).id);
  });

  test('returns every product once across pages', async () => {
    const { ids, pages } = await sync(shop.client);
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(ids.length).toBe(new Set(ids).size);
    expect(new Set(ids)).toEqual(new Set(all));
  });

  test('a later sync from the cursor brings changes made since', async () => {
    const first = await sync(shop.client);
    const changed = all[17]!;
    expect((await shop.client.put(`/products/${changed}`, { name: 'Test Imebadilika' })).status).toBe(200);
    const added = await addProduct(shop.client);
    all.push(added.id);
    const next = await sync(shop.client, first.cursor);
    expect(next.ids).toContain(changed);
    expect(next.ids).toContain(added.id);
    expect(next.products.find((one) => one.id === changed)!.name).toBe('Test Imebadilika');
    // Not the whole list again: only what changed in the last 10 seconds.
    expect(next.ids.length).toBeLessThan(10);
  });

  test('a product written by a transaction that commits late is not missed', async () => {
    const first = await sync(shop.client);
    const late = await admin.connect();
    const lateId = randomUUID();
    try {
      await late.query('begin');
      // updated_at is the start of this transaction, before the next sync, but it commits after it.
      await late.query(`insert into product (id, business_id, name) values ($1, $2, 'Test Kuchelewa')`, [lateId, shop.me.current!.id]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const between = await sync(shop.client, first.cursor);
      expect(between.ids).not.toContain(lateId);
      await late.query('commit');
      const after = await sync(shop.client, between.cursor);
      expect(after.ids).toContain(lateId);
    } finally {
      late.release();
    }
  });

  test.each([
    'nonsense', '1_2', '123_not-a-uuid', "0_00000000-0000-0000-0000-000000000000' or 1=1",
    // Numbers too large for a time: refused as invalid, never a server fault.
    '9223372036854775807_00000000-0000-0000-0000-000000000000',
    '99999999999999999999_00000000-0000-0000-0000-000000000000',
  ])('a cursor of %j is refused', async (since) => {
    expectRefused(await shop.client.get(`/products?since=${encodeURIComponent(since)}`), 400, 'invalid');
  });
});
