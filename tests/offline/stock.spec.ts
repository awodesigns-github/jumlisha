import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { CountResult, ImportNew, ImportResult } from '@jumlisha/shared';
import type pg from 'pg';
import { type Device, addProduct, admin, cleanUp, registerOwner } from './real';
import { type XlsxCell, xlsx } from './xlsx';

// Phase 4 on the device, with the real stores of apps/web/src/offline through the harness page:
// - Stage 2 "Count while selling": count 10, sell 1 without internet during the count, accept: 9.
// - Practice numbers (decision 6): P1 after real sale 5, then the next real sale is 6.
// - Reading an import file (decision 3): CSV with semicolons, quotes, a BOM or Windows-1252, and
//   XLSX, keep a barcode's leading 0 and keep a "=cmd" cell as text.

const HARNESS = 'http://127.0.0.1:3302/';

let pool: pg.Pool;
test.beforeAll(() => {
  pool = admin();
});
test.afterAll(async () => {
  await cleanUp(pool);
  await pool.end();
});

interface Lib {
  copy: { productOnDevice(id: string): unknown };
  sales: {
    startSale(options?: { practice?: boolean }): unknown;
    addItem(item: unknown): unknown;
    addPayment(method: string, amount: number): Promise<{ ok: boolean }>;
    finishSale(): Promise<{ sale: { number: number; isPractice: boolean } }>;
    saleNumberText(sale: { number: number; isPractice: boolean }): string;
    stockLeftOf(productId: string, variantId: string): { left: number } | null;
    counts(): Promise<{ sales: number; waiting: number; aside: number }>;
  };
  counts: {
    openCount(categoryId: string | null): Promise<{ id: string }>;
    countItem(countId: string, variantId: string, counted: number): Promise<{ countedAt: string }>;
    acceptCount(countId: string): Promise<{ result: CountResult; othersWaiting: number }>;
  };
  imports: {
    readImportFile(file: File): Promise<{ headers: string[]; rows: string[][]; rowNumbers: number[]; guess: Record<string, number>; kind: string }>;
    buildImport(file: unknown, mapping: unknown): ImportNew;
  };
  stock: { refreshStock(): Promise<void> };
}
/** The harness page's window. sales.spec.ts declares its own, smaller, view of the same object. */
type W = { lib: Lib };

/** The check digit of EAN-8 and EAN-13, written here from the standard. */
function checkDigit(data: string): string {
  let sum = 0;
  [...data].reverse().forEach((digit, i) => (sum += Number(digit) * (i % 2 === 0 ? 3 : 1)));
  return String((10 - (sum % 10)) % 10);
}
const digits = (n: number) => Array.from({ length: n }, () => randomInt(0, 10)).join('');
/** A valid EAN-13 starting with one 0 and then not 0. */
const leadingZero = () => {
  const data = `0${randomInt(1, 10)}${digits(10)}`;
  return data + checkDigit(data);
};
const ean13 = () => {
  const data = `620${digits(9)}`;
  return data + checkDigit(data);
};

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
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as W).lib.sales.counts())).waiting, { timeout: 60_000 }).toBe(0);
  expect((await page.evaluate(() => (window as unknown as W).lib.sales.counts())).aside).toBe(0);
}

const held = async (variantId: string) =>
  (await pool.query('select coalesce(sum(quantity), 0)::int as n from stock_movement where variant_id = $1', [variantId])).rows[0].n as number;

test('Count while selling: count 10, sell 1 without internet during the count, accept: stock is 9, with no false difference', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const product = await addProduct(owner.first, { price: 2500, isCounted: true });
  const variantId = product.variants[0]!.id;
  const opening = await owner.first.call('POST', '/stock/corrections', {
    id: randomUUID(), variantId, quantity: 10, reason: 'opening', note: null, deviceTime: new Date().toISOString(),
  });
  expect(opening.status).toBe(204);
  const page = await openHarness(browser, owner.first, product.id);
  await page.evaluate(() => (window as unknown as W).lib.stock.refreshStock());
  await expect.poll(() => page.evaluate(([p, v]) => (window as unknown as W).lib.sales.stockLeftOf(p!, v!)?.left, [product.id, variantId])).toBe(10);

  await page.context().setOffline(true);
  const countId = await page.evaluate(async (v) => {
    const { counts } = (window as unknown as W).lib;
    const count = await counts.openCount(null);
    await counts.countItem(count.id, v, 10);
    return count.id;
  }, variantId);
  await page.waitForTimeout(20);
  // The sale, after the item was counted, still without internet.
  await page.getByRole('button', { name: 'Sell' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-last-number', '1');
  expect(await page.evaluate(([p, v]) => (window as unknown as W).lib.sales.stockLeftOf(p!, v!)?.left, [product.id, variantId])).toBe(9);
  // Accepting needs internet. Just after losing it the device cannot tell, so it may say not_sent.
  const offline = await page.evaluate((id) => (window as unknown as W).lib.counts.acceptCount(id).then(() => 'accepted', (error: { code?: string }) => error.code), countId);
  expect(['offline', 'not_sent']).toContain(offline);
  expect((await pool.query('select from stock_count where id = $1', [countId])).rowCount).toBe(0);

  // Closed and opened again before the internet comes back: the count and the sale wait on the device.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sell' })).toBeEnabled({ timeout: 30_000 });
  await page.context().setOffline(false);
  await allSent(page);
  const accepted = await page.evaluate((id) => (window as unknown as W).lib.counts.acceptCount(id), countId);
  expect(accepted).toEqual({ result: { id: countId, lines: [{ variantId, expected: 10, counted: 10, difference: 0 }] }, othersWaiting: 0 });
  expect(await held(variantId)).toBe(9);
  const { rows } = await pool.query(`select reason, quantity from stock_movement where variant_id = $1 order by created_at`, [variantId]);
  expect(rows).toEqual([{ reason: 'opening', quantity: 10 }, { reason: 'sale', quantity: -1 }]);
  await expect.poll(() => page.evaluate(([p, v]) => (window as unknown as W).lib.sales.stockLeftOf(p!, v!)?.left, [product.id, variantId])).toBe(9);
  // Accepting again gives the same.
  expect((await page.evaluate((id) => (window as unknown as W).lib.counts.acceptCount(id), countId)).result).toEqual(accepted.result);
  expect(await held(variantId)).toBe(9);
  await page.context().close();
});

test('Practice numbers: P1 after real sale 5, then the next real sale is 6, also without internet', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const product = await addProduct(owner.first, { price: 2500, isCounted: true });
  const page = await openHarness(browser, owner.first, product.id);
  for (const number of ['1', '2', '3', '4', '5']) {
    await page.getByRole('button', { name: 'Sell' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-last-number', number);
  }
  await page.context().setOffline(true);
  const sell = (practice: boolean) =>
    page.evaluate(async ([id, practice]) => {
      const { copy, sales } = (window as unknown as W).lib;
      const item = copy.productOnDevice(id as string) as { variants: unknown[] };
      sales.startSale({ practice: practice as boolean });
      sales.addItem({ product: item, variant: item.variants[0] });
      const paid = await sales.addPayment('cash', 2500);
      if (!paid.ok) throw new Error('payment refused');
      const { sale } = await sales.finishSale();
      return sales.saleNumberText(sale);
    }, [product.id, practice] as const);
  expect(await sell(true)).toBe('P1');
  expect(await sell(false)).toBe('6');
  expect(await sell(true)).toBe('P2');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sell' })).toBeEnabled({ timeout: 30_000 });
  expect(await sell(false)).toBe('7');
  await page.context().setOffline(false);
  await allSent(page);
  const { rows } = await pool.query('select number, is_practice from sale where business_id = $1 order by is_practice, number', [owner.businessId]);
  expect(rows.map((one) => `${one.is_practice ? 'P' : ''}${one.number}`)).toEqual(['1', '2', '3', '4', '5', '6', '7', 'P1', 'P2']);
  // Practice sales touch no stock.
  expect(await held(product.variants[0]!.id)).toBe(-7);
  await page.context().close();
});

// ---- Reading import files on the device ----

/** Reads bytes as a chosen file would be, in the page, with the app's reader. */
async function readFile(page: Page, name: string, bytes: Buffer, type = '') {
  return page.evaluate(
    async ([name, data, type]) => {
      const file = new File([new Uint8Array(data as number[])], name as string, { type: type as string });
      try {
        const read = await (window as unknown as W).lib.imports.readImportFile(file);
        return { ...read, body: (window as unknown as W).lib.imports.buildImport(read, read.guess) };
      } catch (error) {
        return { problem: (error as { problem?: string }).problem ?? String(error) };
      }
    },
    [name, [...bytes], type] as const,
  );
}

test.describe('reading an import file keeps text as text', () => {
  let page: Page;
  let owner: Awaited<ReturnType<typeof registerOwner>>;
  test.beforeAll(async ({ browser }) => {
    owner = await registerOwner();
    const product = await addProduct(owner.first);
    page = await openHarness(browser, owner.first, product.id);
  });
  test.afterAll(async () => {
    await page.context().close();
  });

  /** Sends what the device built, as the screen would, and gives what came in. */
  async function bringIn(body: ImportNew) {
    const answer = await owner.first.call<ImportResult>('POST', '/imports', body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.body;
  }
  const codeOf = async (name: string) =>
    (await pool.query(
      'select b.code from barcode b join variant v on v.id = b.variant_id join product p on p.id = v.product_id where p.business_id = $1 and p.name = $2',
      [owner.businessId, name],
    )).rows.map((one) => one.code);

  test('CSV with semicolons, quotes, a line break in a quote and a UTF-8 BOM', async () => {
    const zero = leadingZero();
    const name = `Test Sukari; kilo "1" ${randomUUID().slice(0, 4)}`;
    const text = `\uFEFFJina;Bei;Msimbo;Aina\r\n"${name.replace(/"/g, '""')}";1500;${zero};"Chakula\r\nKavu"\r\n=cmd|' /C calc'!A0;TSh 2 000;;Vinywaji\r\n`;
    const read = await readFile(page, 'bidhaa.csv', Buffer.from(text, 'utf8'));
    expect('problem' in read ? read.problem : null).toBeNull();
    if ('problem' in read) return;
    expect(read.headers).toEqual(['Jina', 'Bei', 'Msimbo', 'Aina']);
    expect(read.rows[0]!.slice(0, 3)).toEqual([name, '1500', zero]);
    expect(read.rows[0]![3]).toMatch(/^Chakula\r?\nKavu$/);
    expect(read.rows[1]).toEqual(["=cmd|' /C calc'!A0", 'TSh 2 000', '', 'Vinywaji']);
    expect(read.guess).toEqual({ name: 0, price: 1, barcode: 2, category: 3 });
    expect(read.body.rows[0]).toEqual(expect.objectContaining({ name, price: '1500', barcode: zero }));
    // Row 3 as a spreadsheet shows it: a line break inside a cell is not a new row.
    expect(read.body.rows[1]).toEqual({ row: 3, name: "=cmd|' /C calc'!A0", price: 'TSh 2 000', category: 'Vinywaji' });
    // The rows come in as they are, and the code keeps its 0.
    const result = await bringIn(read.body);
    expect(result.waiting).toEqual([]);
    expect(result.added).toBe(2);
    expect(await codeOf(name)).toEqual([zero]);
    expect((await pool.query('select name from product where business_id = $1 and name like $2', [owner.businessId, '=cmd%'])).rows).toEqual([{ name: "=cmd|' /C calc'!A0" }]);
  });

  test('CSV in Windows-1252, as Excel on Windows saves it, with commas and quoted commas', async () => {
    const zero = leadingZero();
    const bytes = Buffer.concat([
      Buffer.from('Name,Price,Barcode\r\n', 'latin1'),
      Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80, 0x20]), // "Café € "
      Buffer.from(`Test,"1,500","${zero}"\r\n"Unga, ngano",1500.00,${ean13()}\r\n`, 'latin1'),
    ]);
    const read = await readFile(page, 'old.csv', bytes);
    if ('problem' in read) throw new Error(read.problem);
    expect(read.rows[0]).toEqual(['Café € Test', '1,500', zero]);
    expect(read.rows[1]![0]).toBe('Unga, ngano');
    expect(read.rows[1]![1]).toBe('1500.00');
  });

  test('CSV with "sep=;", tabs, and UTF-16 with a BOM', async () => {
    const zero = leadingZero();
    const hinted = await readFile(page, 'a.csv', Buffer.from(`sep=;\r\nName;Price;Barcode\r\nTest A,B;100;${zero}\r\n`, 'utf8'));
    if ('problem' in hinted) throw new Error(hinted.problem);
    expect(hinted.rows).toEqual([['Test A,B', '100', zero]]);
    const tabbed = await readFile(page, 'b.txt', Buffer.from(`Name\tPrice\tBarcode\r\nTest Tab\t100\t${zero}\r\n`, 'utf8'), 'text/plain');
    if ('problem' in tabbed) throw new Error(tabbed.problem);
    expect(tabbed.rows).toEqual([['Test Tab', '100', zero]]);
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`Jina,Bei,Msimbo\r\nTest Ñ,100,${zero}\r\n`, 'utf16le')]);
    const wide = await readFile(page, 'c.csv', utf16);
    if ('problem' in wide) throw new Error(wide.problem);
    expect(wide.rows).toEqual([['Test Ñ', '100', zero]]);
  });

  test('XLSX: a leading 0 kept from text and from a number formatted 0000000000000, 13 digits kept, formulas never run', async () => {
    const asText = leadingZero();
    const asNumber = leadingZero();
    const long = ean13();
    const names = [`Test Chai ${randomUUID().slice(0, 4)}`, `Test Namba ${randomUUID().slice(0, 4)}`, `Test Ndefu ${randomUUID().slice(0, 4)}`];
    const rows: XlsxCell[][] = [
      ['Jina', 'Bei', 'Msimbo', 'Aina'],
      ["=cmd|' /C calc'!A0", { number: '1500' }, null, '+SUM(1,2)'],
      [names[0]!, 'TSh 1,500', asText, '@Aina'],
      [names[1]!, { number: '2500' }, { number: asNumber.replace(/^0+/, ''), zeros: true }, '-Aina'],
      [names[2]!, { number: '1500' }, { number: long }, { formula: 'CMD("calc")', saved: 'Test Hifadhi' }],
      [{ formula: 'HYPERLINK("http://example.invalid","x")', saved: 'Test Kiungo' }, { number: '1500.5' }, null, null],
    ];
    const read = await readFile(page, 'bidhaa.xlsx', xlsx(rows));
    if ('problem' in read) throw new Error(read.problem);
    expect(read.kind).toBe('xlsx');
    expect(read.headers).toEqual(['Jina', 'Bei', 'Msimbo', 'Aina']);
    expect(read.rows).toEqual([
      ["=cmd|' /C calc'!A0", '1500', '', '+SUM(1,2)'],
      [names[0], 'TSh 1,500', asText, '@Aina'],
      [names[1], '2500', asNumber, '-Aina'],
      [names[2], '1500', long, 'Test Hifadhi'],
      ['Test Kiungo', '1500.5', '', ''],
    ]);
    const result = await bringIn(read.body);
    expect(result.added).toBe(4);
    expect(result.waiting.map((one) => [one.row, one.problem])).toEqual([[6, 'price_not_whole']]);
    expect(await codeOf(names[0]!)).toEqual([asText]);
    expect(await codeOf(names[1]!)).toEqual([asNumber]);
    expect(await codeOf(names[2]!)).toEqual([long]);
    const { rows: categories } = await pool.query('select name from category where business_id = $1 and import_id = $2 order by name', [owner.businessId, result.id]);
    expect(categories.map((one) => one.name)).toEqual(['+SUM(1,2)', '-Aina', '@Aina', 'Test Hifadhi']);
  });

  test('a file over 5 MB, more than 10,000 rows, an old .xls and a damaged .xlsx are refused on the device', async () => {
    expect(await readFile(page, 'big.csv', Buffer.alloc(5 * 1024 * 1024 + 1, 0x61))).toEqual({ problem: 'too_big' });
    const many = `Name,Price\r\n${Array.from({ length: 10_001 }, (_, i) => `Test ${i},1`).join('\r\n')}\r\n`;
    expect(await readFile(page, 'many.csv', Buffer.from(many))).toEqual({ problem: 'too_many_rows' });
    const exactly = `Name,Price\r\n${Array.from({ length: 10_000 }, (_, i) => `Test ${i},1`).join('\r\n')}\r\n`;
    const read = await readFile(page, 'ok.csv', Buffer.from(exactly));
    expect('problem' in read ? read.problem : read.rows.length).toBe(10_000);
    expect(await readFile(page, 'old.xls', Buffer.from('Name,Price\r\nTest,1\r\n'))).toEqual({ problem: 'not_a_list' });
    expect(await readFile(page, 'broken.xlsx', Buffer.from('PK not really a zip'))).toEqual({ problem: 'unreadable' });
  });
});
