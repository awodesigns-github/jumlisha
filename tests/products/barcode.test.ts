import { randomUUID } from 'node:crypto';
import type { BarcodeFound, Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, addProduct, admin, checkDigit, cleanUp, ean13, ean8, expectRefused, registerOwner, upcA,
} from './helpers.js';

// docs/tests.md, Stage 1, Barcode: 42449553 is accepted, and 42449554 is refused. A barcode in
// use names the product that has it. rules.md: 8, 12 and 13 digits with the last digit checked;
// a 12 digit code and the same code with a leading 0 are one; kept as text.

let owner: Person;

beforeAll(async () => {
  owner = await registerOwner();
});
afterAll(cleanUp);

test('the test helper makes the check digit of 42449553', () => {
  expect(checkDigit('4244955')).toBe('3');
});

describe('a barcode', () => {
  test('42449553 is accepted, kept as text, and found again', async () => {
    const product = await addProduct(owner.client, { barcode: '42449553' });
    expect(product.variants[0]!.barcodes).toEqual([{ code: '42449553', unitId: null }]);
    const found = await owner.client.get<BarcodeFound>('/barcodes/42449553');
    expect(found.body).toEqual({ productId: product.id, variantId: product.variants[0]!.id, unitId: null });
    const { rows } = await admin.query<{ code: string }>('select code from barcode where variant_id = $1', [product.variants[0]!.id]);
    expect(rows).toEqual([{ code: '42449553' }]);
  });

  test('42449554 is refused on adding a product, on adding a code, and on looking one up', async () => {
    const id = randomUUID();
    expectRefused(await owner.client.post('/products', { id, name: 'Test Kosa', price: 100, barcode: '42449554' }), 400, 'barcode_invalid');
    expect((await admin.query('select from product where id = $1', [id])).rowCount).toBe(0);
    const product = await addProduct(owner.client);
    expectRefused(
      await owner.client.post(`/products/${product.id}/barcodes`, { code: '42449554', variantId: product.variants[0]!.id }),
      400,
      'barcode_invalid',
    );
    expectRefused(await owner.client.get('/barcodes/42449554'), 400, 'barcode_invalid');
  });

  test.each(['1234567', '123456789', '12345678901', '12345678901234', 'abcdefgh', '4244955 3', '-42449553', '4.2449553e7', ''])(
    '%j is refused',
    async (code) => {
      const product = await addProduct(owner.client);
      const answer = await owner.client.post(`/products/${product.id}/barcodes`, { code, variantId: product.variants[0]!.id });
      expectRefused(answer, 400, 'barcode_invalid');
    },
  );

  test('a number instead of text is refused', async () => {
    const product = await addProduct(owner.client);
    const answer = await owner.client.post(`/products/${product.id}/barcodes`, { code: 42449553, variantId: product.variants[0]!.id });
    expect(answer.status).toBe(400);
  });

  test('8, 12 and 13 digit codes are accepted; a 12 digit code is kept with a leading 0', async () => {
    const eight = ean8();
    const twelve = upcA();
    const thirteen = ean13();
    const a = await addProduct(owner.client, { barcode: eight });
    const b = await addProduct(owner.client, { barcode: twelve });
    const c = await addProduct(owner.client, { barcode: thirteen });
    expect(a.variants[0]!.barcodes[0]!.code).toBe(eight);
    expect(b.variants[0]!.barcodes[0]!.code).toBe(`0${twelve}`);
    expect(c.variants[0]!.barcodes[0]!.code).toBe(thirteen);
  });

  test('a 12 digit code and the same with a leading 0 are one', async () => {
    const twelve = upcA();
    const first = await addProduct(owner.client, { name: 'Test Juisi Embe', barcode: twelve });
    for (const lookup of [twelve, `0${twelve}`]) {
      expect((await owner.client.get<BarcodeFound>(`/barcodes/${lookup}`)).body.productId).toBe(first.id);
    }
    const second = await addProduct(owner.client);
    const answer = await owner.client.post(`/products/${second.id}/barcodes`, { code: `0${twelve}`, variantId: second.variants[0]!.id });
    expect({ status: answer.status, body: answer.body }).toEqual({
      status: 409, body: { code: 'barcode_in_use', productId: first.id, productName: 'Test Juisi Embe' },
    });
    // Starting from the 13 digit form, the 12 digit one is the same code too.
    const thirteenFirst = `0${upcA()}`;
    const third = await addProduct(owner.client, { name: 'Test Maziwa', barcode: thirteenFirst });
    const clash = await owner.client.post('/products', { id: randomUUID(), name: 'Test Pili', price: 1, barcode: thirteenFirst.slice(1) });
    expect(clash.body).toEqual({ code: 'barcode_in_use', productId: third.id, productName: 'Test Maziwa' });
    // Removing by the 12 digit form removes the stored 13 digit one.
    const removed = await owner.client.call('DELETE', `/products/${third.id}/barcodes/${thirteenFirst.slice(1)}`);
    expect(removed.status).toBe(204);
    expectRefused(await owner.client.get(`/barcodes/${thirteenFirst}`), 404, 'not_found');
  });
});

describe('a barcode in use', () => {
  test('names the product that has it, on adding a product and on adding a code', async () => {
    const code = ean13();
    const holder = await addProduct(owner.client, { name: 'Test Sukari 1kg', barcode: code });
    const id = randomUUID();
    const onAdd = await owner.client.post('/products', { id, name: 'Test Nyingine', price: 1, barcode: code });
    expect({ status: onAdd.status, body: onAdd.body }).toEqual({
      status: 409, body: { code: 'barcode_in_use', productId: holder.id, productName: 'Test Sukari 1kg' },
    });
    // Nothing of the refused product was kept.
    expect((await admin.query('select from product where id = $1', [id])).rowCount).toBe(0);
    const other = await addProduct(owner.client);
    const onCode = await owner.client.post(`/products/${other.id}/barcodes`, { code, variantId: other.variants[0]!.id });
    expect(onCode.body).toEqual({ code: 'barcode_in_use', productId: holder.id, productName: 'Test Sukari 1kg' });
  });

  test('is one code across variants and units, also inside one product', async () => {
    const productId = randomUUID();
    const small = randomUUID();
    const big = randomUUID();
    const carton = randomUUID();
    const [smallCode, cartonCode] = [ean13(), ean13()];
    const answer = await owner.client.post<Product>('/products', {
      id: productId,
      name: 'Test Maji',
      variants: [
        { id: small, optionValues: { Size: '500 ml' }, price: 500, barcode: smallCode },
        { id: big, optionValues: { Size: '1.5 l' }, price: 1200 },
      ],
      units: [{ id: carton, name: 'Carton', contains: 24, price: 11000, variantId: small, barcode: cartonCode }],
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const inUse = { code: 'barcode_in_use', productId, productName: 'Test Maji' };

    // Another variant of the same product.
    expect((await owner.client.post(`/products/${productId}/barcodes`, { code: smallCode, variantId: big })).body).toEqual(inUse);
    // The carton's code on a variant, and a variant's code on the carton.
    expect((await owner.client.post(`/products/${productId}/barcodes`, { code: cartonCode, variantId: big })).body).toEqual(inUse);
    expect((await owner.client.post(`/products/${productId}/barcodes`, { code: smallCode, variantId: small, unitId: carton })).body).toEqual(inUse);
    // Another product's unit.
    const otherId = randomUUID();
    const unitClash = await owner.client.post('/products', {
      id: otherId, name: 'Test Soda', price: 600, units: [{ id: randomUUID(), name: 'Crate', contains: 12, price: 7000, barcode: cartonCode }],
    });
    expect(unitClash.body).toEqual(inUse);

    // Found as the unit it is printed on.
    expect((await owner.client.get<BarcodeFound>(`/barcodes/${cartonCode}`)).body).toEqual({ productId, variantId: small, unitId: carton });
  });

  test('the same code twice in one new product is refused', async () => {
    const code = ean13();
    const answer = await owner.client.post('/products', {
      id: randomUUID(), name: 'Test Mara Mbili', price: 1, barcode: code,
      units: [{ id: randomUUID(), name: 'Pack', contains: 6, price: 5, barcode: code }],
    });
    expect(answer.status).toBe(400);
  });

  test('the same code again in the same place adds nothing', async () => {
    const code = ean13();
    const product = await addProduct(owner.client, { barcode: code });
    const again = await owner.client.post<Product>(`/products/${product.id}/barcodes`, { code, variantId: product.variants[0]!.id });
    expect(again.status).toBe(200);
    expect(again.body.variants[0]!.barcodes).toEqual([{ code, unitId: null }]);
  });

  test('is free again once removed', async () => {
    const code = ean13();
    const first = await addProduct(owner.client, { barcode: code });
    expect((await owner.client.call('DELETE', `/products/${first.id}/barcodes/${code}`)).status).toBe(204);
    const second = await addProduct(owner.client, { barcode: code });
    expect((await owner.client.get<BarcodeFound>(`/barcodes/${code}`)).body.productId).toBe(second.id);
  });

  test("removing a code through another product's address leaves it", async () => {
    const code = ean13();
    const holder = await addProduct(owner.client, { barcode: code });
    const other = await addProduct(owner.client);
    expect((await owner.client.call('DELETE', `/products/${other.id}/barcodes/${code}`)).status).toBe(204);
    expect((await owner.client.get<BarcodeFound>(`/barcodes/${code}`)).body.productId).toBe(holder.id);
  });

  test("a code cannot be put on another product's variant through this product's address", async () => {
    const one = await addProduct(owner.client);
    const two = await addProduct(owner.client);
    const answer = await owner.client.post(`/products/${one.id}/barcodes`, { code: ean13(), variantId: two.variants[0]!.id });
    expectRefused(answer, 404, 'not_found');
  });

  test('an unknown code is not found', async () => {
    expectRefused(await owner.client.get(`/barcodes/${ean13()}`), 404, 'not_found');
  });
});
