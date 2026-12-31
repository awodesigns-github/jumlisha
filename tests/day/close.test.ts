import { randomUUID } from 'node:crypto';
import type { Product, ShiftCounted, Today } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Seat, type Team, addProduct, addStock, admin, approve, cleanUp, closeBody, closeShift, countBody, countShift, counted,
  deviceKey, download, expectAnswer, unzip, expectRefusedSale, giveBack, makeReturn, makeSale, makeTeam, makeTill, moveCash, cashBody, offlineApproval,
  openShift, sell, send, sendReturn, signInOn, shopDate, outOf,
} from './helpers.js';

// tests.md, Stage 2, Close the day: opening 50,000, cash sales 424,500, cash out 10,000, counted
// 462,000: expected is 464,500 and 2,500 is missing. The expected amount is in no answer from the
// server before the count is saved. Then the close and its approvals (phase-5.md decision 5).

let team: Team;
let cashier: Seat;
let item: Product;
let small: Product;
/** A sale of the cashier's shift, for reading it back. */
let firstSaleId: string;

beforeAll(async () => {
  team = await makeTeam();
  const till = await makeTill(team.owner.client);
  const cashierClient = await signInOn(till.deviceId, team.cashier);
  cashier = { client: cashierClient, till, shiftId: await openShift(cashierClient, till, 50_000) };
  item = await addProduct(team.owner.client, { price: 84_900, cost: 80_000, isCounted: true });
  small = await addProduct(team.owner.client, { price: 15_000, isCounted: true });
  await addStock(team.owner.me.current!.id, item, 100);
  await addStock(team.owner.me.current!.id, small, 100);
});
afterAll(cleanUp);

/** Every answer someone of the business gets that tells about tills, shifts or sales. */
async function everyAnswer(): Promise<{ path: string; who: string; text: string }[]> {
  const out = [];
  const tillNumber = cashier.till.till.number;
  const date = shopDate();
  const paths = [
    '/me', '/tills', '/today', `/today?date=${date}`, '/sales', `/sales/${firstSaleId}`,
    `/sales/find?tillNumber=${tillNumber}&saleNumber=1`, `/sales/find?from=${date}&to=${date}`,
    '/business', '/devices', '/people', '/stock', '/products', `/products/${item.id}`,
  ];
  for (const [who, client] of [['cashier', cashier.client], ['manager', team.manager.client], ['owner', team.owner.client]] as const) {
    for (const path of paths) {
      const answer = await client.get(path);
      out.push({ path, who, text: typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body) });
    }
  }
  const zip = await download(team.owner.client, '/export.zip');
  expect(zip.status).toBe(200);
  out.push({ path: '/export.zip', who: 'owner', text: [...unzip(zip.bytes).values()].map((one) => one.toString('utf8')).join('\n') });
  return out;
}

describe('Close the day', () => {
  let count: ShiftCounted;

  test('before the count no answer carries the expected amount', async () => {
    // Cash sales of 424,500: five at 84,900, with 430,000 taken and 5,500 change.
    const big = await sell(cashier, { lines: [{ product: item, quantity: 5 }], payments: [{ method: 'cash', amount: 430_000 }] });
    firstSaleId = big.id;
    expect(big.total).toBe(424_500);
    expect(big.change).toBe(5_500);
    // Mobile money is not in the till.
    await sell(cashier, { lines: [{ product: small }], payments: [{ method: 'mobile_money', amount: 15_000, reference: `QK${randomUUID().slice(0, 8)}` }] });
    await moveCash(cashier, 'out', 10_000, { reason: 'Test: paid the cleaner' });

    const answers = await everyAnswer();
    expect(answers.length).toBeGreaterThan(40);
    for (const one of answers) {
      expect(one.text, `${one.who} ${one.path}`).not.toContain('464500');
      // The download's shifts file has an expected column, empty until the count.
      if (one.path !== '/export.zip') expect(one.text, `${one.who} ${one.path}`).not.toMatch(/"expected/i);
    }
    const today = await team.owner.client.get<Today>('/today');
    expect(today.status).toBe(200);
    const till = today.body.tills.find((one) => one.tillId === cashier.till.till.id)!;
    expect(till).toMatchObject({ state: 'open', difference: null });
  });

  test('the count is saved and only then answers: expected 464,500, counted 462,000, 2,500 missing', async () => {
    count = await counted(cashier.client, cashier.shiftId, 462_000);
    expect(count).toEqual({ expected: 464_500, counted: 462_000, difference: -2_500, byMethod: [{ method: 'mobile_money', amount: 15_000 }] });
    const kept = await admin.query('select counted, expected, by_note, counted_by from shift_count where shift_id = $1', [cashier.shiftId]);
    expect(kept.rows).toEqual([{ counted: 462_000, expected: 464_500, by_note: [{ note: 10000, count: 46 }, { note: 2000, count: 1 }], counted_by: team.cashier.me.person.id }]);
  });

  test('the same count again answers the same; another count is refused', async () => {
    const again = await countShift(cashier.client, cashier.shiftId, countBody(462_000));
    expect({ status: again.status, body: again.body }).toEqual({ status: 200, body: count });
    expectAnswer(await countShift(cashier.client, cashier.shiftId, countBody(464_500)), 409, { code: 'invalid', reason: 'counted_already' });
    const rows = await admin.query('select count(*)::int as n from shift_count where shift_id = $1', [cashier.shiftId]);
    expect(rows.rows[0].n).toBe(1);
  });

  test('a count whose notes do not add up is refused', async () => {
    // Checked before anything else, so the shift counted above answers the same way.
    const body = { ...countBody(10_000), counted: 9_000 };
    expectAnswer(await countShift(cashier.client, cashier.shiftId, body), 422, { code: 'invalid', reason: 'counted' });
    const wrongNote = { byNote: [{ note: 3000, count: 1 }], counted: 3000, deviceTime: new Date().toISOString() };
    expectAnswer(await countShift(cashier.client, cashier.shiftId, wrongNote as never), 400, { code: 'invalid' });
    const twice = { byNote: [{ note: 1000, count: 1 }, { note: 1000, count: 1 }], counted: 2000, deviceTime: new Date().toISOString() };
    expectAnswer(await countShift(cashier.client, cashier.shiftId, twice as never), 400, { code: 'invalid' });
  });

  test('Today shows the till counted with its difference, still no expected amount', async () => {
    const today = await team.owner.client.get<Today>('/today');
    const till = today.body.tills.filter((one) => one.tillId === cashier.till.till.id);
    expect(till).toMatchObject([{ state: 'counted', difference: -2_500 }]);
    expect(JSON.stringify(today.body)).not.toMatch(/"expected/i);
  });

  test('closing needs an explanation for the difference, and a manager or owner to approve', async () => {
    expectAnswer(await closeShift(cashier.client, cashier.shiftId, closeBody([], null)), 422, { code: 'invalid', reason: 'explanation_needed' });
    expectAnswer(await closeShift(cashier.client, cashier.shiftId, closeBody([], 'Test: change given twice')), 422, {
      code: 'not_allowed', reason: 'approval_needed:close_shift',
    });
    // A cashier approves nothing.
    const byCashier = await cashier.client.post('/approvals', { action: 'close_shift', saleId: cashier.shiftId, amount: -2_500, login: team.cashier.email, password: team.cashier.password });
    expect(byCashier.status).toBe(403);
    const ok = await approve(cashier, cashier.shiftId, 'close_shift', team.manager, -2_500);
    // An approval for another shift does not count.
    const other = await approve(cashier, randomUUID(), 'close_shift', team.manager, -2_500);
    expectAnswer(await closeShift(cashier.client, cashier.shiftId, closeBody([other], 'Test: change given twice')), 422, { code: 'not_allowed', reason: 'approval_token' });
    expectAnswer(await closeShift(cashier.client, cashier.shiftId, closeBody([ok], 'Test: change given twice')), 204);

    const close = await admin.query('select expected, counted, explanation, closed_by, flags from shift_close where shift_id = $1', [cashier.shiftId]);
    expect(close.rows).toEqual([{ expected: 464_500, counted: 462_000, explanation: 'Test: change given twice', closed_by: team.cashier.me.person.id, flags: [] }]);
    const audit = await admin.query(`select after from audit_event where action = 'shift_closed' and target_id = $1`, [cashier.shiftId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].after).toMatchObject({ expected: 464_500, counted: 462_000, difference: -2_500 });
    // Closing again answers the same and adds nothing.
    expectAnswer(await closeShift(cashier.client, cashier.shiftId, closeBody([ok], 'Test: change given twice')), 204);
    expect((await admin.query('select from shift_close where shift_id = $1', [cashier.shiftId])).rowCount).toBe(1);
    const closed = await team.owner.client.get<Today>('/today');
    expect(closed.body.tills.filter((one) => one.tillId === cashier.till.till.id)).toMatchObject([{ state: 'closed', difference: -2_500 }]);

    const today = await team.manager.client.get<Today>('/today');
    const item = today.body.needsAttention.find((one) => one.kind === 'closing_difference' && one.targetId === cashier.shiftId);
    expect(item).toMatchObject({ amount: -2_500, byName: team.cashier.me.person.fullName });
  });

  test('a close with no difference needs no explanation', async () => {
    const shift = await openShift(cashier.client, cashier.till, 20_000);
    const at = { ...cashier, shiftId: shift };
    await counted(cashier.client, shift, 20_000);
    const ok = await approve(at, shift, 'close_shift', team.owner, 0);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([ok], null)), 204);
  });

  test('closing before counting is refused', async () => {
    const shift = await openShift(cashier.client, cashier.till);
    const ok = await approve({ ...cashier, shiftId: shift }, shift, 'close_shift', team.manager, 0);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([ok], null)), 409, { code: 'invalid', reason: 'not_counted' });
  });
});

describe('Who closes', () => {
  test('a manager cannot approve the close of their own shift, online or offline', async () => {
    const till = await makeTill(team.manager.client);
    const shift = await openShift(team.manager.client, till);
    const at: Seat = { client: team.manager.client, till, shiftId: shift };
    await counted(team.manager.client, shift, 0);
    const own = await team.manager.client.post('/approvals', { action: 'close_shift', saleId: shift, amount: 0, login: team.manager.email, password: team.manager.password });
    expect(own.status).toBe(403);
    const key = await deviceKey(team.manager.client);
    const offline = offlineApproval(key, shift, 'close_shift', 0);
    expectAnswer(await closeShift(team.manager.client, shift, closeBody([offline], null)), 422, { code: 'not_allowed', reason: 'approval_invalid' });
    expect((await admin.query('select from shift_close where shift_id = $1', [shift])).rowCount).toBe(0);
    // The owner approves on the manager's till, and the close goes through.
    const byOwner = await approve(at, shift, 'close_shift', team.owner, 0);
    expectAnswer(await closeShift(team.manager.client, shift, closeBody([byOwner], null)), 204);
  });

  test('an owner may approve the close of their own shift', async () => {
    const shift = await openShift(team.owner.client, cashier.till);
    await counted(team.owner.client, shift, 0);
    const own = await approve({ client: team.owner.client, till: cashier.till, shiftId: shift }, shift, 'close_shift', team.owner, 0);
    expectAnswer(await closeShift(team.owner.client, shift, closeBody([own], null)), 204);
  });

  test("a cashier cannot count or close another person's shift; a manager may count it", async () => {
    const managerHere = await signInOn(cashier.till.deviceId, team.manager);
    const shift = await openShift(managerHere, cashier.till);
    expectAnswer(await countShift(cashier.client, shift, countBody(0)), 403, { code: 'not_allowed' });
    expect((await admin.query('select from shift_count where shift_id = $1', [shift])).rowCount).toBe(0);
    // The owner counts the manager's shift on the same till.
    // The till is the owner's own device.
    expect((await countShift(team.owner.client, shift, countBody(0))).status).toBe(200);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([], null)), 403, { code: 'not_allowed' });
  });

  test('a stock keeper and a helper cannot move cash, count or close', async () => {
    const shift = await openShift(cashier.client, cashier.till);
    for (const person of [team.stockKeeper, team.helper]) {
      const client = person.client;
      expect((await client.post('/cash-movements', cashBody({ ...cashier, shiftId: shift }, 'out', 1000))).status).toBe(403);
      expect((await countShift(client, shift, countBody(0))).status).toBe(403);
      expect((await closeShift(client, shift, closeBody([], null))).status).toBe(403);
    }
    expect((await admin.query('select from cash_movement where shift_id = $1', [shift])).rowCount).toBe(0);
  });
});

describe('A counted shift', () => {
  let at: Seat;
  let countedAt: Date;
  let sold: Awaited<ReturnType<typeof sell>>;

  beforeAll(async () => {
    const shift = await openShift(cashier.client, cashier.till, 1_000);
    at = { ...cashier, shiftId: shift };
    sold = await sell(at, { lines: [{ product: small }] });
    countedAt = new Date();
    const answer = await counted(cashier.client, shift, 16_000, { deviceTime: countedAt.toISOString() });
    expect(answer).toMatchObject({ expected: 16_000, difference: 0 });
  });

  test('refuses a sale, a return and cash made at or after the count, by device time', async () => {
    const atCount = countedAt.toISOString();
    const later = new Date(countedAt.getTime() + 1000).toISOString();
    for (const deviceTime of [atCount, later]) {
      const sale = { ...makeSale(at, { lines: [{ product: small }] }), deviceTime };
      expectRefusedSale(await send(at, sale), 409, 'invalid', 'shift_counted');
      const ret = makeReturn(at, { sale: sold, lines: [{ index: 0, quantity: 1 }], deviceTime, approvals: [] });
      expectAnswer(await sendReturn(at, ret), 409, { code: 'invalid', reason: 'shift_counted' });
      expectAnswer(await at.client.post('/cash-movements', cashBody(at, 'in', 500, { deviceTime })), 409, { code: 'invalid', reason: 'shift_counted' });
    }
    expect((await admin.query('select from sale where shift_id = $1', [at.shiftId])).rowCount).toBe(1);
    expect((await admin.query('select from cash_movement where shift_id = $1', [at.shiftId])).rowCount).toBe(0);
    expect((await admin.query('select from sale_return where shift_id = $1', [at.shiftId])).rowCount).toBe(0);
  });

  test('takes ones made before the count that arrive after it, flagged, and the owner sees the change', async () => {
    const before = new Date(countedAt.getTime() - 60_000).toISOString();
    const sale = { ...makeSale(at, { lines: [{ product: small }] }), deviceTime: before };
    expect(await send(at, sale)).toMatchObject({ status: 200, body: { saved: sale.id, flagged: true } });
    const cash = cashBody(at, 'in', 500, { deviceTime: before });
    expectAnswer(await at.client.post('/cash-movements', cash), 204);
    const ret = makeReturn(at, { sale: sold, lines: [{ index: 0, quantity: 1 }], deviceTime: before });
    ret.approvals = [await approve(at, ret.id, 'refund', team.manager, outOf(ret))];
    await giveBack(at, ret, true);

    expect((await admin.query('select flags from sale where id = $1', [sale.id])).rows[0].flags).toContain('after_count');
    expect((await admin.query('select flags from cash_movement where id = $1', [cash.id])).rows[0].flags).toContain('after_count');
    expect((await admin.query('select flags from sale_return where id = $1', [ret.id])).rows[0].flags).toContain('after_count');

    // 16,000 counted; now expected is 16,000 + 15,000 + 500 − 15,000 = 16,500.
    const today = await team.owner.client.get<Today>('/today');
    const changed = today.body.needsAttention.filter((one) => one.kind === 'count_difference');
    expect(changed.map((one) => one.amount)).toContain(500);
    const ok = await approve(at, at.shiftId, 'close_shift', team.manager, -500);
    expectAnswer(await closeShift(cashier.client, at.shiftId, closeBody([ok], null)), 422, { code: 'invalid', reason: 'explanation_needed' });
    expectAnswer(await closeShift(cashier.client, at.shiftId, closeBody([ok], 'Test: a late sale')), 204);
    const close = await admin.query('select expected, counted, flags from shift_close where shift_id = $1', [at.shiftId]);
    expect(close.rows).toEqual([{ expected: 16_500, counted: 16_000, flags: ['count_changed'] }]);
  });

  test("a device's own expected that differs from the server's is shown to the owner", async () => {
    const shift = await openShift(cashier.client, cashier.till, 5_000);
    await counted(cashier.client, shift, 5_000, { expected: 4_000 });
    const today = await team.owner.client.get<Today>('/today');
    const item = today.body.needsAttention.find((one) => one.kind === 'count_difference' && one.amount === 1_000);
    expect(item).toBeDefined();
    const row = await admin.query('select id, expected, device_expected from shift_count where shift_id = $1', [shift]);
    expect(row.rows[0]).toMatchObject({ expected: 5_000, device_expected: 4_000 });
    expect(item!.targetId).toBe(row.rows[0].id);
  });
});
