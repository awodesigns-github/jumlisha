import { randomUUID } from 'node:crypto';
import type { Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Person, type Seat, type Team, ROLE_NAMES, addProduct, addStock, cashBody, cleanUp, closeBody, countBody, download,
  makeReturn, makeTeam, makeTill, seat, sell, signInOn,
} from './helpers.js';

// rules.md rights, and phase-5.md: every new address refuses the roles without the right, and
// lets in those with it. The server checks; hiding a button is not a check.

let team: Team;
let at: Seat;
let item: Product;
let saleId: string;
let ret: ReturnType<typeof makeReturn>;
const clients = new Map<string, Client>();

beforeAll(async () => {
  team = await makeTeam();
  const till = await makeTill(team.owner.client);
  at = await seat(team.owner.client, till);
  item = await addProduct(team.owner.client, { price: 1_000, isCounted: true });
  await addStock(team.owner.me.current!.id, item, 10);
  const sale = await sell(at, { lines: [{ product: item }] });
  saleId = sale.id;
  ret = makeReturn(at, { sale, lines: [{ index: 0, quantity: 1 }] });
  // Everyone on the till device, so a refusal is about the role, not the device.
  for (const [label, of] of ROLE_NAMES) {
    const person: Person = of(team);
    clients.set(label, person === team.owner ? team.owner.client : await signInOn(till.deviceId, person));
  }
});
afterAll(cleanUp);

type Call = [method: string, path: () => string, body: () => unknown];
const ADDRESSES: Record<string, { who: string[]; call: Call }> = {
  'find a sale to return': { who: ['cashier', 'manager', 'owner'], call: ['GET', () => `/sales/find?tillNumber=1&saleNumber=1`, () => undefined] },
  'keep a return': { who: ['cashier', 'manager', 'owner'], call: ['POST', () => '/returns', () => ({ ...ret, id: randomUUID() })] },
  'cash in or out': { who: ['cashier', 'manager', 'owner'], call: ['POST', () => '/cash-movements', () => cashBody(at, 'in', 1_000)] },
  'count a shift': { who: ['cashier', 'manager', 'owner'], call: ['POST', () => `/shifts/${randomUUID()}/count`, () => countBody(0)] },
  'close a shift': { who: ['cashier', 'manager', 'owner'], call: ['POST', () => `/shifts/${randomUUID()}/close`, () => closeBody([], null)] },
  'approve a refund': { who: ['cashier', 'manager', 'owner'], call: ['POST', () => '/approvals', () => ({ action: 'refund', saleId: randomUUID(), amount: 1_000, login: team.owner.email, password: team.owner.password })] },
  'approve a close': { who: ['cashier', 'manager', 'owner'], call: ['POST', () => '/approvals', () => ({ action: 'close_shift', saleId: randomUUID(), amount: -500, login: team.owner.email, password: team.owner.password })] },
  Today: { who: ['manager', 'owner'], call: ['GET', () => '/today', () => undefined] },
  Sales: { who: ['manager', 'owner'], call: ['GET', () => '/sales', () => undefined] },
  "a sale's detail": { who: ['manager', 'owner'], call: ['GET', () => `/sales/${saleId}`, () => undefined] },
  'read business details': { who: ['cashier', 'stock keeper', 'onboarding helper', 'manager', 'owner'], call: ['GET', () => '/business', () => undefined] },
  'change business details': { who: ['owner'], call: ['PUT', () => '/business', () => ({ name: 'Test Duka' })] },
  devices: { who: ['owner', 'manager'], call: ['GET', () => '/devices', () => undefined] },
  'remove a device': { who: ['owner'], call: ['DELETE', () => `/devices/${randomUUID()}`, () => undefined] },
};

describe.each(Object.entries(ADDRESSES))('%s', (_name, { who, call }) => {
  const [method, path, body] = call;
  test.each(ROLE_NAMES.map(([label]) => label))('%s', async (label) => {
    const answer = await clients.get(label)!.call(method, path(), body());
    if (who.includes(label)) {
      expect([answer.status, answer.body]).not.toEqual([403, { code: 'not_allowed' }]);
      expect(answer.status).not.toBe(401);
    } else {
      expect({ status: answer.status, body: answer.body }).toEqual({ status: 403, body: { code: 'not_allowed' } });
    }
  });
  test('not signed in', async () => {
    expect((await new Client().call(method, path(), body())).status).toBe(401);
  });
});

test.each(ROLE_NAMES.map(([label]) => label))('the download of everything: %s', async (label) => {
  const answer = await download(clients.get(label)!, '/export.zip');
  expect(answer.status).toBe(label === 'owner' ? 200 : 403);
});

test('a manager approves a refund for the till; a cashier never does', async () => {
  const cashier = clients.get('cashier')!;
  const byManager = await cashier.post('/approvals', { action: 'refund', saleId: randomUUID(), amount: 1_000, login: team.manager.email, password: team.manager.password });
  expect(byManager.status).toBe(200);
  const byCashier = await clients.get('manager')!.post('/approvals', { action: 'refund', saleId: randomUUID(), amount: 1_000, login: team.cashier.email, password: team.cashier.password });
  expect({ status: byCashier.status, body: byCashier.body }).toEqual({ status: 403, body: { code: 'not_allowed' } });
});
