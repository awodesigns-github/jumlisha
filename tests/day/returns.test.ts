import { randomUUID } from 'node:crypto';
import type { Product, SaleDetail, SaleForReturn, Today } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Seat, type Team, addProduct, addStock, admin, approve, cleanUp, deviceKey, expectAnswer, expectRefusedSale, forgedKey, giveBack,
  heldStock, makeReturn, makeTeam, makeTill, offlineApproval, seat, sell, send, sendReturn, signInOn, storedReturn, swapSale, stored, outOf,
} from './helpers.js';

// tests.md, Stage 2: Return, Discounted return, Swap and Own refund, against the real server.

let team: Team;
let businessId: string;
let cashier: Seat;
let manager: Seat;
let owner: Seat;
let shirt: Product;
let dress: Product;
let water: Product;

beforeAll(async () => {
  team = await makeTeam();
  businessId = team.owner.me.current!.id;
  const till = await makeTill(team.owner.client);
  owner = await seat(team.owner.client, till);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
  manager = await seat(await signInOn(till.deviceId, team.manager), till);
  shirt = await addProduct(team.owner.client, { price: 18_000, cost: 12_000, isCounted: true });
  dress = await addProduct(team.owner.client, { price: 20_000, cost: 14_000, isCounted: true });
  water = await addProduct(team.owner.client, { price: 2_500, cost: 1_800, isCounted: true });
  for (const one of [shirt, dress, water]) await addStock(businessId, one, 100);
});
afterAll(cleanUp);

const variant = (product: Product) => product.variants[0]!.id;

describe('Return', () => {
  test('2 of 3 bought come back, then 1 more, then none', async () => {
    const sale = await sell(cashier, { lines: [{ product: water, quantity: 3 }] });
    const before = await heldStock(variant(water));

    const first = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 2 }] });
    expect(first.value).toBe(5_000);
    first.approvals = [await approve(cashier, first.id, 'refund', team.manager, outOf(first))];
    await giveBack(cashier, first);
    const kept = await storedReturn(first.id);
    expect(kept.ret[0]).toMatchObject({ value: 5_000, swap_credit: 0, person_id: team.cashier.me.person.id, shift_id: cashier.shiftId, flags: [] });
    expect(kept.lines.map((one) => [one.quantity, one.base_quantity, one.goes_to, one.value])).toEqual([[2, 2, 'shelf', 5_000]]);
    expect(kept.refunds.map((one) => [one.method, one.amount])).toEqual([['cash', 5_000]]);
    expect(kept.movements).toEqual([{ quantity: 2, reason: 'return', variant_id: variant(water) }]);
    expect(await heldStock(variant(water))).toBe(before + 2);

    const found = await cashier.client.get<SaleForReturn[]>(`/sales/find?tillNumber=${cashier.till.till.number}&saleNumber=${sale.number}`);
    expect(found.body.map((one) => one.id)).toEqual([sale.id]);
    expect(found.body[0]!.lines.map((one) => [one.quantity, one.returned, one.total])).toEqual([[3, 2, 7_500]]);

    const second = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1, already: 2 }] });
    expect(second.value).toBe(2_500);
    second.approvals = [await approve(cashier, second.id, 'refund', team.manager, outOf(second))];
    await giveBack(cashier, second);

    const third = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1, already: 2 }] });
    third.approvals = [await approve(cashier, third.id, 'refund', team.manager, outOf(third))];
    expectAnswer(await sendReturn(cashier, third), 409, { code: 'invalid', reason: 'more_than_left' });
    expect(await heldStock(variant(water))).toBe(before + 3);
    // The first sale never changes.
    const original = await stored(sale.id);
    expect(original.sale[0]).toMatchObject({ total: 7_500, status: 'completed' });
    expect(original.lines.map((one) => one.total)).toEqual([7_500]);
  });

  test('two returns of the last units at the same moment: only one is kept', async () => {
    const sale = await sell(cashier, { lines: [{ product: water, quantity: 2 }] });
    const before = await heldStock(variant(water));
    const a = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 2 }] });
    const b = makeReturn(manager, { sale, lines: [{ index: 0, quantity: 2 }] });
    a.approvals = [await approve(cashier, a.id, 'refund', team.manager, outOf(a))];
    b.approvals = [await approve(manager, b.id, 'refund', team.owner, outOf(b))];
    const answers = await Promise.all([sendReturn(cashier, a), sendReturn(manager, b)]);
    expect(answers.map((one) => one.status).sort()).toEqual([200, 409]);
    expect(answers.find((one) => one.status === 409)!.body).toEqual({ code: 'invalid', reason: 'more_than_left' });
    const total = await admin.query('select coalesce(sum(r.quantity), 0)::int as n from return_line r join sale_line l on l.id = r.sale_line_id where l.sale_id = $1', [sale.id]);
    expect(total.rows[0].n).toBe(2);
    expect(await heldStock(variant(water))).toBe(before + 2);
  });

  test('the same return sent three times, also at once, is kept once', async () => {
    const sale = await sell(cashier, { lines: [{ product: water, quantity: 1 }] });
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }] });
    ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
    const answers = await Promise.all([sendReturn(cashier, ret), sendReturn(cashier, ret), sendReturn(cashier, ret)]);
    for (const one of answers) expect({ status: one.status, body: one.body }).toEqual({ status: 200, body: { saved: ret.id, flagged: false } });
    const kept = await storedReturn(ret.id);
    expect([kept.ret.length, kept.lines.length, kept.refunds.length, kept.movements.length]).toEqual([1, 1, 1, 1]);
    // Its id used for another sale's return, or by another person, is refused.
    const other = await sell(cashier, { lines: [{ product: water }] });
    expectAnswer(await sendReturn(cashier, { ...makeReturn(cashier, { sale: other, lines: [{ index: 0, quantity: 1 }] }), id: ret.id }), 409, { code: 'invalid', reason: 'id_used' });
    expectAnswer(await sendReturn(manager, { ...ret, approvals: [] }), 409, { code: 'invalid', reason: 'id_used' });
  });

  test('damaged goods come back and go out again: stock does not change, the loss stays in the history', async () => {
    const sale = await sell(cashier, { lines: [{ product: water, quantity: 2 }] });
    const before = await heldStock(variant(water));
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 2, goesTo: 'damaged' }], reason: 'Test: bottle leaking' });
    ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
    await giveBack(cashier, ret);
    const kept = await storedReturn(ret.id);
    expect(kept.lines.map((one) => one.goes_to)).toEqual(['damaged']);
    expect(kept.movements.map((one) => [one.quantity, one.reason])).toEqual([[2, 'return'], [-2, 'damage']]);
    expect(await heldStock(variant(water))).toBe(before);
  });

  test('a carton comes back as its pieces', async () => {
    const unitId = randomUUID();
    const soda = await addProduct(team.owner.client, { price: 1_200, isCounted: true, units: [{ id: unitId, name: 'Carton', contains: 24, price: 26_000 }] });
    await addStock(businessId, soda, 48);
    const sale = await sell(cashier, { lines: [{ product: soda, unitId, quantity: 2 }] });
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }] });
    expect(ret.value).toBe(26_000);
    ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
    await giveBack(cashier, ret);
    const kept = await storedReturn(ret.id);
    expect(kept.lines.map((one) => [one.quantity, one.base_quantity])).toEqual([[1, 24]]);
    expect(await heldStock(variant(soda))).toBe(48 - 48 + 24);
  });

  test('money going out needs a manager or owner', async () => {
    const sale = await sell(cashier, { lines: [{ product: water }] });
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }] });
    expectAnswer(await sendReturn(cashier, ret), 422, { code: 'not_allowed', reason: 'approval_needed:refund' });
    // An approval for another return does not count, nor a forged or reused one.
    const elsewhere = await approve(cashier, randomUUID(), 'refund', team.manager, 2_500);
    expectAnswer(await sendReturn(cashier, { ...ret, approvals: [elsewhere] }), 422, { code: 'not_allowed', reason: 'approval_token' });
    const real = await approve(cashier, ret.id, 'refund', team.manager, outOf(ret));
    expectAnswer(await sendReturn(cashier, { ...ret, approvals: [{ ...real, token: `${real.token.slice(0, -2)}00` }] }), 422, { code: 'not_allowed', reason: 'approval_token' });
    // An approval for a discount on this very id is not one for a refund.
    const discount = await approve(cashier, ret.id, 'discount_above_limit', team.manager, 0);
    expectAnswer(await sendReturn(cashier, { ...ret, approvals: [discount] }), 400, { code: 'invalid' });
    expect((await storedReturn(ret.id)).ret).toHaveLength(0);
    await giveBack(cashier, { ...ret, approvals: [real] });
  });

  test('a practice sale, an unknown sale or line cannot be returned', async () => {
    const sale = await sell(cashier, { lines: [{ product: water }] });
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }] });
    ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
    expectAnswer(await sendReturn(cashier, { ...ret, originalSaleId: randomUUID() }), 422, { code: 'invalid', reason: 'no_sale' });
    expectAnswer(await sendReturn(cashier, { ...ret, lines: [{ ...ret.lines[0]!, saleLineId: randomUUID() }] }), 422, { code: 'invalid', reason: 'unknown_line' });
    // A practice sale never comes back (the shop is not live yet, so practice is allowed).
    const practice = await sell(cashier, { lines: [{ product: water }], isPractice: true });
    const back = makeReturn(cashier, { sale: practice, lines: [{ index: 0, quantity: 1 }] });
    back.approvals = [await approve(cashier, back.id, 'refund', team.manager, outOf(back))];
    expectAnswer(await sendReturn(cashier, back), 422, { code: 'invalid', reason: 'not_returnable' });
    const found = await cashier.client.get<SaleForReturn[]>(`/sales/find?tillNumber=${cashier.till.till.number}&saleNumber=${practice.number}`);
    expect(found.body).toEqual([]);
  });
});

describe('Discounted return', () => {
  test('a returned item gives back what was paid for it: 6,500 over 3 gives 4,333 then 2,167', async () => {
    // Three at 2,500 is 7,500, with 1,000 off the line: 6,500 paid.
    // Sold by the owner, whose discounts need nobody.
    const sale = await sell(owner, { lines: [{ product: water, quantity: 3, discount: 1_000 }] });
    expect(sale.lines[0]!.total).toBe(6_500);
    const first = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 2 }] });
    expect(first.value).toBe(4_333);
    first.approvals = [await approve(cashier, first.id, 'refund', team.manager, outOf(first))];
    // The full price, or a share rounded the other way, is refused.
    expectAnswer(await sendReturn(cashier, { ...first, value: 5_000, lines: [{ ...first.lines[0]!, value: 5_000 }], refunds: [{ ...first.refunds[0]!, amount: 5_000 }] }), 422, {
      code: 'invalid', reason: 'return_value',
    });
    expectAnswer(await sendReturn(cashier, { ...first, value: 4_334, lines: [{ ...first.lines[0]!, value: 4_334 }], refunds: [{ ...first.refunds[0]!, amount: 4_334 }] }), 422, {
      code: 'invalid', reason: 'return_value',
    });
    await giveBack(cashier, first);
    const last = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1, already: 2 }] });
    expect(last.value).toBe(2_167);
    last.approvals = [await approve(cashier, last.id, 'refund', team.manager, outOf(last))];
    await giveBack(cashier, last);
    const back = await admin.query('select sum(value)::int as v from sale_return where original_sale_id = $1', [sale.id]);
    expect(back.rows[0].v).toBe(6_500);
  });

  test("the sale discount's share counts too", async () => {
    // 18,000 and 2,500, with 2,050 off the sale: shares of 1,800 and 250.
    const sale = await sell(owner, { lines: [{ product: shirt }, { product: water }], saleDiscount: 2_050 });
    expect(sale.lines.map((one) => one.total)).toEqual([16_200, 2_250]);
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }] });
    expect(ret.value).toBe(16_200);
    ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
    await giveBack(cashier, ret);
  });

  test("the sums must hold: lines add up to the value, refunds to what goes out", async () => {
    const sale = await sell(cashier, { lines: [{ product: water, quantity: 2 }] });
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 2 }] });
    ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
    expectAnswer(await sendReturn(cashier, { ...ret, value: 4_000 }), 422, { code: 'invalid', reason: 'return_value' });
    expectAnswer(await sendReturn(cashier, { ...ret, refunds: [{ ...ret.refunds[0]!, amount: 4_000 }] }), 422, { code: 'invalid', reason: 'refunds' });
    expectAnswer(await sendReturn(cashier, { ...ret, refunds: [] }), 422, { code: 'invalid', reason: 'refunds' });
    expectAnswer(await sendReturn(cashier, { ...ret, lines: [{ ...ret.lines[0]!, value: 2_500.5 }] }), 400, { code: 'invalid' });
    expectAnswer(await sendReturn(cashier, { ...ret, lines: [] }), 400, { code: 'invalid' });
    expectAnswer(await sendReturn(cashier, { ...ret, lines: [{ ...ret.lines[0]!, quantity: 0 }] }), 400, { code: 'invalid' });
    expectAnswer(await sendReturn(cashier, { ...ret, lines: [ret.lines[0]!, { ...ret.lines[0]!, id: randomUUID() }], value: 10_000 }), 400, { code: 'invalid' });
    expectAnswer(await sendReturn(cashier, { ...ret, reason: '' }), 400, { code: 'invalid' });
    expect((await storedReturn(ret.id)).ret).toHaveLength(0);
  });
});

describe('Swap', () => {
  test('18,000 for 20,000 charges 2,000, needs nobody, and the first sale does not change', async () => {
    const first = await sell(cashier, { lines: [{ product: shirt }] });
    const shirtsBefore = await heldStock(variant(shirt));
    const dressesBefore = await heldStock(variant(dress));
    const swapId = randomUUID();
    const ret = makeReturn(cashier, { sale: first, lines: [{ index: 0, quantity: 1 }], swapCredit: 18_000, swapSaleId: swapId, refunds: [] });
    expect(ret.value).toBe(18_000);
    await giveBack(cashier, ret);
    const sale = swapSale(cashier, ret, { lines: [{ product: dress }] });
    expect(sale.payments.map((one) => [one.method, one.amount])).toEqual([['cash', 2_000]]);
    expect(await send(cashier, sale)).toMatchObject({ status: 200, body: { saved: swapId, flagged: false } });

    const kept = await stored(swapId);
    expect(kept.sale[0]).toMatchObject({ total: 20_000, credit_return_id: ret.id, credit_amount: 18_000, change: 0 });
    expect(kept.payments.map((one) => one.amount)).toEqual([2_000]);
    expect((await storedReturn(ret.id)).refunds).toEqual([]);
    const original = await stored(first.id);
    expect(original.sale[0]).toMatchObject({ total: 18_000, status: 'completed', credit_return_id: null });
    expect(original.payments.map((one) => one.amount)).toEqual([18_000]);
    expect(await heldStock(variant(shirt))).toBe(shirtsBefore + 1);
    expect(await heldStock(variant(dress))).toBe(dressesBefore - 1);
    // The sale of the swap, sent again, is the same sale.
    expect(await send(cashier, sale)).toMatchObject({ status: 200, body: { saved: swapId } });
    expect((await stored(swapId)).payments).toHaveLength(1);
  });

  test('the other way, 20,000 for 18,000, gives back 2,000 and needs a refund approval', async () => {
    const first = await sell(cashier, { lines: [{ product: dress }] });
    const swapId = randomUUID();
    const ret = makeReturn(cashier, { sale: first, lines: [{ index: 0, quantity: 1 }], swapCredit: 18_000, swapSaleId: swapId });
    expect(ret.refunds.map((one) => [one.method, one.amount])).toEqual([['cash', 2_000]]);
    expectAnswer(await sendReturn(cashier, ret), 422, { code: 'not_allowed', reason: 'approval_needed:refund' });
    ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
    await giveBack(cashier, ret);
    const sale = swapSale(cashier, ret, { lines: [{ product: shirt }] });
    expect(sale.payments).toEqual([]);
    expect(await send(cashier, sale)).toMatchObject({ status: 200, body: { saved: swapId } });
    expect((await stored(swapId)).sale[0]).toMatchObject({ total: 18_000, credit_amount: 18_000 });
  });

  test('the sale of a swap is refused when its return is not there yet', async () => {
    const first = await sell(cashier, { lines: [{ product: shirt }] });
    const swapId = randomUUID();
    const ret = makeReturn(cashier, { sale: first, lines: [{ index: 0, quantity: 1 }], swapCredit: 18_000, swapSaleId: swapId, refunds: [] });
    const sale = swapSale(cashier, ret, { lines: [{ product: dress }] });
    expectRefusedSale(await send(cashier, sale), 422, 'invalid', 'no_return');
    expect((await stored(swapId)).sale).toHaveLength(0);
    // Once the return is there, the same sale goes through.
    await giveBack(cashier, ret);
    expect((await send(cashier, sale)).status).toBe(200);
  });

  test('the credit must equal the return’s swap credit, and a return pays for one sale only', async () => {
    const first = await sell(cashier, { lines: [{ product: shirt }] });
    const swapId = randomUUID();
    const ret = makeReturn(cashier, { sale: first, lines: [{ index: 0, quantity: 1 }], swapCredit: 18_000, swapSaleId: swapId, refunds: [] });
    await giveBack(cashier, ret);
    const right = swapSale(cashier, ret, { lines: [{ product: dress }] });
    const more = { ...right, credit: { returnId: ret.id, amount: 20_000 }, payments: [] };
    expectRefusedSale(await send(cashier, more), 422, 'invalid', 'credit');
    const less = { ...right, credit: { returnId: ret.id, amount: 17_000 }, payments: [{ ...right.payments[0]!, amount: 3_000 }] };
    expectRefusedSale(await send(cashier, less), 422, 'invalid', 'credit');
    // Another sale id paid from this return.
    const other = { ...right, id: randomUUID(), number: cashier.till.number() };
    expectRefusedSale(await send(cashier, other), 422, 'invalid', 'credit');
    // Payments that do not cover what is left.
    expectRefusedSale(await send(cashier, { ...right, payments: [{ ...right.payments[0]!, amount: 1_000 }], change: 0 }), 422, 'invalid', 'payments');
    expect((await send(cashier, right)).status).toBe(200);
    expect((await admin.query('select from sale where credit_return_id = $1', [ret.id])).rowCount).toBe(1);
  });

  test('a swap must be one: a credit of 0, more than the value, or the first sale as the swap is refused', async () => {
    const first = await sell(cashier, { lines: [{ product: shirt }] });
    const base = makeReturn(cashier, { sale: first, lines: [{ index: 0, quantity: 1 }], swapCredit: 18_000, swapSaleId: randomUUID(), refunds: [] });
    expectAnswer(await sendReturn(cashier, { ...base, swapCredit: 0 }), 422, { code: 'invalid', reason: 'swap' });
    expectAnswer(await sendReturn(cashier, { ...base, swapSaleId: null }), 422, { code: 'invalid', reason: 'swap' });
    expectAnswer(await sendReturn(cashier, { ...base, swapCredit: 19_000 }), 422, { code: 'invalid', reason: 'swap' });
    expectAnswer(await sendReturn(cashier, { ...base, swapSaleId: first.id }), 422, { code: 'invalid', reason: 'swap' });
    // A swap's sale may not be paid only from a practice: a credit on a practice sale is refused.
    const ret = await giveBack(cashier, base);
    const practice = { ...swapSale(cashier, ret, { lines: [{ product: dress }] }), isPractice: true };
    expect((await send(cashier, practice)).status).toBe(400);
  });
});

describe('Own refund', () => {
  test('a cashier approves no refund', async () => {
    const sale = await sell(manager, { lines: [{ product: water }] });
    const ret = makeReturn(manager, { sale, lines: [{ index: 0, quantity: 1 }] });
    const answer = await manager.client.post('/approvals', { action: 'refund', saleId: ret.id, amount: outOf(ret), login: team.cashier.email, password: team.cashier.password });
    expect(answer.status).toBe(403);
    // Not offline either: a cashier has no key, and one made up is refused.
    const forged = offlineApproval(forgedKey(team.cashier.me.person.id, manager.till.deviceId), ret.id, 'refund', outOf(ret));
    expectAnswer(await sendReturn(manager, { ...ret, approvals: [forged] }), 422, { code: 'not_allowed', reason: 'approval_invalid' });
  });

  test('a manager cannot approve a refund they started, online or offline', async () => {
    const sale = await sell(manager, { lines: [{ product: water }] });
    const ret = makeReturn(manager, { sale, lines: [{ index: 0, quantity: 1 }] });
    const online = await manager.client.post('/approvals', { action: 'refund', saleId: ret.id, amount: outOf(ret), login: team.manager.email, password: team.manager.password });
    expect(online.status).toBe(403);
    const key = await deviceKey(manager.client);
    expectAnswer(await sendReturn(manager, { ...ret, approvals: [offlineApproval(key, ret.id, 'refund', outOf(ret))] }), 422, { code: 'not_allowed', reason: 'approval_invalid' });
    expect((await storedReturn(ret.id)).ret).toHaveLength(0);
    // Another manager's or the owner's approval is fine.
    await giveBack(manager, { ...ret, approvals: [await approve(manager, ret.id, 'refund', team.owner, outOf(ret))] });
  });

  test('a manager may approve a cashier’s refund offline, and it is flagged', async () => {
    const sale = await sell(cashier, { lines: [{ product: water }] });
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }] });
    const key = await deviceKey(manager.client);
    const approval = offlineApproval(key, ret.id, 'refund', outOf(ret));
    // Signed for another return, it is refused.
    expectAnswer(await sendReturn(cashier, { ...ret, approvals: [offlineApproval(key, randomUUID(), 'refund', outOf(ret), { id: approval.id })] }), 422, {
      code: 'not_allowed', reason: 'approval_invalid',
    });
    await giveBack(cashier, { ...ret, approvals: [approval] }, true);
    const kept = await storedReturn(ret.id);
    expect(kept.ret[0].flags).toEqual(['offline_approval']);
    expect(kept.approvals.map((one) => [one.action, one.method, one.approved_by, one.asked_by])).toEqual([
      ['refund', 'offline', team.manager.me.person.id, team.cashier.me.person.id],
    ]);
    const today = await team.owner.client.get<Today>('/today');
    expect(today.body.needsAttention.filter((one) => one.kind === 'offline_approval' && one.targetId === ret.id)).toHaveLength(1);
  });

  test('an owner may approve their own refund online; it is recorded and listed as own_refund', async () => {
    const sale = await sell(owner, { lines: [{ product: shirt }] });
    const ret = makeReturn(owner, { sale, lines: [{ index: 0, quantity: 1 }] });
    ret.approvals = [await approve(owner, ret.id, 'refund', team.owner, outOf(ret))];
    await giveBack(owner, ret, true);
    const kept = await storedReturn(ret.id);
    expect(kept.ret[0].flags).toEqual(['own_refund']);
    expect(kept.approvals.map((one) => [one.action, one.method, one.approved_by, one.asked_by])).toEqual([
      ['refund', 'online', team.owner.me.person.id, team.owner.me.person.id],
    ]);
    for (const who of [team.owner.client, team.manager.client]) {
      const today = await who.get<Today>('/today');
      expect(today.body.needsAttention.filter((one) => one.kind === 'own_refund' && one.targetId === ret.id)).toEqual([
        expect.objectContaining({ amount: 18_000, byName: team.owner.me.person.fullName }),
      ]);
    }
  });

  test('an owner may approve their own refund offline too, signed as the contract says', async () => {
    const sale = await sell(owner, { lines: [{ product: water }] });
    const ret = makeReturn(owner, { sale, lines: [{ index: 0, quantity: 1 }] });
    const key = await deviceKey(owner.client);
    await giveBack(owner, { ...ret, approvals: [offlineApproval(key, ret.id, 'refund', outOf(ret))] }, true);
    expect((await storedReturn(ret.id)).ret[0].flags.sort()).toEqual(['offline_approval', 'own_refund']);
    const today = await team.owner.client.get<Today>('/today');
    expect(today.body.needsAttention.filter((one) => one.targetId === ret.id).map((one) => one.kind).sort()).toEqual(['offline_approval', 'own_refund']);
  });

  test("a return of another till's sale may be made on this till", async () => {
    const till2 = await makeTill(team.manager.client);
    const other = await seat(team.manager.client, till2);
    const sale = await sell(other, { lines: [{ product: water }] });
    const ret = makeReturn(cashier, { sale, lines: [{ index: 0, quantity: 1 }] });
    ret.approvals = [await approve(cashier, ret.id, 'refund', team.manager, outOf(ret))];
    await giveBack(cashier, ret);
    const detail = await team.owner.client.get<SaleDetail>(`/sales/${sale.id}`);
    expect(detail.body.returns.map((one) => [one.id, one.value, one.byName])).toEqual([[ret.id, 2_500, team.cashier.me.person.fullName]]);
    // On another till than the device is, it is refused.
    const wrongTill = makeReturn({ ...cashier, till: till2, shiftId: other.shiftId }, { sale, lines: [{ index: 0, quantity: 1 }], approvals: [] });
    expectAnswer(await sendReturn(cashier, wrongTill), 422, { code: 'not_allowed', reason: 'not_this_till' });
  });
});
