import { randomUUID } from 'node:crypto';
import type { ImportResult, Me, Product } from '@jumlisha/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Client, type Seat, type Team, addCategory, addLines, addProduct, admin, cleanUp, correctionBody, countLine, deliveryBody, ean13,
  expectReason, expectRefused, heldStock, importRows, makeSale, makeTeam, makeTill, now, openCount, registerOwner, seat, sell, send,
  shelfBody, suggestions, switchList, testName, variantRow,
} from './helpers.js';

// The decisions of the phase 4 security review (docs/phases/phase-4.md, migration 017).

const MAX = 10_000_000;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

let team: Team;
let till: Seat;
let item: Product;

beforeAll(async () => {
  team = await makeTeam();
  item = await addProduct(team.owner.client, { name: testName('Ukaguzi'), price: 1000, units: [{ id: randomUUID(), name: 'Katoni', contains: 24, price: 23_000 }] });
  till = await seat(team.owner.client, await makeTill(team.owner.client));
});
afterAll(cleanUp);

/** A product the helper adds: it waits for its price. */
async function helpersProduct(variants?: { optionValues: Record<string, string>; price: number }[]): Promise<Product> {
  const answer = await team.helper.client.post<Product>('/products', {
    id: randomUUID(), name: testName('Ya msaidizi'),
    ...(variants ? { variants: variants.map((one) => ({ id: randomUUID(), ...one })) } : { price: 900 }),
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  expect(answer.body.status).toBe('needs_price');
  return answer.body;
}

async function fresh(id: string): Promise<Product> {
  const answer = await team.owner.client.get<Product>(`/products/${id}`);
  expect(answer.status).toBe(200);
  return answer.body;
}

describe('opening stock needs the right to change stock', () => {
  it("a helper may open only a product they added that has no stock yet; never the owner's", async () => {
    const owners = await addProduct(team.owner.client, { name: testName('Ya mwenye') });
    expectRefused(await team.helper.client.post('/stock/corrections', correctionBody(owners.variants[0]!.id, 5, 'opening')), 403, 'not_allowed');
    expect(await heldStock(owners.variants[0]!.id)).toBe(0);
    const own = await helpersProduct();
    const body = correctionBody(own.variants[0]!.id, 5, 'opening');
    expect((await team.helper.client.post('/stock/corrections', body)).status).toBe(204);
    // The same one sent again is the same answer.
    expect((await team.helper.client.post('/stock/corrections', body)).status).toBe(204);
    expect(await heldStock(own.variants[0]!.id)).toBe(5);
    // Once it has stock, the helper may give no more, by any reason.
    expectRefused(await team.helper.client.post('/stock/corrections', correctionBody(own.variants[0]!.id, 3, 'opening')), 403, 'not_allowed');
    expectRefused(await team.helper.client.post('/stock/corrections', correctionBody(own.variants[0]!.id, 3, 'correction')), 403, 'not_allowed');
    // Their own product that someone else gave stock: refused too.
    const other = await helpersProduct();
    expect((await team.stockKeeper.client.post('/stock/corrections', correctionBody(other.variants[0]!.id, 1, 'correction'))).status).toBe(204);
    expectRefused(await team.helper.client.post('/stock/corrections', correctionBody(other.variants[0]!.id, 4, 'opening')), 403, 'not_allowed');
    expect(await heldStock(other.variants[0]!.id)).toBe(1);
    // A cashier never.
    const third = await addProduct(team.owner.client);
    expectRefused(await team.cashier.client.post('/stock/corrections', correctionBody(third.variants[0]!.id, 1, 'opening')), 403, 'not_allowed');
    // A stock keeper opens any product.
    expect((await team.stockKeeper.client.post('/stock/corrections', correctionBody(third.variants[0]!.id, 7, 'opening'))).status).toBe(204);
  });
});

describe('caps of 10,000,000 base units', () => {
  it('corrections, deliveries, count lines and import stock', async () => {
    const v = item.variants[0]!.id;
    const carton = item.variants[0]!.units[0]!.id;
    const before = await heldStock(v);
    for (const quantity of [MAX + 1, -(MAX + 1), 2 ** 31]) {
      expectRefused(await team.manager.client.post('/stock/corrections', correctionBody(v, quantity, 'correction')), 400, 'invalid');
    }
    expect((await team.manager.client.post('/stock/corrections', correctionBody(v, MAX, 'correction'))).status).toBe(204);
    expect((await team.manager.client.post('/stock/corrections', correctionBody(v, -MAX, 'correction'))).status).toBe(204);
    expectRefused(await team.manager.client.post('/deliveries', deliveryBody([{ variantId: v, quantity: MAX + 1 }])), 400, 'invalid');
    // 416,667 cartons of 24 are 10,000,008 pieces.
    expectRefused(await team.manager.client.post('/deliveries', deliveryBody([{ variantId: v, unitId: carton, quantity: 416_667 }])), 400, 'invalid');
    expect((await team.manager.client.post('/deliveries', deliveryBody([{ variantId: v, unitId: carton, quantity: 416_666 }]))).status).toBe(204);
    expect(await heldStock(v)).toBe(before + 416_666 * 24);
    const count = await openCount(team.stockKeeper.client);
    expectRefused(await team.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(v, MAX + 1)]), 400, 'invalid');
    await addLines(team.stockKeeper.client, count, [countLine(v, MAX)]);
    const result = await importRows(team.owner.client, [
      { row: 1, name: testName('Kikomo'), price: '1', stock: '10,000,001' },
      { row: 2, name: testName('Kikomo'), price: '1', stock: '10,000,000' },
    ]);
    expect(result.waiting.map((one) => [one.row, one.problem])).toEqual([[1, 'stock_not_whole']]);
    const { rows } = await admin.query(`select quantity from stock_movement where source_id = $1 and reason = 'import'`, [result.batchId]);
    expect(rows).toEqual([{ quantity: MAX }]);
  });
});

describe('each variant waits for its own price', () => {
  it('pricing one does not make another sellable; a sale of a waiting variant is refused needs_price', async () => {
    const both = await helpersProduct([{ optionValues: { Rangi: 'Nyekundu' }, price: 500 }, { optionValues: { Rangi: 'Bluu' }, price: 600 }]);
    const [red, blue] = both.variants;
    expect((await team.owner.client.post(`/variants/${red!.id}/price`, { price: 500 })).status).toBe(200);
    let product = await fresh(both.id);
    expect(product.status).toBe('needs_price');
    expect(await variantRow(blue!.id)).toEqual({ price: 0, cost: null, status: 'needs_price' });
    const pay = { payments: [{ method: 'cash' as const, amount: 1000 }] };
    expectReason(await send(till, makeSale(till, { lines: [{ product, variantIndex: 1, unitPrice: 0 }], ...pay })), 422, 'invalid', 'needs_price');
    expectReason(await send(till, makeSale(till, { lines: [{ product, variantIndex: 1, unitPrice: 600 }], ...pay })), 422, 'invalid', 'needs_price');
    // The suggestion of the other one, accepted: now both are sold.
    const waiting = (await suggestions(team.owner.client)).find((one) => one.variantId === blue!.id)!;
    expect((await team.owner.client.post(`/price-suggestions/${waiting.id}`, { decision: 'accept' })).status).toBe(204);
    product = await fresh(both.id);
    expect(product.status).toBe('ready');
    await sell(till, { lines: [{ product, variantIndex: 0 }, { product, variantIndex: 1 }] });
  });

  it('refusing a suggestion leaves its variant waiting and unsold', async () => {
    const one = await helpersProduct();
    const waiting = (await suggestions(team.owner.client)).find((s) => s.variantId === one.variants[0]!.id)!;
    expect((await team.owner.client.post(`/price-suggestions/${waiting.id}`, { decision: 'refuse' })).status).toBe(204);
    expect((await variantRow(one.variants[0]!.id)).status).toBe('needs_price');
    expectReason(await send(till, makeSale(till, { lines: [{ product: one, unitPrice: 0 }], payments: [{ method: 'cash', amount: 100 }] })), 422, 'invalid', 'needs_price');
  });
});

describe('device times for stock records', () => {
  const far: [string, number][] = [['25 hours ahead', 25 * HOUR], ['16 days behind', -16 * DAY]];
  const near: [string, number][] = [['23 hours ahead', 23 * HOUR], ['14 days behind', -14 * DAY]];

  it.each(far)('%s are refused device_time for corrections, deliveries, counts, count lines and shelf checks; nothing is kept', async (_label, offset) => {
    const v = item.variants[0]!.id;
    const before = await heldStock(v);
    const when = now(offset);
    const correction = correctionBody(v, 1, 'correction', { deviceTime: when });
    expectReason(await team.manager.client.post('/stock/corrections', correction), 422, 'invalid', 'device_time');
    const delivery = deliveryBody([{ variantId: v, quantity: 1 }], { deviceTime: when });
    expectReason(await team.manager.client.post('/deliveries', delivery), 422, 'invalid', 'device_time');
    const countId = randomUUID();
    expectReason(await team.manager.client.post('/counts', { id: countId, categoryId: null, deviceTime: when }), 422, 'invalid', 'device_time');
    const count = await openCount(team.stockKeeper.client);
    expectReason(await team.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(v, 3, when)]), 422, 'invalid', 'device_time');
    const check = shelfBody({ categoryId: item.categoryId, variantId: v, result: 'right', deviceTime: when });
    expectReason(await team.helper.client.post('/shelf-checks', check), 422, 'invalid', 'device_time');
    expect(await heldStock(v)).toBe(before);
    for (const [table, id] of [['delivery', delivery.id], ['stock_count', countId], ['shelf_check', check.id], ['stock_movement', correction.id]] as const) {
      expect([table, (await admin.query(`select from ${table} where id = $1`, [id])).rowCount]).toEqual([table, 0]);
    }
    expect((await admin.query('select from count_line where count_id = $1', [count])).rowCount).toBe(0);
  });

  it.each(near)('%s are accepted', async (_label, offset) => {
    const v = item.variants[0]!.id;
    const when = now(offset);
    expect((await team.manager.client.post('/stock/corrections', correctionBody(v, 1, 'correction', { deviceTime: when }))).status).toBe(204);
    expect((await team.manager.client.post('/deliveries', deliveryBody([{ variantId: v, quantity: 1 }], { deviceTime: when }))).status).toBe(204);
    expect((await team.manager.client.post('/counts', { id: randomUUID(), categoryId: null, deviceTime: when })).status).toBe(204);
    expect((await team.helper.client.post('/shelf-checks', shelfBody({ categoryId: item.categoryId, variantId: v, result: 'right', deviceTime: when }))).status).toBe(200);
  });

  it('a count line more than 10 minutes before its count was opened is refused; 9 minutes before is accepted', async () => {
    const v = item.variants[0]!.id;
    const opened = Date.now() - 2 * HOUR;
    const id = randomUUID();
    expect((await team.stockKeeper.client.post('/counts', { id, categoryId: null, deviceTime: new Date(opened).toISOString() })).status).toBe(204);
    const early = countLine(v, 2, new Date(opened - 11 * 60 * 1000).toISOString());
    expectReason(await team.stockKeeper.client.post(`/counts/${id}/lines`, [early]), 422, 'invalid', 'device_time');
    expect((await admin.query('select from count_line where count_id = $1', [id])).rowCount).toBe(0);
    await addLines(team.stockKeeper.client, id, [countLine(v, 2, new Date(opened - 9 * 60 * 1000).toISOString())]);
  });

  it('offline sales still keep their old dates: a sale made 30 days ago is kept', async () => {
    const sale = { ...makeSale(till, { lines: [{ product: item }] }), deviceTime: now(-30 * DAY) };
    const answer = await send(till, sale);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const { rows } = await admin.query('select device_time from sale where id = $1', [sale.id]);
    expect(rows[0].device_time.toISOString()).toBe(sale.deviceTime);
  });
});

describe('undo is refused once anything changed after the import', () => {
  const changes: [string, (owner: Client, product: Product) => Promise<void>][] = [
    ['a barcode added later', async (owner, p) => {
      expect((await owner.post(`/products/${p.id}/barcodes`, { code: ean13(), variantId: p.variants[0]!.id })).status).toBe(200);
    }],
    ['a rename', async (owner, p) => void expect((await owner.put(`/products/${p.id}`, { name: testName('Jina jipya') })).status).toBe(200)],
    ['a move to another shelf', async (owner, p) => {
      const shelf = await addCategory(owner);
      expect((await owner.put(`/products/${p.id}`, { categoryId: shelf.id })).status).toBe(200);
    }],
    ['a variant changed', async (owner, p) => {
      const answer = await owner.put(`/products/${p.id}`, {
        variants: [{ id: p.variants[0]!.id, optionValues: { Ukubwa: 'Kubwa' } }, { id: randomUUID(), optionValues: { Ukubwa: 'Ndogo' }, price: 50 }],
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    }],
    ['a unit added', async (owner, p) => {
      const answer = await owner.put(`/products/${p.id}`, { units: [{ id: randomUUID(), name: 'Katoni', contains: 12, price: 1000 }] });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    }],
  ];

  it.each(changes)('after %s', async (_label, change) => {
    const owner = await registerOwner();
    const result = await importRows(owner.client, [{ row: 1, name: testName('Tendua'), price: '100', barcode: ean13() }]);
    const id = (await admin.query('select id from product where import_id = $1', [result.batchId])).rows[0].id;
    const product = (await owner.client.get<Product>(`/products/${id}`)).body;
    await change(owner.client, product);
    expectReason(await owner.client.post(`/imports/${result.batchId}/undo`), 409, 'not_allowed', 'in_use');
    expect((await admin.query('select from product where id = $1', [id])).rowCount).toBe(1);
  });

  it('with nothing changed, undo still works', async () => {
    const owner = await registerOwner();
    const result = await importRows(owner.client, [{ row: 1, name: testName('Tendua'), price: '100', barcode: ean13(), stock: '3' }]);
    expect((await owner.client.post(`/imports/${result.batchId}/undo`)).status).toBe(204);
    expect((await admin.query('select from product where import_id = $1', [result.batchId])).rowCount).toBe(0);
  });
});

describe('a helper changes only a product they added that still waits for its price', () => {
  it("the owner's product: no rename, no variant renamed or retired", async () => {
    const owners = await addProduct(team.owner.client, {
      name: testName('Ya mwenye'), price: undefined, variants: [{ id: randomUUID(), optionValues: { Size: 'S' }, price: 100 }, { id: randomUUID(), optionValues: { Size: 'M' }, price: 200 }],
    });
    const [s, m] = owners.variants;
    for (const body of [
      { name: testName('Jipya') },
      { variants: [{ id: s!.id, optionValues: { Size: 'XS' } }, { id: m!.id, optionValues: m!.optionValues }] },
      { variants: [{ id: s!.id, optionValues: s!.optionValues }] },
      { lowAt: 2 },
    ]) {
      expectRefused(await team.helper.client.put(`/products/${owners.id}`, body), 403, 'not_allowed');
    }
    const now = await fresh(owners.id);
    expect(now.name).toBe(owners.name);
    expect(now.variants.map((one) => one.optionValues)).toEqual([{ Size: 'S' }, { Size: 'M' }]);
  });

  it('their own product once priced: no rename, no variant renamed or retired', async () => {
    const own = await helpersProduct([{ optionValues: { Size: 'S' }, price: 100 }, { optionValues: { Size: 'M' }, price: 200 }]);
    for (const variant of own.variants) expect((await team.owner.client.post(`/variants/${variant.id}/price`, { price: 150 })).status).toBe(200);
    expect((await fresh(own.id)).status).toBe('ready');
    const [s, m] = own.variants;
    for (const body of [
      { name: testName('Jipya') },
      { variants: [{ id: s!.id, optionValues: { Size: 'XS' } }, { id: m!.id, optionValues: m!.optionValues }] },
      { variants: [{ id: s!.id, optionValues: s!.optionValues }] },
    ]) {
      expectRefused(await team.helper.client.put(`/products/${own.id}`, body), 403, 'not_allowed');
    }
    expect((await fresh(own.id)).variants).toHaveLength(2);
  });

  it('their own product, one variant priced and one waiting: the priced one is not theirs to retire', async () => {
    const own = await helpersProduct([{ optionValues: { Size: 'S' }, price: 100 }, { optionValues: { Size: 'M' }, price: 200 }]);
    const [s, m] = own.variants;
    expect((await team.owner.client.post(`/variants/${s!.id}/price`, { price: 150 })).status).toBe(200);
    const retired = await team.helper.client.put(`/products/${own.id}`, { variants: [{ id: m!.id, optionValues: m!.optionValues }] });
    expectRefused(retired, 403, 'not_allowed');
    expect((await fresh(own.id)).variants.map((one) => one.id)).toEqual([s!.id, m!.id]);
  });

  it('their own waiting product: a rename is allowed', async () => {
    const own = await helpersProduct();
    const name = testName('Sahihi');
    const answer = await team.helper.client.put<Product>(`/products/${own.id}`, { name });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.name).toBe(name);
  });
});

describe('the app database user changes only the product columns it needs', () => {
  it('not import_id, business_id, created_by or base_unit', async () => {
    const other = await registerOwner();
    const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
    try {
      const attempt = async (set: string, values: unknown[]) => {
        await app.query('begin');
        try {
          await app.query(`select set_config('app.business_id', $1, true)`, [team.owner.me.current!.id]);
          await app.query(`update product set ${set} where id = $1`, [item.id, ...values]);
          return 'done';
        } catch (error) {
          return (error as Error).message;
        } finally {
          await app.query('rollback');
        }
      };
      expect(await attempt('import_id = $2', [randomUUID()])).toMatch(/permission denied/);
      expect(await attempt('import_id = null', [])).toMatch(/permission denied/);
      expect(await attempt('business_id = $2', [other.me.current!.id])).toMatch(/permission denied/);
      expect(await attempt('created_by = $2', [team.helper.me.person.id])).toMatch(/permission denied/);
      expect(await attempt(`base_unit = 'gram'`, [])).toMatch(/permission denied/);
      // What it needs still works, so the refusals mean something.
      expect(await attempt(`name = 'Test Jina'`, [])).toBe('done');
    } finally {
      await app.end();
    }
    const { rows } = await admin.query('select business_id, import_id, base_unit from product where id = $1', [item.id]);
    expect(rows).toEqual([{ business_id: team.owner.me.current!.id, import_id: null, base_unit: 'piece' }]);
  });
});

describe('the switch, the helper end date, and the waiting rows', () => {
  it("staff signed in counts sign-ins to this business only", async () => {
    const shop = await registerOwner();
    const elsewhere = await registerOwner();
    // A member of the shop who has signed in only to their own business.
    await admin.query(
      `insert into membership (id, business_id, person_id, roles, status) values ($1, $2, $3, '{cashier}', 'active')`,
      [randomUUID(), shop.me.current!.id, elsewhere.me.person.id],
    );
    expect((await switchList(shop.client)).staffSignedIn).toEqual({ done: false, signedIn: 1, total: 2 });
  });

  it('GET /api/me gives endsAt for a helper, and null for everyone else', async () => {
    const { rows } = await admin.query('select ends_at from membership where id = $1', [team.helper.membershipId]);
    const helper = await team.helper.client.get<Me>('/me');
    expect(helper.body.current!.endsAt).toBe(rows[0].ends_at.toISOString());
    for (const who of [team.owner, team.manager, team.cashier, team.stockKeeper]) {
      expect((await who.client.get<Me>('/me')).body.current!.endsAt).toBeNull();
    }
  });

  it('GET /api/imports/:id/waiting: the waiting rows for a manager and the owner; 403 for others; 404 for another business', async () => {
    const result = await importRows(team.owner.client, [
      { row: 1, name: testName('Subiri'), price: '1' }, { row: 2, name: '', price: '1' }, { row: 3, name: testName('Subiri'), price: '1.5' },
    ]);
    for (const who of [team.owner, team.manager]) {
      const answer = await who.client.get<ImportResult['waiting']>(`/imports/${result.batchId}/waiting`);
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual(result.waiting);
      expect(answer.body.map((one) => [one.row, one.problem])).toEqual([[2, 'name_missing'], [3, 'price_not_whole']]);
    }
    for (const who of [team.stockKeeper, team.cashier, team.helper]) {
      expectRefused(await who.client.get(`/imports/${result.batchId}/waiting`), 403, 'not_allowed');
    }
    const other = await registerOwner();
    expectRefused(await other.client.get(`/imports/${result.batchId}/waiting`), 404, 'not_found');
    expectRefused(await team.owner.client.get(`/imports/${randomUUID()}/waiting`), 404, 'not_found');
  });
});

