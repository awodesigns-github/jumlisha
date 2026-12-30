import { randomUUID } from 'node:crypto';
import type { BarcodeFound, Product, ProductPage } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Team, addCategory, addProduct, admin, cleanUp, ean13, expectRefused, lastInvitationToken, makeTeam, randomEmail,
  registerOwner, strongPassword,
} from './helpers.js';

// Behaviour the phase 2 security review asked for.

let team: Team;

beforeAll(async () => {
  team = await makeTeam();
});
afterAll(cleanUp);

async function auditRows(action: string) {
  const { rows } = await admin.query<{ target_id: string; before: unknown; after: unknown; created_by: string }>(
    'select target_id, before, after, created_by from audit_event where business_id = $1 and action = $2 order by created_at',
    [team.owner.me.current!.id, action],
  );
  return rows;
}

describe('moving a barcode to a cheaper product', () => {
  test('is refused to a stock keeper: the code keeps selling at its price', async () => {
    const code = ean13();
    const dear = await addProduct(team.owner.client, { name: 'Test Ghali', price: 3000, barcode: code });
    // Take the code away from the product at 3000 ...
    expectRefused(await team.stockKeeper.client.call('DELETE', `/products/${dear.id}/barcodes/${code}`), 403, 'not_allowed');
    // ... and give it to a new product at 1.
    const cheap = await team.stockKeeper.client.post('/products', { id: randomUUID(), name: 'Test Rahisi', price: 1, barcode: code });
    expect(cheap.body).toEqual({ code: 'barcode_in_use', productId: dear.id, productName: 'Test Ghali' });
    const found = await team.cashier.client.get<BarcodeFound>(`/barcodes/${code}`);
    expect(found.body.productId).toBe(dear.id);
    expect((await team.cashier.client.get<Product>(`/products/${dear.id}`)).body.variants[0]!.price).toBe(3000);
  });

  test.each(['stockKeeper', 'helper', 'cashier'] as const)('removing a code is refused to the %s', async (who) => {
    const code = ean13();
    const product = await addProduct(team.owner.client, { barcode: code });
    expectRefused(await team[who].client.call('DELETE', `/products/${product.id}/barcodes/${code}`), 403, 'not_allowed');
    expect((await team.owner.client.get<BarcodeFound>(`/barcodes/${code}`)).body.productId).toBe(product.id);
  });

  test('a manager may remove a code', async () => {
    const code = ean13();
    const product = await addProduct(team.owner.client, { barcode: code });
    expect((await team.manager.client.call('DELETE', `/products/${product.id}/barcodes/${code}`)).status).toBe(204);
  });
});

describe('the audit trail of barcodes', () => {
  test('adding a code with a product, adding one later and removing one are each recorded', async () => {
    const [first, second] = [ean13(), ean13()];
    const product = await team.stockKeeper.client.post<Product>('/products', { id: randomUUID(), name: 'Test Kumbukumbu', price: 100, barcode: first });
    expect(product.status).toBe(200);
    const variantId = product.body.variants[0]!.id;
    expect((await team.helper.client.post(`/products/${product.body.id}/barcodes`, { code: second, variantId })).status).toBe(200);
    expect((await team.manager.client.call('DELETE', `/products/${product.body.id}/barcodes/${first}`)).status).toBe(204);

    const added = (await auditRows('barcode_added')).filter((row) => JSON.stringify(row.after).includes(variantId));
    expect(added).toEqual([
      expect.objectContaining({ created_by: team.stockKeeper.me.person.id, after: { code: first, variantId, unitId: null } }),
      expect.objectContaining({ created_by: team.helper.me.person.id, after: { code: second, variantId, unitId: null } }),
    ]);
    const removed = (await auditRows('barcode_removed')).filter((row) => row.target_id === product.body.id);
    expect(removed).toEqual([
      expect.objectContaining({ created_by: team.manager.me.person.id, before: { code: first, variantId, unitId: null } }),
    ]);
  });

  test('a code on a unit is recorded with its unit', async () => {
    const code = ean13();
    const unitId = randomUUID();
    const product = await addProduct(team.owner.client, { units: [{ id: unitId, name: 'Carton', contains: 12, price: 9000, barcode: code }] });
    const rows = (await auditRows('barcode_added')).filter((row) => JSON.stringify(row.after).includes(code));
    expect(rows.map((row) => row.after)).toEqual([{ code, variantId: product.variants[0]!.id, unitId }]);
  });

  test('a refused removal, a code sent again and a refused code record nothing', async () => {
    const code = ean13();
    const product = await addProduct(team.owner.client, { barcode: code });
    const variantId = product.variants[0]!.id;
    const count = async () => (await admin.query(
      `select from audit_event where business_id = $1 and action in ('barcode_added', 'barcode_removed') and (after::text like $2 or before::text like $2)`,
      [team.owner.me.current!.id, `%${code}%`],
    )).rowCount;
    expect(await count()).toBe(1);
    await team.stockKeeper.client.call('DELETE', `/products/${product.id}/barcodes/${code}`);
    await team.owner.client.post(`/products/${product.id}/barcodes`, { code, variantId });
    await team.owner.client.post('/products', { id: randomUUID(), name: 'Test', price: 1, barcode: code });
    expect(await count()).toBe(1);
  });
});

describe('names are one line', () => {
  const BAD = ['Test\nJina', 'Test\rJina', 'Test\tJina', 'Test\u0000Jina', 'Test\u001bJina', 'Test\u007fJina', 'Test\u0085Jina', 'Test Jina', 'Test Jina'];

  const product = (more: object) => ({ id: randomUUID(), name: 'Test Sawa', price: 100, ...more });
  const PLACES: [string, (bad: string) => Promise<{ status: number; body: unknown }>][] = [
    ['product name', (bad) => team.owner.client.post('/products', product({ name: bad }))],
    ['product name on change', async (bad) => team.owner.client.put(`/products/${(await addProduct(team.owner.client)).id}`, { name: bad })],
    ['tax category', (bad) => team.owner.client.post('/products', product({ taxCategory: bad }))],
    ['tax category on change', async (bad) => team.owner.client.put(`/products/${(await addProduct(team.owner.client)).id}`, { taxCategory: bad })],
    ['unit name', (bad) => team.owner.client.post('/products', product({ units: [{ id: randomUUID(), name: bad, contains: 6, price: 500 }] }))],
    ['option name', (bad) => team.owner.client.post('/products', product({ price: undefined, variants: [{ id: randomUUID(), optionValues: { [bad]: 'S' }, price: 1 }] }))],
    ['option value', (bad) => team.owner.client.post('/products', product({ price: undefined, variants: [{ id: randomUUID(), optionValues: { Size: bad }, price: 1 }] }))],
    ['category name', (bad) => team.owner.client.post('/categories', { id: randomUUID(), name: bad })],
    ['category name on change', async (bad) => team.owner.client.put(`/categories/${(await addCategory(team.owner.client)).id}`, { name: bad })],
    ['price change reason', async (bad) => team.owner.client.post(`/variants/${(await addProduct(team.owner.client)).variants[0]!.id}/price`, { price: 5, reason: bad })],
    ['person name on registering', (bad) => new Client().post('/register/start', { fullName: bad, email: randomEmail(), language: 'en' })],
    ['person name through an invitation', async (bad) => {
      // An owner of its own each time: one person sends at most 10 invitations an hour.
      const sender = await registerOwner();
      const contact = randomEmail();
      expect((await sender.client.post('/invitations', { contact, roles: ['cashier'] })).status).toBe(200);
      return new Client().post(`/invitations/${await lastInvitationToken(contact)}/register`, { fullName: bad, language: 'en' });
    }],
    ['business name', async (bad) => {
      const client = new Client();
      const email = randomEmail();
      const start = await client.post<{ challengeId: string }>('/register/start', { fullName: 'Test Mmiliki', email, language: 'en' });
      const { lastCode } = await import('./helpers.js');
      return client.post('/register/finish', {
        challengeId: start.body.challengeId, code: await lastCode(email), password: strongPassword(), businessName: bad,
        businessKind: 'supermarket', deviceId: client.deviceId,
      });
    }],
  ];

  describe.each(PLACES)('a %s', (_place, send) => {
    test.each(BAD)('with %j is refused', async (bad) => {
      const answer = await send(bad);
      expect({ status: answer.status, body: answer.body }).toEqual({ status: 400, body: { code: 'invalid' } });
    });
  });

  test('a name with spaces, accents and Kiswahili stays as typed', async () => {
    const added = await addProduct(team.owner.client, { name: 'Test Ndizi Mbivu – Kilo 1 (ñ)' });
    expect(added.name).toBe('Test Ndizi Mbivu – Kilo 1 (ñ)');
  });
});

describe("the price in the database", () => {
  test("the server's database user cannot change a price or a cost directly", async () => {
    const product = await addProduct(team.owner.client, { price: 1000, cost: 700 });
    const variantId = product.variants[0]!.id;
    const { Database } = await import('../../apps/api/dist/database.js');
    const database = new Database();
    try {
      const asApp = (sql: string) => database.inBusiness(team.owner.me.current!.id, (db) => db.query(sql, [variantId]));
      await expect(asApp('update variant set price = 1 where id = $1')).rejects.toThrow(/permission denied/);
      await expect(asApp('update variant set cost = 1 where id = $1')).rejects.toThrow(/permission denied/);
      await expect(asApp('update variant set price = 1, cost = 1 where id = $1')).rejects.toThrow(/permission denied/);
      // The step the server uses works only inside a business.
      await expect(database.outside((db) => db.query(
        'select * from variant_price_change($1, 1, null, true, null, $2, $3)', [variantId, team.owner.me.person.id, randomUUID()],
      ))).rejects.toThrow();
    } finally {
      await database.onApplicationShutdown();
    }
    const { rows } = await admin.query('select price, cost from variant where id = $1', [variantId]);
    expect(rows).toEqual([{ price: 1000, cost: 700 }]);
  });

  test('every price that changed has its price_change row', async () => {
    const product = await addProduct(team.owner.client, { price: 1000, cost: 600 });
    const variantId = product.variants[0]!.id;
    const steps = [{ price: 1100 }, { price: 1100 }, { price: 1100, cost: 650 }, { price: 900, cost: null }, { price: 950 }];
    for (const body of steps) expect((await team.owner.client.post(`/variants/${variantId}/price`, body)).status).toBe(200);
    const { rows } = await admin.query('select old_price, new_price, old_cost, new_cost from price_change where variant_id = $1 order by created_at', [variantId]);
    expect(rows).toEqual([
      { old_price: 1000, new_price: 1100, old_cost: 600, new_cost: 600 },
      { old_price: 1100, new_price: 1100, old_cost: 600, new_cost: 650 },
      { old_price: 1100, new_price: 900, old_cost: 650, new_cost: null },
      { old_price: 900, new_price: 950, old_cost: null, new_cost: null },
    ]);
    // Across the business: each variant's price and cost are those of its newest price_change.
    const mismatched = await admin.query(
      `select v.id from variant v
       join lateral (select new_price, new_cost from price_change p where p.variant_id = v.id order by created_at desc limit 1) last on true
       where v.business_id = $1 and (v.price <> last.new_price or v.cost is distinct from last.new_cost)`,
      [team.owner.me.current!.id],
    );
    expect(mismatched.rows).toEqual([]);
  });

  test('two price changes at the same moment each leave a row, and the price is the last one', async () => {
    const product = await addProduct(team.owner.client, { price: 1000 });
    const variantId = product.variants[0]!.id;
    await Promise.all([1200, 1300, 1400].map((price) => team.manager.client.post(`/variants/${variantId}/price`, { price })));
    const { rows } = await admin.query<{ old_price: number; new_price: number }>(
      'select old_price, new_price from price_change where variant_id = $1 order by created_at', [variantId],
    );
    expect(rows).toHaveLength(3);
    for (let i = 1; i < rows.length; i += 1) expect(rows[i]!.old_price).toBe(rows[i - 1]!.new_price);
    const now = (await admin.query('select price from variant where id = $1', [variantId])).rows[0]!.price;
    expect(now).toBe(rows.at(-1)!.new_price);
  });
});

describe('the device page', () => {
  test("carries the session's business, and follows a change of business", async () => {
    const page = await team.cashier.client.get<ProductPage>('/products');
    expect(page.body.businessId).toBe(team.owner.me.current!.id);
    // The cashier joins a second shop and moves there.
    const second = await registerOwner();
    const sent = await second.client.post('/invitations', { contact: team.cashier.email, roles: ['cashier'] });
    expect(sent.status).toBe(200);
    expect((await team.cashier.client.post(`/invitations/${await lastInvitationToken(team.cashier.email)}/accept`)).status).toBe(200);
    expect((await team.cashier.client.get<ProductPage>('/products')).body.businessId).toBe(second.me.current!.id);
    expect((await team.cashier.client.post('/business', { businessId: team.owner.me.current!.id })).status).toBe(200);
    expect((await team.cashier.client.get<ProductPage>('/products')).body.businessId).toBe(team.owner.me.current!.id);
  });
});
