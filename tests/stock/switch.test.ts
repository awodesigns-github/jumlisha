import { randomUUID } from 'node:crypto';
import type { Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Person, type Seat, type Team, acceptCount, addCategory, addLines, addProduct, addStaff, admin, baseUrl, checkShelf, cleanUp, countLine,
  expectReason, expectRefused, importRows, makeSale, makeTeam, makeTill, now, openCount, registerOwner, seat, sell, send, shelfBody,
  signInOn, suggestions, switchList, testName,
} from './helpers.js';

// A3 The switch, practice numbers (decision 6), and Stage 2 "Role removed".

afterAll(cleanUp);

const start = (owner: Person) => owner.client.post('/switch/start');
const notReady = async (owner: Person) => {
  expectReason(await start(owner), 409, 'not_allowed', 'switch_not_ready');
  expect((await admin.query('select is_live from business where id = $1', [owner.me.current!.id])).rows[0].is_live).toBe(false);
};

describe('Start selling stays off until all five steps are done', () => {
  it('each step in turn; then is_live; then practice is refused', async () => {
    const owner = await registerOwner();
    const helper = await addStaff(owner, ['onboarding_helper'], new Date(Date.now() + 86_400_000).toISOString());
    const shelf = await addCategory(owner.client);
    const other = await addCategory(owner.client);
    const a = await addProduct(owner.client, { name: testName('Switch'), categoryId: shelf.id });
    const b = await addProduct(owner.client, { name: testName('Switch'), categoryId: other.id });

    expect(await switchList(owner.client)).toEqual({
      shelvesChecked: { done: false, checked: 0, total: 2 },
      pricesAccepted: { done: true, waiting: 0 },
      staffSignedIn: { done: true, signedIn: 2, total: 2 },
      practiceSaleMade: { done: false },
      stockCounted: { done: false },
      isLive: false,
    });
    await notReady(owner);

    // Shelves: one of two is not enough.
    await checkShelf(helper.client, { categoryId: shelf.id, variantId: a.variants[0]!.id, result: 'price_different', seenPrice: 2000 });
    expect((await switchList(owner.client)).shelvesChecked).toEqual({ done: false, checked: 1, total: 2 });
    await checkShelf(helper.client, { categoryId: other.id, variantId: b.variants[0]!.id, result: 'right' });
    expect((await switchList(owner.client)).shelvesChecked).toEqual({ done: true, checked: 2, total: 2 });
    // Prices: the helper's suggestion waits.
    expect((await switchList(owner.client)).pricesAccepted).toEqual({ done: false, waiting: 1 });
    await notReady(owner);
    const [waiting] = await suggestions(owner.client);
    expect((await owner.client.post(`/price-suggestions/${waiting!.id}`, { decision: 'refuse' })).status).toBe(204);
    expect((await switchList(owner.client)).pricesAccepted).toEqual({ done: true, waiting: 0 });
    // A new product a helper adds is needs_price, which also keeps prices open.
    const added = await helper.client.post<Product>('/products', { id: randomUUID(), name: testName('Bei'), price: 500, categoryId: shelf.id });
    expect(added.status).toBe(200);
    expect((await switchList(owner.client)).pricesAccepted.done).toBe(false);
    const forIt = (await suggestions(owner.client)).find((one) => one.variantId === added.body.variants[0]!.id)!;
    // Refusing it leaves the product waiting for a price, so prices are still not done.
    await owner.client.post(`/price-suggestions/${forIt.id}`, { decision: 'refuse' });
    expect((await switchList(owner.client)).pricesAccepted).toEqual({ done: false, waiting: 0 });
    await notReady(owner);
    expect((await owner.client.post(`/variants/${added.body.variants[0]!.id}/price`, { price: 500 })).status).toBe(200);
    expect((await switchList(owner.client)).pricesAccepted).toEqual({ done: true, waiting: 0 });

    // Practice sale.
    const till = await seat(owner.client, await makeTill(owner.client));
    await notReady(owner);
    await sell(till, { lines: [{ product: a }], isPractice: true });
    expect((await switchList(owner.client)).practiceSaleMade.done).toBe(true);
    await notReady(owner);

    // Stock counted: a count accepted after the last import. An open count is not enough.
    const count = await openCount(owner.client);
    await addLines(owner.client, count, [countLine(a.variants[0]!.id, 4)]);
    await notReady(owner);
    await acceptCount(owner.client, count);
    expect((await switchList(owner.client)).stockCounted.done).toBe(true);
    // A later import opens it again; a count after it closes it.
    await importRows(owner.client, [{ row: 1, name: testName('Baadaye'), price: '100' }]);
    expect((await switchList(owner.client)).stockCounted.done).toBe(false);
    // The import's product is on a shelf nobody checked: the default one.
    expect((await switchList(owner.client)).shelvesChecked.done).toBe(false);
    const fresh = await openCount(owner.client);
    await acceptCount(owner.client, fresh);
    const imported = (await admin.query(`select p.category_id, v.id from product p join variant v on v.product_id = p.id where p.business_id = $1 and p.import_id is not null`, [owner.me.current!.id])).rows[0];
    await notReady(owner);
    await checkShelf(owner.client, { categoryId: imported.category_id, variantId: imported.id, result: 'right' });

    const list = await switchList(owner.client);
    expect(list).toEqual({
      shelvesChecked: { done: true, checked: 3, total: 3 }, pricesAccepted: { done: true, waiting: 0 }, staffSignedIn: { done: true, signedIn: 2, total: 2 },
      practiceSaleMade: { done: true }, stockCounted: { done: true }, isLive: false,
    });
    expect((await start(owner)).status).toBe(204);
    expect((await switchList(owner.client)).isLive).toBe(true);
    expect((await start(owner)).status).toBe(204);
    const { rows } = await admin.query(`select count(*)::int as n from audit_event where business_id = $1 and action = 'went_live'`, [owner.me.current!.id]);
    expect(rows[0].n).toBe(1);

    // Live: practice is refused and nothing is kept; a real sale goes ahead.
    const practice = makeSale(till, { lines: [{ product: a }], isPractice: true });
    expectReason(await send(till, practice), 422, 'not_allowed', 'practice_after_live');
    expect((await admin.query('select from sale where id = $1', [practice.id])).rowCount).toBe(0);
    await sell(till, { lines: [{ product: a }] });
  });

  it('an undone import does not count as the last import', async () => {
    const owner = await registerOwner();
    const count = await openCount(owner.client);
    await acceptCount(owner.client, count);
    expect((await switchList(owner.client)).stockCounted.done).toBe(true);
    const batch = await importRows(owner.client, [{ row: 1, name: testName('Rudisha'), price: '100' }]);
    expect((await switchList(owner.client)).stockCounted.done).toBe(false);
    expect((await owner.client.post(`/imports/${batch.batchId}/undo`)).status).toBe(204);
    expect((await switchList(owner.client)).stockCounted.done).toBe(true);
  });

  it('a business with no products has no shelves checked', async () => {
    const owner = await registerOwner();
    expect((await switchList(owner.client)).shelvesChecked).toEqual({ done: false, checked: 0, total: 0 });
  });

  it('only the owner may see or press the switch', async () => {
    const team = await makeTeam();
    for (const who of [team.manager, team.stockKeeper, team.cashier, team.helper]) {
      expectRefused(await who.client.get('/switch'), 403, 'not_allowed');
      expectRefused(await who.client.post('/switch/start'), 403, 'not_allowed');
    }
    expect((await fetch(`${baseUrl()}/api/switch`)).status).toBe(401);
  });
});

describe('practice sales have their own numbers', () => {
  let team: Team;
  let till: Seat;
  let item: Product;
  beforeAll(async () => {
    team = await makeTeam();
    item = await addProduct(team.owner.client, { name: testName('Mazoezi'), price: 300 });
    till = await seat(team.manager.client, await makeTill(team.manager.client));
  });

  it('P1 after real sale 5, then the next real sale is 6; numbers are unique per till and kind', async () => {
    for (let number = 1; number <= 5; number++) await sell(till, { lines: [{ product: item }], number });
    await sell(till, { lines: [{ product: item }], number: 1, isPractice: true });
    await sell(till, { lines: [{ product: item }], number: 6 });
    await sell(till, { lines: [{ product: item }], number: 2, isPractice: true });
    // P1 again, and real 6 again, by other sales: refused.
    expectReason(await send(till, makeSale(till, { lines: [{ product: item }], number: 1, isPractice: true })), 409, 'invalid', 'number_used');
    expectReason(await send(till, makeSale(till, { lines: [{ product: item }], number: 6 })), 409, 'invalid', 'number_used');
    // The same sale sent again is the same answer, not a clash.
    const again = makeSale(till, { lines: [{ product: item }], number: 3, isPractice: true });
    expect((await send(till, again)).status).toBe(200);
    expect((await send(till, again)).body).toEqual({ saved: again.id, flagged: false });
    // A real sale sent as practice with the same id is another sale: refused.
    expectReason(await send(till, { ...again, isPractice: false, number: 7 }), 409, 'invalid', 'id_used');
    const { rows } = await admin.query(
      'select number, is_practice from sale where till_id = $1 order by is_practice, number',
      [till.till.till.id],
    );
    expect(rows.map((one) => `${one.is_practice ? 'P' : ''}${one.number}`)).toEqual(['1', '2', '3', '4', '5', '6', 'P1', 'P2', 'P3']);
  });

  it('another till has its own P1 and its own 1', async () => {
    const other = await seat(team.owner.client, await makeTill(team.owner.client));
    await sell(other, { lines: [{ product: item }], number: 1, isPractice: true });
    await sell(other, { lines: [{ product: item }], number: 1 });
  });

  it('practice sales make no stock movements and do not count as a real sale', async () => {
    const { rows } = await admin.query(
      `select count(*)::int as n from stock_movement m join sale_line l on l.id = m.source_id join sale s on s.id = l.sale_id where s.is_practice and s.business_id = $1`,
      [team.owner.me.current!.id],
    );
    expect(rows[0].n).toBe(0);
  });
});

describe('role removed: stops working on a connected device within 5 seconds', () => {
  let team: Team;
  let item: Product;
  let shelf: string;
  beforeAll(async () => {
    team = await makeTeam();
    shelf = (await addCategory(team.owner.client)).id;
    item = await addProduct(team.owner.client, { name: testName('Ondoa'), price: 300, categoryId: shelf });
  });

  async function remove(member: { membershipId: string }) {
    const answer = await team.owner.client.put(`/people/${member.membershipId}/roles`, { roles: [] });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return Date.now();
  }

  it('a cashier at a till: the next sale, made after the change, is refused', async () => {
    const device = await makeTill(team.manager.client);
    const cashier = await signInOn(team.manager.client.deviceId, team.cashier);
    const till = await seat(cashier, device);
    await sell(till, { lines: [{ product: item }] });
    const removedAt = await remove(team.cashier);
    const sale = makeSale(till, { lines: [{ product: item }] });
    const answer = await send(till, sale);
    expect(Date.now() - removedAt).toBeLessThan(5000);
    expectReason(answer, 422, 'not_allowed', 'role_removed');
    expect((await admin.query('select from sale where id = $1', [sale.id])).rowCount).toBe(0);
    expect((await cashier.get('/products')).status).toBe(403);
  });

  it('a stock keeper counting: the next line and the next delivery are refused', async () => {
    const count = await openCount(team.stockKeeper.client);
    await addLines(team.stockKeeper.client, count, [countLine(item.variants[0]!.id, 1)]);
    const removedAt = await remove(team.stockKeeper);
    const answer = await team.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(item.variants[0]!.id, 9, now())]);
    expect(Date.now() - removedAt).toBeLessThan(5000);
    expect(answer.status).toBe(403);
    expect((await team.stockKeeper.client.post(`/counts/${count}/accept`)).status).toBe(403);
    expect((await admin.query('select counted from count_line where count_id = $1', [count])).rows).toEqual([{ counted: 1 }]);
  });

  it('a helper checking shelves: the next check is refused, and so is reading the shelf', async () => {
    await checkShelf(team.helper.client, { categoryId: shelf, variantId: item.variants[0]!.id, result: 'right' });
    const removedAt = await remove(team.helper);
    const body = shelfBody({ categoryId: shelf, result: 'new', name: testName('Baada'), seenPrice: 10 });
    const answer = await team.helper.client.post('/shelf-checks', body);
    expect(Date.now() - removedAt).toBeLessThan(5000);
    expect(answer.status).toBe(403);
    expect((await admin.query('select from shelf_check where id = $1', [body.id])).rowCount).toBe(0);
    expect((await team.helper.client.get(`/stock?categoryId=${shelf}`)).status).toBe(403);
  });

  it('a manager made a cashier may no longer import or receive with cost', async () => {
    const changed = await team.owner.client.put(`/people/${team.manager.membershipId}/roles`, { roles: ['cashier'] });
    expect(changed.status).toBe(200);
    expectRefused(await team.manager.client.post('/imports', { id: randomUUID(), fileName: 'a.csv', mapping: {}, rows: [] }), 403, 'not_allowed');
    expectRefused(await team.manager.client.post('/deliveries', { id: randomUUID(), supplierName: null, deviceTime: now(), lines: [{ id: randomUUID(), variantId: item.variants[0]!.id, unitId: null, quantity: 1, unitCost: 1 }] }), 403, 'not_allowed');
  });
});
