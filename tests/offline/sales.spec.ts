import { expect, test, type Browser, type Page } from '@playwright/test';
import type pg from 'pg';
import { type Device, addProduct, admin, chance, cleanUp, registerOwner, signInOnNewDevice } from './real';

// tests.md, Stage 1: Offline and Power cut, again with real sales (phase 3). The trial page
// /trial/sale makes real sales with the device's sale store: one item at 2,500, paid in cash. The
// server keeps the sale, its line, its payment and its stock movement. Same strictness as the
// phase 0 trial in offline.spec.ts: exactly 200, once each, in order on each till.

const SALES_PER_TILL = 100;
const SEED = Number(process.env.SEED ?? Math.floor(Math.random() * 1e9));
const HARNESS = 'http://127.0.0.1:3302/';

let pool: pg.Pool;
test.beforeAll(() => {
  pool = admin();
});
test.afterAll(async () => {
  await cleanUp(pool);
  await pool.end();
});

const shown = async (page: Page, label: string) => Number(await page.getByLabel(label, { exact: true }).textContent());

/** A browser that is this device, signed in, on the sale trial page, ready to sell. */
async function openTill(browser: Browser, device: Device, productId: string, base = '/trial/sale'): Promise<Page> {
  const context = await browser.newContext();
  await device.enter(context);
  const page = await context.newPage();
  await page.goto(`${base}?product=${productId}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect(page.getByRole('button', { name: 'Sell' })).toBeEnabled({ timeout: 30_000 });
  return page;
}

async function runTill(page: Page, n: number) {
  const random = chance(SEED + n);
  const context = page.context();
  const seen = { answersLost: 0, requestsLost: 0, cuts: 0, reopenedOffline: 0 };

  // A request can be lost on the way there, or, worse, its answer can be lost after the server saved the sale.
  let trouble = true;
  await context.route('**/api/sales', async (route) => {
    const luck = random();
    if (trouble && luck < 0.15) {
      seen.requestsLost++;
      return route.abort('connectionreset').catch(() => {});
    }
    if (trouble && luck < 0.35) {
      await route.fetch().then(() => seen.answersLost++, () => {});
      return route.abort('connectionreset').catch(() => {});
    }
    return route.continue().catch(() => {});
  });

  let offline = false;
  for (let i = 1; i <= SALES_PER_TILL; i++) {
    if (random() < 0.2) {
      offline = !offline;
      if (offline) seen.cuts++;
      await context.setOffline(offline);
    }
    await page.getByRole('button', { name: 'Sell' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-last-number', String(i));
    if (i === 40 || i === 80) {
      // Close and open the app with no internet, right after a sale.
      await context.setOffline(true);
      await page.reload();
      await expect(page.getByRole('button', { name: 'Sell' })).toBeEnabled();
      await expect(page.getByLabel('Saved', { exact: true })).toHaveText(String(i));
      seen.reopenedOffline++;
      await context.setOffline(offline);
    }
    await page.waitForTimeout(random() * 60);
  }

  trouble = false;
  await context.setOffline(false);
  // Saved only grows and the three counts are read together, so a Waiting 0 seen after Saved shows
  // every sale is from a round that already holds the last one.
  await expect(page.getByLabel('Saved', { exact: true })).toHaveText(String(SALES_PER_TILL));
  await expect(page.getByLabel('Waiting', { exact: true })).toHaveText('0', { timeout: 120_000 });
  expect(await shown(page, 'Refused')).toBe(0);
  await context.close();
  return seen;
}

test('200 real sales on two tills with the network cut at random: exactly 200, once each, in order, with lines, payments and stock', async ({ browser }) => {
  test.setTimeout(480_000);
  console.log(`SEED=${SEED}`);
  const owner = await registerOwner();
  const product = await addProduct(owner.first, { price: 2500, isCounted: true });
  const second = await signInOnNewDevice(owner);
  const pages = [await openTill(browser, owner.first, product.id), await openTill(browser, second, product.id)];
  const tills = await Promise.all(pages.map((page, i) => runTill(page, i + 1)));
  console.log(JSON.stringify(tills));

  // The trial means nothing if the trouble did not happen.
  for (const seen of tills) {
    expect(seen.answersLost).toBeGreaterThan(0);
    expect(seen.requestsLost).toBeGreaterThan(0);
    expect(seen.cuts).toBeGreaterThan(0);
  }

  const { rows } = await pool.query<{ id: string; till_id: string; number: number; total: number; change: number; is_practice: boolean }>(
    'select id, till_id, number, total, change, is_practice from sale where business_id = $1 order by created_at, id',
    [owner.businessId],
  );
  expect(rows).toHaveLength(2 * SALES_PER_TILL);
  expect(new Set(rows.map((row) => row.id)).size).toBe(2 * SALES_PER_TILL);
  expect(rows.every((row) => row.total === 2500 && row.change === 0 && !row.is_practice)).toBe(true);
  const tillIds = [...new Set(rows.map((row) => row.till_id))];
  expect(tillIds).toHaveLength(2);
  const inOrder = Array.from({ length: SALES_PER_TILL }, (_, i) => i + 1);
  for (const till of tillIds) expect(rows.filter((row) => row.till_id === till).map((row) => row.number)).toEqual(inOrder);

  // Each sale has exactly one line, one payment and one stock movement.
  const each = await pool.query<{ lines: number; payments: number; movements: number; n: number }>(
    `select count(*)::int n, l.lines, p.payments, m.movements from sale s
       cross join lateral (select count(*)::int lines from sale_line where sale_id = s.id and total = 2500 and quantity = 1) l
       cross join lateral (select count(*)::int payments from payment where sale_id = s.id and method = 'cash' and amount = 2500) p
       cross join lateral (select count(*)::int movements from stock_movement m join sale_line x on x.id = m.source_id
                           where x.sale_id = s.id and m.quantity = -1 and m.reason = 'sale') m
     where s.business_id = $1 group by l.lines, p.payments, m.movements`,
    [owner.businessId],
  );
  expect(each.rows).toEqual([{ n: 2 * SALES_PER_TILL, lines: 1, payments: 1, movements: 1 }]);
  const totals = await pool.query(
    `select (select count(*) from sale_line where business_id = $1)::int lines, (select count(*) from payment where business_id = $1)::int payments,
            (select count(*) from stock_movement where business_id = $1)::int movements,
            (select coalesce(sum(quantity), 0) from stock_movement where business_id = $1 and variant_id = $2)::int stock,
            (select count(*) from shift where business_id = $1)::int shifts`,
    [owner.businessId, product.variants[0]!.id],
  );
  expect(totals.rows[0]).toEqual({ lines: 200, payments: 200, movements: 200, stock: -200, shifts: 2 });
});

test('a sale the server refuses is kept aside with its reason, and the rest still go', async ({ browser }) => {
  const owner = await registerOwner();
  const product = await addProduct(owner.first, { price: 2500 });
  const page = await openTill(browser, owner.first, product.id);
  // Spoil the total of the first sale on its way, as a broken device would.
  let spoil = true;
  await page.context().route('**/api/sales', async (route) => {
    if (!spoil) return route.continue();
    spoil = false;
    const body = JSON.parse(route.request().postData()!);
    return route.continue({ postData: JSON.stringify({ ...body, total: body.total + 1 }) });
  });
  for (const number of ['1', '2']) {
    await page.getByRole('button', { name: 'Sell' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-last-number', number);
  }
  await expect(page.getByLabel('Saved', { exact: true })).toHaveText('2');
  await expect(page.getByLabel('Refused', { exact: true })).toHaveText('1', { timeout: 30_000 });
  await expect(page.getByLabel('Waiting', { exact: true })).toHaveText('0', { timeout: 30_000 });
  const { rows } = await pool.query('select number from sale where business_id = $1', [owner.businessId]);
  expect(rows).toEqual([{ number: 2 }]);
  await page.context().close();
});

// ---- Power cut: the harness page has the real sale store as window.lib ----

interface Lib {
  copy: { productOnDevice(id: string): unknown };
  sales: {
    startSale(): unknown;
    addItem(item: unknown): { lines: { id: string }[] };
    setQuantity(lineId: string, quantity: number): unknown;
    addPayment(method: string, amount: number): Promise<{ ok: boolean }>;
    finishSale(): Promise<{ sale: { number: number } }>;
    saleSnapshot(): { draft: { lines: { quantity: number; variantId: string }[]; payments: { amount: number }[] } | null };
    counts(): Promise<{ sales: number; waiting: number; aside: number }>;
  };
}
declare global {
  interface Window {
    lib: Lib;
  }
}

/** What the device holds after opening: finished sales and the open sale. */
async function onDevice(page: Page) {
  return page.evaluate(async () => {
    const { sales } = window.lib;
    const draft = sales.saleSnapshot().draft;
    return { sales: (await sales.counts()).sales, lines: draft?.lines.map((one) => one.quantity) ?? [], paid: draft?.payments.map((one) => one.amount) ?? [] };
  });
}

async function reopen(page: Page, productId: string): Promise<Page> {
  const context = page.context();
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  await next.goto(`${HARNESS}?product=${productId}`);
  await expect(next.getByRole('button', { name: 'Sell' })).toBeEnabled({ timeout: 30_000 });
  return next;
}

test('Power cut: close the app during a sale; it opens with the unfinished sale back and the finished sales safe', async ({ browser }) => {
  test.setTimeout(180_000);
  const owner = await registerOwner();
  const product = await addProduct(owner.first, { price: 2500, isCounted: true });
  let page = await openTill(browser, owner.first, product.id, HARNESS);
  for (const number of ['1', '2', '3']) {
    await page.getByRole('button', { name: 'Sell' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-last-number', number);
  }

  // An open sale: three of the item, 1,000 paid so far. Then the power goes, with no internet.
  await page.evaluate(async (id) => {
    const { copy, sales } = window.lib;
    const item = copy.productOnDevice(id) as { variants: unknown[] };
    sales.startSale();
    const draft = sales.addItem({ product: item, variant: item.variants[0] });
    sales.setQuantity(draft.lines[0]!.id, 3);
    const paid = await sales.addPayment('cash', 1000);
    if (!paid.ok) throw new Error('payment refused');
  }, product.id);
  await page.waitForTimeout(300);
  await page.context().setOffline(true);
  page = await reopen(page, product.id);
  expect(await onDevice(page)).toEqual({ sales: 3, lines: [3], paid: [1000] });

  // Finish it offline, then let it all go.
  const number = await page.evaluate(async () => {
    const { sales } = window.lib;
    await sales.addPayment('cash', 6500);
    return (await sales.finishSale()).sale.number;
  });
  expect(number).toBe(4);

  // The power goes while finishing, at a random moment: the sale is either finished or still open,
  // never both and never lost.
  const random = chance(SEED);
  let expected = 4;
  const outcomes = { finished: 0, openAgain: 0 };
  for (let round = 0; round < 12; round++) {
    await page.evaluate(async (id) => {
      const { copy, sales } = window.lib;
      const item = copy.productOnDevice(id) as { variants: unknown[] };
      sales.startSale();
      sales.addItem({ product: item, variant: item.variants[0] });
      await sales.addPayment('cash', 2500);
    }, product.id);
    await page.waitForTimeout(200);
    // The page goes away 0 to 10 ms after Finish, from inside the page, so the moment is not
    // hidden behind the test's own round trip.
    const wait = Math.floor(random() * 11);
    await page.evaluate((ms) => {
      void window.lib.sales.finishSale().catch(() => undefined);
      setTimeout(() => location.replace('about:blank'), ms);
    }, wait);
    await page.waitForURL('about:blank');
    page = await reopen(page, product.id);
    const after = await onDevice(page);
    if (after.sales === expected + 1) {
      expect(after.lines, `round ${round}: finished, so no open sale`).toEqual([]);
      outcomes.finished++;
      expected++;
    } else {
      expect(after, `round ${round}: not finished, so the sale is open again`).toEqual({ sales: expected, lines: [1], paid: [2500] });
      outcomes.openAgain++;
      await page.evaluate(() => window.lib.sales.finishSale());
      expected++;
      expect((await onDevice(page)).sales).toBe(expected);
    }
  }

  console.log(`power cut while finishing: ${JSON.stringify(outcomes)}`);
  await page.context().setOffline(false);
  await expect(page.getByLabel('Saved', { exact: true })).toHaveText(String(expected));
  await expect(page.getByLabel('Waiting', { exact: true })).toHaveText('0', { timeout: 60_000 });
  expect(await shown(page, 'Refused')).toBe(0);
  const { rows } = await pool.query<{ number: number; total: number }>('select number, total from sale where business_id = $1 order by number', [owner.businessId]);
  expect(rows.map((row) => row.number)).toEqual(Array.from({ length: expected }, (_, i) => i + 1));
  expect(rows.find((row) => row.number === 4)!.total).toBe(7500);
  const paid = await pool.query<{ amount: number }>(
    'select p.amount from payment p join sale s on s.id = p.sale_id where s.business_id = $1 and s.number = 4 order by p.amount',
    [owner.businessId],
  );
  expect(paid.rows.map((row) => row.amount)).toEqual([1000, 6500]);
  const stock = await pool.query('select coalesce(sum(quantity), 0)::int as left from stock_movement where variant_id = $1', [product.variants[0]!.id]);
  expect(stock.rows[0]).toEqual({ left: -(expected - 1 + 3) });
  await page.context().close();
});
