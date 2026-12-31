import { randomUUID } from 'node:crypto';
import type { Product, ProductPage, ShelfSummary, StockPage } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Seat, type Team, addCategory, addStaff, addProduct, admin, checkShelf, cleanUp, correct, ean13, expectReason, expectRefused, hasCost,
  makeSale, makeTeam, makeTill, now, priceChanges, seat, send, shelfBody, signInOn, suggestions, testName, variantRow,
} from './helpers.js';

// B1 Check the shelves and A3 Accept prices. Stage 2 "Helper", "Same item, two helpers" and
// "Price": a helper's new price does not reach the till before the owner accepts it.

let team: Team;
let second: Team['helper'];
let shelf: string;
let till: Seat;
let item: Product;

beforeAll(async () => {
  team = await makeTeam();
  second = await addStaff(team.owner, ['onboarding_helper'], new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString());
  shelf = (await addCategory(team.owner.client)).id;
  item = await addProduct(team.owner.client, { name: testName('Rafu'), price: 1200, categoryId: shelf, barcode: ean13() });
  const device = await makeTill(team.owner.client);
  till = await seat(team.owner.client, device);
});
afterAll(cleanUp);

async function product(id: string): Promise<Product> {
  const answer = await team.owner.client.get<Product>(`/products/${id}`);
  expect(answer.status).toBe(200);
  return answer.body;
}

describe('same item, two helpers', () => {
  it('the second helper sees who checked it first, and when', async () => {
    const thing = await addProduct(team.owner.client, { name: testName('Mbili'), price: 900, categoryId: shelf });
    const deviceTime = now(-60_000);
    const first = await checkShelf(team.helper.client, { categoryId: shelf, variantId: thing.variants[0]!.id, result: 'right', deviceTime });
    expect(first.checkedBefore).toBeNull();
    const again = await checkShelf(second.client, { categoryId: shelf, variantId: thing.variants[0]!.id, result: 'right' });
    expect(again.checkedBefore).toEqual({ byName: team.helper.fullName, at: deviceTime });
    // The same check sent again answers as it did the first time.
    const resent = await team.helper.client.post('/shelf-checks', { ...shelfBody({ categoryId: shelf, variantId: thing.variants[0]!.id, result: 'right', deviceTime }), id: first.id });
    expect(resent.body).toEqual({ checkedBefore: null });
    // A third check names the latest one before it.
    const third = await checkShelf(team.stockKeeper.client, { categoryId: shelf, variantId: thing.variants[0]!.id, result: 'right' });
    expect(third.checkedBefore?.byName).toBe(second.fullName);
  });

  it('two helpers adding the same new item by its barcode make one product, and the second sees the first', async () => {
    const code = ean13();
    const first = await checkShelf(team.helper.client, { categoryId: shelf, result: 'new', name: testName('Mpya'), barcode: code, seenPrice: 700 });
    expect(first.checkedBefore).toBeNull();
    const again = await checkShelf(second.client, { categoryId: shelf, result: 'new', name: testName('Mpya'), barcode: code, seenPrice: 800 });
    expect(again.checkedBefore?.byName).toBe(team.helper.fullName);
    const { rows } = await admin.query('select variant_id from barcode where code = $1', [code]);
    expect(rows).toHaveLength(1);
    const { rows: checks } = await admin.query('select variant_id from shelf_check where id = any($1)', [[first.id, again.id]]);
    expect(new Set(checks.map((one) => one.variant_id))).toEqual(new Set([rows[0].variant_id]));
  });

  it('the same check id sent at the same moment is kept once; by another person it is refused', async () => {
    const body = shelfBody({ categoryId: shelf, result: 'new', name: testName('Pamoja'), seenPrice: 300, barcode: ean13() });
    const answers = await Promise.all([1, 2, 3].map(() => team.helper.client.post('/shelf-checks', body)));
    expect(answers.map((one) => one.status)).toEqual([200, 200, 200]);
    const { rows } = await admin.query('select count(*)::int as n from product where name = $1', [body.name]);
    expect(rows[0].n).toBe(1);
    expect((await admin.query('select count(*)::int as n from price_suggestion where shelf_check_id = $1', [body.id])).rows[0].n).toBe(1);
    expectRefused(await second.client.post('/shelf-checks', body), 409, 'invalid');
  });

  it('the shelf summary lists what was checked, by whom, and what nobody found', async () => {
    const own = (await addCategory(team.owner.client)).id;
    const a = await addProduct(team.owner.client, { name: 'Test A rafu', categoryId: own });
    const b = await addProduct(team.owner.client, { name: 'Test B rafu', categoryId: own });
    await checkShelf(second.client, { categoryId: own, variantId: a.variants[0]!.id, result: 'right' });
    const answer = await team.helper.client.get<ShelfSummary>(`/shelf-checks?categoryId=${own}`);
    expect(answer.status).toBe(200);
    expect(answer.body.checked).toEqual([{ variantId: a.variants[0]!.id, byName: second.fullName, at: expect.any(String), result: 'right' }]);
    expect(answer.body.notFound).toEqual([{ variantId: b.variants[0]!.id, productName: 'Test B rafu' }]);
    expectRefused(await team.helper.client.get(`/shelf-checks?categoryId=${randomUUID()}`), 404, 'not_found');
  });

  it('refuses a check without what it needs', async () => {
    const v = item.variants[0]!.id;
    for (const body of [
      shelfBody({ categoryId: shelf, result: 'right' }),
      shelfBody({ categoryId: shelf, variantId: v, result: 'price_different' }),
      shelfBody({ categoryId: shelf, result: 'new', seenPrice: 100 }),
      shelfBody({ categoryId: shelf, result: 'new', name: 'Test' }),
      shelfBody({ categoryId: shelf, result: 'new', name: 'Test', seenPrice: 1.5 }),
      shelfBody({ categoryId: shelf, result: 'new', name: 'Test', seenPrice: -1 }),
      { ...shelfBody({ categoryId: shelf, variantId: v, result: 'right' }), result: 'missing' },
      shelfBody({ categoryId: randomUUID(), variantId: v, result: 'right' }),
    ]) {
      expectRefused(await team.helper.client.post('/shelf-checks', body), 400, 'invalid');
    }
    expectRefused(await team.helper.client.post('/shelf-checks', shelfBody({ categoryId: shelf, result: 'new', name: 'Test', seenPrice: 100, barcode: '12345' })), 400, 'barcode_invalid');
    expectRefused(await team.helper.client.post('/shelf-checks', shelfBody({ categoryId: shelf, variantId: randomUUID(), result: 'right' })), 404, 'not_found');
  });
});

describe('price: nothing a helper does changes a price', () => {
  it('price_different makes a suggestion and leaves the price; the till still sells at the old price', async () => {
    const before = await priceChanges(item.variants[0]!.id);
    const check = await checkShelf(team.helper.client, { categoryId: shelf, variantId: item.variants[0]!.id, result: 'price_different', seenPrice: 1500 });
    expect((await variantRow(item.variants[0]!.id)).price).toBe(1200);
    expect(await priceChanges(item.variants[0]!.id)).toEqual(before);
    const waiting = (await suggestions(team.owner.client)).filter((one) => one.variantId === item.variants[0]!.id);
    expect(waiting).toEqual([expect.objectContaining({
      productId: item.id, productName: item.name, oldPrice: 1200, newPrice: 1500, suggestedBy: team.helper.fullName,
    })]);
    // The till's copy and the sale both still have 1,200.
    expect((await product(item.id)).variants[0]!.price).toBe(1200);
    const sale = makeSale(till, { lines: [{ product: item }] });
    expect(sale.total).toBe(1200);
    expect((await send(till, sale)).status).toBe(200);
    const { rows } = await admin.query('select shelf_check_id from price_suggestion where shelf_check_id = $1', [check.id]);
    expect(rows).toHaveLength(1);
  });

  it('price_different at the price it already has makes no suggestion', async () => {
    const thing = await addProduct(team.owner.client, { name: testName('Sawa'), price: 400, categoryId: shelf });
    await checkShelf(team.helper.client, { categoryId: shelf, variantId: thing.variants[0]!.id, result: 'price_different', seenPrice: 400 });
    expect((await suggestions(team.owner.client)).filter((one) => one.variantId === thing.variants[0]!.id)).toEqual([]);
  });

  it('a new item a helper finds is needs_price with price 0 and cannot be sold before the owner accepts', async () => {
    const name = testName('Haijulikani');
    const code = ean13();
    await checkShelf(team.helper.client, { categoryId: shelf, result: 'new', name, barcode: code, seenPrice: 2500 });
    const { rows } = await admin.query('select p.id, p.status, v.id as variant_id, v.price from product p join variant v on v.product_id = p.id where p.name = $1', [name]);
    expect(rows).toEqual([expect.objectContaining({ status: 'needs_price', price: 0 })]);
    const found = await product(rows[0].id);
    expect(found.status).toBe('needs_price');
    // Sold at 0, or at the helper's price, it is refused, and nothing is kept.
    for (const unitPrice of [0, 2500]) {
      // A payment is at least 1 shilling, so the sale at 0 is paid 100 in cash with 100 change.
      const sale = makeSale(till, { lines: [{ product: found, unitPrice }], payments: [{ method: 'cash', amount: unitPrice || 100 }] });
      expectReason(await send(till, sale), 422, 'invalid', 'needs_price');
      expect((await admin.query('select from sale where id = $1', [sale.id])).rowCount).toBe(0);
    }
    const suggestion = (await suggestions(team.owner.client)).find((one) => one.variantId === rows[0].variant_id)!;
    expect(suggestion).toEqual(expect.objectContaining({ oldPrice: null, newPrice: 2500, suggestedBy: team.helper.fullName }));
    // The owner accepts: a price_change, and the product is ready and sells at 2,500.
    expect((await team.owner.client.post(`/price-suggestions/${suggestion.id}`, { decision: 'accept' })).status).toBe(204);
    expect(await variantRow(rows[0].variant_id)).toEqual({ price: 2500, cost: null, status: 'ready' });
    expect((await priceChanges(rows[0].variant_id)).at(-1)).toEqual(expect.objectContaining({ old_price: 0, new_price: 2500 }));
    const ready = await product(rows[0].id);
    const sale = makeSale(till, { lines: [{ product: ready }] });
    expect(sale.total).toBe(2500);
    const sold = await send(till, sale);
    expect(sold.status, JSON.stringify(sold.body)).toBe(200);
    expect((await suggestions(team.owner.client)).find((one) => one.id === suggestion.id)).toBeUndefined();
  });

  it('a product a helper adds by hand is needs_price at 0 with a suggestion; a helper may add no units', async () => {
    const answer = await team.helper.client.post<Product>('/products', { id: randomUUID(), name: testName('Ya msaidizi'), price: 3000, categoryId: shelf });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.status).toBe('needs_price');
    expect((await variantRow(answer.body.variants[0]!.id)).price).toBe(0);
    expect((await suggestions(team.owner.client)).find((one) => one.variantId === answer.body.variants[0]!.id)?.newPrice).toBe(3000);
    expectReason(await send(till, makeSale(till, { lines: [{ product: answer.body, unitPrice: 0 }], payments: [{ method: 'cash', amount: 100 }] })), 422, 'invalid', 'needs_price');
    const units = await team.helper.client.post('/products', {
      id: randomUUID(), name: testName('Katoni'), price: 100, units: [{ id: randomUUID(), name: 'Katoni', contains: 12, price: 10 }],
    });
    expectRefused(units, 403, 'not_allowed');
    // Nor change a price directly.
    expectRefused(await team.helper.client.post(`/variants/${item.variants[0]!.id}/price`, { price: 1 }), 403, 'not_allowed');
    // A known variant keeps its price in a product change (phase 3), so this is answered, and changes nothing.
    const changes = await priceChanges(item.variants[0]!.id);
    await team.helper.client.put(`/products/${item.id}`, { variants: [{ id: item.variants[0]!.id, optionValues: {}, price: 1 }] });
    expect(await priceChanges(item.variants[0]!.id)).toEqual(changes);
    expect((await variantRow(item.variants[0]!.id)).price).toBe(1200);
  });

  it('a new item found by someone who may change prices is added ready, at that price, with no suggestion', async () => {
    const name = testName('Ya meneja');
    await checkShelf(team.manager.client, { categoryId: shelf, result: 'new', name, seenPrice: 650 });
    const { rows } = await admin.query('select p.status, v.id, v.price from product p join variant v on v.product_id = p.id where p.name = $1', [name]);
    expect(rows).toEqual([expect.objectContaining({ status: 'ready', price: 650 })]);
    expect((await suggestions(team.owner.client)).find((one) => one.variantId === rows[0].id)).toBeUndefined();
    // A stock keeper may not change prices, so theirs waits too.
    const keeper = testName('Ya mtunza stoo');
    await checkShelf(team.stockKeeper.client, { categoryId: shelf, result: 'new', name: keeper, seenPrice: 650 });
    const { rows: theirs } = await admin.query('select p.status, v.price from product p join variant v on v.product_id = p.id where p.name = $1', [keeper]);
    expect(theirs).toEqual([{ status: 'needs_price', price: 0 }]);
  });
});

describe('price suggestions: the owner decides once', () => {
  it('accepting writes a price_change; refusing keeps the price; a decision again answers the same, the other one is refused', async () => {
    const a = await addProduct(team.owner.client, { name: testName('Kubali'), price: 1000, categoryId: shelf });
    const b = await addProduct(team.owner.client, { name: testName('Kataa'), price: 1000, categoryId: shelf });
    await checkShelf(team.helper.client, { categoryId: shelf, variantId: a.variants[0]!.id, result: 'price_different', seenPrice: 1100 });
    await checkShelf(team.helper.client, { categoryId: shelf, variantId: b.variants[0]!.id, result: 'price_different', seenPrice: 900 });
    const all = await suggestions(team.owner.client);
    const sa = all.find((one) => one.variantId === a.variants[0]!.id)!;
    const sb = all.find((one) => one.variantId === b.variants[0]!.id)!;
    const accepted = await Promise.all([1, 2].map(() => team.owner.client.post(`/price-suggestions/${sa.id}`, { decision: 'accept' })));
    expect(accepted.map((one) => one.status)).toEqual([204, 204]);
    expect((await variantRow(a.variants[0]!.id)).price).toBe(1100);
    expect((await priceChanges(a.variants[0]!.id)).filter((one) => one.new_price === 1100)).toHaveLength(1);
    expect((await team.owner.client.post(`/price-suggestions/${sb.id}`, { decision: 'refuse' })).status).toBe(204);
    expect((await variantRow(b.variants[0]!.id)).price).toBe(1000);
    expect(await priceChanges(b.variants[0]!.id)).toEqual([]);
    expectReason(await team.owner.client.post(`/price-suggestions/${sb.id}`, { decision: 'accept' }), 409, 'invalid', 'decided');
    expect((await variantRow(b.variants[0]!.id)).price).toBe(1000);
    expectRefused(await team.owner.client.post(`/price-suggestions/${sa.id}`, { decision: 'maybe' }), 400, 'invalid');
    expectRefused(await team.owner.client.post(`/price-suggestions/${randomUUID()}`, { decision: 'accept' }), 404, 'not_found');
    const left = await suggestions(team.owner.client);
    expect(left.find((one) => one.id === sa.id || one.id === sb.id)).toBeUndefined();
    const { rows } = await admin.query(`select count(*)::int as n from audit_event where action = 'price_suggestion_decided' and target_id = any($1)`, [[sa.id, sb.id]]);
    expect(rows[0].n).toBe(2);
  });

  it('only the owner sees and decides suggestions', async () => {
    await checkShelf(team.helper.client, { categoryId: shelf, variantId: item.variants[0]!.id, result: 'price_different', seenPrice: 1300 });
    const waiting = (await suggestions(team.owner.client)).find((one) => one.variantId === item.variants[0]!.id && one.newPrice === 1300)!;
    for (const who of [team.manager, team.stockKeeper, team.cashier, team.helper]) {
      expectRefused(await who.client.get('/price-suggestions'), 403, 'not_allowed');
      expectRefused(await who.client.post(`/price-suggestions/${waiting.id}`, { decision: 'accept' }), 403, 'not_allowed');
    }
    expect((await variantRow(item.variants[0]!.id)).price).toBe(1200);
  });

  it('a product with two variants is ready only when neither waits', async () => {
    const answer = await team.helper.client.post<Product>('/products', {
      id: randomUUID(), name: testName('Rangi'), categoryId: shelf,
      variants: [{ id: randomUUID(), optionValues: { Rangi: 'Nyekundu' }, price: 500 }, { id: randomUUID(), optionValues: { Rangi: 'Bluu' }, price: 600 }],
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const [red, blue] = answer.body.variants.map((one) => one.id);
    const all = await suggestions(team.owner.client);
    await team.owner.client.post(`/price-suggestions/${all.find((one) => one.variantId === red)!.id}`, { decision: 'accept' });
    expect((await variantRow(red!)).status).toBe('needs_price');
    await team.owner.client.post(`/price-suggestions/${all.find((one) => one.variantId === blue)!.id}`, { decision: 'accept' });
    expect(await variantRow(blue!)).toEqual({ price: 600, cost: null, status: 'ready' });
  });
});

describe('the helper', () => {
  it('cannot open Sell: no till, shift, sale, parked sale, approval or reference check', async () => {
    const helper = await signInOn(till.till.deviceId, team.helper);
    expectRefused(await helper.get('/tills'), 403, 'not_allowed');
    expectRefused(await helper.post('/tills/this-device', { deviceId: helper.deviceId }), 403, 'not_allowed');
    expectRefused(await helper.post('/shifts', { id: randomUUID(), tillId: till.till.till.id, openingCash: 0, deviceTime: now() }), 403, 'not_allowed');
    const sale = makeSale(till, { lines: [{ product: item }] });
    expect((await helper.post('/sales', sale)).status).toBe(403);
    expect((await admin.query('select from sale where id = $1', [sale.id])).rowCount).toBe(0);
    const parked = randomUUID();
    expectRefused(await helper.post('/parked-sales', { id: parked, tillId: till.till.till.id, name: 'Mama Test', lines: sale.lines, deviceTime: now() }), 403, 'not_allowed');
    expect((await admin.query('select from parked_sale where id = $1', [parked])).rowCount).toBe(0);
    expectRefused(await helper.post('/approvals', { action: 'discount_above_limit', saleId: sale.id, amount: 0, login: team.helper.email, password: team.helper.password }), 403, 'not_allowed');
    expectRefused(await helper.get('/payments/reference/QK12AB34'), 403, 'not_allowed');
    expectRefused(await helper.post('/device-key'), 403, 'not_allowed');
  });

  it('sees no cost and no profit, and no stock outside a shelf', async () => {
    await correct(team.manager.client, item.variants[0]!.id, 3);
    const page = await team.helper.client.get<ProductPage>('/products');
    expect(page.status).toBe(200);
    expect(hasCost(page.body)).toBe(false);
    expect(JSON.stringify(page.body)).not.toMatch(/stockOnHand|checkShelf|profit/i);
    const one = await team.helper.client.get<Product>(`/products/${item.id}`);
    expect(hasCost(one.body)).toBe(false);
    expect(one.body.variants[0]!.stockOnHand).toBeUndefined();
    expectRefused(await team.helper.client.get('/stock'), 403, 'not_allowed');
    expectRefused(await team.helper.client.get('/stock?since='), 403, 'not_allowed');
    expectRefused(await team.helper.client.get(`/stock/${item.variants[0]!.id}/movements`), 403, 'not_allowed');
    // Only the shelf named, and the whole of it.
    const shelfStock = await team.helper.client.get<StockPage>(`/stock?categoryId=${shelf}`);
    expect(shelfStock.status).toBe(200);
    expect(shelfStock.body.levels.find((one) => one.variantId === item.variants[0]!.id)).toBeDefined();
    const other = await addProduct(team.owner.client, { name: testName('Rafu nyingine') });
    expect(shelfStock.body.levels.find((one) => one.variantId === other.variants[0]!.id)).toBeUndefined();
    expect(hasCost(shelfStock.body)).toBe(false);
    expectRefused(await team.helper.client.get(`/stock?categoryId=${randomUUID()}`), 404, 'not_found');
    expectRefused(await team.helper.client.get('/stock?categoryId=hapana'), 400, 'invalid');
    expectRefused(await team.helper.client.get('/products/export.csv'), 403, 'not_allowed');
  });

  it('loses access on the end date: shelf checks, stock and products are refused', async () => {
    const leaving = await addStaff(team.owner, ['onboarding_helper'], new Date(Date.now() + 3600_000).toISOString());
    await checkShelf(leaving.client, { categoryId: shelf, variantId: item.variants[0]!.id, result: 'right' });
    await admin.query(`update membership set ends_at = now() - interval '1 second' where id = $1`, [leaving.membershipId]);
    const body = shelfBody({ categoryId: shelf, result: 'new', name: testName('Baada'), seenPrice: 10 });
    expect((await leaving.client.post('/shelf-checks', body)).status).toBe(403);
    expect((await admin.query('select from shelf_check where id = $1', [body.id])).rowCount).toBe(0);
    expect((await admin.query('select from product where name = $1', [body.name])).rowCount).toBe(0);
    expect((await leaving.client.get(`/shelf-checks?categoryId=${shelf}`)).status).toBe(403);
    expect((await leaving.client.get(`/stock?categoryId=${shelf}`)).status).toBe(403);
    expect((await leaving.client.get('/products')).status).toBe(403);
    expect((await leaving.client.post('/products', { id: randomUUID(), name: testName('Baada'), price: 1 })).status).toBe(403);
  });

  it('a cashier may not check shelves', async () => {
    expectRefused(await team.cashier.client.post('/shelf-checks', shelfBody({ categoryId: shelf, variantId: item.variants[0]!.id, result: 'right' })), 403, 'not_allowed');
    expectRefused(await team.cashier.client.get(`/shelf-checks?categoryId=${shelf}`), 403, 'not_allowed');
  });
});
