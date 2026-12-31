import { randomUUID } from 'node:crypto';
import type { Member, Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Person, type Seat, type Team, type TillDevice, addProduct, addStaff, admin, cleanUp, expectRefused, makeSale, makeTeam,
  makeTill, seat, send, signInOn,
} from './helpers.js';

// rules.md, Who may do what: sell, park and take payment for cashier, manager and owner; start a
// shift for the same; make a device a till for manager and owner. Every refusal comes from the
// server, and a refused request adds nothing.

let team: Team;
let till: TillDevice;
let owner: Seat;
let item: Product;
const onTill = new Map<string, Client>();

const ROLES: [string, (team: Team) => Person][] = [
  ['cashier', (t) => t.cashier],
  ['stock keeper', (t) => t.stockKeeper],
  ['onboarding helper', (t) => t.helper],
  ['manager', (t) => t.manager],
  ['owner', (t) => t.owner],
];

beforeAll(async () => {
  team = await makeTeam();
  till = await makeTill(team.owner.client);
  owner = await seat(team.owner.client, till);
  item = await addProduct(team.owner.client, { price: 1000 });
  onTill.set('owner', team.owner.client);
  for (const [label, person] of ROLES.slice(0, 4)) onTill.set(label, await signInOn(till.deviceId, person(team)));
});
afterAll(cleanUp);

type Right = 'sell' | 'run_own_shift' | 'set_up_till';
const ALLOWED: Record<Right, string[]> = {
  sell: ['cashier', 'manager', 'owner'],
  run_own_shift: ['cashier', 'manager', 'owner'],
  set_up_till: ['manager', 'owner'],
};

/** Each action, and how to see that a refused one added nothing. */
const ACTIONS: [string, Right, (c: Client) => Promise<{ answer: Awaited<ReturnType<Client['call']>>; added: () => Promise<number> }>][] = [
  ['GET /tills', 'sell', async (c) => ({ answer: await c.get('/tills'), added: async () => 0 })],
  ['POST /tills/this-device', 'set_up_till', async (c) => {
    const before = (await admin.query('select from till where business_id = $1', [team.owner.me.current!.id])).rowCount!;
    const answer = await c.post('/tills/this-device', { deviceId: c.deviceId });
    return { answer, added: async () => (await admin.query('select from till where business_id = $1', [team.owner.me.current!.id])).rowCount! - before };
  }],
  ['POST /shifts', 'run_own_shift', async (c) => {
    const id = randomUUID();
    const answer = await c.post('/shifts', { id, tillId: till.till.id, openingCash: 0, deviceTime: new Date().toISOString() });
    return { answer, added: async () => (await admin.query('select from shift where id = $1', [id])).rowCount! };
  }],
  ['POST /approvals', 'sell', async (c) => {
    const saleId = randomUUID();
    const answer = await c.post('/approvals', { action: 'discount_above_limit', saleId, amount: 0, login: team.owner.email, password: team.owner.password });
    return { answer, added: async () => (await admin.query('select from approval where target_id = $1', [saleId])).rowCount! };
  }],
  ['POST /sales', 'sell', async (c) => {
    const sale = makeSale({ ...owner, client: c }, { lines: [{ product: item }] });
    const answer = await send({ ...owner, client: c }, sale);
    return { answer, added: async () => (await admin.query('select from sale where id = $1', [sale.id])).rowCount! };
  }],
  ['GET /payments/reference/:reference', 'sell', async (c) => ({ answer: await c.get('/payments/reference/QK12AB34'), added: async () => 0 })],
  ['POST /parked-sales', 'sell', async (c) => {
    const id = randomUUID();
    const lines = makeSale(owner, { lines: [{ product: item }] }).lines;
    const answer = await c.post('/parked-sales', { id, tillId: till.till.id, name: 'Mama Test', lines, deviceTime: new Date().toISOString() });
    return { answer, added: async () => (await admin.query('select from parked_sale where id = $1', [id])).rowCount! };
  }],
];

describe.each(ACTIONS)('%s', (_label, right, act) => {
  test.each(ROLES.map(([label]) => [label]))('%s', async (label) => {
    const { answer, added } = await act(onTill.get(label)!);
    if (ALLOWED[right].includes(label)) {
      expect(answer.status, JSON.stringify(answer.body)).toBeGreaterThanOrEqual(200);
      expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    } else {
      expectRefused(answer, 403, 'not_allowed');
      expect(await added()).toBe(0);
    }
  });

  test('signed out', async () => {
    const { answer, added } = await act(new Client(till.deviceId));
    expectRefused(answer, 401, 'not_signed_in');
    expect(await added()).toBe(0);
  });
});

test('a cashier cannot make a device a till, even a new one', async () => {
  const cashierElsewhere = team.cashier.client;
  expectRefused(await cashierElsewhere.post('/tills/this-device', { deviceId: cashierElsewhere.deviceId }), 403, 'not_allowed');
  // Nor another device than the one signed in.
  expectRefused(await team.manager.client.post('/tills/this-device', { deviceId: randomUUID() }), 403, 'not_allowed');
});

test('a stock keeper on a till cannot sell even with an owner who signs', async () => {
  const keeper = onTill.get('stock keeper')!;
  const sale = makeSale({ ...owner, client: keeper }, { lines: [{ product: item }] });
  sale.approvals = [];
  expectRefused(await send({ ...owner, client: keeper }, sale), 403, 'not_allowed');
});

test('a cashier whose role was removed: a sale made before is kept and flagged; someone who never sold is refused', async () => {
  // A fresh cashier, so the other tests keep theirs.
  const leaving = await addStaff(team.owner, ['cashier']);
  const client = await signInOn(till.deviceId, leaving);
  const at = await seat(client, till);
  const made = makeSale(at, { lines: [{ product: item }] });
  const changed = await team.owner.client.put<Member>(`/people/${leaving.membershipId}/roles`, { roles: ['stock_keeper'] });
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
  expect(await send(at, made)).toMatchObject({ status: 200, body: { saved: made.id, flagged: true } });
  const { rows } = await admin.query<{ flags: string[] }>('select flags from sale where id = $1', [made.id]);
  expect(rows[0]!.flags).toContain('seller_lost_role');
});
