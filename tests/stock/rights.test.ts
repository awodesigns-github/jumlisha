import { randomUUID } from 'node:crypto';
import type { Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Person, type Team, addCategory, addProduct, admin, checkShelf, cleanUp, correctionBody, countLine, deliveryBody, expectRefused,
  importBody, importRows, makeTeam, now, openCount, shelfBody, suggestions, testName, baseUrl, SESSION_COOKIE,
} from './helpers.js';

// rules.md, Who may do what, for every address of phase 4. A refused request answers exactly
// 403 not_allowed (401 not_signed_in when signed out) and adds nothing.

let team: Team;
let item: Product;
let shelf: string;

const ROLES: [string, (team: Team) => Person | null][] = [
  ['cashier', (t) => t.cashier],
  ['stock keeper', (t) => t.stockKeeper],
  ['onboarding helper', (t) => t.helper],
  ['manager', (t) => t.manager],
  ['owner', (t) => t.owner],
  ['signed out', () => null],
];

const C = 'cashier', S = 'stock keeper', H = 'onboarding helper', M = 'manager', O = 'owner';

const rows = (sql: string, values: unknown[]) => async () => (await admin.query(sql, values)).rowCount!;

type Act = (c: Client) => Promise<{ answer: Awaited<ReturnType<Client['call']>>; added: () => Promise<number> }>;

/** Address, who may, the answer when allowed, and the request. */
const ACTIONS: [string, string[], number, Act][] = [
  ['GET /stock', [C, S, M, O], 200, async (c) => ({ answer: await c.get('/stock'), added: async () => 0 })],
  ['GET /stock?categoryId=', [C, S, H, M, O], 200, async (c) => ({ answer: await c.get(`/stock?categoryId=${shelf}`), added: async () => 0 })],
  ['GET /stock/:variantId/movements', [C, S, M, O], 200, async (c) => ({ answer: await c.get(`/stock/${item.variants[0]!.id}/movements`), added: async () => 0 })],
  ['POST /deliveries', [S, M, O], 204, async (c) => {
    const body = deliveryBody([{ variantId: item.variants[0]!.id, quantity: 1 }]);
    return { answer: await c.post('/deliveries', body), added: rows('select from delivery where id = $1', [body.id]) };
  }],
  ['POST /deliveries with cost', [S, M, O], 204, async (c) => {
    const body = deliveryBody([{ variantId: item.variants[0]!.id, quantity: 1, unitCost: 700 }]);
    return { answer: await c.post('/deliveries', body), added: rows('select from delivery where id = $1', [body.id]) };
  }],
  ['POST /stock/corrections damage', [S, M, O], 204, async (c) => {
    const body = correctionBody(item.variants[0]!.id, -1, 'damage');
    return { answer: await c.post('/stock/corrections', body), added: rows('select from stock_movement where id = $1', [body.id]) };
  }],
  ['POST /stock/corrections correction', [S, M, O], 204, async (c) => {
    const body = correctionBody(item.variants[0]!.id, 2, 'correction');
    return { answer: await c.post('/stock/corrections', body), added: rows('select from stock_movement where id = $1', [body.id]) };
  }],
  // A helper opens stock only on a product they added (security review of phase 4); see below.
  ['POST /stock/corrections opening', [S, M, O], 204, async (c) => {
    const fresh = await addProduct(team.owner.client, { name: testName('Mwanzo'), categoryId: shelf });
    const body = correctionBody(fresh.variants[0]!.id, 5, 'opening');
    return { answer: await c.post('/stock/corrections', body), added: rows('select from stock_movement where id = $1', [body.id]) };
  }],
  ['POST /counts', [S, M, O], 204, async (c) => {
    const id = randomUUID();
    return { answer: await c.post('/counts', { id, categoryId: null, deviceTime: now() }), added: rows('select from stock_count where id = $1', [id]) };
  }],
  ['POST /counts/:id/lines', [S, M, O], 204, async (c) => {
    const count = await openCount(team.owner.client);
    return { answer: await c.post(`/counts/${count}/lines`, [countLine(item.variants[0]!.id, 3)]), added: rows('select from count_line where count_id = $1', [count]) };
  }],
  ['POST /counts/:id/accept', [S, M, O], 200, async (c) => {
    const count = await openCount(team.owner.client);
    return { answer: await c.post(`/counts/${count}/accept`), added: rows('select from stock_count where id = $1 and accepted_at is not null', [count]) };
  }],
  ['POST /imports', [M, O], 200, async (c) => {
    const body = importBody([{ row: 1, name: testName('Ingiza'), price: '100' }]);
    return { answer: await c.post('/imports', body), added: rows('select from import_batch where id = $1', [body.id]) };
  }],
  ['GET /imports', [M, O], 200, async (c) => ({ answer: await c.get('/imports'), added: async () => 0 })],
  ['POST /imports/:id/rows/:row', [M, O], 200, async (c) => {
    const batch = await importRows(team.owner.client, [{ row: 1, name: '', price: '100' }]);
    return {
      answer: await c.post(`/imports/${batch.batchId}/rows/1`, { row: 1, name: testName('Rekebisha'), price: '100' }),
      added: rows('select from import_row where batch_id = $1 and problem is null', [batch.batchId]),
    };
  }],
  ['POST /imports/:id/undo', [M, O], 204, async (c) => {
    const batch = await importRows(team.owner.client, [{ row: 1, name: testName('Tendua'), price: '100' }]);
    return { answer: await c.post(`/imports/${batch.batchId}/undo`), added: rows('select from import_batch where id = $1 and undone_at is not null', [batch.batchId]) };
  }],
  ['GET /products/export.csv', [O], 200, async (c) => {
    const before = (await admin.query(`select from audit_event where business_id = $1 and action = 'data_downloaded'`, [team.owner.me.current!.id])).rowCount!;
    const headers: Record<string, string> = { 'x-forwarded-for': c.address };
    if (c.cookie) headers.cookie = `${SESSION_COOKIE}=${c.cookie}`;
    const response = await fetch(`${baseUrl()}/api/products/export.csv`, { headers });
    const text = await response.text();
    const body = response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : 'csv';
    return {
      answer: { status: response.status, body, cookie: undefined },
      added: async () => (await admin.query(`select from audit_event where business_id = $1 and action = 'data_downloaded'`, [team.owner.me.current!.id])).rowCount! - before,
    };
  }],
  ['POST /shelf-checks', [S, H, M, O], 200, async (c) => {
    const body = shelfBody({ categoryId: shelf, variantId: item.variants[0]!.id, result: 'right' });
    return { answer: await c.post('/shelf-checks', body), added: rows('select from shelf_check where id = $1', [body.id]) };
  }],
  ['POST /shelf-checks new item', [S, H, M, O], 200, async (c) => {
    const body = shelfBody({ categoryId: shelf, result: 'new', name: testName('Mpya'), seenPrice: 100 });
    return { answer: await c.post('/shelf-checks', body), added: rows('select from product where name = $1', [body.name]) };
  }],
  ['GET /shelf-checks', [S, H, M, O], 200, async (c) => ({ answer: await c.get(`/shelf-checks?categoryId=${shelf}`), added: async () => 0 })],
  ['GET /price-suggestions', [O], 200, async (c) => ({ answer: await c.get('/price-suggestions'), added: async () => 0 })],
  ['POST /price-suggestions/:id', [O], 204, async (c) => {
    const priced = await addProduct(team.owner.client, { name: testName('Pendekezo'), price: 100, categoryId: shelf });
    await checkShelf(team.helper.client, { categoryId: shelf, variantId: priced.variants[0]!.id, result: 'price_different', seenPrice: 150 });
    const waiting = (await suggestions(team.owner.client)).find((one) => one.variantId === priced.variants[0]!.id)!;
    return { answer: await c.post(`/price-suggestions/${waiting.id}`, { decision: 'accept' }), added: rows('select from price_suggestion where id = $1 and decision is not null', [waiting.id]) };
  }],
  ['GET /switch', [O], 200, async (c) => ({ answer: await c.get('/switch'), added: async () => 0 })],
  // Not ready, so even the owner is answered 409; the point is that nobody else gets that far.
  ['POST /switch/start', [O], 409, async (c) => ({ answer: await c.post('/switch/start'), added: rows('select from business where id = $1 and is_live', [team.owner.me.current!.id]) })],
];

beforeAll(async () => {
  team = await makeTeam();
  shelf = (await addCategory(team.owner.client)).id;
  item = await addProduct(team.owner.client, { name: testName('Haki'), price: 1000, categoryId: shelf });
});
afterAll(cleanUp);

describe.each(ACTIONS)('%s', (_label, allowed, success, act) => {
  test.each(ROLES.map(([label]) => [label]))('%s', async (label) => {
    const person = ROLES.find(([one]) => one === label)![1](team);
    const client = person ? person.client : new Client();
    const { answer, added } = await act(client);
    if (allowed.includes(label)) {
      expect(answer.status, JSON.stringify(answer.body)).toBe(success);
      if (success !== 409) expect(await added()).toBeGreaterThanOrEqual(_label.startsWith('GET') ? 0 : 1);
    } else {
      expectRefused(answer, person ? 403 : 401, person ? 'not_allowed' : 'not_signed_in');
      expect(await added()).toBe(0);
    }
  });
});

describe('an opening by an onboarding helper', () => {
  test('is allowed on a product the helper added, once, before it has stock', async () => {
    const own = await addProduct(team.helper.client, { name: testName('Yangu'), price: 500, categoryId: shelf });
    const body = correctionBody(own.variants[0]!.id, 5, 'opening');
    expect((await team.helper.client.post('/stock/corrections', body)).status).toBe(204);
    // The same one again answers the same and adds nothing.
    expect((await team.helper.client.post('/stock/corrections', body)).status).toBe(204);
    expect((await admin.query('select from stock_movement where variant_id = $1', [own.variants[0]!.id])).rowCount).toBe(1);
  });

  test('is refused on a product someone else added', async () => {
    const theirs = await addProduct(team.owner.client, { name: testName('Yao'), categoryId: shelf });
    const body = correctionBody(theirs.variants[0]!.id, 5, 'opening');
    expectRefused(await team.helper.client.post('/stock/corrections', body), 403, 'not_allowed');
    expect((await admin.query('select from stock_movement where id = $1', [body.id])).rowCount).toBe(0);
  });
});
