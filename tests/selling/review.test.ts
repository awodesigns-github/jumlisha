import { randomUUID } from 'node:crypto';
import type { Member, PasswordResetStarted, Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Seat, type Team, addProduct, addStaff, admin, cleanUp, deviceKey, expectRefused, expectRefusedSale, lastCode, makeSale,
  makeTeam, makeTill, offlineApproval, registerOwner, seat, sell, send, signInOn, stored, strongPassword, wrongCode,
} from './helpers.js';

// The findings of the phase 3 security review, each as a test: practice after going live, removed
// and demoted sellers, old prices and retired items by the time the sale was made, tax amounts,
// offline approvals on a removed device, and tries on a password reset per account.

let team: Team;
let businessId: string;
let owner: Seat;
let cashier: Seat;
let item: Product;

beforeAll(async () => {
  team = await makeTeam();
  businessId = team.owner.me.current!.id;
  const till = await makeTill(team.owner.client);
  owner = await seat(team.owner.client, till);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
  item = await addProduct(team.owner.client, { price: 1000, isCounted: true });
});
afterAll(cleanUp);

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

test('a practice sale is refused once the business is live; a real one still goes', async () => {
  await sell(owner, { lines: [{ product: item }], isPractice: true });
  await admin.query('update business set is_live = true where id = $1', [businessId]);
  try {
    const practice = makeSale(owner, { lines: [{ product: item }], isPractice: true });
    expectRefusedSale(await send(owner, practice), 422, 'not_allowed', 'practice_after_live');
    expect((await stored(practice.id)).sale).toEqual([]);
    await sell(owner, { lines: [{ product: item }] });
  } finally {
    await admin.query('update business set is_live = false where id = $1', [businessId]);
  }
});

describe('a seller who lost the role', () => {
  for (const [label, roles] of [['demoted to stock keeper', ['stock_keeper']], ['removed', []]] as const) {
    test(`${label}: a sale made before is kept and flagged; a shift, sale or parked sale made after is refused`, async () => {
      const leaving = await addStaff(team.owner, ['cashier']);
      const at = await seat(await signInOn(owner.till.deviceId, leaving), owner.till);
      const before = makeSale(at, { lines: [{ product: item }] });
      const changed = await team.owner.client.put<Member>(`/people/${leaving.membershipId}/roles`, { roles });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);

      expect(await send(at, before)).toMatchObject({ status: 200, body: { saved: before.id, flagged: true } });
      expect((await stored(before.id)).sale[0].flags).toContain('seller_lost_role');

      await new Promise((resolve) => setTimeout(resolve, 20));
      const after = makeSale(at, { lines: [{ product: item }] });
      after.deviceTime = new Date().toISOString();
      expectRefusedSale(await send(at, after), 422, 'not_allowed', 'role_removed');
      const shift = randomUUID();
      expectRefusedSale(
        await at.client.post('/shifts', { id: shift, tillId: at.till.till.id, openingCash: 0, deviceTime: new Date().toISOString() }),
        422, 'not_allowed', 'role_removed',
      );
      const parked = randomUUID();
      expectRefusedSale(
        await at.client.post('/parked-sales', { id: parked, tillId: at.till.till.id, name: 'Later', lines: after.lines, deviceTime: new Date().toISOString() }),
        422, 'not_allowed', 'role_removed',
      );
      expect((await stored(after.id)).sale).toEqual([]);
      expect((await admin.query('select from shift where id = $1', [shift])).rowCount).toBe(0);
      expect((await admin.query('select from parked_sale where id = $1', [parked])).rowCount).toBe(0);
    });
  }
});

describe('prices and retired items, by the time the sale was made', () => {
  test('an old price is taken only for a sale made before the change', async () => {
    const tea = await addProduct(team.owner.client, { price: 1000 });
    const madeBefore = ago(1000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await team.owner.client.post(`/variants/${tea.variants[0]!.id}/price`, { price: 1200 })).status).toBe(200);

    const early = makeSale(cashier, { lines: [{ product: tea }] });
    early.deviceTime = madeBefore;
    expect(await send(cashier, early)).toMatchObject({ status: 200, body: { flagged: false } });

    // Made after the change at the old price: a 200 discount the cashier may not give alone.
    const late = makeSale(cashier, { lines: [{ product: tea }] });
    expectRefusedSale(await send(cashier, late), 422, 'not_allowed', 'approval_needed:discount_above_limit');
    // The owner may, and it is flagged.
    const byOwner = makeSale(owner, { lines: [{ product: tea }] });
    expect(await send(owner, byOwner)).toMatchObject({ status: 200, body: { flagged: true } });
    expect((await stored(byOwner.id)).sale[0].flags).toContain('price_differs');
  });

  test('a retired variant or unit is sold only by a sale made before it was retired', async () => {
    const unitId = randomUUID();
    const small = { id: randomUUID(), optionValues: { Size: 'Small' }, price: 500 };
    const large = { id: randomUUID(), optionValues: { Size: 'Large' }, price: 900 };
    const product = await addProduct(team.owner.client, { price: undefined, variants: [small, large], units: [{ id: unitId, name: 'Box', contains: 10, price: 4500, variantId: small.id }] });
    const madeBefore = ago(1000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const changed = await team.owner.client.put(`/products/${product.id}`, { variants: [{ id: small.id, optionValues: small.optionValues }], units: [] });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);

    for (const line of [{ product, variantIndex: 1 }, { product, variantIndex: 0, unitId }]) {
      const old = makeSale(cashier, { lines: [line] });
      old.deviceTime = madeBefore;
      expect((await send(cashier, old)).status).toBe(200);
      const now = makeSale(cashier, { lines: [line] });
      expectRefusedSale(await send(cashier, now), 422, 'invalid', 'retired_item');
    }
  });

  test('a unit sold before its size changed takes the old size from the stock', async () => {
    const unitId = randomUUID();
    const soda = await addProduct(team.owner.client, { price: 1000, units: [{ id: unitId, name: 'Carton', contains: 24, price: 22_000 }] });
    const madeBefore = ago(1000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await team.owner.client.put(`/products/${soda.id}`, { units: [{ id: unitId, name: 'Carton', contains: 12, price: 22_000 }] })).status).toBe(200);
    const old = makeSale(cashier, { lines: [{ product: soda, unitId }] });
    old.deviceTime = madeBefore;
    expect((await send(cashier, old)).status).toBe(200);
    const now = makeSale(cashier, { lines: [{ product: soda, unitId }] });
    expect((await send(cashier, now)).status).toBe(200);
    expect((await stored(old.id)).movements.map((one) => one.quantity)).toEqual([-24]);
    expect((await stored(now.id)).movements.map((one) => one.quantity)).toEqual([-12]);
  });
});

test('a tax amount outside 0 to the line total, or another tax category, is refused', async () => {
  const sale = makeSale(cashier, { lines: [{ product: item }] });
  expectRefusedSale(await send(cashier, { ...sale, lines: [{ ...sale.lines[0]!, taxAmount: 1001 }] }), 422, 'invalid', 'tax');
  expectRefused(await send(cashier, { ...sale, lines: [{ ...sale.lines[0]!, taxAmount: -1 }] }), 400, 'invalid');
  expectRefusedSale(await send(cashier, { ...sale, lines: [{ ...sale.lines[0]!, taxCategory: 'VAT' }] }), 422, 'invalid', 'tax');
  expect((await stored(sale.id)).sale).toEqual([]);
  expect((await send(cashier, { ...sale, lines: [{ ...sale.lines[0]!, taxAmount: 1000 }] })).status).toBe(200);
});

test('an offline approval on a device the business removed is refused', async () => {
  const removable = await makeTill(await signInOn(randomUUID(), team.owner));
  const managerThere = await signInOn(removable.deviceId, team.manager);
  const cashierThere = await seat(await signInOn(removable.deviceId, team.cashier), removable);
  const key = await deviceKey(managerThere);
  const sale = makeSale(cashierThere, { lines: [{ product: item }], saleDiscount: 500 });
  sale.approvals = [offlineApproval(key, sale.id, 'discount_above_limit', 500)];
  await admin.query('update device set removed_at = now() where id = $1 and business_id = $2', [removable.deviceId, businessId]);
  try {
    const answer = await send(cashierThere, sale);
    expect(answer.status, JSON.stringify(answer.body)).toBe(403);
    expect(answer.body).toMatchObject({ code: 'not_allowed' });
    expect((await stored(sale.id)).sale).toEqual([]);
  } finally {
    await admin.query('update device set removed_at = null where id = $1', [removable.deviceId]);
  }
});

describe('password reset tries', () => {
  const forgot = (login: string) => new Client().post<PasswordResetStarted>('/password/forgot', { login, language: 'en' });
  const reset = (challengeId: string, code: string) => new Client().post('/password/reset', { challengeId, code, password: strongPassword(), deviceId: randomUUID() });
  /** A wrong code from a new device: wrong_code, and code_expired on the fifth, which ends the code. */
  async function wrong(challengeId: string, right: string, i: number) {
    const answer = await reset(challengeId, wrongCode(right));
    expect(answer.body).toEqual({ code: i < 4 ? 'wrong_code' : 'code_expired' });
  }

  test('count per account, by email and phone together, on every device: the right code is refused after 10 wrong', async () => {
    const person = await registerOwner();
    const byEmail = await forgot(person.email);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const first = await lastCode(person.email);
    for (let i = 0; i < 5; i++) await wrong(byEmail.body.challengeId, first, i);
    const byPhone = await forgot(person.phone!);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await lastCode(person.email);
    for (let i = 0; i < 5; i++) await wrong(byPhone.body.challengeId, second, i);

    const third = await forgot(person.email);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const right = await lastCode(person.email);
    const answer = await reset(third.body.challengeId, right);
    expect(answer.status, JSON.stringify(answer.body)).toBe(429);
    expect(answer.body).toMatchObject({ code: 'paused' });
    expect((await signIn(person)).status).toBe(200);
  });

  test('a new code keeps the wrong tries of the challenge', async () => {
    const person = await registerOwner();
    const started = await forgot(person.email);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const first = await lastCode(person.email);
    for (let i = 0; i < 5; i++) await wrong(started.body.challengeId, first, i);
    await admin.query(`update sign_in_code set sent_at = now() - interval '61 seconds' where id = $1`, [started.body.challengeId]);
    expect((await new Client().post('/codes/again', { challengeId: started.body.challengeId })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const fresh = await lastCode(person.email);
    const answer = await reset(started.body.challengeId, fresh);
    expect(answer.status, JSON.stringify(answer.body)).toBeGreaterThanOrEqual(400);
  });
});

/** The old password still works: the refused resets changed nothing. */
async function signIn(person: { email: string; password: string }) {
  return new Client().post('/sign-in', { login: person.email, password: person.password, deviceId: randomUUID() });
}
