import { randomUUID } from 'node:crypto';
import type { Category, Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Person, type Team, addCategory, addProduct, addStaff, admin, cleanUp, ean13, makeTeam,
} from './helpers.js';

// rules.md and rights.ts: add_products for stock keeper, manager, owner and onboarding helper;
// change_categories (rename, move, delete) for stock keeper, manager and owner; change_price for
// manager and owner. Reading is for everyone in the business. Every refusal comes from the server.

let team: Team;

beforeAll(async () => {
  team = await makeTeam();
});
afterAll(cleanUp);

/** Fresh things for each try, made by the owner, so one try never depends on another. */
async function fixture() {
  const code = ean13();
  const product = await addProduct(team.owner.client, { barcode: code });
  const category = await addCategory(team.owner.client);
  return { product, category, code };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

type Right = 'read' | 'add_products' | 'change_product' | 'change_categories' | 'change_price';

const ACTIONS: [string, Right, (c: Client, f: Fixture) => ReturnType<Client['call']>][] = [
  ['GET /categories', 'read', (c) => c.get('/categories')],
  ['GET /products', 'read', (c) => c.get('/products')],
  ['GET /products/:id', 'read', (c, f) => c.get(`/products/${f.product.id}`)],
  ['GET /barcodes/:code', 'read', (c, f) => c.get(`/barcodes/${f.code}`)],
  ['POST /categories', 'add_products', (c) => c.post('/categories', { id: randomUUID(), name: `Test R ${randomUUID().slice(0, 6)}` })],
  ['POST /products', 'add_products', (c) => c.post('/products', { id: randomUUID(), name: 'Test Haki', price: 100 })],
  // The fixture is the owner's product, which a helper may not change (phase 4 review). Their own: see below.
  ['PUT /products/:id', 'change_product', (c, f) => c.put(`/products/${f.product.id}`, { name: 'Test Jina Haki' })],
  ['POST /products/:id/barcodes', 'add_products', (c, f) => c.post(`/products/${f.product.id}/barcodes`, { code: ean13(), variantId: f.product.variants[0]!.id })],
  // Removing a code and giving it to a new product would change what it sells for.
  ['DELETE /products/:id/barcodes/:code', 'change_price', (c, f) => c.call('DELETE', `/products/${f.product.id}/barcodes/${f.code}`)],
  ['PUT /categories/:id', 'change_categories', (c, f) => c.put(`/categories/${f.category.id}`, { name: `Test Jipya ${randomUUID().slice(0, 6)}` })],
  ['PUT /categories/:id position', 'change_categories', (c, f) => c.put(`/categories/${f.category.id}`, { position: 0 })],
  ['DELETE /categories/:id', 'change_categories', (c, f) => c.call('DELETE', `/categories/${f.category.id}`)],
  ['POST /variants/:id/price', 'change_price', (c, f) => c.post(`/variants/${f.product.variants[0]!.id}/price`, { price: 4321 })],
];

const ALLOWED: Record<Right, string[]> = {
  read: ['cashier', 'stockKeeper', 'helper', 'manager', 'owner'],
  add_products: ['stockKeeper', 'helper', 'manager', 'owner'],
  change_product: ['stockKeeper', 'manager', 'owner'],
  change_categories: ['stockKeeper', 'manager', 'owner'],
  change_price: ['manager', 'owner'],
};

/** What the owner sees of the fixture, to show that a refusal changed nothing. */
async function state(f: Fixture) {
  const product = (await team.owner.client.get<Product>(`/products/${f.product.id}`)).body;
  const category = (await team.owner.client.get<Category[]>('/categories')).body.find((one) => one.id === f.category.id) ?? null;
  const prices = (await admin.query('select from price_change where variant_id = $1', [f.product.variants[0]!.id])).rowCount;
  return { name: product.name, price: product.variants[0]!.price, barcodes: product.variants[0]!.barcodes, category, prices };
}

const WHO = ['cashier', 'stockKeeper', 'helper', 'manager', 'owner'] as const;

describe.each(WHO)('the %s', (who) => {
  test.each(ACTIONS)('%s', async (_name, right, action) => {
    const f = await fixture();
    const before = await state(f);
    const answer = await action(team[who].client, f);
    if (ALLOWED[right].includes(who)) {
      expect({ status: answer.status, body: answer.body }).toMatchObject({ status: expect.toSatisfy((s: number) => s === 200 || s === 204) });
    } else {
      expect({ status: answer.status, body: answer.body }).toEqual({ status: 403, body: { code: 'not_allowed' } });
      expect(await state(f)).toEqual(before);
    }
  });
});

describe('a helper changes only their own product that still waits for its price', () => {
  test('their own waiting product, yes; once priced, or the owner\'s, no', async () => {
    const own = await team.helper.client.post<Product>('/products', { id: randomUUID(), name: 'Test Ya Msaidizi', price: 700 });
    expect(own.status).toBe(200);
    expect(own.body.status).toBe('needs_price');
    const renamed = await team.helper.client.put<Product>(`/products/${own.body.id}`, { name: 'Test Ya Msaidizi 2' });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.name).toBe('Test Ya Msaidizi 2');
    expect((await team.owner.client.post(`/variants/${own.body.variants[0]!.id}/price`, { price: 700 })).status).toBe(200);
    expect({ ...(await team.helper.client.put(`/products/${own.body.id}`, { name: 'Test Baadaye' })) , cookie: undefined }).toMatchObject({ status: 403, body: { code: 'not_allowed' } });
    const { rows } = await admin.query('select name from product where id = $1', [own.body.id]);
    expect(rows).toEqual([{ name: 'Test Ya Msaidizi 2' }]);
  });
});

describe('without a business', () => {
  let waiting: Person;

  beforeAll(async () => {
    // A manager who waits for the owner to confirm has a session but no business.
    waiting = await addStaff(team.owner, ['manager']);
  });

  test.each(ACTIONS)('%s is refused to a person who waits for confirming', async (_name, _right, action) => {
    const f = await fixture();
    const answer = await action(waiting.client, f);
    expect({ status: answer.status, body: answer.body }).toEqual({ status: 403, body: { code: 'not_allowed' } });
  });

  test.each(ACTIONS)('%s is refused without a session', async (_name, _right, action) => {
    const f = await fixture();
    const answer = await action(new Client(), f);
    expect({ status: answer.status, body: answer.body }).toEqual({ status: 401, body: { code: 'not_signed_in' } });
  });
});

describe('a role removed', () => {
  test('a stock keeper removed is refused adding products on the next request', async () => {
    const keeper = await addStaff(team.owner, ['stock_keeper']);
    expect((await keeper.client.post('/products', { id: randomUUID(), name: 'Test Kabla', price: 1 })).status).toBe(200);
    expect((await team.owner.client.put(`/people/${keeper.membershipId}/roles`, { roles: [] })).status).toBe(200);
    const id = randomUUID();
    const after = await keeper.client.post('/products', { id, name: 'Test Baada', price: 1 });
    expect({ status: after.status, body: after.body }).toEqual({ status: 403, body: { code: 'not_allowed' } });
    expect((await keeper.client.get('/products')).status).toBe(403);
    expect((await admin.query('select from product where id = $1', [id])).rowCount).toBe(0);
  });
});
