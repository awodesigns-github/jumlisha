import { randomUUID } from 'node:crypto';
import type { ApprovalToken, Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Seat, type Team, addManager, addProduct, admin, approve, cleanUp, deviceKey, expectRefused, expectRefusedSale, forgedKey,
  makeSale, makeTeam, makeTill, offlineApproval, openSealed, seat, sell, send, signInOn, stored,
} from './helpers.js';

// The server recomputes every sale and refuses one that a correct device could not have made,
// with the reason the device keeps beside it. A refused sale leaves nothing behind.

let team: Team;
let cashier: Seat;
let manager: Seat;
let owner: Seat;
let item: Product;
let other: Product;

beforeAll(async () => {
  team = await makeTeam();
  const till = await makeTill(team.owner.client);
  owner = await seat(team.owner.client, till);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
  manager = await seat(await signInOn(till.deviceId, team.manager), till);
  item = await addProduct(team.owner.client, { price: 1000, isCounted: true });
  other = await addProduct(team.owner.client, { price: 3000, isCounted: true });
});
afterAll(cleanUp);

/** No sale, line, payment or stock movement. Approvals asked online are kept on their own, so `asked` allows them. */
async function nothingKept(saleId: string, { asked = false } = {}) {
  const kept = await stored(saleId);
  expect([kept.sale, kept.lines, kept.payments, kept.movements]).toEqual([[], [], [], []]);
  if (!asked) expect(kept.approvals).toEqual([]);
  else expect(kept.approvals.every((one) => one.method === 'online')).toBe(true);
}

describe('the sums', () => {
  test('a wrong line total is refused', async () => {
    const sale = makeSale(cashier, { lines: [{ product: item, quantity: 2 }] });
    sale.lines[0]!.total = 1999;
    sale.total = 1999;
    sale.payments[0]!.amount = 1999;
    expectRefusedSale(await send(cashier, sale), 422, 'invalid', 'line_total');
    await nothingKept(sale.id);
  });

  test('a sale total that is not the sum of its lines is refused', async () => {
    const sale = makeSale(cashier, { lines: [{ product: item }, { product: other }] });
    sale.total = 3999;
    sale.payments[0]!.amount = 3999;
    expectRefusedSale(await send(cashier, sale), 422, 'invalid', 'sale_total');
    await nothingKept(sale.id);
  });

  test('payments that are not equal to the total are refused', async () => {
    const less = makeSale(cashier, { lines: [{ product: item }], payments: [{ method: 'cash', amount: 999 }] });
    less.change = 0;
    expectRefusedSale(await send(cashier, less), 422, 'invalid', 'payments');
    await nothingKept(less.id);
  });

  test('only cash may be more: mobile money, card and bank above the total are refused', async () => {
    for (const method of ['mobile_money', 'card', 'bank'] as const) {
      const sale = makeSale(cashier, { lines: [{ product: item }], payments: [{ method, amount: 1500, reference: `R${randomUUID().slice(0, 8)}` }] });
      expect(sale.change).toBe(500);
      expectRefusedSale(await send(cashier, sale), 422, 'invalid', 'payments');
      await nothingKept(sale.id);
    }
  });

  test('wrong change is refused', async () => {
    for (const change of [0, 499, 501]) {
      const sale = makeSale(cashier, { lines: [{ product: item }], payments: [{ method: 'cash', amount: 1500 }] });
      sale.change = change;
      expectRefusedSale(await send(cashier, sale), 422, 'invalid', 'payments');
      await nothingKept(sale.id);
    }
  });

  test('a cash payment with a reference, fractions and negative amounts are refused as invalid', async () => {
    const spoil: ((sale: ReturnType<typeof makeSale>) => void)[] = [
      (sale) => (sale.payments[0]!.reference = 'QK123'),
      (sale) => (sale.lines[0]!.quantity = 1.5),
      (sale) => (sale.lines[0]!.unitPrice = 999.5),
      (sale) => (sale.total = -1000),
      (sale) => (sale.lines[0]!.discount = -1),
      (sale) => (sale.payments[0]!.amount = 0),
      (sale) => (sale.lines = []),
      (sale) => (sale.lines[0]!.quantity = 0),
    ];
    for (const change of spoil) {
      const sale = makeSale(cashier, { lines: [{ product: item }] });
      change(sale);
      expectRefused(await send(cashier, sale), 400, 'invalid');
      await nothingKept(sale.id);
    }
  });
});

describe('the sale discount is shared with shareDiscount', () => {
  test('1,000 and 3,000 with 400 off: 100 and 300, never 200 and 200', async () => {
    const right = await sell(owner, { lines: [{ product: item }, { product: other }], saleDiscount: 400 });
    expect(right.lines.map((one) => [one.discount, one.total])).toEqual([[100, 900], [300, 2700]]);
    expect((await stored(right.id)).lines.map((one) => one.discount)).toEqual([100, 300]);

    const even = makeSale(owner, { lines: [{ product: item }, { product: other }], saleDiscount: 400 });
    even.lines[0]!.discount = 200;
    even.lines[0]!.total = 800;
    even.lines[1]!.discount = 200;
    even.lines[1]!.total = 2800;
    expectRefusedSale(await send(owner, even), 422, 'invalid', 'sale_discount');
    await nothingKept(even.id);
  });

  test('four lines of 1 with 2 off: the leftover goes to the later lines, [0, 0, 1, 1]', async () => {
    const one = await addProduct(team.owner.client, { price: 1 });
    const lines = [0, 1, 2, 3].map(() => ({ product: one }));
    const right = await sell(owner, { lines, saleDiscount: 2 });
    expect(right.lines.map((line) => line.discount)).toEqual([0, 0, 1, 1]);

    const early = makeSale(owner, { lines, saleDiscount: 2 });
    early.lines.forEach((line, i) => {
      line.discount = i < 2 ? 1 : 0;
      line.total = i < 2 ? 0 : 1;
    });
    expectRefusedSale(await send(owner, early), 422, 'invalid', 'sale_discount');
    await nothingKept(early.id);
  });

  test('three lines of 1,000 with 100 off: 33, 33 and 34, as a device makes it', async () => {
    const lines = [0, 1, 2].map(() => ({ product: item }));
    const right = makeSale(owner, { lines, saleDiscount: 100 });
    expect(right.lines.map((line) => line.discount)).toEqual([33, 33, 34]);
    expect(await send(owner, right)).toMatchObject({ status: 200, body: { saved: right.id } });
  });

  test('three lines of 1,000 with 1 off: [0, 0, 1]', async () => {
    const lines = [0, 1, 2].map(() => ({ product: item }));
    const right = makeSale(owner, { lines, saleDiscount: 1 });
    expect(right.lines.map((line) => line.discount)).toEqual([0, 0, 1]);
    expect(await send(owner, right)).toMatchObject({ status: 200, body: { saved: right.id } });
  });

  test('many sales with a sale discount, shared as the device shares it, are all kept', async () => {
    const third = await addProduct(team.owner.client, { price: 777 });
    const products = [item, other, third];
    for (let round = 0; round < 40; round++) {
      const lines = Array.from({ length: 1 + (round % 5) }, (_, i) => ({ product: products[(round + i) % 3]!, quantity: 1 + ((round * 7 + i) % 3) }));
      const subtotal = makeSale(owner, { lines }).total;
      const sale = makeSale(owner, { lines, saleDiscount: (round * 37) % subtotal });
      const answer = await send(owner, sale);
      expect(answer.status, `${JSON.stringify(answer.body)} for ${JSON.stringify(sale.lines.map((one) => [one.total + one.discount, one.discount]))} and ${sale.saleDiscount}`).toBe(200);
    }
  });

  test('a sale discount with no share in the lines is refused', async () => {
    const sale = makeSale(owner, { lines: [{ product: item }] });
    sale.saleDiscount = 100;
    expectRefusedSale(await send(owner, sale), 422, 'invalid', 'sale_discount');
  });
});

describe('numbers and ids', () => {
  test('a number already used by another sale on the till is refused, and the first sale stays', async () => {
    const first = await sell(cashier, { lines: [{ product: item }] });
    const clash = makeSale(cashier, { lines: [{ product: other }], number: first.number });
    expectRefusedSale(await send(cashier, clash), 409, 'invalid', 'number_used');
    await nothingKept(clash.id);
    expect((await stored(first.id)).lines.map((one) => one.variant_id)).toEqual([item.variants[0]!.id]);
  });

  test('a known sale id with another number is refused', async () => {
    const first = await sell(cashier, { lines: [{ product: item }] });
    const again = { ...makeSale(cashier, { lines: [{ product: item }] }), id: first.id };
    expectRefusedSale(await send(cashier, again), 409, 'invalid', 'id_used');
  });

  test('an unknown item, a shift that was never opened and a till that is not this device are refused', async () => {
    const unknown = makeSale(cashier, { lines: [{ product: item }] });
    unknown.lines[0]!.variantId = randomUUID();
    expectRefusedSale(await send(cashier, unknown), 422, 'invalid', 'unknown_item');

    const noShift = { ...makeSale(cashier, { lines: [{ product: item }] }), shiftId: randomUUID() };
    expectRefusedSale(await send(cashier, noShift), 422, 'invalid', 'no_shift');

    // The manager's own device is not a till: a sale from it for till 1 is refused.
    const elsewhere = makeSale({ ...cashier, client: team.manager.client }, { lines: [{ product: item }] });
    expectRefusedSale(await send({ ...cashier, client: team.manager.client }, elsewhere), 422, 'not_allowed', 'not_this_till');
    for (const sale of [unknown, noShift, elsewhere]) await nothingKept(sale.id);
  });

  test('sending a changed copy of a kept sale changes nothing', async () => {
    const first = await sell(cashier, { lines: [{ product: item }] });
    const before = await stored(first.id);
    const changed = { ...first, lines: [{ ...first.lines[0]!, quantity: 5, total: 5000 }], total: 5000, payments: [{ ...first.payments[0]!, amount: 5000 }] };
    expect(await send(cashier, changed)).toMatchObject({ status: 200, body: { saved: first.id } });
    expect(await stored(first.id)).toEqual(before);
  });
});

describe('approvals', () => {
  let big: Product;
  beforeAll(async () => {
    big = await addProduct(team.owner.client, { price: 35_500 });
  });
  const discounted = (at: Seat) => makeSale(at, { lines: [{ product: big }], saleDiscount: 2000 });

  test('a forged token is refused', async () => {
    const sale = discounted(cashier);
    sale.approvals = [{ id: randomUUID(), action: 'discount_above_limit', amount: 2000, approvedBy: team.manager.me.person.id, method: 'online', token: 'A'.repeat(43) }];
    expectRefusedSale(await send(cashier, sale), 422, 'not_allowed', 'approval_token');
    await nothingKept(sale.id);
  });

  test('a real token with its approver, action or id changed is refused', async () => {
    const sale = discounted(cashier);
    const real = await approve(cashier, sale.id, 'discount_above_limit', team.manager, 2000);
    for (const spoilt of [
      { ...real, approvedBy: team.owner.me.person.id },
      { ...real, id: randomUUID() },
      { ...real, token: `${real.token!.slice(0, -2)}AA` },
    ]) {
      expectRefusedSale(await send(cashier, { ...sale, approvals: [spoilt] }), 422, 'not_allowed', 'approval_token');
    }
    // The same amount, so only the action differs.
    const reference = await approve(cashier, sale.id, 'reference_used_before', team.manager, 2000);
    expectRefusedSale(await send(cashier, { ...sale, approvals: [{ ...reference, action: 'discount_above_limit' }] }), 422, 'not_allowed', 'approval_token');
    // An approval for something else does not cover the discount.
    expectRefusedSale(await send(cashier, { ...sale, approvals: [reference] }), 422, 'not_allowed', 'approval_needed:discount_above_limit');
    await nothingKept(sale.id, { asked: true });
    expect((await send(cashier, { ...sale, approvals: [real] })).status).toBe(200);
  });

  test('a token for another sale, or one already used, is refused', async () => {
    const first = discounted(cashier);
    first.approvals = [await approve(cashier, first.id, 'discount_above_limit', team.manager, 2000)];
    expect((await send(cashier, first)).status).toBe(200);
    // Used again on a new sale.
    const second = discounted(cashier);
    second.approvals = first.approvals;
    expectRefusedSale(await send(cashier, second), 422, 'not_allowed', 'approval_token');
    // Asked for a sale that is not this one.
    const third = discounted(cashier);
    third.approvals = [await approve(cashier, randomUUID(), 'discount_above_limit', team.manager, 2000)];
    expectRefusedSale(await send(cashier, third), 422, 'not_allowed', 'approval_token');
    await nothingKept(second.id);
    await nothingKept(third.id);
  });

  test('a cashier or stock keeper cannot approve, and a wrong password is the sign-in answer', async () => {
    const sale = discounted(cashier);
    for (const person of [team.cashier, team.stockKeeper, team.helper]) {
      expectRefused(await cashier.client.post('/approvals', { action: 'discount_above_limit', saleId: sale.id, amount: 2000, login: person.email, password: person.password }), 403, 'not_allowed');
    }
    expectRefused(await cashier.client.post('/approvals', { action: 'discount_above_limit', saleId: sale.id, amount: 2000, login: team.manager.email, password: `${team.manager.password}x` }), 401, 'wrong_sign_in');
    expectRefused(await cashier.client.post('/approvals', { action: 'discount_above_limit', saleId: sale.id, amount: 2000, login: 'nobody-here@example.test', password: team.manager.password }), 401, 'wrong_sign_in');
    expect((await admin.query('select from approval where target_id = $1', [sale.id])).rowCount).toBe(0);
  });

  test('a manager cannot approve their own sale; an owner can', async () => {
    const reference = `QK${randomUUID().slice(0, 8)}`;
    const payments = [{ method: 'mobile_money' as const, amount: 35_500, reference }];
    await sell(cashier, { lines: [{ product: big }], payments });

    const managers = makeSale(manager, { lines: [{ product: big }], payments });
    expectRefused(await manager.client.post('/approvals', { action: 'reference_used_before', saleId: managers.id, amount: 35_500, login: team.manager.email, password: team.manager.password }), 403, 'not_allowed');
    expectRefusedSale(await send(manager, managers), 422, 'not_allowed', 'approval_needed:reference_used_before');
    managers.approvals = [await approve(manager, managers.id, 'reference_used_before', team.owner, 35_500)];
    expect((await send(manager, managers)).status).toBe(200);

    const owners = makeSale(owner, { lines: [{ product: big }], payments });
    owners.approvals = [await approve(owner, owners.id, 'reference_used_before', team.owner, 35_500)];
    expect((await send(owner, owners)).status).toBe(200);
    const kept = await stored(owners.id);
    expect(kept.approvals.map((one) => [one.asked_by, one.approved_by])).toEqual([[team.owner.me.person.id, team.owner.me.person.id]]);
  });

  test("an offline approval signed with the manager's key for this device is kept and flagged", async () => {
    const key = await deviceKey(manager.client);
    const sale = discounted(cashier);
    sale.approvals = [offlineApproval(key, sale.id, 'discount_above_limit', 2000)];
    expect(await send(cashier, sale)).toMatchObject({ status: 200, body: { saved: sale.id, flagged: true } });
    const kept = await stored(sale.id);
    expect(kept.sale[0].flags).toContain('offline_approval');
    expect(kept.approvals.map((one) => [one.method, one.approved_by, one.asked_by])).toEqual([
      ['offline', team.manager.me.person.id, team.cashier.me.person.id],
    ]);
  });

  test('the key from an online approval works offline on the same device later', async () => {
    const first = discounted(cashier);
    const answer = await cashier.client.post<ApprovalToken>('/approvals', { action: 'discount_above_limit', saleId: first.id, amount: 2000, login: team.owner.email, password: team.owner.password });
    expect(answer.status).toBe(200);
    // Sealed under the owner's password (phase 5 security review); the till opens it with that password.
    expect(answer.body.sealedKey).toMatchObject({ personId: team.owner.me.person.id, deviceId: cashier.client.deviceId });
    const key = openSealed(answer.body.sealedKey, team.owner.password);
    const later = discounted(cashier);
    later.approvals = [offlineApproval(key, later.id, 'discount_above_limit', 2000)];
    expect(await send(cashier, later)).toMatchObject({ status: 200, body: { flagged: true } });
  });

  test('a bad or missing signature, or one for another sale, action, device or approver, is refused', async () => {
    const key = await deviceKey(manager.client);
    const sale = discounted(cashier);
    const good = offlineApproval(key, sale.id, 'discount_above_limit', 2000);
    const flipped = good.token!.slice(0, -1) + (good.token!.endsWith('0') ? '1' : '0');
    const spoilt = [
      { ...good, token: flipped },
      { ...good, token: '' },
      { ...good, token: undefined as unknown as string },
      { ...good, token: good.token!.toUpperCase() },
      offlineApproval(key, randomUUID(), 'discount_above_limit', 2000, { id: good.id }),
      { ...offlineApproval(key, sale.id, 'reference_used_before', 2000, { id: good.id }), action: 'discount_above_limit' as const },
      offlineApproval(key, sale.id, 'discount_above_limit', 2000, { id: good.id, deviceId: randomUUID() }),
      // The manager's key, signed as if the owner approved.
      offlineApproval(key, sale.id, 'discount_above_limit', 2000, { approvedBy: team.owner.me.person.id }),
      // A key nobody was given.
      offlineApproval(forgedKey(team.manager.me.person.id, cashier.client.deviceId), sale.id, 'discount_above_limit', 2000),
      { ...good, id: randomUUID() },
    ];
    for (const approval of spoilt) {
      expectRefusedSale(await send(cashier, { ...sale, approvals: [approval] }), 422, 'not_allowed', 'approval_invalid');
    }
    await nothingKept(sale.id);
    expect((await send(cashier, { ...sale, approvals: [good] })).status).toBe(200);
  });

  test('a manager whose key is for another device cannot approve on this one', async () => {
    const elsewhere = await deviceKey(team.manager.client);
    expect(elsewhere.deviceId).not.toBe(cashier.client.deviceId);
    const sale = discounted(cashier);
    sale.approvals = [offlineApproval(elsewhere, sale.id, 'discount_above_limit', 2000, { deviceId: cashier.client.deviceId })];
    expectRefusedSale(await send(cashier, sale), 422, 'not_allowed', 'approval_invalid');
    sale.approvals = [offlineApproval(elsewhere, sale.id, 'discount_above_limit', 2000)];
    expectRefusedSale(await send(cashier, sale), 422, 'not_allowed', 'approval_invalid');
    await nothingKept(sale.id);
  });

  test('only a manager or owner gets a device key', async () => {
    for (const person of [team.cashier, team.stockKeeper, team.helper]) {
      expectRefused(await person.client.post('/device-key'), 403, 'not_allowed');
    }
    expectRefused(await cashier.client.post('/device-key'), 403, 'not_allowed');
    expectRefused(await new Client(cashier.client.deviceId).post('/device-key'), 401, 'not_signed_in');
    const { rows } = await admin.query('select person_id from device_key where person_id = any($1)', [
      [team.cashier, team.stockKeeper, team.helper].map((one) => one.me.person.id),
    ]);
    expect(rows).toEqual([]);
  });

  test('a cashier claiming to approve themselves offline is refused', async () => {
    const sale = discounted(cashier);
    sale.approvals = [offlineApproval(forgedKey(team.cashier.me.person.id, cashier.client.deviceId), sale.id, 'discount_above_limit', 2000)];
    expectRefusedSale(await send(cashier, sale), 422, 'not_allowed', 'approval_invalid');
    await nothingKept(sale.id);
  });

  test('an approver who is no longer a manager is refused, online and offline, with a real key', async () => {
    const former = await addManager(team.owner);
    const onTill = await signInOn(cashier.client.deviceId, former);
    const key = await deviceKey(onTill);
    const offline = discounted(cashier);
    offline.approvals = [offlineApproval(key, offline.id, 'discount_above_limit', 2000)];
    const online = discounted(cashier);
    online.approvals = [await approve(cashier, online.id, 'discount_above_limit', former, 2000)];
    const changed = await team.owner.client.put(`/people/${former.membershipId}/roles`, { roles: ['cashier'] });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expectRefusedSale(await send(cashier, offline), 422, 'not_allowed', 'approval_invalid');
    expectRefusedSale(await send(cashier, online), 422, 'not_allowed', 'approval_invalid');
    await nothingKept(offline.id);
    await nothingKept(online.id, { asked: true });
  });

  test('a manager cannot approve their own sale offline; an owner can', async () => {
    const reference = `QK${randomUUID().slice(0, 8)}`;
    const payments = [{ method: 'mobile_money' as const, amount: 35_500, reference }];
    await sell(cashier, { lines: [{ product: big }], payments });
    const managers = makeSale(manager, { lines: [{ product: big }], payments });
    managers.approvals = [offlineApproval(await deviceKey(manager.client), managers.id, 'reference_used_before', 35_500)];
    expectRefusedSale(await send(manager, managers), 422, 'not_allowed', 'approval_invalid');
    await nothingKept(managers.id);

    const owners = makeSale(owner, { lines: [{ product: big }], payments });
    owners.approvals = [offlineApproval(await deviceKey(owner.client), owners.id, 'reference_used_before', 35_500)];
    expect(await send(owner, owners)).toMatchObject({ status: 200, body: { flagged: true } });
  });
});
