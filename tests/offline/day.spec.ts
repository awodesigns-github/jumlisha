import { expect, test, type Browser, type Page } from '@playwright/test';
import type pg from 'pg';
import { type Device, type Owner, addProduct, admin, cleanUp, registerOwner } from './real';

// Phase 5 on the device, with the real stores of apps/web/src/offline through the harness page:
// a return, a swap (the return before its sale in the waiting list), cash out, the count and the
// close, all with the network cut; no expected amount anywhere before the count is saved; an answer
// lost after the server saved a return or a count; and the app closed after a count, before the close.

const HARNESS = 'http://127.0.0.1:3302/';

let pool: pg.Pool;
test.beforeAll(() => {
  pool = admin();
});
test.afterAll(async () => {
  await cleanUp(pool);
  await pool.end();
});

interface Line { id: string; left: number; total: number; quantity: number }
interface Found { sales: { id: string; number: number; lines: Line[]; onDevice: boolean }[]; checkedOnline: boolean }
interface Draft { id: string; lines: unknown[]; approvals: { action: string; method: string }[] }
interface Counted { expected: number; difference: number; device: { expected: number }; server: { expected: number } | null; serverDiffers: boolean; closed: boolean }
interface Lib {
  copy: { productOnDevice(id: string): { id: string; variants: { id: string }[] } | undefined };
  sales: {
    startSale(): unknown;
    addItem(item: unknown): unknown;
    addPayment(method: string, amount: number): Promise<{ ok: boolean }>;
    finishSale(): Promise<{ sale: { id: string; number: number } }>;
    signApproval(action: string, targetId: string, amount: number, login: string, password: string): Promise<{ ok: boolean; method?: string }>;
    counts(): Promise<{ sales: number; waiting: number; aside: number }>;
    saleSnapshot(): { shift: { id: string } | null; shiftCounted: boolean };
  };
  day: {
    findSales(query: unknown): Promise<Found>;
    newReturn(sale: unknown): Draft;
    setReturnLine(ret: Draft, saleLineId: string, quantity: number, goesTo?: string): Draft;
    setReturnReason(ret: Draft, reason: string): Draft;
    askReturnApproval(ret: Draft, login: string, password: string): Promise<{ ok: boolean; method?: string; ret?: Draft; why?: string }>;
    finishReturn(ret: Draft): Promise<{ ret: { id: string; value: number } }>;
    beginSwap(ret: Draft): unknown;
    recordCash(direction: 'in' | 'out', amount: number, reason: string): Promise<{ id: string }>;
    saveCount(byNote: { note: number; count: number }[]): Promise<Counted>;
    closingOfShift(): Promise<{ state: string } & Partial<Counted>>;
    askCloseApproval(login: string, password: string): Promise<{ ok: boolean; method?: string; approval?: unknown }>;
    closeShift(options: { explanation: string | null; approval: unknown }): Promise<Counted>;
  };
}
type W = { lib: Lib };

async function openHarness(browser: Browser, device: Device, productId: string): Promise<Page> {
  const context = await browser.newContext();
  await device.enter(context);
  const page = await context.newPage();
  await page.goto(`${HARNESS}?product=${productId}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect(page.getByRole('button', { name: 'Sell' })).toBeEnabled({ timeout: 30_000 });
  return page;
}

async function reopen(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sell' })).toBeEnabled({ timeout: 30_000 });
}

const waiting = (page: Page) => page.evaluate(() => (window as unknown as W).lib.sales.counts());

async function allSent(page: Page): Promise<void> {
  await expect.poll(async () => (await waiting(page)).waiting, { timeout: 60_000 }).toBe(0);
  expect((await waiting(page)).aside).toBe(0);
}

/** Sells one of the page's product for cash, with the trial page's own button. */
async function sellOne(page: Page, number: number): Promise<void> {
  await page.getByRole('button', { name: 'Sell' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-last-number', String(number));
}

/** Makes the owner known on this device for offline approvals: one approval online first. */
async function knowApprover(page: Page, owner: Owner): Promise<void> {
  const online = await page.evaluate(([login, password]) => (window as unknown as W).lib.sales.signApproval('refund', crypto.randomUUID(), 1, login!, password!), [owner.email, owner.password]);
  expect(online).toMatchObject({ ok: true, method: 'online' });
}

/** A return of `quantity` of the first line of the sale with this number, approved by the owner, saved. */
async function returnOf(page: Page, owner: Owner, saleNumber: number, quantity: number): Promise<{ id: string; value: number; method: string }> {
  return page.evaluate(
    async ([number, q, login, password]) => {
      const { day } = (window as unknown as W).lib;
      const found = await day.findSales({ by: 'number', tillNumber: null, saleNumber: number });
      const sale = found.sales[0]!;
      let ret = day.setReturnReason(day.setReturnLine(day.newReturn(sale), sale.lines[0]!.id, q as number), 'Test: wrong size');
      const approved = await day.askReturnApproval(ret, login as string, password as string);
      if (!approved.ok) throw new Error(`approval: ${approved.why}`);
      ret = approved.ret!;
      const done = await day.finishReturn(ret);
      return { id: done.ret.id, value: done.ret.value, method: approved.method! };
    },
    [saleNumber, quantity, owner.email, owner.password] as const,
  );
}

const rows = async (sql: string, values: unknown[]) => (await pool.query(sql, values)).rows;

test('with the network cut: a return, a swap, cash out, the count and the close; then all of it reaches the server once, in order', async ({ browser }) => {
  test.setTimeout(180_000);
  const owner = await registerOwner();
  const water = await addProduct(owner.first, { price: 2_500 });
  const juice = await addProduct(owner.first, { price: 4_000 });
  const page = await openHarness(browser, owner.first, water.id);
  await expect.poll(() => page.evaluate((id) => Boolean((window as unknown as W).lib.copy.productOnDevice(id)), juice.id)).toBe(true);
  for (const n of [1, 2, 3]) await sellOne(page, n);
  await allSent(page);
  await knowApprover(page, owner);

  await page.context().setOffline(true);
  // A return of sale 1, approved offline by the owner (their own refund).
  const back = await returnOf(page, owner, 1, 1);
  expect(back).toMatchObject({ value: 2_500, method: 'offline' });
  // A swap: sale 2's water for a juice, 1,500 more in cash.
  const swap = await page.evaluate(async (juiceId) => {
    const { day, sales, copy } = (window as unknown as W).lib;
    const found = await day.findSales({ by: 'number', tillNumber: null, saleNumber: 2 });
    const sale = found.sales[0]!;
    const ret = day.setReturnReason(day.setReturnLine(day.newReturn(sale), sale.lines[0]!.id, 1), 'Test: swapped for juice');
    day.beginSwap(ret);
    const juiceOnDevice = copy.productOnDevice(juiceId)!;
    sales.addItem({ product: juiceOnDevice, variant: juiceOnDevice.variants[0] });
    const paid = await sales.addPayment('cash', 1_500);
    const finished = await sales.finishSale();
    return { checkedOnline: found.checkedOnline, onDevice: sale.onDevice, paid: paid.ok, saleId: finished.sale.id, number: finished.sale.number, returnId: ret.id };
  }, juice.id);
  expect(swap).toMatchObject({ checkedOnline: false, onDevice: true, paid: true, number: 4 });
  const cash = await page.evaluate(() => (window as unknown as W).lib.day.recordCash('out', 1_000, 'Test: bought sugar'));
  // Nothing known about the expected amount until the count is saved.
  const before = await page.evaluate(() => (window as unknown as W).lib.day.closingOfShift());
  expect(before.state).toBe('not_counted');
  expect(JSON.stringify(before)).not.toMatch(/expected|difference/i);
  // 3 × 2,500 − 2,500 back + 1,500 for the swap − 1,000 out = 5,500 expected; 5,000 counted.
  const count = await page.evaluate(() => (window as unknown as W).lib.day.saveCount([{ note: 5000, count: 1 }]));
  expect(count).toMatchObject({ expected: 5_500, difference: -500, server: null, closed: false });
  const closeApproval = await page.evaluate(([login, password]) => (window as unknown as W).lib.day.askCloseApproval(login!, password!), [owner.email, owner.password]);
  expect(closeApproval).toMatchObject({ ok: true, method: 'offline' });
  const noExplanation = await page.evaluate((approval) => (window as unknown as W).lib.day.closeShift({ explanation: null, approval }).then(() => 'closed', (error: { code?: string }) => error.code), closeApproval.approval);
  expect(noExplanation).toBe('explanation_needed');
  const closed = await page.evaluate((approval) => (window as unknown as W).lib.day.closeShift({ explanation: 'Test: 500 short', approval }), closeApproval.approval);
  expect(closed.closed).toBe(true);

  // Nothing of it has reached the server, and it all waits on the device, also after closing the app.
  expect(await rows('select from sale_return where business_id = $1', [owner.businessId])).toHaveLength(0);
  const shiftId = (await rows('select id from shift where business_id = $1', [owner.businessId]))[0]!.id as string;
  expect(await rows('select from shift_count where shift_id = $1', [shiftId])).toHaveLength(0);
  await reopen(page);
  expect((await waiting(page)).waiting).toBeGreaterThanOrEqual(6);
  await page.context().setOffline(false);
  await allSent(page);

  const returns = await rows('select id, value, swap_credit, swap_sale_id, flags, created_at from sale_return where business_id = $1 order by created_at', [owner.businessId]);
  expect(returns.map((one) => [one.id, one.value, one.swap_credit, one.swap_sale_id])).toEqual([[back.id, 2_500, 0, null], [swap.returnId, 2_500, 2_500, swap.saleId]]);
  expect([...returns[0]!.flags].sort()).toEqual(['offline_approval', 'own_refund']);
  const swapSale = (await rows('select total, credit_return_id, credit_amount, change, created_at from sale where id = $1', [swap.saleId]))[0]!;
  expect(swapSale).toMatchObject({ total: 4_000, credit_return_id: swap.returnId, credit_amount: 2_500, change: 0 });
  // The return reached the server before the sale paid from it.
  expect(returns[1]!.created_at.getTime()).toBeLessThanOrEqual(swapSale.created_at.getTime());
  expect((await rows('select amount from payment where sale_id = $1', [swap.saleId])).map((one) => one.amount)).toEqual([1_500]);
  expect(await rows('select direction, amount from cash_movement where shift_id = $1', [shiftId])).toEqual([{ direction: 'out', amount: 1_000 }]);
  expect(await rows('select counted, expected from shift_count where shift_id = $1', [shiftId])).toEqual([{ counted: 5_000, expected: 5_500 }]);
  expect(await rows('select counted, expected, explanation from shift_close where shift_id = $1', [shiftId])).toEqual([{ counted: 5_000, expected: 5_500, explanation: 'Test: 500 short' }]);
  const approvals = await rows(`select action, method from approval where target_id = any($1) order by action`, [[back.id, shiftId]]);
  expect(approvals).toEqual([{ action: 'close_shift', method: 'offline' }, { action: 'refund', method: 'offline' }]);
  // Each once: four sales, two returns, the stock back where it should be.
  expect(await rows('select number from sale where business_id = $1 and not is_practice order by number', [owner.businessId])).toEqual([1, 2, 3, 4].map((number) => ({ number })));
  const stock = await rows(`select reason, sum(quantity)::int as n from stock_movement where variant_id = $1 group by reason order by reason`, [water.variants[0]!.id]);
  expect(stock).toEqual([{ reason: 'return', n: 2 }, { reason: 'sale', n: -3 }]);
  expect((await rows('select id from cash_movement where shift_id = $1', [shiftId]))[0]!.id).toBe(cash.id);
});

test('no expected amount in any answer or on the device before the count is saved', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const water = await addProduct(owner.first, { price: 2_500 });
  const page = await openHarness(browser, owner.first, water.id);
  const bodies: { url: string; text: string }[] = [];
  page.on('response', (response) => {
    if (!response.url().includes('/api/')) return;
    void response.text().then((text) => bodies.push({ url: response.url(), text }), () => undefined);
  });
  await sellOne(page, 1);
  await page.evaluate(() => (window as unknown as W).lib.day.recordCash('in', 500, 'Test: change'));
  await allSent(page);
  await reopen(page);
  await allSent(page);
  expect(await page.evaluate(() => (window as unknown as W).lib.day.closingOfShift())).toEqual(expect.objectContaining({ state: 'not_counted' }));
  expect(JSON.stringify(await page.evaluate(() => (window as unknown as W).lib.day.closingOfShift()))).not.toMatch(/expected|difference|[^_]counted"/);
  expect(bodies.length).toBeGreaterThan(3);
  for (const one of bodies) expect(one.text, one.url).not.toMatch(/"expected/);
  // Saved first, then the device shows its figure, and the server's answer has one too.
  const count = await page.evaluate(() => (window as unknown as W).lib.day.saveCount([{ note: 2000, count: 1 }, { note: 1000, count: 1 }]));
  expect(count).toMatchObject({ expected: 3_000, difference: 0 });
  await allSent(page);
  await expect.poll(() => bodies.some((one) => one.url.includes('/count') && one.text.includes('"expected":3000'))).toBe(true);
});

test("the count the device sends carries its own expected figure (day.ts ShiftCount.expected)", async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const water = await addProduct(owner.first, { price: 2_500 });
  const page = await openHarness(browser, owner.first, water.id);
  await sellOne(page, 1);
  await allSent(page);
  const sent: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/shifts\/[^/]+\/count$/.test(request.url())) sent.push(request.postDataJSON());
  });
  await page.evaluate(() => (window as unknown as W).lib.day.saveCount([{ note: 2000, count: 1 }, { note: 500, count: 1 }]));
  await allSent(page);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent[0]).toMatchObject({ counted: 2_500, expected: 2_500 });
  const kept = await rows('select device_expected from shift_count c join shift s on s.id = c.shift_id where s.business_id = $1', [owner.businessId]);
  expect(kept).toEqual([{ device_expected: 2_500 }]);
});

test('an answer lost after the server saved a return, and after it saved a count: each kept once, nothing set aside', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const water = await addProduct(owner.first, { price: 2_500 });
  const page = await openHarness(browser, owner.first, water.id);
  await sellOne(page, 1);
  await sellOne(page, 2);
  await allSent(page);
  let lost = 0;
  // The server gets each request and saves it; the answer never reaches the device, once.
  for (const pattern of ['**/api/returns', '**/api/shifts/*/count']) {
    let done = false;
    await page.route(pattern, async (route) => {
      if (done || route.request().method() !== 'POST') return route.continue();
      done = true;
      await route.fetch();
      lost++;
      await route.abort('connectionreset');
    });
  }
  const back = await returnOf(page, owner, 1, 1);
  expect(back.method).toBe('online');
  await expect.poll(() => lost, { timeout: 30_000 }).toBe(1);
  await allSent(page);
  const count = await page.evaluate(() => (window as unknown as W).lib.day.saveCount([{ note: 2000, count: 1 }, { note: 500, count: 1 }]));
  expect(count.expected).toBe(2_500);
  await expect.poll(() => lost, { timeout: 30_000 }).toBe(2);
  await allSent(page);

  expect(await rows('select id from sale_return where business_id = $1', [owner.businessId])).toEqual([{ id: back.id }]);
  expect(await rows('select count(*)::int as n from return_line l join sale_return r on r.id = l.return_id where r.business_id = $1', [owner.businessId])).toEqual([{ n: 1 }]);
  expect(await rows('select count(*)::int as n from return_refund f join sale_return r on r.id = f.return_id where r.business_id = $1', [owner.businessId])).toEqual([{ n: 1 }]);
  expect(await rows(`select count(*)::int as n from stock_movement where variant_id = $1 and reason = 'return'`, [water.variants[0]!.id])).toEqual([{ n: 1 }]);
  expect(await rows('select counted, expected from shift_count c join shift s on s.id = c.shift_id where s.business_id = $1', [owner.businessId])).toEqual([{ counted: 2_500, expected: 2_500 }]);
  // The device has the server's answer for the count, the same as its own.
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as W).lib.day.closingOfShift())).server?.expected ?? null).toBe(2_500);
  expect((await page.evaluate(() => (window as unknown as W).lib.day.closingOfShift())).serverDiffers).toBe(false);
});

test('closed after the count and before the close: the count is back, nothing more is sold or moved, and the close still goes', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const water = await addProduct(owner.first, { price: 2_500 });
  const page = await openHarness(browser, owner.first, water.id);
  await sellOne(page, 1);
  await allSent(page);
  await knowApprover(page, owner);
  await page.context().setOffline(true);
  const count = await page.evaluate(() => (window as unknown as W).lib.day.saveCount([{ note: 2000, count: 1 }]));
  expect(count).toMatchObject({ expected: 2_500, difference: -500 });

  // The power goes, and the app opens again without internet.
  await reopen(page);
  const after = await page.evaluate(() => (window as unknown as W).lib.day.closingOfShift());
  expect(after).toMatchObject({ state: 'counted', expected: 2_500, difference: -500, closed: false });
  expect(await page.evaluate(() => (window as unknown as W).lib.sales.saleSnapshot().shiftCounted)).toBe(true);
  const refused = await page.evaluate(async () => {
    const { day, sales } = (window as unknown as W).lib;
    const why = (error: { code?: string }) => error.code ?? String(error);
    return {
      cash: await day.recordCash('out', 100, 'Test').then(() => 'saved', why),
      again: await day.saveCount([{ note: 2000, count: 1 }]).then(() => 'saved', why),
      sale: await sales.finishSale().then(() => 'saved', why),
    };
  });
  expect(refused).toEqual({ cash: 'counted', again: 'counted', sale: 'counted' });
  expect((await waiting(page)).sales).toBe(1);

  const approval = await page.evaluate(([login, password]) => (window as unknown as W).lib.day.askCloseApproval(login!, password!), [owner.email, owner.password]);
  expect(approval).toMatchObject({ ok: true, method: 'offline' });
  await page.evaluate((one) => (window as unknown as W).lib.day.closeShift({ explanation: 'Test: 500 short', approval: one }), approval.approval);
  await reopen(page);
  await page.context().setOffline(false);
  await allSent(page);
  const shift = await rows('select id from shift where business_id = $1 order by created_at limit 1', [owner.businessId]);
  expect(await rows('select counted, expected from shift_count where shift_id = $1', [shift[0]!.id])).toEqual([{ counted: 2_000, expected: 2_500 }]);
  expect(await rows('select explanation from shift_close where shift_id = $1', [shift[0]!.id])).toEqual([{ explanation: 'Test: 500 short' }]);
  expect(await rows('select from cash_movement where shift_id = $1', [shift[0]!.id])).toHaveLength(0);
});
