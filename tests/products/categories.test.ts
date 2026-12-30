import { randomUUID } from 'node:crypto';
import type { Category, Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, addCategory, addProduct, admin, categories, cleanUp, expectRefused, other, registerOwner,
} from './helpers.js';

// docs/tests.md, Stage 1, Default category: deleting Snacks moves its products to Other. Other
// cannot be deleted. Phase 2 decision 5: every business starts with "Other".

let owner: Person;

beforeAll(async () => {
  owner = await registerOwner();
});
afterAll(cleanUp);

describe('Other', () => {
  test('a new business starts with exactly one category, Other, the default', async () => {
    const person = await registerOwner();
    const list = await categories(person.client);
    expect(list).toEqual([{ id: expect.any(String), name: 'Other', position: 0, isDefault: true, productCount: 0 }]);
  });

  test('a product added without a category goes to Other', async () => {
    const product = await addProduct(owner.client);
    expect(product.categoryId).toBe((await other(owner.client)).id);
  });

  test('cannot be deleted, by the address or in the database', async () => {
    const theDefault = await other(owner.client);
    expectRefused(await owner.client.call('DELETE', `/categories/${theDefault.id}`), 409, 'default_category');
    expect((await other(owner.client)).id).toBe(theDefault.id);
    // Even the server's own database user cannot delete it.
    const { Database } = await import('../../apps/api/dist/database.js');
    const database = new Database();
    try {
      const deleted = await database.inBusiness(owner.me.current!.id, (db) => db.query('delete from category where id = $1', [theDefault.id]));
      expect(deleted.rowCount).toBe(0);
    } finally {
      await database.onApplicationShutdown();
    }
    expect((await other(owner.client)).id).toBe(theDefault.id);
  });

  test('can be renamed and keeps being the default', async () => {
    const person = await registerOwner();
    const theDefault = await other(person.client);
    const renamed = await person.client.put<Category>(`/categories/${theDefault.id}`, { name: 'Vingine' });
    expect(renamed.body).toMatchObject({ id: theDefault.id, name: 'Vingine', isDefault: true });
    expectRefused(await person.client.call('DELETE', `/categories/${theDefault.id}`), 409, 'default_category');
  });
});

describe('deleting Snacks', () => {
  test('moves its products to Other, and the device copy hears of the move', async () => {
    const snacks = await addCategory(owner.client, 'Snacks');
    const theDefault = await other(owner.client);
    const products = [
      await addProduct(owner.client, { name: 'Test Crisps', categoryId: snacks.id }),
      await addProduct(owner.client, { name: 'Test Karanga', categoryId: snacks.id }),
    ];
    const elsewhere = await addCategory(owner.client);
    const untouched = await addProduct(owner.client, { categoryId: elsewhere.id });
    const before = (await categories(owner.client)).find((one) => one.id === theDefault.id)!.productCount;
    expect((await categories(owner.client)).find((one) => one.id === snacks.id)!.productCount).toBe(2);

    expect((await owner.client.call('DELETE', `/categories/${snacks.id}`)).status).toBe(204);

    const list = await categories(owner.client);
    expect(list.map((one) => one.id)).not.toContain(snacks.id);
    expect(list.find((one) => one.id === theDefault.id)!.productCount).toBe(before + 2);
    for (const product of products) {
      const read = await owner.client.get<Product>(`/products/${product.id}`);
      expect(read.body.categoryId).toBe(theDefault.id);
      expect(Date.parse(read.body.updatedAt)).toBeGreaterThan(Date.parse(product.updatedAt));
    }
    expect((await owner.client.get<Product>(`/products/${untouched.id}`)).body.categoryId).toBe(elsewhere.id);
    expect((await admin.query('select from category where id = $1', [snacks.id])).rowCount).toBe(0);
  });

  test('twice is harmless', async () => {
    const snacks = await addCategory(owner.client, `Test Snacks ${randomUUID().slice(0, 4)}`);
    expect((await owner.client.call('DELETE', `/categories/${snacks.id}`)).status).toBe(204);
    expect((await owner.client.call('DELETE', `/categories/${snacks.id}`)).status).toBe(204);
  });
});

describe('categories', () => {
  test('two with the same name, in any case, are refused', async () => {
    const name = `Test Vinywaji ${randomUUID().slice(0, 4)}`;
    const first = await addCategory(owner.client, name);
    expectRefused(await owner.client.post('/categories', { id: randomUUID(), name: name.toUpperCase() }), 409, 'category_name_in_use');
    const second = await addCategory(owner.client);
    expectRefused(await owner.client.put(`/categories/${second.id}`, { name }), 409, 'category_name_in_use');
    expect((await categories(owner.client)).find((one) => one.id === first.id)!.name).toBe(name);
  });

  test('the same POST twice adds one category', async () => {
    const body = { id: randomUUID(), name: `Test Mara Moja ${randomUUID().slice(0, 4)}` };
    const answers = await Promise.all([owner.client.post<Category>('/categories', body), owner.client.post<Category>('/categories', body)]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(answers[0]!.body).toEqual(answers[1]!.body);
    expect((await admin.query('select from category where id = $1', [body.id])).rowCount).toBe(1);
  });

  test('move to a place, and the others make room', async () => {
    const person = await registerOwner();
    const a = await addCategory(person.client, 'Test A');
    const b = await addCategory(person.client, 'Test B');
    expect((await person.client.put(`/categories/${b.id}`, { position: 0 })).status).toBe(200);
    const list = await categories(person.client);
    expect(list.map((one) => one.name)).toEqual(['Test B', 'Other', 'Test A']);
    expect(list.map((one) => one.position)).toEqual([0, 1, 2]);
    expect(a.id).toBe(list[2]!.id);
  });

  test.each([[''], ['   '], ['x'.repeat(61)], [5], [null]])('a name of %j is refused', async (name) => {
    expect((await owner.client.post('/categories', { id: randomUUID(), name })).status).toBe(400);
  });

  test('a product cannot be put in a category that does not exist', async () => {
    expect((await owner.client.post('/products', { id: randomUUID(), name: 'Test X', price: 1, categoryId: randomUUID() })).status).toBe(400);
    const product = await addProduct(owner.client);
    expect((await owner.client.put(`/products/${product.id}`, { categoryId: randomUUID() })).status).toBe(400);
  });
});
