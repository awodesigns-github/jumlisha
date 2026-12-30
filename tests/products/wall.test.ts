import { randomUUID } from 'node:crypto';
import type { BarcodeFound, Category, Product, ProductPage } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, addCategory, addProduct, addStaff, admin, categories, cleanUp, ean13, other, registerOwner,
} from './helpers.js';

// docs/tests.md, Always: business A can never read or change anything of business B, through
// every address. Here: every address of phase 2, given ids and codes of business B.

let ownerA: Person;
let ownerB: Person;
let productB: Product;
let categoryB: Category;
let unitB: string;
const codeB = ean13();
const cartonCodeB = ean13();

/** Everything of B as the database holds it, to show nothing changed. */
async function stateB() {
  const id = ownerB.me.current!.id;
  const { rows } = await admin.query(
    `select
       (select json_agg(row_to_json(p) order by p.id) from (select id, name, category_id, low_at, updated_at from product where business_id = $1) p) as products,
       (select json_agg(row_to_json(v) order by v.id) from (select id, price, cost from variant where business_id = $1) v) as variants,
       (select json_agg(row_to_json(b) order by b.code) from (select code, variant_id, unit_id from barcode where business_id = $1) b) as barcodes,
       (select json_agg(row_to_json(c) order by c.id) from (select id, name, position from category where business_id = $1) c) as categories,
       (select count(*)::int from price_change where business_id = $1) as prices,
       (select count(*)::int from unit where business_id = $1) as units`,
    [id],
  );
  return rows[0];
}

let before: unknown;

beforeAll(async () => {
  ownerA = await registerOwner('Test Duka A');
  ownerB = await registerOwner('Test Duka B');
  categoryB = await addCategory(ownerB.client, 'Test Siri ya B');
  unitB = randomUUID();
  productB = await addProduct(ownerB.client, {
    name: 'Test Bidhaa ya B', price: 3000, cost: 2000, categoryId: categoryB.id, barcode: codeB,
    units: [{ id: unitB, name: 'Carton', contains: 6, price: 17000, barcode: cartonCodeB }],
  });
  before = await stateB();
});
afterAll(cleanUp);

describe('the owner of A', () => {
  test('reads nothing of B: the page, the categories, a product, a barcode', async () => {
    const page = await ownerA.client.get<ProductPage>('/products');
    expect(page.body.products.map((one) => one.id)).not.toContain(productB.id);
    expect(JSON.stringify(page.body)).not.toContain('Test Bidhaa ya B');
    const list = await categories(ownerA.client);
    expect(JSON.stringify(list)).not.toContain(categoryB.id);
    expect(JSON.stringify(list)).not.toContain('Test Siri ya B');
    expect((await ownerA.client.get(`/products/${productB.id}`)).body).toEqual({ code: 'not_found' });
    expect((await ownerA.client.get(`/barcodes/${codeB}`)).body).toEqual({ code: 'not_found' });
    expect((await ownerA.client.get(`/barcodes/${cartonCodeB}`)).body).toEqual({ code: 'not_found' });
  });

  test('changes nothing of B through any address that takes an id or a code', async () => {
    const variantB = productB.variants[0]!.id;
    const myProduct = await addProduct(ownerA.client);
    const answers = {
      putProduct: await ownerA.client.put(`/products/${productB.id}`, { name: 'Test Imeibiwa', lowAt: 1 }),
      moveProduct: await ownerA.client.put(`/products/${productB.id}`, { categoryId: (await other(ownerA.client)).id }),
      price: await ownerA.client.post(`/variants/${variantB}/price`, { price: 1 }),
      priceAndCost: await ownerA.client.post(`/variants/${variantB}/price`, { price: 1, cost: 1 }),
      addCode: await ownerA.client.post(`/products/${productB.id}/barcodes`, { code: ean13(), variantId: variantB }),
      addCodeToUnit: await ownerA.client.post(`/products/${productB.id}/barcodes`, { code: ean13(), variantId: variantB, unitId: unitB }),
      removeCode: await ownerA.client.call('DELETE', `/products/${productB.id}/barcodes/${codeB}`),
      removeCartonCode: await ownerA.client.call('DELETE', `/products/${productB.id}/barcodes/${cartonCodeB}`),
      renameCategory: await ownerA.client.put(`/categories/${categoryB.id}`, { name: 'Test Imeibiwa' }),
      moveCategory: await ownerA.client.put(`/categories/${categoryB.id}`, { position: 5 }),
      deleteCategory: await ownerA.client.call('DELETE', `/categories/${categoryB.id}`),
      // B's ids used inside A's own requests.
      productInBCategory: await ownerA.client.post('/products', { id: randomUUID(), name: 'Test', price: 1, categoryId: categoryB.id }),
      moveMineToBCategory: await ownerA.client.put(`/products/${myProduct.id}`, { categoryId: categoryB.id }),
      codeOnBVariant: await ownerA.client.post(`/products/${myProduct.id}/barcodes`, { code: ean13(), variantId: variantB }),
      codeOnBUnit: await ownerA.client.post(`/products/${myProduct.id}/barcodes`, { code: ean13(), variantId: myProduct.variants[0]!.id, unitId: unitB }),
      productWithBId: await ownerA.client.post('/products', { id: productB.id, name: 'Test Nakala', price: 1 }),
      categoryWithBId: await ownerA.client.post('/categories', { id: categoryB.id, name: 'Test Nakala' }),
      variantWithBId: await ownerA.client.post('/products', {
        id: randomUUID(), name: 'Test', variants: [{ id: variantB, optionValues: { Size: 'S' }, price: 1 }],
      }),
      unitWithBId: await ownerA.client.post('/products', {
        id: randomUUID(), name: 'Test', price: 1, units: [{ id: unitB, name: 'Carton', contains: 2, price: 2 }],
      }),
    };
    for (const [name, answer] of Object.entries(answers)) {
      // Refused, or a delete that finds nothing of A's to remove. Never a server fault.
      expect({ name, status: answer.status }).toEqual({ name, status: expect.toSatisfy((s: number) => s === 204 || (s >= 400 && s < 500)) });
      expect(JSON.stringify(answer.body ?? '')).not.toContain('Test Bidhaa ya B');
      expect(JSON.stringify(answer.body ?? '')).not.toContain('Test Siri ya B');
    }
    expect(await stateB()).toEqual(before);
    expect((await ownerB.client.get<BarcodeFound>(`/barcodes/${codeB}`)).body.productId).toBe(productB.id);
  });

  test('may use a code B uses, and each business finds its own', async () => {
    const mine = await addProduct(ownerA.client, { name: 'Test ya A', barcode: codeB });
    expect((await ownerA.client.get<BarcodeFound>(`/barcodes/${codeB}`)).body.productId).toBe(mine.id);
    expect((await ownerB.client.get<BarcodeFound>(`/barcodes/${codeB}`)).body.productId).toBe(productB.id);
    // And the refusal for a code in use names only a product of A.
    const clash = await ownerA.client.post('/products', { id: randomUUID(), name: 'Test', price: 1, barcode: codeB });
    expect(clash.body).toEqual({ code: 'barcode_in_use', productId: mine.id, productName: 'Test ya A' });
  });

  test("deleting A's category moves only A's products, into A's Other", async () => {
    const mineCategory = await addCategory(ownerA.client);
    const mine = await addProduct(ownerA.client, { categoryId: mineCategory.id });
    expect((await ownerA.client.call('DELETE', `/categories/${mineCategory.id}`)).status).toBe(204);
    expect((await ownerA.client.get<Product>(`/products/${mine.id}`)).body.categoryId).toBe((await other(ownerA.client)).id);
    expect(await stateB()).toEqual(before);
  });
});

describe('a person in both businesses', () => {
  test('sees only the products of the business the session is in', async () => {
    const staff = await addStaff(ownerA, ['stock_keeper']);
    const sent = await ownerB.client.post('/invitations', { contact: staff.email, roles: ['cashier'] });
    expect(sent.status).toBe(200);
    const { lastInvitationToken } = await import('./helpers.js');
    const token = await lastInvitationToken(staff.email);
    expect((await staff.client.post(`/invitations/${token}/accept`)).status).toBe(200);

    // Now in B as a cashier: reads B, adds nothing.
    const inB = await staff.client.get<ProductPage>('/products');
    expect(inB.body.products.map((one) => one.id)).toContain(productB.id);
    expect(JSON.stringify(inB.body)).not.toContain('"cost"');
    expect((await staff.client.post('/products', { id: randomUUID(), name: 'Test', price: 1 })).status).toBe(403);

    // Back in A as a stock keeper: adds to A, and sees nothing of B.
    expect((await staff.client.post('/business', { businessId: ownerA.me.current!.id })).status).toBe(200);
    const inA = await staff.client.get<ProductPage>('/products');
    expect(inA.body.products.map((one) => one.id)).not.toContain(productB.id);
    expect((await staff.client.put(`/products/${productB.id}`, { name: 'Test' })).status).toBe(404);
    expect(await stateB()).toEqual(before);
  });
});
