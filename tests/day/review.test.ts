import { randomUUID } from 'node:crypto';
import type { Approval, ApprovalAction, ApprovalToken, Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Seat, type Team, addProduct, addStock, admin, approve, cashBody, cleanUp, closeBody, closeShift, countBody, countShift,
  counted, deviceKey, discountOf, expectAnswer, expectRefusedSale, giveBack, makeReturn, makeSale, makeTeam, makeTill, offlineApproval,
  openShift, openSealed, outOf, seat, sell, send, sendReturn, signInOn, storedReturn,
} from './helpers.js';

// The phase 5 security review (phase-5.md, "Decided in the security review"): sealed keys, every
// approval bound to its amount, a closed till takes nothing, counts not dated ahead, and refunds
// going back the way the sale was paid.

let team: Team;
let cashier: Seat;
let item: Product;
let big: Product;

beforeAll(async () => {
  team = await makeTeam();
  const till = await makeTill(team.owner.client);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
  // The manager on the till too, so their key for this device exists.
  await signInOn(till.deviceId, team.manager);
  item = await addProduct(team.owner.client, { price: 2_500, isCounted: true });
  big = await addProduct(team.owner.client, { price: 35_500, isCounted: true });
  await addStock(team.owner.me.current!.id, item, 100);
  await addStock(team.owner.me.current!.id, big, 100);
});
afterAll(cleanUp);

const ask = (action: ApprovalAction, saleId: string, amount: number, who = team.manager) =>
  cashier.client.post<ApprovalToken & Record<string, unknown>>('/approvals', { action, saleId, amount, login: who.email, password: who.password });

describe('the approver key on the till', () => {
  test('is never in the clear in an /approvals answer, and opens only with the approver’s password', async () => {
    const sale = makeSale(cashier, { lines: [{ product: big }], saleDiscount: 2_000 });
    const answer = await ask('discount_above_limit', sale.id, 2_000);
    expect(answer.status).toBe(200);
    expect(Object.keys(answer.body).sort()).toEqual(['approvalId', 'approvedBy', 'sealedKey', 'token']);
    expect(Object.keys(answer.body.sealedKey).sort()).toEqual(['data', 'deviceId', 'iv', 'personId', 'salt']);
    expect(answer.body.sealedKey).toMatchObject({ personId: team.manager.me.person.id, deviceId: cashier.client.deviceId });
    expect(Buffer.from(answer.body.sealedKey.salt, 'base64url')).toHaveLength(16);
    expect(Buffer.from(answer.body.sealedKey.iv, 'base64url')).toHaveLength(12);
    // 32 key bytes and the 16 byte tag.
    expect(Buffer.from(answer.body.sealedKey.data, 'base64url')).toHaveLength(48);

    const key = openSealed(answer.body.sealedKey, team.manager.password);
    expect(Buffer.from(key.key, 'base64url')).toHaveLength(32);
    const text = JSON.stringify(answer.body);
    expect(text).not.toContain(key.key);
    expect(text).not.toContain(Buffer.from(key.key, 'base64url').toString('base64'));
    expect(text).not.toContain(Buffer.from(key.key, 'base64url').toString('hex'));
    // Not with the cashier's password, the owner's, or the manager's with a letter changed.
    for (const password of [team.cashier.password, team.owner.password, `${team.manager.password}x`, '']) {
      expect(() => openSealed(answer.body.sealedKey, password)).toThrow();
    }
    // It is the key the server checks offline approvals with.
    const later = makeSale(cashier, { lines: [{ product: big }], saleDiscount: 2_000 });
    later.approvals = [offlineApproval(key, later.id, 'discount_above_limit', 2_000)];
    expect(await send(cashier, later)).toMatchObject({ status: 200, body: { saved: later.id, flagged: true } });
    // Two approvals give two seals with fresh salt and iv.
    const again = await ask('discount_above_limit', randomUUID(), 2_000);
    expect(again.body.sealedKey.salt).not.toBe(answer.body.sealedKey.salt);
    expect(again.body.sealedKey.iv).not.toBe(answer.body.sealedKey.iv);
  });

  test('the key is not in the audit or the approval rows either', async () => {
    const answer = await ask('discount_above_limit', randomUUID(), 1);
    const key = openSealed(answer.body.sealedKey, team.manager.password);
    const audit = await admin.query(`select after::text as after from audit_event where action = 'approval' and target_id = (select target_id from approval where id = $1)`, [answer.body.approvalId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].after).not.toContain(key.key);
    expect(audit.rows[0].after).toContain('"amount": 1');
    const row = await admin.query('select row_to_json(a)::text as row from approval a where id = $1', [answer.body.approvalId]);
    expect(row.rows[0].row).not.toContain(key.key);
  });

  test('an amount that is not a whole number, or below 0 except for a close, is refused', async () => {
    for (const [action, amount] of [['refund', -1], ['discount_above_limit', -1], ['reference_used_before', -5], ['refund', 1.5], ['close_shift', 0.5], ['refund', '100'], ['refund', null], ['close_shift', 2_147_483_648]] as const) {
      const answer = await cashier.client.post('/approvals', { action, saleId: randomUUID(), amount, login: team.manager.email, password: team.manager.password });
      expect({ action, amount, status: answer.status }).toEqual({ action, amount, status: 400 });
    }
    const missing = await cashier.client.post('/approvals', { action: 'refund', saleId: randomUUID(), login: team.manager.email, password: team.manager.password });
    expect(missing.status).toBe(400);
    expect((await ask('close_shift', randomUUID(), -2_500)).status).toBe(200);
  });
});

describe('every approval is bound to its amount', () => {
  /** A sale needing a discount approval of 2,000. */
  const discounted = () => makeSale(cashier, { lines: [{ product: big }], saleDiscount: 2_000 });

  /** Online with another amount, the right token for another amount, and the amount changed after. */
  async function onlineCases(targetId: string, action: ApprovalAction, right: number): Promise<Approval[]> {
    const wrong = await approve(cashier, targetId, action, team.manager, right + 1);
    const real = await approve(cashier, targetId, action, team.manager, right);
    return [wrong, { ...real, amount: right - 1 }];
  }

  test('discount_above_limit: the whole discount', async () => {
    const sale = discounted();
    expect(discountOf(sale)).toBe(2_000);
    const [wrong, changed] = await onlineCases(sale.id, 'discount_above_limit', 2_000);
    expectRefusedSale(await send(cashier, { ...sale, approvals: [wrong!] }), 422, 'not_allowed', 'approval_amount');
    expectRefusedSale(await send(cashier, { ...sale, approvals: [changed!] }), 422, 'not_allowed', 'approval_amount');
    // An approval for 1,775 does not cover 2,000, offline either.
    const tillKey = await deviceKey(await signInOn(cashier.till.deviceId, team.manager));
    expect(tillKey.deviceId).toBe(cashier.client.deviceId);
    expectRefusedSale(await send(cashier, { ...sale, approvals: [offlineApproval(tillKey, sale.id, 'discount_above_limit', 1_775)] }), 422, 'not_allowed', 'approval_amount');
    // Signed for 1,775 but saying 2,000.
    expectRefusedSale(await send(cashier, { ...sale, approvals: [{ ...offlineApproval(tillKey, sale.id, 'discount_above_limit', 1_775), amount: 2_000 }] }), 422, 'not_allowed', 'approval_invalid');
    expect((await admin.query('select from sale where id = $1', [sale.id])).rowCount).toBe(0);
    expect((await send(cashier, { ...sale, approvals: [offlineApproval(tillKey, sale.id, 'discount_above_limit', 2_000)] })).status).toBe(200);
  });

  test('reference_used_before: the payments whose reference was used before', async () => {
    const reference = `QK${randomUUID().slice(0, 8).toUpperCase()}`;
    await sell(cashier, { lines: [{ product: item }], payments: [{ method: 'mobile_money', amount: 2_500, reference }] });
    // 35,500: 30,000 by that reference again and 5,500 in cash. The approval is for 30,000.
    const sale = makeSale(cashier, { lines: [{ product: big }], payments: [{ method: 'mobile_money', amount: 30_000, reference }, { method: 'cash', amount: 5_500 }] });
    for (const approval of await onlineCases(sale.id, 'reference_used_before', 30_000)) {
      expectRefusedSale(await send(cashier, { ...sale, approvals: [approval] }), 422, 'not_allowed', 'approval_amount');
    }
    const whole = await approve(cashier, sale.id, 'reference_used_before', team.manager, 35_500);
    expectRefusedSale(await send(cashier, { ...sale, approvals: [whole] }), 422, 'not_allowed', 'approval_amount');
    const tillKey = await deviceKey(await signInOn(cashier.till.deviceId, team.manager));
    expectRefusedSale(await send(cashier, { ...sale, approvals: [offlineApproval(tillKey, sale.id, 'reference_used_before', 2_500)] }), 422, 'not_allowed', 'approval_amount');
    expect((await send(cashier, { ...sale, approvals: [await approve(cashier, sale.id, 'reference_used_before', team.manager, 30_000)] })).status).toBe(200);
    expect((await admin.query('select amount from approval where target_id = $1 and amount = 30000', [sale.id])).rowCount).toBeGreaterThan(0);
  });

  test('refund: the money going out, not the return’s value', async () => {
    const first = await sell(cashier, { lines: [{ product: item, quantity: 4 }] });
    const ret = makeReturn(cashier, { sale: first, lines: [{ index: 0, quantity: 2 }] });
    expect(outOf(ret)).toBe(5_000);
    for (const approval of await onlineCases(ret.id, 'refund', 5_000)) {
      expectAnswer(await sendReturn(cashier, { ...ret, approvals: [approval] }), 422, { code: 'not_allowed', reason: 'approval_amount' });
    }
    // An approval of a small refund cannot be used for a larger one.
    const small = makeReturn(cashier, { sale: first, lines: [{ index: 0, quantity: 1 }] });
    const forSmall = await approve(cashier, ret.id, 'refund', team.manager, outOf(small));
    expectAnswer(await sendReturn(cashier, { ...ret, approvals: [forSmall] }), 422, { code: 'not_allowed', reason: 'approval_amount' });
    const managerOnTill = await signInOn(cashier.till.deviceId, team.manager);
    const tillKey = await deviceKey(managerOnTill);
    expectAnswer(await sendReturn(cashier, { ...ret, approvals: [offlineApproval(tillKey, ret.id, 'refund', 2_500)] }), 422, { code: 'not_allowed', reason: 'approval_amount' });
    expectAnswer(await sendReturn(cashier, { ...ret, approvals: [{ ...offlineApproval(tillKey, ret.id, 'refund', 2_500), amount: 5_000 }] }), 422, { code: 'not_allowed', reason: 'approval_invalid' });
    // A swap's refund approval is for the difference only.
    const swapId = randomUUID();
    const swap = makeReturn(cashier, { sale: first, lines: [{ index: 0, quantity: 2 }], swapCredit: 3_000, swapSaleId: swapId });
    expect(outOf(swap)).toBe(2_000);
    const forValue = await approve(cashier, swap.id, 'refund', team.manager, 5_000);
    expectAnswer(await sendReturn(cashier, { ...swap, approvals: [forValue] }), 422, { code: 'not_allowed', reason: 'approval_amount' });
    expect((await storedReturn(ret.id)).ret).toHaveLength(0);
    // Every online approval gives the manager a fresh key here, so the latest one signs.
    await giveBack(cashier, { ...ret, approvals: [offlineApproval(await deviceKey(managerOnTill), ret.id, 'refund', 5_000)] }, true);
  });

  test('close_shift: counted − expected, below 0 when missing', async () => {
    const shift = await openShift(cashier.client, cashier.till, 10_000);
    const at = { ...cashier, shiftId: shift };
    await counted(cashier.client, shift, 9_000);
    for (const approval of await onlineCases(shift, 'close_shift', -1_000)) {
      expectAnswer(await closeShift(cashier.client, shift, closeBody([approval], 'Test: short')), 422, { code: 'not_allowed', reason: 'approval_amount' });
    }
    // The difference the other way round, as if 1,000 were extra.
    const turned = await approve(at, shift, 'close_shift', team.manager, 1_000);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([turned], 'Test: short')), 422, { code: 'not_allowed', reason: 'approval_amount' });
    const tillKey = await deviceKey(await signInOn(cashier.till.deviceId, team.manager));
    expectAnswer(await closeShift(cashier.client, shift, closeBody([offlineApproval(tillKey, shift, 'close_shift', 0)], 'Test: short')), 422, { code: 'not_allowed', reason: 'approval_amount' });
    expectAnswer(await closeShift(cashier.client, shift, closeBody([{ ...offlineApproval(tillKey, shift, 'close_shift', 0), amount: -1_000 }], 'Test: short')), 422, {
      code: 'not_allowed', reason: 'approval_invalid',
    });
    expect((await admin.query('select from shift_close where shift_id = $1', [shift])).rowCount).toBe(0);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([offlineApproval(tillKey, shift, 'close_shift', -1_000)], 'Test: short')), 204);
    expect((await admin.query('select amount, method from approval where target_id = $1 and method = $2', [shift, 'offline'])).rows).toEqual([{ amount: -1_000, method: 'offline' }]);
  });

  test('a close whose difference changed after a late sale needs an approval for the new difference', async () => {
    const shift = await openShift(cashier.client, cashier.till, 0);
    const at = { ...cashier, shiftId: shift };
    const countedAt = new Date();
    await counted(cashier.client, shift, 0, { deviceTime: countedAt.toISOString() });
    const late = { ...makeSale(at, { lines: [{ product: item }] }), deviceTime: new Date(countedAt.getTime() - 60_000).toISOString() };
    expect((await send(at, late)).status).toBe(200);
    const old = await approve(at, shift, 'close_shift', team.manager, 0);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([old], 'Test: late sale')), 422, { code: 'not_allowed', reason: 'approval_amount' });
    const now = await approve(at, shift, 'close_shift', team.manager, -2_500);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([now], 'Test: late sale')), 204);
  });
});

describe('a closed till takes nothing more', () => {
  test('a sale, a return or cash after the close is refused shift_closed, whatever its device time', async () => {
    const shift = await openShift(cashier.client, cashier.till, 0);
    const at = { ...cashier, shiftId: shift };
    const opened = new Date();
    const sold = await sell(at, { lines: [{ product: item }] });
    await counted(cashier.client, shift, 2_500);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([await approve(at, shift, 'close_shift', team.manager, 0)], null)), 204);
    for (const deviceTime of [new Date(opened.getTime() + 1).toISOString(), new Date().toISOString(), new Date(Date.now() + 60_000).toISOString()]) {
      const sale = { ...makeSale(at, { lines: [{ product: item }] }), deviceTime };
      expectRefusedSale(await send(at, sale), 409, 'invalid', 'shift_closed');
      const ret = makeReturn(at, { sale: sold, lines: [{ index: 0, quantity: 1 }], deviceTime });
      ret.approvals = [await approve(at, ret.id, 'refund', team.manager, outOf(ret))];
      expectAnswer(await sendReturn(at, ret), 409, { code: 'invalid', reason: 'shift_closed' });
      expectAnswer(await at.client.post('/cash-movements', cashBody(at, 'out', 500, { deviceTime })), 409, { code: 'invalid', reason: 'shift_closed' });
    }
    expect((await admin.query('select from sale where shift_id = $1', [shift])).rowCount).toBe(1);
    expect((await admin.query('select from sale_return where shift_id = $1', [shift])).rowCount).toBe(0);
    expect((await admin.query('select from cash_movement where shift_id = $1', [shift])).rowCount).toBe(0);
  });
});

describe('a count may not be dated ahead', () => {
  test('more than 5 minutes ahead is refused device_time; 4 minutes ahead is taken; the close the same', async () => {
    const shift = await openShift(cashier.client, cashier.till, 0);
    const ahead = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    for (const minutes of [6, 60, 23 * 60]) {
      expectAnswer(await countShift(cashier.client, shift, countBody(0, { deviceTime: ahead(minutes) })), 422, { code: 'invalid', reason: 'device_time' });
    }
    expect((await admin.query('select from shift_count where shift_id = $1', [shift])).rowCount).toBe(0);
    await counted(cashier.client, shift, 0, { deviceTime: ahead(4) });
    const approval = await approve({ ...cashier, shiftId: shift }, shift, 'close_shift', team.manager, 0);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([approval], null, ahead(6))), 422, { code: 'invalid', reason: 'device_time' });
    expectAnswer(await closeShift(cashier.client, shift, closeBody([approval], null, ahead(4.5))), 204);
  });
});

describe('refunds go back the way the sale was paid', () => {
  test('a mobile money sale is not refunded in cash from the till', async () => {
    const sale = await sell(cashier, { lines: [{ product: item }], payments: [{ method: 'mobile_money', amount: 2_500, reference: `QK${randomUUID().slice(0, 8)}` }] });
    const inCash = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }] });
    inCash.approvals = [await approve(cashier, inCash.id, 'refund', team.manager, 2_500)];
    expectAnswer(await sendReturn(cashier, inCash), 422, { code: 'invalid', reason: 'refund_method' });
    const byCard = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }], refunds: [{ method: 'card', amount: 2_500, reference: 'Test-card-9' }] });
    byCard.approvals = [await approve(cashier, byCard.id, 'refund', team.manager, 2_500)];
    expectAnswer(await sendReturn(cashier, byCard), 422, { code: 'invalid', reason: 'refund_method' });
    const back = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }], refunds: [{ method: 'mobile_money', amount: 2_500, reference: `QK${randomUUID().slice(0, 8)}` }] });
    back.approvals = [await approve(cashier, back.id, 'refund', team.manager, 2_500)];
    await giveBack(cashier, back);
  });

  test('each method at most what was paid with it (cash less change), less earlier refunds', async () => {
    // 10,000: 6,000 by mobile money and 5,000 cash taken with 1,000 change, so 4,000 in cash.
    const sale = await sell(cashier, {
      lines: [{ product: item, quantity: 4 }],
      payments: [{ method: 'mobile_money', amount: 6_000, reference: `QK${randomUUID().slice(0, 8)}` }, { method: 'cash', amount: 5_000 }],
    });
    expect(sale.change).toBe(1_000);
    const mm = (amount: number) => ({ method: 'mobile_money' as const, amount, reference: `QK${randomUUID().slice(0, 8)}` });
    const tryReturn = async (quantity: number, already: number, refunds: Parameters<typeof makeReturn>[1]['refunds']) => {
      const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity, already }], refunds });
      ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
      return { ret, answer: await sendReturn(cashier, ret) };
    };
    // Three back, 7,500: all in cash is more than the 4,000 cash.
    expectAnswer((await tryReturn(3, 0, [{ method: 'cash', amount: 7_500 }])).answer, 422, { code: 'invalid', reason: 'refund_method' });
    expectAnswer((await tryReturn(3, 0, [{ method: 'cash', amount: 4_500 }, mm(3_000)])).answer, 422, { code: 'invalid', reason: 'refund_method' });
    expectAnswer((await tryReturn(3, 0, [{ method: 'cash', amount: 500 }, mm(7_000)])).answer, 422, { code: 'invalid', reason: 'refund_method' });
    const first = await tryReturn(3, 0, [mm(6_000), { method: 'cash', amount: 1_500 }]);
    expect(first.answer.status, JSON.stringify(first.answer.body)).toBe(200);
    // The last one, 2,500: mobile money is used up; 2,500 cash is left.
    expectAnswer((await tryReturn(1, 3, [mm(2_500)])).answer, 422, {
      code: 'invalid', reason: 'refund_method',
    });
    const last = await tryReturn(1, 3, [{ method: 'cash', amount: 2_500 }]);
    expect(last.answer.status, JSON.stringify(last.answer.body)).toBe(200);
    const refunds = await admin.query(
      `select f.method, sum(f.amount)::int as amount from return_refund f join sale_return r on r.id = f.return_id where r.original_sale_id = $1 group by f.method order by f.method`,
      [sale.id],
    );
    expect(refunds.rows).toEqual([{ method: 'cash', amount: 4_000 }, { method: 'mobile_money', amount: 6_000 }]);
  });
});
