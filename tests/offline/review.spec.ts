import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { CodeSent, InvitationSent, Me, Product } from '@jumlisha/shared';
import type pg from 'pg';
import { API, Device, type Owner, addProduct, admin, cleanUp, made, registerOwner } from './real';
import { xlsx } from './xlsx';

// The phase 4 review on the device, through the harness page (the real stores of apps/web/src/offline):
// - a helper's end date stops opening, unlocking and shelf checks without internet, and a clock set
//   back gains nothing;
// - an XLSX is checked by what it really unpacks to: a zip that lies about its size, a sheet past
//   11,000 rows, a cell past column 256, and no DecompressionStream;
// - accepting a count with part of it unsent says offline when the server does not answer.
// No screen text is used: the Interface agent changes the screens at the same time.

const HARNESS = 'http://127.0.0.1:3302/';
const MINUTE = 60_000;

let pool: pg.Pool;
test.beforeAll(() => {
  pool = admin();
});
test.afterAll(async () => {
  await cleanUp(pool);
  await pool.end();
});

interface Lib {
  signIn: {
    openMe(): Promise<{ me: Me | null; from: string; why?: string }>;
    rememberPassword(me: Me, password: string): Promise<void>;
    checkOffline(personId: string, password: string): Promise<string>;
  };
  sales: { chooseSaleStore(me: Me | null): void; saleStoreReady(): Promise<void>; counts(): Promise<{ waiting: number }> };
  shelves: { checkItem(input: { categoryId: string; variantId: string; result: 'right' }): Promise<unknown> };
  counts: {
    openCount(categoryId: string | null): Promise<{ id: string }>;
    countItem(countId: string, variantId: string, counted: number): Promise<unknown>;
    acceptCount(countId: string): Promise<unknown>;
  };
  imports: { readImportFile(file: File): Promise<{ rows: string[][] }> };
}
type W = { lib: Lib };

async function outboxText(to: string): Promise<string> {
  const response = await fetch(`${API}/test/outbox?to=${encodeURIComponent(to)}`);
  return ((await response.json()) as { text: string }).text;
}

/** The owner invites a helper until `endsAt`; the helper registers on a new device. */
async function helperOf(owner: Owner, endsAt: string): Promise<{ device: Device; password: string; me: Me }> {
  const email = `test-${randomUUID().slice(0, 13)}@example.test`;
  made.contacts.add(email);
  const sent = await owner.first.call<InvitationSent>('POST', '/invitations', { contact: email, roles: ['onboarding_helper'], endsAt });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  const token = /\/invite\/([A-Za-z0-9_-]+)/.exec(await outboxText(email))![1]!;
  const device = new Device();
  const start = await device.call<CodeSent>('POST', `/invitations/${token}/register`, { fullName: 'Test Helper', language: 'sw' });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const password = `Kahawa-${randomUUID().slice(0, 8)}-Chai`;
  const me = await device.call<Me>('POST', `/invitations/${token}/register/finish`, {
    challengeId: start.body.challengeId, code: /\b(\d{6})\b/.exec(await outboxText(email))![1], password, deviceId: device.id,
  });
  expect(me.status, JSON.stringify(me.body)).toBe(200);
  made.people.add(me.body.person.id);
  return { device, password, me: me.body };
}

async function harness(browser: Browser, device: Device, options: { clock?: boolean; init?: () => void } = {}): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext();
  await device.enter(context);
  if (options.init) await context.addInitScript(options.init);
  const page = await context.newPage();
  if (options.clock) await page.clock.install();
  await page.goto(HARNESS);
  await page.waitForFunction(() => Boolean((window as unknown as W).lib));
  return { page, context };
}

test('a helper is stopped at the end date without internet: opening, unlocking and shelf checks; a clock set back gains nothing', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const product = await addProduct(owner.first);
  const endsAt = new Date(Date.now() + 60 * MINUTE).toISOString();
  const helper = await helperOf(owner, endsAt);
  const { page, context } = await harness(browser, helper.device, { clock: true });

  const opened = await page.evaluate(async (password) => {
    const { signIn, sales } = (window as unknown as W).lib;
    const { me } = await signIn.openMe();
    sales.chooseSaleStore(me);
    await sales.saleStoreReady();
    await signIn.rememberPassword(me!, password);
    return me;
  }, helper.password);
  const { rows } = await pool.query('select ends_at from membership where person_id = $1', [helper.me.person.id]);
  expect(opened!.current!.endsAt).toBe(rows[0].ends_at.toISOString());
  await page.waitForTimeout(500);

  const offlineState = () =>
    page.evaluate(async ([personId, password, categoryId, variantId]) => {
      const { signIn, shelves } = (window as unknown as W).lib;
      const open = await signIn.openMe();
      const unlock = await signIn.checkOffline(personId!, password!);
      const check = await shelves.checkItem({ categoryId: categoryId!, variantId: variantId!, result: 'right' }).then(
        () => 'saved',
        (error: { code?: string; ended?: boolean }) => `${error.code}${error.ended ? ' ended' : ''}`,
      );
      return { me: open.me ? 'kept' : null, why: open.why ?? null, unlock, check };
    }, [helper.me.person.id, helper.password, product.categoryId, product.variants[0]!.id]);

  // Before the end date, without internet: all works.
  await context.setOffline(true);
  expect(await offlineState()).toEqual({ me: 'kept', why: null, unlock: 'ok', check: 'saved' });

  // Past the end date, still without internet: nothing works.
  await page.clock.setSystemTime(new Date(Date.parse(endsAt) + MINUTE));
  expect(await offlineState()).toEqual({ me: null, why: 'ended', unlock: 'ended', check: 'not_allowed ended' });

  // The server answers once at the late time; then the clock is set back before the end date.
  await context.setOffline(false);
  await page.evaluate(() => (window as unknown as W).lib.signIn.openMe());
  await context.setOffline(true);
  await page.clock.setSystemTime(new Date(Date.parse(endsAt) - 30 * MINUTE));
  expect(await offlineState()).toEqual({ me: null, why: 'ended', unlock: 'ended', check: 'not_allowed ended' });
  // Also after closing and opening the app.
  await page.reload();
  await page.waitForFunction(() => Boolean((window as unknown as W).lib));
  // After a reload no business is chosen, because openMe gives no one: the check is refused with
  // no_business instead. Either way it is refused, and openMe says why.
  const reopened = await offlineState();
  expect({ ...reopened, check: undefined }).toEqual({ me: null, why: 'ended', unlock: 'ended', check: undefined });
  expect(['not_allowed ended', 'no_business']).toContain(reopened.check);
  await context.close();
});

// ---- XLSX checked by what it really unpacks to ----

async function readOn(page: Page, name: string, bytes: Buffer) {
  return page.evaluate(
    async ([name, data]) => {
      const file = new File([new Uint8Array(data as number[])], name as string);
      try {
        return { rows: (await (window as unknown as W).lib.imports.readImportFile(file)).rows.length };
      } catch (error) {
        return { problem: (error as { problem?: string }).problem ?? String(error) };
      }
    },
    [name, [...bytes]] as const,
  );
}

const header = ['Jina', 'Bei'];
const sheet = (rows: string) => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
const textRow = (r: number, cells: [string, string][]) => `<row r="${r}">${cells.map(([ref, text]) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`).join('')}</row>`;

test.describe('XLSX size is checked by what the file really unpacks to', () => {
  let page: Page;
  let context: BrowserContext;
  test.beforeAll(async ({ browser }) => {
    const owner = await registerOwner();
    ({ page, context } = await harness(browser, owner.first));
  });
  test.afterAll(async () => {
    await context.close();
  });

  test('a small deflated file, honest about its size, is read', async () => {
    const file = xlsx([header, ['Test Chai', { number: '1500' }]], { deflate: true });
    expect(await readOn(page, 'ok.xlsx', file)).toEqual({ rows: 1 });
  });

  test('a zip that says its parts are small but unpacks to more than 50 MB is too_big', async () => {
    const huge = Buffer.alloc(55 * 1024 * 1024, 0x20);
    const bomb = xlsx([header, ['Test Bomu', { number: '1' }]], { deflate: true, declaredSize: 100, extra: { 'xl/sharedStrings.xml': huge } });
    expect(bomb.length).toBeLessThan(5 * 1024 * 1024);
    expect(await readOn(page, 'bomb.xlsx', bomb)).toEqual({ problem: 'too_big' });
    // The same in the sheet itself.
    const sheetBomb = xlsx([], { deflate: true, declaredSize: 100, sheetXml: sheet(`${textRow(1, [['A1', 'Jina'], ['B1', 'Bei']])}${' '.repeat(55 * 1024 * 1024)}`) });
    expect(await readOn(page, 'sheet.xlsx', sheetBomb)).toEqual({ problem: 'too_big' });
  });

  test('a sheet past 11,000 rows is too_many_rows, also when the far row is the only one', async () => {
    const far = xlsx([], { deflate: true, sheetXml: sheet(`${textRow(1, [['A1', 'Jina'], ['B1', 'Bei']])}${textRow(20000, [['A20000', 'Test']])}`) });
    expect(await readOn(page, 'far.xlsx', far)).toEqual({ problem: 'too_many_rows' });
    const rows = Array.from({ length: 11_001 }, (_, i) => textRow(i + 2, [[`A${i + 2}`, `Test ${i}`], [`B${i + 2}`, '1']])).join('');
    const many = xlsx([], { deflate: true, sheetXml: sheet(`${textRow(1, [['A1', 'Jina'], ['B1', 'Bei']])}${rows}`) });
    expect(await readOn(page, 'many.xlsx', many)).toEqual({ problem: 'too_many_rows' });
  });

  test('a cell past column 256 is too_big; column 256 is read', async () => {
    const at = (ref: string) => xlsx([], { deflate: true, sheetXml: sheet(`${textRow(1, [['A1', 'Jina'], ['B1', 'Bei']])}${textRow(2, [['A2', 'Test'], ['B2', '1'], [ref, 'x']])}`) });
    expect(await readOn(page, 'iw.xlsx', at('IW2'))).toEqual({ problem: 'too_big' });
    expect(await readOn(page, 'xfd.xlsx', at('XFD2'))).toEqual({ problem: 'too_big' });
    expect(await readOn(page, 'iv.xlsx', at('IV2'))).toEqual({ rows: 1 });
  });

  test('without DecompressionStream an XLSX is unreadable, and a CSV still reads', async ({ browser }) => {
    const owner = await registerOwner();
    const bare = await harness(browser, owner.first, {
      init: () => {
        delete (globalThis as { DecompressionStream?: unknown }).DecompressionStream;
      },
    });
    const file = xlsx([header, ['Test Chai', { number: '1500' }]], { deflate: true });
    expect(await readOn(bare.page, 'ok.xlsx', file)).toEqual({ problem: 'unreadable' });
    expect(await readOn(bare.page, 'ok.csv', Buffer.from('Jina,Bei\r\nTest,1\r\n'))).toEqual({ rows: 1 });
    await bare.context.close();
  });
});

// ---- Accepting a count: offline when the server does not answer ----

test('accepting a count with part unsent: offline when the server does not answer, not_sent when it does', async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await registerOwner();
  const product: Product = await addProduct(owner.first);
  const { page, context } = await harness(browser, owner.first);
  await page.evaluate(async () => {
    const { signIn, sales } = (window as unknown as W).lib;
    const { me } = await signIn.openMe();
    sales.chooseSaleStore(me);
    await sales.saleStoreReady();
  });
  const countId = await page.evaluate(async () => (await (window as unknown as W).lib.counts.openCount(null)).id);
  await expect.poll(() => page.evaluate(() => (window as unknown as W).lib.sales.counts().then((one) => one.waiting))).toBe(0);
  const accept = () => page.evaluate((id) => (window as unknown as W).lib.counts.acceptCount(id).then(() => 'accepted', (error: { code?: string }) => error.code), countId);

  // The browser thinks it is online, but our server does not answer at all: offline.
  await context.route('**/api/**', (route) => route.abort('connectionrefused'));
  await page.evaluate(([id, variantId]) => (window as unknown as W).lib.counts.countItem(id!, variantId!, 4), [countId, product.variants[0]!.id]);
  expect(await accept()).toBe('offline');
  // Our server answers, but the lines still cannot be sent: not_sent.
  await context.unroute('**/api/**');
  await context.route('**/api/counts/**', (route) => route.abort('connectionreset'));
  expect(await accept()).toBe('not_sent');
  // Nothing was accepted on the server meanwhile.
  expect((await pool.query('select accepted_at from stock_count where id = $1', [countId])).rows).toEqual([{ accepted_at: null }]);
  await context.unroute('**/api/counts/**');
  await expect.poll(accept, { timeout: 30_000 }).toBe('accepted');
  await context.close();
});
