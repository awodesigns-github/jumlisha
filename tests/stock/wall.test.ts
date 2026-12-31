import { randomUUID } from 'node:crypto';
import type { ImportBatch, PriceSuggestion, Product, StockPage } from '@jumlisha/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Team, SESSION_COOKIE, acceptCount, addCategory, addLines, addProduct, admin, baseUrl, checkShelf, cleanUp, correctionBody, countLine,
  deliveryBody, ean13, expectReason, expectRefused, heldStock, importBody, importRows, makeTeam, now, openCount, receive, shelfBody,
  suggestions, switchList, testName,
} from './helpers.js';

// Business A and business B: B reaches nothing of A through any address of phase 4, and the
// database itself shows B none of A's rows.

let a: Team;
let b: Team;
let item: Product;
let shelf: string;
let count: string;
let batch: string;
let waitingBatch: string;
let suggestion: PriceSuggestion;
let delivery: string;
let check: string;
let code: string;

beforeAll(async () => {
  a = await makeTeam();
  b = await makeTeam();
  shelf = (await addCategory(a.owner.client)).id;
  code = ean13();
  item = await addProduct(a.owner.client, { name: testName('Siri ya A'), price: 1000, categoryId: shelf, barcode: code });
  await receive(a.stockKeeper.client, [{ variantId: item.variants[0]!.id, quantity: 10, unitCost: 600 }]);
  delivery = (await admin.query('select id from delivery where business_id = $1', [a.owner.me.current!.id])).rows[0].id;
  count = await openCount(a.stockKeeper.client, shelf);
  await addLines(a.stockKeeper.client, count, [countLine(item.variants[0]!.id, 10)]);
  batch = (await importRows(a.owner.client, [{ row: 1, name: testName('Siri ya A'), price: '100', stock: '3' }])).batchId;
  waitingBatch = (await importRows(a.owner.client, [{ row: 1, name: '', price: '100' }])).batchId;
  check = (await checkShelf(a.helper.client, { categoryId: shelf, variantId: item.variants[0]!.id, result: 'price_different', seenPrice: 1200 })).id;
  suggestion = (await suggestions(a.owner.client))[0]!;
});
afterAll(cleanUp);

const v = () => item.variants[0]!.id;

describe("B cannot reach A's stock", () => {
  it("reading: A's shelf, A's variant movements, and A's levels in B's pages", async () => {
    // For people who may see stock an unknown shelf is answered with no levels; for a helper, 404.
    const owners = await b.owner.client.get<StockPage>(`/stock?categoryId=${shelf}`);
    expect(owners.status).toBe(200);
    expect(owners.body.levels).toEqual([]);
    expect(owners.body.businessId).toBe(b.owner.me.current!.id);
    expectRefused(await b.helper.client.get(`/stock?categoryId=${shelf}`), 404, 'not_found');
    expectRefused(await b.owner.client.get(`/stock/${v()}/movements`), 404, 'not_found');
    const page = await b.owner.client.get<StockPage>('/stock');
    expect(page.body.businessId).toBe(b.owner.me.current!.id);
    expect(JSON.stringify(page.body)).not.toContain(v());
    expectRefused(await b.helper.client.get(`/shelf-checks?categoryId=${shelf}`), 404, 'not_found');
  });

  it("changing: deliveries, corrections and openings of A's variant, and A's delivery id", async () => {
    const before = await heldStock(v());
    expectReason(await b.stockKeeper.client.post('/deliveries', deliveryBody([{ variantId: v(), quantity: 5, unitCost: 1 }])), 422, 'invalid', 'unknown_item');
    for (const reason of ['damage', 'correction', 'opening'] as const) {
      expectRefused(await b.manager.client.post('/stock/corrections', correctionBody(v(), reason === 'damage' ? -1 : 1, reason)), 404, 'not_found');
    }
    // A's delivery id with B's own item: refused, nothing added to either.
    const own = await addProduct(b.owner.client, { name: testName('Ya B') });
    expectRefused(await b.stockKeeper.client.post('/deliveries', { ...deliveryBody([{ variantId: own.variants[0]!.id, quantity: 1 }]), id: delivery }), 409, 'invalid');
    expect(await heldStock(own.variants[0]!.id)).toBe(0);
    expect(await heldStock(v())).toBe(before);
    expect((await admin.query('select cost from variant where id = $1', [v()])).rows[0].cost).toBe(600);
  });

  it("counts: A's count cannot be filled, accepted or reopened; A's variant cannot be counted in B's", async () => {
    expectRefused(await b.stockKeeper.client.post(`/counts/${count}/lines`, [countLine(v(), 0)]), 404, 'not_found');
    expectRefused(await b.stockKeeper.client.post(`/counts/${count}/accept`), 404, 'not_found');
    expectRefused(await b.stockKeeper.client.post('/counts', { id: count, categoryId: null, deviceTime: now() }), 409, 'invalid');
    expectRefused(await b.stockKeeper.client.post('/counts', { id: randomUUID(), categoryId: shelf, deviceTime: now() }), 400, 'invalid');
    const mine = await openCount(b.stockKeeper.client);
    expectReason(await b.stockKeeper.client.post(`/counts/${mine}/lines`, [countLine(v(), 0)]), 422, 'invalid', 'unknown_item');
    expect(await acceptCount(b.stockKeeper.client, mine)).toEqual({ id: mine, lines: [] });
    expect((await admin.query('select counted, accepted_at from count_line l join stock_count c on c.id = l.count_id where c.id = $1', [count])).rows)
      .toEqual([{ counted: 10, accepted_at: null }]);
  });

  it("imports: A's batches are not listed, fixed, undone or reused, and A's codes are free in B", async () => {
    const list = await b.owner.client.get<ImportBatch[]>('/imports');
    expect(list.body.map((one) => one.id)).not.toContain(batch);
    expectRefused(await b.owner.client.post(`/imports/${waitingBatch}/rows/1`, { row: 1, name: testName('B'), price: '1' }), 404, 'not_found');
    expectRefused(await b.owner.client.post(`/imports/${batch}/undo`), 404, 'not_found');
    expectRefused(await b.owner.client.post('/imports', importBody([{ row: 1, name: testName('B'), price: '1' }], batch)), 409, 'invalid');
    expect((await admin.query('select undone_at from import_batch where id = $1', [batch])).rows[0].undone_at).toBeNull();
    expect((await admin.query('select problem from import_row where batch_id = $1', [waitingBatch])).rows).toEqual([{ problem: 'name_missing' }]);
    // A's barcode is not "in use" for B, and is not told about.
    const mine = await importRows(b.owner.client, [{ row: 1, name: testName('B code'), price: '100', barcode: code }]);
    expect(mine.added).toBe(1);
  });

  it("the download of B has nothing of A", async () => {
    const response = await fetch(`${baseUrl()}/api/products/export.csv`, { headers: { cookie: `${SESSION_COOKIE}=${b.owner.client.cookie}`, 'x-forwarded-for': b.owner.client.address } });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain('Siri ya A');
  });

  it("shelf checks: A's variant, A's shelf and A's check id", async () => {
    expectRefused(await b.helper.client.post('/shelf-checks', shelfBody({ categoryId: shelf, variantId: v(), result: 'right' })), 400, 'invalid');
    const own = (await addCategory(b.owner.client)).id;
    expectRefused(await b.helper.client.post('/shelf-checks', shelfBody({ categoryId: own, variantId: v(), result: 'price_different', seenPrice: 1 })), 404, 'not_found');
    expectRefused(await b.helper.client.post('/shelf-checks', { ...shelfBody({ categoryId: own, result: 'new', name: testName('B'), seenPrice: 1 }), id: check }), 409, 'invalid');
    // A's barcode, found new in B, is a new product of B, not A's.
    const found = await checkShelf(b.helper.client, { categoryId: own, result: 'new', name: testName('B mpya'), barcode: code, seenPrice: 5 });
    expect(found.checkedBefore).toBeNull();
    const { rows } = await admin.query('select business_id from barcode where code = $1 order by business_id', [code]);
    expect(rows.map((one) => one.business_id).sort()).toEqual([a.owner.me.current!.id, b.owner.me.current!.id].sort());
    expect((await admin.query('select count(*)::int as n from shelf_check where variant_id = $1', [v()])).rows[0].n).toBe(1);
  });

  it("prices: A's suggestions are not listed or decided in B, and the switch of B counts only B", async () => {
    expect((await suggestions(b.owner.client)).map((one) => one.id)).not.toContain(suggestion.id);
    expectRefused(await b.owner.client.post(`/price-suggestions/${suggestion.id}`, { decision: 'accept' }), 404, 'not_found');
    expect((await admin.query('select decision from price_suggestion where id = $1', [suggestion.id])).rows[0].decision).toBeNull();
    expect((await admin.query('select price from variant where id = $1', [v()])).rows[0].price).toBe(1000);
    const list = await switchList(b.owner.client);
    expect(list.pricesAccepted.waiting).toBe((await admin.query('select from price_suggestion where business_id = $1 and decision is null', [b.owner.me.current!.id])).rowCount);
  });
});

describe('the database shows B none of A', () => {
  it('in every phase 4 table, for the app database user', async () => {
    const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
    try {
      await app.query('begin');
      await app.query(`select set_config('app.business_id', $1, true)`, [b.owner.me.current!.id]);
      for (const table of ['delivery', 'delivery_line', 'stock_count', 'count_line', 'import_batch', 'import_row', 'shelf_check', 'price_suggestion', 'stock_movement']) {
        const { rows } = await app.query<{ others: number }>(`select count(*)::int as others from ${table} where business_id <> $1`, [b.owner.me.current!.id]);
        expect([table, rows[0]!.others]).toEqual([table, 0]);
      }
      // Undo of A's import, called with B set, finds nothing.
      const { rows } = await app.query('select import_undo($1, $2) as outcome', [batch, b.owner.me.person.id]);
      expect(rows[0].outcome).toBe('not_found');
      // B cannot write a row into A.
      await expect(app.query(
        `insert into shelf_check (id, business_id, category_id, variant_id, result, checked_by, device_time) values ($1, $2, $3, $4, 'right', $5, now())`,
        [randomUUID(), a.owner.me.current!.id, shelf, v(), b.helper.me.person.id],
      )).rejects.toThrow();
      await app.query('rollback');
      // With no business set, nothing at all.
      await app.query('begin');
      for (const table of ['delivery', 'stock_count', 'import_batch', 'shelf_check', 'price_suggestion']) {
        const { rows: none } = await app.query<{ n: number }>(`select count(*)::int as n from ${table}`);
        expect([table, none[0]!.n]).toEqual([table, 0]);
      }
      await expect(app.query('select import_undo($1, $2)', [batch, a.owner.me.person.id])).rejects.toThrow(/no business/);
      await app.query('rollback');
    } finally {
      await app.end();
    }
    expect((await admin.query('select undone_at from import_batch where id = $1', [batch])).rows[0].undone_at).toBeNull();
  });
});
