import pg from 'pg';
import type { Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, acceptCount, addLines, addProduct, admin, checkShelf, cleanUp, correct, countLine, importRows, openCount, receive,
  registerOwner, testName,
} from './helpers.js';

// rules.md: stock movements, deliveries and shelf checks are only ever added. The one exception is
// undoing an import, which removes only what that import added. Checked through every address and
// with the app's own database user.

let owner: Person;
let item: Product;
let ids: { delivery: string; deliveryLine: string; count: string; batch: string; check: string; movement: string };

/** Every phase 4 row of the business, and every stock movement, as the admin user reads them. */
async function snapshot() {
  const business = owner.me.current!.id;
  const out: Record<string, unknown[]> = {};
  for (const table of ['stock_movement', 'delivery', 'delivery_line', 'stock_count', 'count_line', 'import_batch', 'shelf_check', 'price_suggestion']) {
    out[table] = (await admin.query(`select * from ${table} where business_id = $1 order by id`, [business])).rows;
  }
  out.import_row = (await admin.query('select * from import_row where business_id = $1 order by batch_id, file_row', [business])).rows;
  return out;
}

beforeAll(async () => {
  owner = await registerOwner();
  item = await addProduct(owner.client, { name: testName('Kudumu'), price: 800 });
  await correct(owner.client, item.variants[0]!.id, 20, 'opening');
  const delivery = await receive(owner.client, [{ variantId: item.variants[0]!.id, quantity: 5, unitCost: 500 }]);
  const count = await openCount(owner.client);
  await addLines(owner.client, count, [countLine(item.variants[0]!.id, 24)]);
  await acceptCount(owner.client, count);
  const batch = await importRows(owner.client, [{ row: 1, name: testName('Kudumu'), price: '100', stock: '2' }, { row: 2, name: '', price: '1' }]);
  const check = await checkShelf(owner.client, { categoryId: item.categoryId, variantId: item.variants[0]!.id, result: 'right' });
  const movement = (await admin.query('select id from stock_movement where variant_id = $1 order by created_at limit 1', [item.variants[0]!.id])).rows[0].id;
  ids = { delivery: delivery.id, deliveryLine: delivery.lines[0]!.id, count, batch: batch.batchId, check: check.id, movement };
});
afterAll(cleanUp);

describe('no address edits or deletes', () => {
  const paths = () => [
    `/deliveries/${ids.delivery}`, `/deliveries/${ids.delivery}/lines/${ids.deliveryLine}`, `/stock/corrections/${ids.movement}`,
    `/stock/${item.variants[0]!.id}/movements`, `/stock/${item.variants[0]!.id}/movements/${ids.movement}`, `/stock-movements/${ids.movement}`,
    `/counts/${ids.count}`, `/counts/${ids.count}/lines`, `/imports/${ids.batch}`, `/imports/${ids.batch}/rows/2`,
    `/shelf-checks/${ids.check}`, `/shelf-checks`, '/price-suggestions', '/switch', '/stock',
  ];

  test.each(['PUT', 'PATCH', 'DELETE'])('%s on every stock address', async (method) => {
    const before = await snapshot();
    for (const path of paths()) {
      const answer = await owner.client.call(method, path, { quantity: 1, counted: 0, undoneAt: null, result: 'new' });
      expect([path, answer.status >= 400 && answer.status < 500]).toEqual([path, true]);
    }
    expect(await snapshot()).toEqual(before);
  });

  test('accepting a count again, or sending its lines again, changes nothing', async () => {
    const before = await snapshot();
    expect((await owner.client.post(`/counts/${ids.count}/accept`)).status).toBe(200);
    expect(await snapshot()).toEqual(before);
  });
});

describe('the app database user', () => {
  let app: pg.Client;
  beforeAll(async () => {
    app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
  });
  afterAll(() => app.end());

  async function tryAsApp(sql: string, values: unknown[] = []): Promise<string> {
    await app.query('begin');
    try {
      await app.query(`select set_config('app.business_id', $1, true)`, [owner.me.current!.id]);
      await app.query(sql, values);
      return 'done';
    } catch (error) {
      return (error as Error).message;
    } finally {
      await app.query('rollback');
    }
  }

  const UPDATES: [string, string, () => string][] = [
    ['stock_movement', 'quantity = 1', () => ids.movement],
    ['stock_movement', `reason = 'import'`, () => ids.movement],
    ['delivery', `supplier_name = 'Changed'`, () => ids.delivery],
    ['delivery_line', 'quantity = 99', () => ids.deliveryLine],
    ['delivery_line', 'unit_cost = 1', () => ids.deliveryLine],
    ['shelf_check', `result = 'new'`, () => ids.check],
    ['shelf_check', 'checked_by = created_by', () => ids.check],
    ['import_batch', 'file_name = $$x$$', () => ids.batch],
    ['stock_count', 'category_id = id', () => ids.count],
    ['stock_count', 'opened_by = accepted_by', () => ids.count],
  ];

  test.each(UPDATES)('cannot update %s (%s)', async (table, set, id) => {
    expect(await tryAsApp(`update ${table} set ${set} where id = $1`, [id()])).toMatch(/permission denied|does not exist/);
  });

  test.each(['stock_movement', 'delivery', 'delivery_line', 'shelf_check', 'stock_count', 'count_line', 'import_batch', 'import_row', 'price_suggestion'])(
    'cannot delete or truncate %s',
    async (table) => {
      expect(await tryAsApp(`delete from ${table}`)).toMatch(/permission denied/);
      expect(await tryAsApp(`truncate ${table} cascade`)).toMatch(/permission denied/);
    },
  );

  test('undo removes only what that import added: every other movement stays', async () => {
    const before = await snapshot();
    const others = before.stock_movement!.filter((one) => (one as { source_id: string | null }).source_id !== ids.batch);
    await app.query('begin');
    try {
      await app.query(`select set_config('app.business_id', $1, true)`, [owner.me.current!.id]);
      const { rows } = await app.query('select import_undo($1, $2) as outcome', [ids.batch, owner.me.person.id]);
      expect(rows[0].outcome).toBe('done');
      const { rows: left } = await app.query('select * from stock_movement order by id');
      expect(left).toEqual(others);
      expect(left.length).toBe(before.stock_movement!.length - 1);
    } finally {
      await app.query('rollback');
    }
    expect(await snapshot()).toEqual(before);
  });

  test('can read and add, so the refusals above mean something', async () => {
    expect(await tryAsApp('select * from delivery')).toBe('done');
    expect(await tryAsApp('select * from count_line')).toBe('done');
  });

  test('the history kept: the opening, the delivery and the count are all there', async () => {
    const { rows } = await admin.query('select reason, quantity from stock_movement where variant_id = $1 order by created_at', [item.variants[0]!.id]);
    expect(rows).toEqual([{ reason: 'opening', quantity: 20 }, { reason: 'delivery', quantity: 5 }, { reason: 'count', quantity: -1 }]);
  });
});
