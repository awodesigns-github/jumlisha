import { randomUUID } from 'node:crypto';
import type { Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Seat, type Team, addProduct, admin, cleanUp, ean13, expectRefused, makeTeam, makeTill, seat, sell, signInOn, stored,
} from './helpers.js';

// A product's options and units can change after saving (Joseph, 31 December 2026). A variant that
// is taken away stops being sold but stays in the history; its barcode stops finding it but stays
// taken. At least one variant remains. A unit's new price or size needs the right to change prices.

let team: Team;
let cashier: Seat;

beforeAll(async () => {
  team = await makeTeam();
  const till = await makeTill(team.owner.client);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
});
afterAll(cleanUp);

async function sized() {
  const small = { id: randomUUID(), optionValues: { Size: '500 ml' }, price: 1000, barcode: ean13() };
  const large = { id: randomUUID(), optionValues: { Size: '1 l' }, price: 1800, barcode: ean13() };
  const product = await addProduct(team.owner.client, { price: undefined, variants: [small, large] });
  return { product, small, large };
}

const variantIds = (product: Product) => product.variants.map((one) => one.id);

describe('variants', () => {
  test('a new variant is added with its price', async () => {
    const { product, small, large } = await sized();
    const extra = { id: randomUUID(), optionValues: { Size: '2 l' }, price: 3000 };
    const answer = await team.manager.client.put<Product>(`/products/${product.id}`, {
      variants: [{ id: small.id, optionValues: small.optionValues }, { id: large.id, optionValues: large.optionValues }, extra],
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.variants.map((one) => [one.id, one.optionValues, one.price])).toEqual([
      [small.id, small.optionValues, 1000], [large.id, large.optionValues, 1800], [extra.id, extra.optionValues, 3000],
    ]);
  });

  test('a stock keeper or helper cannot add a variant to a saved product: a new price needs change_price', async () => {
    const { product, small, large } = await sized();
    for (const person of [team.stockKeeper, team.helper]) {
      const cheap = { id: randomUUID(), optionValues: { Size: '1 l cheap' }, price: 1 };
      expectRefused(await person.client.put(`/products/${product.id}`, {
        variants: [{ id: small.id, optionValues: small.optionValues }, { id: large.id, optionValues: large.optionValues }, cheap],
      }), 403, 'not_allowed');
      expect((await admin.query('select from variant where id = $1', [cheap.id])).rowCount).toBe(0);
    }
  });

  test('a retired variant never comes back, not even for the owner', async () => {
    const { product, small, large } = await sized();
    expect((await team.owner.client.put(`/products/${product.id}`, { variants: [{ id: small.id, optionValues: small.optionValues }] })).status).toBe(200);
    for (const person of [team.stockKeeper, team.owner]) {
      const revive = await person.client.put(`/products/${product.id}`, {
        variants: [{ id: small.id, optionValues: small.optionValues }, { id: large.id, optionValues: large.optionValues }],
      });
      expect([revive.status, revive.body]).toEqual([409, { code: 'invalid' }]);
    }
    const { rows } = await admin.query('select retired_at is not null as retired from variant where id = $1', [large.id]);
    expect(rows).toEqual([{ retired: true }]);
  });

  test('a known variant keeps its price even if the change sends another', async () => {
    const { product, small, large } = await sized();
    const answer = await team.owner.client.put<Product>(`/products/${product.id}`, {
      variants: [{ ...small, price: 1 }, { id: large.id, optionValues: large.optionValues }],
    });
    expect(answer.status).toBe(200);
    expect(answer.body.variants.find((one) => one.id === small.id)!.price).toBe(1000);
  });

  test('a missing variant is retired: no longer sold or found by barcode, its code stays taken, its sales stay', async () => {
    const { product, small, large } = await sized();
    const sale = await sell(cashier, { lines: [{ product, variantIndex: 1 }] });
    const answer = await team.stockKeeper.client.put<Product>(`/products/${product.id}`, { variants: [{ id: small.id, optionValues: small.optionValues }] });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(variantIds(answer.body)).toEqual([small.id]);
    expect(variantIds((await team.cashier.client.get<Product>(`/products/${product.id}`)).body)).toEqual([small.id]);

    expectRefused(await team.cashier.client.get(`/barcodes/${large.barcode}`), 404, 'not_found');
    expect((await team.cashier.client.get(`/barcodes/${small.barcode}`)).status).toBe(200);
    const elsewhere = await addProduct(team.owner.client, { price: 500 });
    const taken = await team.owner.client.post(`/products/${elsewhere.id}/barcodes`, { code: large.barcode, variantId: elsewhere.variants[0]!.id });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ code: 'barcode_in_use' });
    const fresh = await team.owner.client.post('/products', { id: randomUUID(), name: 'Test Nyingine', price: 500, barcode: large.barcode });
    expect(fresh.status).toBe(409);

    // The history stays: the variant row and the sale that points at it.
    const { rows } = await admin.query('select retired_at is not null as retired, price from variant where id = $1', [large.id]);
    expect(rows).toEqual([{ retired: true, price: 1800 }]);
    expect((await stored(sale.id)).lines.map((one) => one.variant_id)).toEqual([large.id]);
  });

  test('at least one variant remains', async () => {
    const { product } = await sized();
    expectRefused(await team.owner.client.put(`/products/${product.id}`, { variants: [] }), 400, 'invalid');
    expect(variantIds((await team.owner.client.get<Product>(`/products/${product.id}`)).body)).toHaveLength(2);
  });

  test('a new variant needs a price, and a stock keeper cannot give it a cost', async () => {
    const { product, small } = await sized();
    expectRefused(await team.owner.client.put(`/products/${product.id}`, { variants: [{ id: small.id, optionValues: small.optionValues }, { id: randomUUID(), optionValues: { Size: '3 l' } }] }), 400, 'invalid');
    expectRefused(
      await team.stockKeeper.client.put(`/products/${product.id}`, { variants: [{ id: small.id, optionValues: small.optionValues }, { id: randomUUID(), optionValues: { Size: '3 l' }, price: 10, cost: 5 }] }),
      403, 'not_allowed',
    );
  });

  test('a cashier cannot change variants', async () => {
    const { product, small } = await sized();
    expectRefused(await team.cashier.client.put(`/products/${product.id}`, { variants: [{ id: small.id, optionValues: small.optionValues }] }), 403, 'not_allowed');
    expect(variantIds((await team.owner.client.get<Product>(`/products/${product.id}`)).body)).toHaveLength(2);
  });
});

describe('units', () => {
  async function boxed() {
    const unitId = randomUUID();
    const product = await addProduct(team.owner.client, { price: 1200, units: [{ id: unitId, name: 'Carton', contains: 24, price: 26_000 }] });
    return { product, unit: { id: unitId, name: 'Carton', contains: 24, price: 26_000 } };
  }
  const prices = (variantId: string) => admin.query('select unit_id, old_price, new_price from price_change where variant_id = $1 and unit_id is not null', [variantId]);

  test('a new unit price needs the right to change prices', async () => {
    const { product, unit } = await boxed();
    for (const person of [team.stockKeeper, team.helper]) {
      expectRefused(await person.client.put(`/products/${product.id}`, { units: [{ ...unit, price: 25_000 }] }), 403, 'not_allowed');
    }
    expect((await prices(product.variants[0]!.id)).rows).toEqual([]);
    const answer = await team.manager.client.put<Product>(`/products/${product.id}`, { units: [{ ...unit, price: 25_000 }] });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.variants[0]!.units.map((one) => one.price)).toEqual([25_000]);
    expect((await prices(product.variants[0]!.id)).rows).toEqual([{ unit_id: unit.id, old_price: 26_000, new_price: 25_000 }]);
  });

  test('a stock keeper or helper cannot add a unit, such as a cheap carton', async () => {
    const { product, unit } = await boxed();
    for (const person of [team.stockKeeper, team.helper]) {
      const cheap = { id: randomUUID(), name: 'Carton cheap', contains: 24, price: 1 };
      expectRefused(await person.client.put(`/products/${product.id}`, { units: [unit, cheap] }), 403, 'not_allowed');
      expect((await admin.query('select from unit where id = $1', [cheap.id])).rowCount).toBe(0);
    }
    const added = await team.manager.client.put<Product>(`/products/${product.id}`, { units: [unit, { id: randomUUID(), name: 'Pack of 6', contains: 6, price: 7000 }] });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect((await prices(product.variants[0]!.id)).rows.map((one) => [one.old_price, one.new_price])).toContainEqual([null, 7000]);
  });

  test('a retired unit never comes back', async () => {
    const { product, unit } = await boxed();
    expect((await team.owner.client.put(`/products/${product.id}`, { units: [] })).status).toBe(200);
    const revive = await team.owner.client.put(`/products/${product.id}`, { units: [unit] });
    expect([revive.status, revive.body]).toEqual([409, { code: 'invalid' }]);
  });

  test('a new size needs the right to change prices too, a new name does not', async () => {
    const { product, unit } = await boxed();
    for (const person of [team.stockKeeper, team.helper]) {
      expectRefused(await person.client.put(`/products/${product.id}`, { units: [{ ...unit, contains: 12 }] }), 403, 'not_allowed');
    }
    expect((await admin.query('select contains from unit where id = $1', [unit.id])).rows).toEqual([{ contains: 24 }]);
    const resized = await team.manager.client.put<Product>(`/products/${product.id}`, { units: [{ ...unit, contains: 12 }] });
    expect(resized.status).toBe(200);
    const { rows } = await admin.query('select old_contains, new_contains from price_change where unit_id = $1 and old_contains is not null', [unit.id]);
    expect(rows).toEqual([{ old_contains: 24, new_contains: 12 }]);
    const renamedBack = await team.manager.client.put(`/products/${product.id}`, { units: [unit] });
    expect(renamedBack.status).toBe(200);
    const renamed = await team.stockKeeper.client.put<Product>(`/products/${product.id}`, { units: [{ ...unit, name: 'Box' }] });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.variants[0]!.units.map((one) => [one.name, one.contains, one.price])).toEqual([['Box', 24, 26_000]]);
  });

  test('a missing unit is retired, and a carton sold before stays in the history', async () => {
    const { product, unit } = await boxed();
    const sale = await sell(cashier, { lines: [{ product, unitId: unit.id }] });
    const answer = await team.owner.client.put<Product>(`/products/${product.id}`, { units: [] });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.variants[0]!.units).toEqual([]);
    expect((await stored(sale.id)).lines.map((one) => [one.unit_id, one.base_quantity])).toEqual([[unit.id, 24]]);
  });
});
