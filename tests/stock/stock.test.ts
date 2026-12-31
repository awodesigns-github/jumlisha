import { randomUUID } from 'node:crypto';
import type { Product, StockMovement, StockPage } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Team, addCategory, addProduct, admin, cleanUp, correct, correctionBody, deliveryBody, expectReason, expectRefused, hasCost,
  heldStock, levelOf, makeTeam, movementsOf, now, priceChanges, receive, variantRow,
} from './helpers.js';

// E4 Stock: reading it, receiving deliveries, damage and corrections, and "How many now".

let team: Team;
let soap: Product;
let flour: Product;

beforeAll(async () => {
  team = await makeTeam();
  const shelf = await addCategory(team.owner.client);
  soap = await addProduct(team.owner.client, {
    name: 'Test Sabuni', price: 600, cost: 380, categoryId: shelf.id, lowAt: 5,
    units: [{ id: randomUUID(), name: 'Katoni', contains: 24, price: 13_500 }],
  });
  flour = await addProduct(team.owner.client, {
    name: 'Test Unga', price: 2_800, baseUnit: 'gram', categoryId: shelf.id,
    units: [{ id: randomUUID(), name: 'Mfuko 5 kg', contains: 5000, price: 13_000 }],
  });
});
afterAll(cleanUp);

const carton = () => soap.variants[0]!.units[0]!.id;
const sack = () => flour.variants[0]!.units[0]!.id;

describe('deliveries', () => {
  it('adds a delivery movement in base units for each line: 2 cartons of 24 are 48 pieces', async () => {
    const before = await heldStock(soap.variants[0]!.id);
    const body = await receive(team.stockKeeper.client, [{ variantId: soap.variants[0]!.id, unitId: carton(), quantity: 2 }]);
    expect(await heldStock(soap.variants[0]!.id)).toBe(before + 48);
    const { rows } = await admin.query('select quantity, base_quantity, unit_cost from delivery_line where delivery_id = $1', [body.id]);
    expect(rows).toEqual([{ quantity: 2, base_quantity: 48, unit_cost: null }]);
    const moved = (await movementsOf(soap.variants[0]!.id)).filter((one) => one.source_id === body.lines[0]!.id);
    expect(moved).toEqual([expect.objectContaining({ quantity: 48, reason: 'delivery' })]);
  });

  it('the latest delivery cost becomes the cost: 10,000 for a carton of 24 is 417 a piece, in the price history', async () => {
    await receive(team.stockKeeper.client, [{ variantId: soap.variants[0]!.id, unitId: carton(), quantity: 1, unitCost: 10_000 }]);
    expect((await variantRow(soap.variants[0]!.id)).cost).toBe(417);
    const changes = await priceChanges(soap.variants[0]!.id);
    expect(changes.at(-1)).toEqual(expect.objectContaining({ old_price: 600, new_price: 600, old_cost: 380, new_cost: 417 }));
    // The price is never changed by a delivery.
    expect((await variantRow(soap.variants[0]!.id)).price).toBe(600);
    // A later delivery, by the piece, replaces it.
    await receive(team.manager.client, [{ variantId: soap.variants[0]!.id, quantity: 6, unitCost: 450 }]);
    expect((await variantRow(soap.variants[0]!.id)).cost).toBe(450);
    expect((await priceChanges(soap.variants[0]!.id)).at(-1)).toEqual(expect.objectContaining({ old_cost: 417, new_cost: 450 }));
  });

  it('rounds halves up: 10,020 for 24 is 417.5, so 418', async () => {
    await receive(team.owner.client, [{ variantId: soap.variants[0]!.id, unitId: carton(), quantity: 1, unitCost: 10_020 }]);
    expect((await variantRow(soap.variants[0]!.id)).cost).toBe(418);
  });

  it('by weight the cost is per kilogram: a 5 kg sack at 10,000 is 2,000 a kilogram, and adds 5,000 grams', async () => {
    const before = await heldStock(flour.variants[0]!.id);
    await receive(team.stockKeeper.client, [{ variantId: flour.variants[0]!.id, unitId: sack(), quantity: 1, unitCost: 10_000 }]);
    expect(await heldStock(flour.variants[0]!.id)).toBe(before + 5000);
    expect((await variantRow(flour.variants[0]!.id)).cost).toBe(2000);
  });

  it('a delivery without a cost keeps the cost', async () => {
    const cost = (await variantRow(soap.variants[0]!.id)).cost;
    await receive(team.stockKeeper.client, [{ variantId: soap.variants[0]!.id, quantity: 3 }]);
    expect((await variantRow(soap.variants[0]!.id)).cost).toBe(cost);
  });

  it('a stock keeper enters cost while receiving, but still sees no cost anywhere else', async () => {
    const answer = await team.stockKeeper.client.get<Product>(`/products/${soap.id}`);
    expect(answer.status).toBe(200);
    expect(hasCost(answer.body)).toBe(false);
    const page = await team.stockKeeper.client.get('/stock');
    expect(hasCost(page.body)).toBe(false);
  });

  it('cost only with see_cost_when_receiving: a cashier and a helper may not receive at all', async () => {
    for (const who of [team.cashier, team.helper]) {
      const before = await heldStock(soap.variants[0]!.id);
      expectRefused(await who.client.post('/deliveries', deliveryBody([{ variantId: soap.variants[0]!.id, quantity: 1 }])), 403, 'not_allowed');
      expectRefused(await who.client.post('/deliveries', deliveryBody([{ variantId: soap.variants[0]!.id, quantity: 1, unitCost: 1 }])), 403, 'not_allowed');
      expect(await heldStock(soap.variants[0]!.id)).toBe(before);
    }
  });

  it('the same delivery sent three times, and twice at the same moment, adds once', async () => {
    const body = deliveryBody([{ variantId: soap.variants[0]!.id, quantity: 7 }]);
    const before = await heldStock(soap.variants[0]!.id);
    const answers = await Promise.all([1, 2].map(() => team.stockKeeper.client.post('/deliveries', body)));
    answers.push(await team.stockKeeper.client.post('/deliveries', body));
    expect(answers.map((one) => one.status)).toEqual([204, 204, 204]);
    expect(await heldStock(soap.variants[0]!.id)).toBe(before + 7);
  });

  it('a delivery id someone else used is refused and adds nothing', async () => {
    const body = deliveryBody([{ variantId: soap.variants[0]!.id, quantity: 2 }]);
    await team.stockKeeper.client.post('/deliveries', body);
    const before = await heldStock(soap.variants[0]!.id);
    const again = await team.manager.client.post('/deliveries', { ...body, lines: body.lines.map((one) => ({ ...one, id: randomUUID(), quantity: 50 })) });
    expectRefused(again, 409, 'invalid');
    expect(await heldStock(soap.variants[0]!.id)).toBe(before);
  });

  it('refuses a line with no pieces, a fraction, a negative cost, a unit of another item, or no lines; nothing is added', async () => {
    const before = await heldStock(soap.variants[0]!.id);
    const v = soap.variants[0]!.id;
    for (const line of [{ variantId: v, quantity: 0 }, { variantId: v, quantity: 1.5 }, { variantId: v, quantity: -2 }, { variantId: v, quantity: 1, unitCost: -1 }, { variantId: v, quantity: 1, unitCost: 0.5 }]) {
      expectRefused(await team.manager.client.post('/deliveries', deliveryBody([line])), 400, 'invalid');
    }
    expectReason(await team.manager.client.post('/deliveries', deliveryBody([{ variantId: v, unitId: sack(), quantity: 1 }])), 422, 'invalid', 'unknown_item');
    expectReason(await team.manager.client.post('/deliveries', deliveryBody([{ variantId: randomUUID(), quantity: 1 }])), 422, 'invalid', 'unknown_item');
    expectRefused(await team.manager.client.post('/deliveries', { ...deliveryBody([]), lines: [] }), 400, 'invalid');
    // One good line and one bad: nothing at all.
    expectReason(
      await team.manager.client.post('/deliveries', deliveryBody([{ variantId: v, quantity: 4 }, { variantId: randomUUID(), quantity: 1 }])),
      422, 'invalid', 'unknown_item',
    );
    expect(await heldStock(soap.variants[0]!.id)).toBe(before);
  });
});

describe('damage, corrections and opening', () => {
  it('damage takes away, a correction goes either way, with the note kept', async () => {
    const v = soap.variants[0]!.id;
    const before = await heldStock(v);
    const damage = correctionBody(v, -2, 'damage', { note: 'Test: zimevunjika' });
    expect((await team.stockKeeper.client.post('/stock/corrections', damage)).status).toBe(204);
    await correct(team.manager.client, v, 5);
    await correct(team.manager.client, v, -1);
    expect(await heldStock(v)).toBe(before + 2);
    const { rows } = await admin.query('select quantity, reason, note from stock_movement where id = $1', [damage.id]);
    expect(rows).toEqual([{ quantity: -2, reason: 'damage', note: 'Test: zimevunjika' }]);
  });

  it('refuses damage that adds, zero, a fraction, an unknown reason, and a long note', async () => {
    const v = soap.variants[0]!.id;
    const before = await heldStock(v);
    for (const body of [
      correctionBody(v, 3, 'damage'), correctionBody(v, 0, 'correction'), { ...correctionBody(v, 1, 'correction'), quantity: 1.5 },
      { ...correctionBody(v, 1, 'correction'), reason: 'sale' }, { ...correctionBody(v, 1, 'correction'), reason: 'import' },
      { ...correctionBody(v, 1, 'correction'), reason: 'count' }, correctionBody(v, 1, 'correction', { note: 'x'.repeat(201) }),
    ]) {
      expectRefused(await team.manager.client.post('/stock/corrections', body), 400, 'invalid');
    }
    expect(await heldStock(v)).toBe(before);
  });

  it('the same correction sent twice counts once; its id with other numbers is refused', async () => {
    const v = soap.variants[0]!.id;
    const before = await heldStock(v);
    const body = correctionBody(v, 4, 'correction');
    const answers = await Promise.all([1, 2, 3].map(() => team.manager.client.post('/stock/corrections', body)));
    expect(answers.map((one) => one.status)).toEqual([204, 204, 204]);
    expectRefused(await team.manager.client.post('/stock/corrections', { ...body, quantity: 40 }), 409, 'invalid');
    expectRefused(await team.stockKeeper.client.post('/stock/corrections', body), 409, 'invalid');
    expect(await heldStock(v)).toBe(before + 4);
  });

  it('"How many now" is an opening movement, once for each variant', async () => {
    const product = await addProduct(team.manager.client, { name: 'Test Opening' });
    const v = product.variants[0]!.id;
    await correct(team.manager.client, v, 12, 'opening');
    expect(await movementsOf(v)).toEqual([expect.objectContaining({ quantity: 12, reason: 'opening' })]);
    expectReason(await team.owner.client.post('/stock/corrections', correctionBody(v, 3, 'opening')), 409, 'invalid', 'opening_done');
    // Two at the same moment: one opening only.
    const other = await addProduct(team.manager.client, { name: 'Test Opening 2' });
    const both = await Promise.all([5, 6].map((quantity) => team.manager.client.post('/stock/corrections', correctionBody(other.variants[0]!.id, quantity, 'opening'))));
    expect(both.map((one) => one.status).sort()).toEqual([204, 409]);
    expect((await movementsOf(other.variants[0]!.id)).filter((one) => one.reason === 'opening')).toHaveLength(1);
    expectRefused(await team.manager.client.post('/stock/corrections', correctionBody(randomUUID(), 3, 'opening')), 404, 'not_found');
    const negative = await addProduct(team.manager.client, { name: 'Test Opening 3' });
    expectRefused(await team.manager.client.post('/stock/corrections', correctionBody(negative.variants[0]!.id, -3, 'opening')), 400, 'invalid');
  });

  it('a cashier may not correct, damage or open stock; a stock keeper may not correct as a helper would', async () => {
    const v = soap.variants[0]!.id;
    const before = await heldStock(v);
    for (const reason of ['damage', 'correction', 'opening'] as const) {
      expectRefused(await team.cashier.client.post('/stock/corrections', correctionBody(v, reason === 'damage' ? -1 : 1, reason)), 403, 'not_allowed');
    }
    for (const reason of ['damage', 'correction'] as const) {
      expectRefused(await team.helper.client.post('/stock/corrections', correctionBody(v, reason === 'damage' ? -1 : 1, reason)), 403, 'not_allowed');
    }
    expect(await heldStock(v)).toBe(before);
  });
});

describe('reading stock', () => {
  it('the level is the sum of movements, with isLow at the low level and checkShelf below zero', async () => {
    const product = await addProduct(team.owner.client, { name: 'Test Low', lowAt: 3 });
    const v = product.variants[0]!.id;
    await correct(team.manager.client, v, 4, 'opening');
    expect(await levelOf(team.cashier.client, product)).toEqual({ variantId: v, productId: product.id, onHand: 4, checkShelf: false, isLow: false });
    await correct(team.manager.client, v, -1, 'damage');
    expect(await levelOf(team.cashier.client, product)).toMatchObject({ onHand: 3, isLow: true, checkShelf: false });
    await correct(team.manager.client, v, -4);
    expect(await levelOf(team.stockKeeper.client, product)).toMatchObject({ onHand: -1, isLow: true, checkShelf: true });
    expect((await levelOf(team.owner.client, product)).onHand).toBe(await heldStock(v));
  });

  it('GET /stock pages through every product, for those who may see stock', async () => {
    const seen = new Map<string, number>();
    let since = '';
    for (let page = 0; page < 50; page++) {
      const answer = await team.cashier.client.get<StockPage>(`/stock${since ? `?since=${encodeURIComponent(since)}` : ''}`);
      expect(answer.status).toBe(200);
      expect(answer.body.businessId).toBe(team.owner.me.current!.id);
      for (const one of answer.body.levels) seen.set(one.variantId, one.onHand);
      since = answer.body.cursor;
      if (!answer.body.more) break;
    }
    expect(seen.get(soap.variants[0]!.id)).toBe(await heldStock(soap.variants[0]!.id));
    expect(seen.get(flour.variants[0]!.id)).toBe(await heldStock(flour.variants[0]!.id));
  });

  it('movements come newest first, with who made them; a helper and a stranger cannot read them', async () => {
    const product = await addProduct(team.owner.client, { name: 'Test Movements' });
    const v = product.variants[0]!.id;
    await correct(team.manager.client, v, 10, 'opening');
    await correct(team.stockKeeper.client, v, -2, 'damage');
    const answer = await team.cashier.client.get<StockMovement[]>(`/stock/${v}/movements`);
    expect(answer.status).toBe(200);
    expect(answer.body.map((one) => [one.quantity, one.reason, one.byName])).toEqual([
      [-2, 'damage', team.stockKeeper.fullName],
      [10, 'opening', team.manager.fullName],
    ]);
    expectRefused(await team.helper.client.get(`/stock/${v}/movements`), 403, 'not_allowed');
    expectRefused(await team.cashier.client.get(`/stock/${randomUUID()}/movements`), 404, 'not_found');
  });

  it('a delivery shows in the stock a device fetches next', async () => {
    const first = await team.cashier.client.get<StockPage>('/stock');
    let cursor = first.body.cursor;
    for (let more = first.body.more; more; ) {
      const next = await team.cashier.client.get<StockPage>(`/stock?since=${encodeURIComponent(cursor)}`);
      cursor = next.body.cursor;
      more = next.body.more;
    }
    await receive(team.stockKeeper.client, [{ variantId: soap.variants[0]!.id, quantity: 1 }]);
    const after = await team.cashier.client.get<StockPage>(`/stock?since=${encodeURIComponent(cursor)}`);
    expect(after.body.levels.find((one) => one.variantId === soap.variants[0]!.id)?.onHand).toBe(await heldStock(soap.variants[0]!.id));
  });

  it('deviceTime must be a time', async () => {
    expectRefused(await team.manager.client.post('/stock/corrections', { ...correctionBody(soap.variants[0]!.id, 1, 'correction'), deviceTime: 'jana' }), 400, 'invalid');
    expectRefused(await team.manager.client.post('/deliveries', { ...deliveryBody([{ variantId: soap.variants[0]!.id, quantity: 1 }]), deviceTime: now().repeat(3) }), 400, 'invalid');
  });
});
