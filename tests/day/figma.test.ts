import { randomUUID } from 'node:crypto';
import type { Product, SaleDetail, SaleForReturn, StockSummary, Today } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Person, type Seat, type Team, acceptCount, addLines, addProduct, addStock, admin, approve, cleanUp, correct, countLine, download,
  expectAnswer, expectRefusedSale, giveBack, makeReturn, makeSale, makeTeam, makeTill, openCount, outOf, registerOwner, seat, sell, send, signInOn,
  stored,
} from './helpers.js';

// The fields drawn in Figma (phase-5.md, last section; migration 020): the mobile money network,
// why a discount was given, why a count found a difference, stock by reason, best and slow sellers,
// marking attention items as seen, and downloading one file alone.

let team: Team;
let businessId: string;
let owner: Seat;
let cashier: Seat;
let water: Product;

beforeAll(async () => {
  team = await makeTeam();
  businessId = team.owner.me.current!.id;
  const till = await makeTill(team.owner.client);
  owner = await seat(team.owner.client, till);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
  water = await addProduct(team.owner.client, { name: 'Test Maji Figma', price: 2_500, cost: 1_800, isCounted: true });
  await addStock(businessId, water, 200);
});
afterAll(cleanUp);

const mm = (amount: number, provider?: unknown): never => ({ id: randomUUID(), method: 'mobile_money' as const, amount, reference: `QK${randomUUID().slice(0, 8)}`, ...(provider === undefined ? {} : { provider }) }) as never;

describe('Payment.provider', () => {
  test('kept with mobile money; missing is accepted; on another method or unknown it is refused', async () => {
    const sale = makeSale(cashier, { lines: [{ product: water }] });
    const kept = { ...sale, payments: [mm(2_500, 'mpesa')] };
    expect((await send(cashier, kept)).status).toBe(200);
    expect((await stored(kept.id)).payments.map((one) => one.provider)).toEqual(['mpesa']);
    const missing = { ...makeSale(cashier, { lines: [{ product: water }] }), payments: [mm(2_500)] };
    expect((await send(cashier, missing)).status).toBe(200);
    expect((await stored(missing.id)).payments.map((one) => one.provider)).toEqual([null]);
    for (const provider of ['mixx', 'airtel_money', 'halopesa', 'other']) {
      const one = { ...makeSale(cashier, { lines: [{ product: water }] }), payments: [mm(2_500, provider)] };
      expect((await send(cashier, one)).status).toBe(200);
    }
    for (const payments of [
      [mm(2_500, 'vodacom')], [mm(2_500, 'MPESA')], [mm(2_500, 1)],
      [{ id: randomUUID(), method: 'cash', amount: 2_500, reference: null, provider: 'mpesa' }],
      [{ id: randomUUID(), method: 'card', amount: 2_500, reference: 'Test-card-2', provider: 'mpesa' }],
    ]) {
      const sale2 = { ...makeSale(cashier, { lines: [{ product: water }] }), payments };
      expectAnswer(await send(cashier, sale2 as never), 400, { code: 'invalid' });
      expect((await stored(sale2.id)).sale).toEqual([]);
    }
    const detail = await team.owner.client.get<SaleDetail>(`/sales/${kept.id}`);
    expect(detail.body.payments.map((one) => one.provider)).toEqual(['mpesa']);
  });
});

describe('discountReason and discountNote', () => {
  test('kept with the discount; a discount with no reason is accepted and not flagged', async () => {
    const sale = { ...makeSale(owner, { lines: [{ product: water, quantity: 2 }], saleDiscount: 500 }), discountReason: 'regular_customer' as const };
    expect(await send(owner, sale)).toMatchObject({ status: 200, body: { flagged: false } });
    expect((await stored(sale.id)).sale[0]).toMatchObject({ discount_reason: 'regular_customer', discount_note: null });
    const other = { ...makeSale(owner, { lines: [{ product: water, discount: 100 }] }), discountReason: 'other' as const, discountNote: 'Test: bottle dented' };
    expect((await send(owner, other)).status).toBe(200);
    expect((await stored(other.id)).sale[0]).toMatchObject({ discount_reason: 'other', discount_note: 'Test: bottle dented' });
    const none = makeSale(owner, { lines: [{ product: water }], saleDiscount: 100 });
    expect(await send(owner, none)).toMatchObject({ status: 200, body: { flagged: false } });
    expect((await stored(none.id)).sale[0]).toMatchObject({ discount_reason: null, discount_note: null, flags: [] });
  });

  test('a reason without a discount, other without a note, or a note without other is refused discount_reason', async () => {
    const cases = [
      { ...makeSale(owner, { lines: [{ product: water }] }), discountReason: 'bulk' },
      { ...makeSale(owner, { lines: [{ product: water }], saleDiscount: 100 }), discountReason: 'other' },
      { ...makeSale(owner, { lines: [{ product: water }], saleDiscount: 100 }), discountReason: 'other', discountNote: '' },
      { ...makeSale(owner, { lines: [{ product: water }], saleDiscount: 100 }), discountReason: 'bulk', discountNote: 'Test: why' },
      { ...makeSale(owner, { lines: [{ product: water }], saleDiscount: 100 }), discountNote: 'Test: why' },
    ];
    for (const sale of cases) {
      expectRefusedSale(await send(owner, sale as never), 422, 'invalid', 'discount_reason');
      expect((await stored(sale.id)).sale).toEqual([]);
    }
    const unknown = { ...makeSale(owner, { lines: [{ product: water }], saleDiscount: 100 }), discountReason: 'friend' };
    expectAnswer(await send(owner, unknown as never), 400, { code: 'invalid' });
    const long = { ...makeSale(owner, { lines: [{ product: water }], saleDiscount: 100 }), discountReason: 'other', discountNote: 'x'.repeat(201) };
    expectAnswer(await send(owner, long as never), 400, { code: 'invalid' });
  });
});

describe('count reasons', () => {
  let counter: Person;
  let a: Product;
  let b: Product;
  let countId: string;

  beforeAll(async () => {
    counter = await registerOwner();
    a = await addProduct(counter.client, { price: 1_000, isCounted: true });
    b = await addProduct(counter.client, { price: 1_000, isCounted: true });
    await correct(counter.client, a.variants[0]!.id, 10, 'opening');
    await correct(counter.client, b.variants[0]!.id, 5, 'opening');
    countId = await openCount(counter.client);
    // a: 10 expected, 8 counted. b: 5 and 5.
    await addLines(counter.client, countId, [countLine(a.variants[0]!.id, 8), countLine(b.variants[0]!.id, 5)]);
  });

  const reasons = (lines: unknown[]) => counter.client.post(`/counts/${countId}/reasons`, { lines });

  test('only after the count is accepted', async () => {
    expectAnswer(await reasons([{ variantId: a.variants[0]!.id, reason: 'stolen', note: null }]), 409, { code: 'invalid', reason: 'count_not_accepted' });
    expectAnswer(await counter.client.post(`/counts/${randomUUID()}/reasons`, { lines: [{ variantId: a.variants[0]!.id, reason: 'stolen' }] }), 404, { code: 'not_found' });
    const result = await acceptCount(counter.client, countId);
    expect(result.lines.find((one) => one.variantId === a.variants[0]!.id)).toMatchObject({ difference: -2 });
  });

  test('only for lines with a difference, once; the same again is fine, another is refused', async () => {
    expectAnswer(await reasons([{ variantId: b.variants[0]!.id, reason: 'damaged', note: null }]), 422, { code: 'invalid', reason: 'no_difference' });
    expectAnswer(await reasons([{ variantId: randomUUID(), reason: 'damaged', note: null }]), 422, { code: 'invalid', reason: 'no_difference' });
    for (const bad of [[{ variantId: a.variants[0]!.id, reason: 'other', note: null }], [{ variantId: a.variants[0]!.id, reason: 'lost' }], [], [
      { variantId: a.variants[0]!.id, reason: 'stolen' }, { variantId: a.variants[0]!.id, reason: 'stolen' },
    ]]) {
      expectAnswer(await reasons(bad), 400, { code: 'invalid' });
    }
    expect((await admin.query('select from count_reason where business_id = $1', [counter.me.current!.id])).rowCount).toBe(0);
    expectAnswer(await reasons([{ variantId: a.variants[0]!.id, reason: 'other', note: 'Test: two broke' }]), 204);
    expectAnswer(await reasons([{ variantId: a.variants[0]!.id, reason: 'other', note: 'Test: two broke' }]), 204);
    expectAnswer(await reasons([{ variantId: a.variants[0]!.id, reason: 'stolen', note: null }]), 409, { code: 'invalid', reason: 'reason_given' });
    expectAnswer(await reasons([{ variantId: a.variants[0]!.id, reason: 'other', note: 'Test: changed' }]), 409, { code: 'invalid', reason: 'reason_given' });
    const kept = await admin.query('select reason, note, given_by from count_reason where business_id = $1', [counter.me.current!.id]);
    expect(kept.rows).toEqual([{ reason: 'other', note: 'Test: two broke', given_by: counter.me.person.id }]);
  });

  test('rights: a stock keeper, manager or owner; not a cashier or helper', async () => {
    for (const [person, allowed] of [[team.cashier, false], [team.helper, false], [team.stockKeeper, true], [team.manager, true]] as const) {
      const client = person === team.cashier ? cashier.client : person.client;
      const answer = await client.post(`/counts/${randomUUID()}/reasons`, { lines: [{ variantId: randomUUID(), reason: 'stolen', note: null }] });
      if (allowed) expect(answer.status).toBe(404);
      else expectAnswer(answer, 403, { code: 'not_allowed' });
    }
    expect((await new Client().post(`/counts/${countId}/reasons`, { lines: [] })).status).toBe(401);
  });
});

describe('stock summary', () => {
  test('sums per reason over the days asked, 30 by default', async () => {
    const item = await addProduct(team.owner.client, { price: 1_000, isCounted: true });
    const variantId = item.variants[0]!.id;
    await correct(team.owner.client, variantId, 20, 'correction');
    await correct(team.owner.client, variantId, -2, 'damage');
    await sell(owner, { lines: [{ product: item, quantity: 3 }] });
    await sell(owner, { lines: [{ product: item }] });
    // An old delivery, 40 days ago, written with the admin user.
    await admin.query(
      `insert into stock_movement (id, business_id, branch_id, variant_id, quantity, reason, device_time, created_at)
       values ($1, $2, (select id from branch where business_id = $2 limit 1), $3, 7, 'delivery', now() - interval '40 days', now() - interval '40 days')`,
      [randomUUID(), businessId, variantId],
    );
    const summary = await team.owner.client.get<StockSummary>(`/stock/${variantId}/summary`);
    expect(summary.body).toEqual({ variantId, days: 30, byReason: [{ reason: 'correction', quantity: 20 }, { reason: 'damage', quantity: -2 }, { reason: 'sale', quantity: -4 }] });
    const long = await team.owner.client.get<StockSummary>(`/stock/${variantId}/summary?days=60`);
    expect(long.body.byReason).toContainEqual({ reason: 'delivery', quantity: 7 });
    expect((await team.owner.client.get<StockSummary>(`/stock/${variantId}/summary?days=365`)).status).toBe(200);
    for (const days of ['0', '366', '-1', '1.5', 'abc', '1000']) expect((await team.owner.client.get(`/stock/${variantId}/summary?days=${days}`)).status).toBe(400);
    expect((await team.owner.client.get(`/stock/${randomUUID()}/summary`)).status).toBe(404);
    // see_stock: a cashier, stock keeper and manager may; a helper not.
    for (const client of [cashier.client, team.stockKeeper.client, team.manager.client]) expect((await client.get(`/stock/${variantId}/summary`)).status).toBe(200);
    expectAnswer(await team.helper.client.get(`/stock/${variantId}/summary`), 403, { code: 'not_allowed' });
  });
});

describe('what may still go back by each method', () => {
  test('SaleForReturn.payments and SaleDetail.refundable: cash less change, refunded by method', async () => {
    const sale = await sell(owner, {
      lines: [{ product: water, quantity: 4 }],
      payments: [{ method: 'mobile_money', amount: 6_000, reference: `QK${randomUUID().slice(0, 8)}` }, { method: 'cash', amount: 5_000 }],
    });
    const before = await team.owner.client.get<SaleForReturn[]>(`/sales/find?tillNumber=${owner.till.till.number}&saleNumber=${sale.number}`);
    expect(before.body[0]!.payments).toEqual([{ method: 'cash', paid: 4_000, refunded: 0 }, { method: 'mobile_money', paid: 6_000, refunded: 0 }]);
    const ret = makeReturn(owner, { sale, lines: [{ index: 0, quantity: 1 }], refunds: [{ method: 'cash', amount: 2_500 }] });
    ret.approvals = [await approve(owner, ret.id, 'refund', team.owner, outOf(ret))];
    await giveBack(owner, ret, true);
    const after = await team.owner.client.get<SaleForReturn[]>(`/sales/find?tillNumber=${owner.till.till.number}&saleNumber=${sale.number}`);
    expect(after.body[0]!.payments).toEqual([{ method: 'cash', paid: 4_000, refunded: 2_500 }, { method: 'mobile_money', paid: 6_000, refunded: 0 }]);
    const detail = await team.manager.client.get<SaleDetail>(`/sales/${sale.id}`);
    expect(detail.body.refundable).toEqual(after.body[0]!.payments);
    expect(detail.body.payments.map((one) => `${one.method} ${one.amount}`).sort()).toEqual(['cash 5000', 'mobile_money 6000']);
  });
});

describe('Today: selling most and not moving', () => {
  test('the five best sellers by money today, practice left out, quantity in base units', async () => {
    const shop = await registerOwner();
    const at = await seat(shop.client, await makeTill(shop.client));
    const products: Product[] = [];
    for (const [i, price] of [1_000, 2_000, 3_000, 4_000, 5_000, 6_000].entries()) {
      products.push(await addProduct(shop.client, { name: `Test Bora ${i}`, price, isCounted: true }));
    }
    const unitId = randomUUID();
    const crate = await addProduct(shop.client, { name: 'Test Soda', price: 500, isCounted: true, units: [{ id: unitId, name: 'Crate', contains: 24, price: 11_000 }] });
    for (const one of [...products, crate]) await addStock(shop.me.current!.id, one, 500);
    for (const one of products) await sell(at, { lines: [{ product: one }] });
    // Two crates and three bottles: 22,000 + 1,500 = 23,500, and 51 bottles.
    await sell(at, { lines: [{ product: crate, unitId, quantity: 2 }, { product: crate, quantity: 3 }] });
    // A big practice sale of the cheapest, which must not count.
    await sell(at, { lines: [{ product: products[0]!, quantity: 100 }], isPractice: true });
    const today = await shop.client.get<Today>('/today');
    expect(today.body.sellingMost).toEqual([
      { productId: crate.id, name: 'Test Soda', quantity: 51, total: 23_500 },
      ...[5, 4, 3, 2].map((i) => ({ productId: products[i]!.id, name: `Test Bora ${i}`, quantity: 1, total: (i + 1) * 1_000 })),
    ]);
  });

  test('counted ready products with stock and no sale in 30 days, never sold first, at most 10', async () => {
    const shop = await registerOwner();
    const at = await seat(shop.client, await makeTill(shop.client));
    const make = (name: string, more: Parameters<typeof addProduct>[1] = {}) => addProduct(shop.client, { name, price: 1_000, isCounted: true, ...more });
    const old = await make('Test Zamani');
    const recent = await make('Test Leo');
    // No stock: never listed.
    await make('Test Tupu');
    const uncounted = await make('Test Hesabu', { isCounted: false });
    const never: Product[] = [];
    for (let i = 0; i < 10; i++) never.push(await make(`Test Never ${String(i).padStart(2, '0')}`));
    for (const one of [old, recent, uncounted, ...never]) await addStock(shop.me.current!.id, one, 5);
    const oldSale = await sell(at, { lines: [{ product: old }] });
    await admin.query(`update sale set device_time = now() - interval '40 days' where id = $1`, [oldSale.id]);
    await sell(at, { lines: [{ product: recent }] });
    // A practice sale today does not make it moving.
    await sell(at, { lines: [{ product: never[0]! }], isPractice: true });
    const today = await shop.client.get<Today>('/today');
    const list = today.body.notMoving;
    expect(list).toHaveLength(10);
    // Never sold first, by name; the one sold 40 days ago would come after them and is cut by the limit.
    expect(list.map((one) => one.name)).toEqual(never.map((one) => one.name));
    expect(list.every((one) => one.lastSoldAt === null && one.onHand === 5)).toBe(true);
    const names = list.map((one) => one.name);
    for (const left of ['Test Leo', 'Test Tupu', 'Test Hesabu']) expect(names).not.toContain(left);
    expect(list.find((one) => one.productId === old.id)).toBeUndefined();
    // Five of them sell today: then the old one shows, last, with its last sale.
    for (const one of never.slice(0, 5)) await sell(at, { lines: [{ product: one }] });
    const fewer = await shop.client.get<Today>('/today');
    const oldRow = fewer.body.notMoving.find((one) => one.productId === old.id);
    expect(oldRow).toMatchObject({ name: 'Test Zamani', onHand: 4 });
    expect(new Date(oldRow!.lastSoldAt!).getTime()).toBeLessThan(Date.now() - 39 * 24 * 3600 * 1000);
    expect(fewer.body.notMoving.at(-1)!.productId).toBe(old.id);
  });
});

describe('attention seen', () => {
  test('owner and managers mark an item once, audited; it leaves Today and comes back with includeSeen=true', async () => {
    const sale = await sell(owner, { lines: [{ product: water }] });
    const ret = makeReturn(owner, { sale, lines: [{ index: 0, quantity: 1 }] });
    ret.approvals = [await approve(owner, ret.id, 'refund', team.owner, outOf(ret))];
    await giveBack(owner, ret, true);
    const itemId = `own_refund:${ret.id}`;
    const listed = await team.manager.client.get<Today>('/today');
    expect(listed.body.needsAttention.find((one) => one.id === itemId)).toMatchObject({ seen: null });

    for (const client of [cashier.client, team.stockKeeper.client, team.helper.client]) {
      expectAnswer(await client.post(`/attention/${itemId}/seen`), 403, { code: 'not_allowed' });
    }
    for (const bad of ['own_refund:nope', `made_up:${ret.id}`, 'x', `own_refund:${ret.id}:more`]) {
      expect((await team.manager.client.post(`/attention/${encodeURIComponent(bad)}/seen`)).status).toBe(400);
    }
    expectAnswer(await team.manager.client.post(`/attention/${itemId}/seen`), 204);
    expectAnswer(await team.owner.client.post(`/attention/${itemId}/seen`), 204);
    const rows = await admin.query('select seen_by from attention_seen where item_id = $1', [itemId]);
    expect(rows.rows).toEqual([{ seen_by: team.manager.me.person.id }]);
    const audit = await admin.query(`select created_by, after from audit_event where action = 'attention_seen' and business_id = $1`, [businessId]);
    expect(audit.rows).toEqual([{ created_by: team.manager.me.person.id, after: { itemId } }]);

    const after = await team.owner.client.get<Today>('/today');
    expect(after.body.needsAttention.map((one) => one.id)).not.toContain(itemId);
    const all = await team.owner.client.get<Today>('/today?includeSeen=true');
    const seen = all.body.needsAttention.find((one) => one.id === itemId)!;
    expect(seen.seen).toMatchObject({ byName: team.manager.me.person.fullName });
    expect(Number.isNaN(new Date(seen.seen!.at).getTime())).toBe(false);
    // An item the business does not have, or another business's, is not found and nothing is kept.
    expectAnswer(await team.owner.client.post(`/attention/own_refund:${randomUUID()}/seen`), 404, { code: 'not_found' });
    const other = await registerOwner();
    expectAnswer(await other.client.post(`/attention/${itemId}/seen`), 404, { code: 'not_found' });
    expect((await admin.query('select from attention_seen where seen_by = $1', [other.me.person.id])).rowCount).toBe(0);
  });
});

describe('one file of the download', () => {
  test('owner only, audited, unknown file 404, safe text', async () => {
    await addProduct(team.owner.client, { name: '=cmd|"/c calc"!A1', price: 500 });
    for (const file of ['products', 'stock', 'sales', 'sale-lines', 'payments', 'returns', 'shifts', 'cash-movements', 'people']) {
      const answer = await download(team.owner.client, `/export/${file}.csv`);
      expect([file, answer.status]).toEqual([file, 200]);
      expect(answer.headers.get('content-type')).toMatch(/^text\/csv/);
      expect(answer.headers.get('cache-control')).toBe('no-store');
      expect(answer.headers.get('content-disposition')).toBe(`attachment; filename="${file}.csv"`);
      const text = answer.bytes.toString('utf8');
      expect(text).not.toMatch(/(^|,)([=+@]|-[^0-9])/m);
      expect(text.toLowerCase()).not.toMatch(/password|_hash|token|key_cipher/);
    }
    const products = (await download(team.owner.client, '/export/products.csv')).bytes.toString('utf8');
    expect(products).toContain(`"'=cmd|""/c calc""!A1"`);
    // The same rows as in the zip.
    const zip = await download(team.owner.client, '/export.zip');
    expect(zip.status).toBe(200);
    for (const bad of ['nope.csv', 'products', 'products.xlsx', 'sale_lines.csv', '..%2Fpeople.csv', 'PRODUCTS.csv']) {
      expectAnswer(await team.owner.client.get(`/export/${bad}`), 404, { code: 'not_found' });
    }
    for (const client of [team.manager.client, cashier.client, team.stockKeeper.client, team.helper.client]) {
      expect((await download(client, '/export/people.csv')).status).toBe(403);
    }
    expect((await download(null, '/export/people.csv')).status).toBe(401);
    const audit = await admin.query(`select after from audit_event where action = 'data_downloaded' and business_id = $1 and after->>'what' = 'people'`, [businessId]);
    expect(audit.rows.length).toBeGreaterThanOrEqual(1);
    expect(audit.rows[0].after.rows).toBeGreaterThanOrEqual(5);
  });
});

describe('business B cannot reach A through the new addresses', () => {
  test('summary, count reasons, attention, single files, refundable and Today lists', async () => {
    const b = await registerOwner('Test Duka B');
    const sale = await sell(owner, { lines: [{ product: water }] });
    expectAnswer(await b.client.get(`/stock/${water.variants[0]!.id}/summary`), 404, { code: 'not_found' });
    const countA = (await admin.query('select id from stock_count where business_id = $1 limit 1', [businessId])).rows[0]?.id ?? randomUUID();
    expectAnswer(await b.client.post(`/counts/${countA}/reasons`, { lines: [{ variantId: water.variants[0]!.id, reason: 'stolen', note: null }] }), 404, { code: 'not_found' });
    expectAnswer(await b.client.get(`/sales/${sale.id}`), 404, { code: 'not_found' });
    // B cannot mark A's item: it is not found there, and A still sees it.
    const ret = makeReturn(owner, { sale, lines: [{ index: 0, quantity: 1 }] });
    ret.approvals = [await approve(owner, ret.id, 'refund', team.owner, outOf(ret))];
    await giveBack(owner, ret, true);
    expectAnswer(await b.client.post(`/attention/own_refund:${ret.id}/seen`), 404, { code: 'not_found' });
    expect((await admin.query('select from attention_seen where item_id = $1', [`own_refund:${ret.id}`])).rowCount).toBe(0);
    expect((await team.owner.client.get<Today>('/today')).body.needsAttention.map((one) => one.id)).toContain(`own_refund:${ret.id}`);
    for (const file of ['products', 'sales', 'payments', 'people']) {
      const text = (await download(b.client, `/export/${file}.csv`)).bytes.toString('utf8');
      expect(text).not.toContain(sale.id);
      expect(text).not.toContain('Test Maji Figma');
      expect(text).not.toContain(team.owner.email);
    }
    const today = await b.client.get<Today>('/today');
    expect(today.body.sellingMost).toEqual([]);
    expect(today.body.notMoving).toEqual([]);
  });
});
