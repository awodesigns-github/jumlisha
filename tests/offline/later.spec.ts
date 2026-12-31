import { expect, test, type Browser, type Page } from '@playwright/test';
import type pg from 'pg';
import { type Device, addProduct, admin, cleanUp, registerOwner, signInOnNewDevice } from './real';

// Phase 5 on the device, after 06184a1: a discounted sale needs its reason before it can finish,
// mobile money needs its network, and a sale found on the server offers refunds only by how it was
// paid, less what was given back already. The real stores through the harness page; no screen text.

const HARNESS = 'http://127.0.0.1:3302/';

let pool: pg.Pool;
test.beforeAll(() => {
  pool = admin();
});
test.afterAll(async () => {
  await cleanUp(pool);
  await pool.end();
});

type Refundable = { method: string; most: number }[] | null;
interface SaleFound { id: string; number: number; onDevice: boolean; lines: { id: string }[]; refundable: Refundable }
interface Lib {
  copy: { productOnDevice(id: string): { id: string; variants: { id: string }[] } | undefined };
  sales: {
    startSale(): unknown;
    addItem(item: unknown): unknown;
    setSaleDiscount(discount: number): unknown;
    setDiscountReason(reason: string | null, note?: string | null): unknown;
    discountReasonNeeded(): string | null;
    addPayment(method: string, amount: number, reference?: string | null, provider?: string | null): Promise<{ ok: boolean; problem?: string }>;
    finishSale(): Promise<{ sale: { id: string; number: number } }>;
    counts(): Promise<{ sales: number; waiting: number; aside: number }>;
  };
  day: {
    findSales(query: unknown): Promise<{ sales: SaleFound[]; checkedOnline: boolean }>;
    newReturn(sale: unknown): unknown;
    setReturnLine(ret: unknown, saleLineId: string, quantity: number): unknown;
    refundChoices(sale: unknown, moneyOut: number): Refundable;
    defaultRefunds(sale: unknown, moneyOut: number): { method: string; amount: number }[] | null;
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

async function allSent(page: Page): Promise<void> {
  const counts = () => page.evaluate(() => (window as unknown as W).lib.sales.counts());
  await expect.poll(async () => (await counts()).waiting, { timeout: 60_000 }).toBe(0);
  expect((await counts()).aside).toBe(0);
}

/** Starts a sale of `quantity` of the product on this page. */
async function startWith(page: Page, productId: string, quantity = 1): Promise<void> {
  await page.evaluate(([id, q]) => {
    const { sales, copy } = (window as unknown as W).lib;
    sales.startSale();
    const product = copy.productOnDevice(id as string)!;
    for (let i = 0; i < (q as number); i++) sales.addItem({ product, variant: product.variants[0] });
  }, [productId, quantity] as const);
}

const finish = (page: Page) =>
  page.evaluate(() => (window as unknown as W).lib.sales.finishSale().then((done) => ({ ok: true as const, id: done.sale.id, number: done.sale.number }), (error: { code?: string }) => ({ ok: false as const, code: error.code })));

const rows = async (sql: string, values: unknown[]) => (await pool.query(sql, values)).rows;

test('a discounted sale cannot finish without its reason, nor with "other" and no note, also offline', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const water = await addProduct(owner.first, { price: 2_500 });
  const page = await openHarness(browser, owner.first, water.id);
  await page.context().setOffline(true);
  await startWith(page, water.id, 2);
  const needs = await page.evaluate(() => {
    const { sales } = (window as unknown as W).lib;
    const none = sales.discountReasonNeeded();
    sales.setSaleDiscount(500);
    return [none, sales.discountReasonNeeded()];
  });
  expect(needs).toEqual([null, 'reason_needed']);
  expect(await page.evaluate(() => (window as unknown as W).lib.sales.addPayment('cash', 4_500))).toMatchObject({ ok: true });
  expect(await finish(page)).toEqual({ ok: false, code: 'discount_reason' });
  expect(await page.evaluate(() => {
    const { sales } = (window as unknown as W).lib;
    sales.setDiscountReason('other', null);
    return sales.discountReasonNeeded();
  })).toBe('note_needed');
  expect(await finish(page)).toEqual({ ok: false, code: 'discount_reason' });
  // Nothing was kept by the refused tries.
  expect((await page.evaluate(() => (window as unknown as W).lib.sales.counts())).sales).toBe(0);
  expect(await page.evaluate(() => {
    const { sales } = (window as unknown as W).lib;
    sales.setDiscountReason('other', 'Test: shelf price was old');
    return sales.discountReasonNeeded();
  })).toBeNull();
  const done = await finish(page);
  expect(done).toMatchObject({ ok: true, number: 1 });
  // A discount taken away again needs no reason.
  await startWith(page, water.id);
  expect(await page.evaluate(() => {
    const { sales } = (window as unknown as W).lib;
    sales.setSaleDiscount(200);
    sales.setDiscountReason('bulk');
    const withReason = sales.discountReasonNeeded();
    sales.setSaleDiscount(0);
    return [withReason, sales.discountReasonNeeded()];
  })).toEqual([null, null]);

  await page.context().setOffline(false);
  await allSent(page);
  const sale = await rows('select total, discount_reason, discount_note from sale where id = $1', [done.ok ? done.id : '']);
  expect(sale).toEqual([{ total: 4_500, discount_reason: 'other', discount_note: 'Test: shelf price was old' }]);
});

test('mobile money needs its network; the network goes with the sale, and not with cash', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const water = await addProduct(owner.first, { price: 2_500 });
  const page = await openHarness(browser, owner.first, water.id);
  await startWith(page, water.id, 2);
  const tries = await page.evaluate(async () => {
    const { sales } = (window as unknown as W).lib;
    return [
      await sales.addPayment('mobile_money', 3_000, 'QKTEST0001'),
      await sales.addPayment('mobile_money', 3_000, 'QKTEST0001', null),
      await sales.addPayment('mobile_money', 3_000, 'QKTEST0001', 'safaricom'),
    ];
  });
  expect(tries).toEqual([{ ok: false, problem: 'provider_needed' }, { ok: false, problem: 'provider_needed' }, { ok: false, problem: 'provider_needed' }]);
  const paid = await page.evaluate(async () => {
    const { sales } = (window as unknown as W).lib;
    return [await sales.addPayment('mobile_money', 3_000, 'QKTEST0001', 'mpesa'), await sales.addPayment('cash', 2_000, null, 'mpesa')];
  });
  expect(paid.map((one) => one.ok)).toEqual([true, true]);
  const done = await finish(page);
  expect(done.ok).toBe(true);
  await allSent(page);
  const payments = await rows('select method, amount, provider, reference from payment where sale_id = $1 order by method', [done.ok ? done.id : '']);
  expect(payments).toEqual([
    { method: 'cash', amount: 2_000, provider: null, reference: null },
    { method: 'mobile_money', amount: 3_000, provider: 'mpesa', reference: 'QKTEST0001' },
  ]);
});

test("a sale found on the server offers refunds by how it was paid, less what was given back", async ({ browser }) => {
  test.setTimeout(180_000);
  const owner = await registerOwner();
  const water = await addProduct(owner.first, { price: 2_500 });
  const first = await openHarness(browser, owner.first, water.id);
  // Till 1: 2 × 2,500 = 5,000, paid 3,000 mobile money and 3,000 cash, 1,000 change.
  await startWith(first, water.id, 2);
  const paid = await first.evaluate(async () => {
    const { sales } = (window as unknown as W).lib;
    return [await sales.addPayment('mobile_money', 3_000, 'QKTEST0002', 'mixx'), await sales.addPayment('cash', 3_000)];
  });
  expect(paid.map((one) => one.ok)).toEqual([true, true]);
  const sold = await finish(first);
  expect(sold).toMatchObject({ ok: true, number: 1 });
  await allSent(first);

  // Till 2, another device: the sale is found on the server only.
  const second = await openHarness(browser, await signInOnNewDevice(owner), water.id);
  const look = () =>
    second.evaluate(async () => {
      const { day } = (window as unknown as W).lib;
      const found = await day.findSales({ by: 'number', tillNumber: 1, saleNumber: 1 });
      const sale = found.sales[0]!;
      return { checkedOnline: found.checkedOnline, count: found.sales.length, onDevice: sale.onDevice, id: sale.id, refundable: sale.refundable, choices: day.refundChoices(sale, 2_500), given: day.defaultRefunds(sale, 2_500), givenSmall: day.defaultRefunds(sale, 2_000) };
    });
  const before = await look();
  expect(before).toMatchObject({ checkedOnline: true, count: 1, onDevice: false, id: sold.ok ? sold.id : '' });
  const byMethod = (list: Refundable) => Object.fromEntries((list ?? []).map((one) => [one.method, one.most]));
  expect(byMethod(before.refundable)).toEqual({ cash: 2_000, mobile_money: 3_000 });
  // At most the money going out by each.
  expect(byMethod(before.choices)).toEqual({ cash: 2_000, mobile_money: 2_500 });
  // All in cash only when cash covers it; otherwise the screen must choose.
  expect(before.given).toBeNull();
  expect(before.givenSmall).toEqual([{ method: 'cash', amount: 2_000 }]);

  // 2,000 cash and 500 mobile money given back for one water, kept by the server.
  const saleId = sold.ok ? sold.id : '';
  const line = (await rows('select id from sale_line where sale_id = $1', [saleId]))[0]!.id as string;
  const retId = crypto.randomUUID();
  const shift = (await rows(`select s.id, s.till_id from shift s join till t on t.id = s.till_id where t.business_id = $1 and t.number = 1`, [owner.businessId]))[0]!;
  const approval = await owner.first.call<{ approvalId: string; approvedBy: string; token: string }>('POST', '/approvals', {
    action: 'refund', saleId: retId, amount: 2_500, login: owner.email, password: owner.password,
  });
  expect(approval.status, JSON.stringify(approval.body)).toBe(200);
  const sent = await owner.first.call('POST', '/returns', {
    id: retId, originalSaleId: saleId, shiftId: shift.id, tillId: shift.till_id, deviceTime: new Date().toISOString(), reason: 'Test: leaking bottle',
    lines: [{ id: crypto.randomUUID(), saleLineId: line, quantity: 1, goesTo: 'shelf', value: 2_500 }], value: 2_500, swapCredit: 0, swapSaleId: null,
    refunds: [
      { id: crypto.randomUUID(), method: 'cash', amount: 2_000, reference: null },
      { id: crypto.randomUUID(), method: 'mobile_money', amount: 500, reference: 'QKTEST0003', provider: 'mixx' },
    ],
    approvals: [{ id: approval.body.approvalId, action: 'refund', amount: 2_500, approvedBy: approval.body.approvedBy, method: 'online', token: approval.body.token }],
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  const after = await look();
  expect(byMethod(after.refundable)).toEqual({ cash: 0, mobile_money: 2_500 });
  expect(byMethod(after.choices)).toEqual({ mobile_money: 2_500 });
  expect([after.given, after.givenSmall]).toEqual([null, null]);
});
