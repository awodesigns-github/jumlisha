import { randomUUID } from 'node:crypto';
import type { Product, ShiftCounted, ShiftState, Today } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Seat, type Team, acceptCount, addLines, addProduct, addStaff, addStock, admin, approve, cleanUp, closeBody, closeShift, correct, countLine,
  counted, download, expectAnswer, giveBack, makeReturn, makeTeam, makeTill, openCount, openShift, outOf, registerOwner, seat, sell, shopDate,
  signInOn,
} from './helpers.js';

// Phase 5, after the Figma fields (854a5be, 06184a1): refunds taken off each payment method, the
// tills on Today with their shift and a removed device, a shift's state, a download for a period,
// and the two count reasons of migration 021.

let team: Team;
let businessId: string;
let cashier: Seat;
let item: Product;

beforeAll(async () => {
  team = await makeTeam();
  businessId = team.owner.me.current!.id;
  const till = await makeTill(team.owner.client);
  cashier = await seat(await signInOn(till.deviceId, team.cashier), till);
  item = await addProduct(team.owner.client, { price: 2_000, isCounted: true });
  await addStock(businessId, item, 500);
});
afterAll(cleanUp);

const mm = (amount: number) => ({ method: 'mobile_money' as const, amount, reference: `QK${randomUUID().slice(0, 8)}` });

describe('refunds come off each method', () => {
  test('a shift’s summary is what was taken by each method less what its returns gave back by it', async () => {
    const shift = await openShift(cashier.client, cashier.till, 0);
    const at = { ...cashier, shiftId: shift };
    const sale = await sell(at, { lines: [{ product: item, quantity: 3 }], payments: [mm(4_000), { method: 'card', amount: 2_000, reference: 'Test-card-3' }] });
    const ret = makeReturn(at, { sale, lines: [{ index: 0, quantity: 1 }], refunds: [mm(2_000)] });
    ret.approvals = [await approve(at, ret.id, 'refund', team.manager, outOf(ret))];
    await giveBack(at, ret);
    const card = makeReturn(at, { sale, lines: [{ index: 0, quantity: 1, already: 1 }], refunds: [{ method: 'card', amount: 2_000, reference: 'Test-card-3b' }] });
    card.approvals = [await approve(at, card.id, 'refund', team.manager, outOf(card))];
    await giveBack(at, card);
    const answer = await counted(cashier.client, shift, 0);
    // Card all given back: not listed. Mobile money 4,000 − 2,000.
    expect(answer).toEqual({ expected: 0, counted: 0, difference: 0, byMethod: [{ method: 'mobile_money', amount: 2_000 }] });
  });

  test('a refund made in a later shift comes off that shift, not the sale’s', async () => {
    const first = await openShift(cashier.client, cashier.till, 0);
    const sale = await sell({ ...cashier, shiftId: first }, { lines: [{ product: item }], payments: [mm(2_000)] });
    const second = await openShift(cashier.client, cashier.till, 0);
    const at = { ...cashier, shiftId: second };
    await sell(at, { lines: [{ product: item, quantity: 2 }], payments: [mm(4_000)] });
    const ret = makeReturn(at, { sale, lines: [{ index: 0, quantity: 1 }], refunds: [mm(2_000)] });
    ret.approvals = [await approve(at, ret.id, 'refund', team.manager, outOf(ret))];
    await giveBack(at, ret);
    expect((await counted(cashier.client, first, 0)).byMethod).toEqual([{ method: 'mobile_money', amount: 2_000 }]);
    expect((await counted(cashier.client, second, 0)).byMethod).toEqual([{ method: 'mobile_money', amount: 2_000 }]);
  });

  test("Today's methods are taken, cash less change, less the day's refunds by each", async () => {
    const shop = await registerOwner();
    const at = await seat(shop.client, await makeTill(shop.client));
    const water = await addProduct(shop.client, { price: 1_000, isCounted: true });
    await addStock(shop.me.current!.id, water, 50);
    const cashSale = await sell(at, { lines: [{ product: water, quantity: 3 }], payments: [{ method: 'cash', amount: 5_000 }] });
    const mmSale = await sell(at, { lines: [{ product: water, quantity: 2 }], payments: [mm(2_000)] });
    for (const [sale, refunds] of [[cashSale, [{ method: 'cash' as const, amount: 1_000 }]], [mmSale, [mm(2_000)]]] as const) {
      const ret = makeReturn(at, { sale, lines: [{ index: 0, quantity: sale === cashSale ? 1 : 2 }], refunds: [...refunds] });
      ret.approvals = [await approve(at, ret.id, 'refund', shop, outOf(ret))];
      await giveBack(at, ret, true);
    }
    const today = await shop.client.get<Today>('/today');
    // Cash 5,000 − 2,000 change − 1,000 back; mobile money all back, so not listed.
    expect(today.body.byMethod).toEqual([{ method: 'cash', amount: 2_000 }]);
    expect(today.body.sales).toEqual({ total: 5_000, count: 2 });
    expect(today.body.returns).toEqual({ total: 3_000, count: 2 });
  });
});

describe("Today's tills", () => {
  test('carry the shift still to finish, and whether the device was removed', async () => {
    const shop = await registerOwner();
    const ownTill = await makeTill(shop.client);
    const shift = await openShift(shop.client, ownTill, 0);
    let today = await shop.client.get<Today>('/today');
    expect(today.body.tills).toEqual([expect.objectContaining({ tillId: ownTill.till.id, state: 'open', shiftId: shift, deviceRemoved: false })]);
    await counted(shop.client, shift, 0);
    today = await shop.client.get<Today>('/today');
    expect(today.body.tills[0]).toMatchObject({ state: 'counted', shiftId: shift, deviceRemoved: false });
    const approval = await approve({ client: shop.client, till: ownTill, shiftId: shift }, shift, 'close_shift', shop, 0);
    expectAnswer(await closeShift(shop.client, shift, closeBody([approval], null)), 204);
    today = await shop.client.get<Today>('/today');
    expect(today.body.tills[0]).toMatchObject({ state: 'closed', shiftId: null, deviceRemoved: false });

    // A second device as till 2, with a shift left open, then removed.
    const other = await signInOn(randomUUID(), shop);
    const till2 = await makeTill(other);
    const left = await openShift(other, till2, 0);
    expectAnswer(await shop.client.call('DELETE', `/devices/${other.deviceId}`, { confirm: true }), 204);
    today = await shop.client.get<Today>('/today');
    expect(today.body.tills.find((one) => one.tillId === till2.till.id)).toMatchObject({ tillNumber: 2, state: 'open', shiftId: left, deviceRemoved: true });
    // A till with no shift is idle and has none.
    const third = await signInOn(randomUUID(), shop);
    const till3 = await makeTill(third);
    today = await shop.client.get<Today>('/today');
    expect(today.body.tills.find((one) => one.tillId === till3.till.id)).toMatchObject({ state: 'idle', shiftId: null, deviceRemoved: false });
  });
});

describe("a shift's state", () => {
  test('for its opener, managers and the owner; the count only once counted', async () => {
    const shift = await openShift(cashier.client, cashier.till, 3_000);
    const at = { ...cashier, shiftId: shift };
    await sell(at, { lines: [{ product: item }] });
    const other = await addStaff(team.owner, ['cashier']);
    const otherHere = await signInOn(cashier.till.deviceId, other);
    for (const client of [cashier.client, team.manager.client, team.owner.client]) {
      const state = await client.get<ShiftState>(`/shifts/${shift}`);
      expect(state.status).toBe(200);
      expect(state.body).toMatchObject({ id: shift, tillNumber: cashier.till.till.number, openedBy: team.cashier.me.person.fullName, state: 'open', count: null });
      expect(JSON.stringify(state.body)).not.toMatch(/expected|5000/);
    }
    for (const client of [otherHere, team.stockKeeper.client, team.helper.client]) expectAnswer(await client.get(`/shifts/${shift}`), 403, { code: 'not_allowed' });
    expectAnswer(await team.owner.client.get(`/shifts/${randomUUID()}`), 404, { code: 'not_found' });
    expect((await team.owner.client.get('/shifts/not-a-uuid')).status).toBe(400);
    const b = await registerOwner('Test Duka B');
    expectAnswer(await b.client.get(`/shifts/${shift}`), 404, { code: 'not_found' });

    const count: ShiftCounted = await counted(cashier.client, shift, 5_000);
    const state = await team.manager.client.get<ShiftState>(`/shifts/${shift}`);
    expect(state.body).toMatchObject({ state: 'counted', count });
    expect(count).toMatchObject({ expected: 5_000, difference: 0 });
    const approval = await approve(at, shift, 'close_shift', team.manager, 0);
    expectAnswer(await closeShift(cashier.client, shift, closeBody([approval], null)), 204);
    expect((await cashier.client.get<ShiftState>(`/shifts/${shift}`)).body).toMatchObject({ state: 'closed', count });
  });
});

describe('a download for a period', () => {
  test('from and to together, both days in, at most 366 days, only the dated files', async () => {
    const shop = await registerOwner();
    const at = await seat(shop.client, await makeTill(shop.client));
    const thing = await addProduct(shop.client, { name: 'Test Kitu Kipindi', price: 1_000, isCounted: true });
    await addStock(shop.me.current!.id, thing, 20);
    const old = await sell(at, { lines: [{ product: thing }] });
    const now = await sell(at, { lines: [{ product: thing }] });
    // The old one made ten days ago, written with the admin user.
    await admin.query(`update sale set device_time = now() - interval '10 days' where id = $1`, [old.id]);
    const day = (offset: number) => shopDate(new Date(Date.now() + offset * 24 * 3600 * 1000));
    const text = async (path: string) => {
      const answer = await download(shop.client, path);
      expect([path, answer.status]).toEqual([path, 200]);
      return answer.bytes.toString('utf8');
    };
    const today = await text(`/export/sales.csv?from=${day(0)}&to=${day(0)}`);
    expect(today).toContain(now.id);
    expect(today).not.toContain(old.id);
    const then = await text(`/export/sales.csv?from=${day(-10)}&to=${day(-10)}`);
    expect(then).toContain(old.id);
    expect(then).not.toContain(now.id);
    const both = await text(`/export/sales.csv?from=${day(-10)}&to=${day(0)}`);
    expect([both.includes(old.id), both.includes(now.id)]).toEqual([true, true]);
    const lines = await text(`/export/sale-lines.csv?from=${day(0)}&to=${day(0)}`);
    expect(lines).toContain(now.lines[0]!.id);
    expect(lines).not.toContain(old.lines[0]!.id);
    const payments = await text(`/export/payments.csv?from=${day(-1)}&to=${day(-1)}`);
    expect(payments).not.toContain(now.payments[0]!.id);
    // Products, stock and people are always whole.
    expect(await text(`/export/products.csv?from=${day(-1)}&to=${day(-1)}`)).toContain('Test Kitu Kipindi');
    expect(await text(`/export/people.csv?from=${day(-1)}&to=${day(-1)}`)).toContain(shop.email);
    // 366 days is allowed, 367 not.
    await text(`/export/sales.csv?from=${day(-365)}&to=${day(0)}`);
    for (const query of [
      `from=${day(-366)}&to=${day(0)}`, `from=${day(0)}`, `to=${day(0)}`, `from=${day(0)}&to=${day(-1)}`,
      'from=2026-02-30&to=2026-03-01', 'from=yesterday&to=today', `from=${day(0)}T00:00:00Z&to=${day(0)}`,
    ]) {
      expectAnswer(await shop.client.get(`/export/sales.csv?${query}`), 400, { code: 'invalid' });
    }
    const audit = await admin.query(
      `select after from audit_event where action = 'data_downloaded' and business_id = $1 and after->>'what' = 'sales' and after->>'from' = $2`,
      [shop.me.current!.id, day(-10)],
    );
    expect(audit.rows.length).toBeGreaterThanOrEqual(2);
    expect(audit.rows.map((one) => one.after.to)).toContain(day(0));
  });
});

test('the count reasons used_in_shop and unknown are taken', async () => {
  const shop = await registerOwner();
  const a = await addProduct(shop.client, { price: 1_000, isCounted: true });
  const b = await addProduct(shop.client, { price: 1_000, isCounted: true });
  await correct(shop.client, a.variants[0]!.id, 10, 'opening');
  await correct(shop.client, b.variants[0]!.id, 10, 'opening');
  const countId = await openCount(shop.client);
  await addLines(shop.client, countId, [countLine(a.variants[0]!.id, 9), countLine(b.variants[0]!.id, 11)]);
  await acceptCount(shop.client, countId);
  expectAnswer(await shop.client.post(`/counts/${countId}/reasons`, { lines: [
    { variantId: a.variants[0]!.id, reason: 'used_in_shop', note: null }, { variantId: b.variants[0]!.id, reason: 'unknown', note: null },
  ] }), 204);
  const kept = await admin.query('select reason from count_reason where business_id = $1 order by reason', [shop.me.current!.id]);
  expect(kept.rows.map((one) => one.reason)).toEqual(['unknown', 'used_in_shop']);
});
