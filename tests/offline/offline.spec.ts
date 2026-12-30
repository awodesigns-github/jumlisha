import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import { TRIAL_BUSINESS_ID } from '../../playwright.config';

const SALES_PER_TILL = 100;
const SEED = Number(process.env.SEED ?? Math.floor(Math.random() * 1e9));

let admin: pg.Client;

test.beforeEach(async () => {
  admin = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  await admin.query(`insert into business (id, name, kind) values ($1, 'Trial', 'supermarket') on conflict do nothing`, [TRIAL_BUSINESS_ID]);
  await admin.query(await readFile(new URL('trial-table.sql', import.meta.url), 'utf8'));
});

test.afterEach(async () => {
  await admin.query('drop table trial_sale');
  await admin.query('delete from business where id = $1', [TRIAL_BUSINESS_ID]);
  await admin.end();
});

/** A small repeatable source of chance, so that a failure can be run again with the same SEED. */
function chance(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const shown = async (page: Page, label: string) => Number(await page.getByLabel(label, { exact: true }).textContent());

async function openTill(browser: Browser, till: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/trial/offline?till=${till}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  return page;
}

async function runTill(browser: Browser, till: string) {
  const random = chance(SEED + Number(till));
  const page = await openTill(browser, till);
  const context = page.context();
  const seen = { answersLost: 0, requestsLost: 0, cuts: 0, reopenedOffline: 0 };

  // A request can be lost on the way there, or, worse, its answer can be lost after the server saved the sale.
  let trouble = true;
  await context.route('**/api/trial/sales', async (route) => {
    const luck = random();
    if (trouble && luck < 0.15) {
      seen.requestsLost++;
      return route.abort('connectionreset').catch(() => {});
    }
    if (trouble && luck < 0.35) {
      await route.fetch().then(
        () => seen.answersLost++,
        () => {},
      );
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
  await expect(page.getByLabel('Waiting', { exact: true })).toHaveText('0', { timeout: 60_000 });
  expect(await shown(page, 'Saved')).toBe(SALES_PER_TILL);
  expect(await shown(page, 'Refused')).toBe(0);
  await context.close();
  return seen;
}

test('200 sales on two tills with the network cut at random: exactly 200, once each, in order', async ({ browser }) => {
  test.setTimeout(180_000);
  console.log(`SEED=${SEED}`);
  const tills = await Promise.all([runTill(browser, '1'), runTill(browser, '2')]);
  console.log(JSON.stringify(tills));

  // The trial means nothing if the trouble did not happen.
  for (const seen of tills) {
    expect(seen.answersLost).toBeGreaterThan(0);
    expect(seen.requestsLost).toBeGreaterThan(0);
    expect(seen.cuts).toBeGreaterThan(0);
  }

  const { rows } = await admin.query<{ id: string; till: string; number: number; total: string }>(
    'select id, till, number, total from trial_sale order by arrival',
  );
  expect(rows).toHaveLength(2 * SALES_PER_TILL);
  expect(new Set(rows.map((row) => row.id)).size).toBe(2 * SALES_PER_TILL);
  expect(rows.every((row) => row.total === '2500')).toBe(true);
  const inOrder = Array.from({ length: SALES_PER_TILL }, (_, i) => i + 1);
  for (const till of ['1', '2']) {
    expect(rows.filter((row) => row.till === till).map((row) => row.number)).toEqual(inOrder);
  }
});

test('the same sale sent three times is counted once, also at the same moment', async ({ request }) => {
  const sale = (number: number) => ({ id: randomUUID(), till: '1', number, total: 2500, deviceTime: new Date().toISOString() });
  const send = async (data: object) => {
    const response = await request.post('/api/trial/sales', { data });
    return { status: response.status(), body: await response.json() };
  };

  const first = sale(1);
  for (let i = 0; i < 3; i++) expect(await send(first)).toEqual({ status: 200, body: { saved: first.id } });

  for (let number = 2; number <= 31; number++) {
    const next = sale(number);
    const answers = await Promise.all([send(next), send(next), send(next)]);
    expect(answers).toEqual(Array(3).fill({ status: 200, body: { saved: next.id } }));
  }
  expect((await admin.query('select from trial_sale')).rowCount).toBe(31);

  // A different sale with a number already used is refused, not lost silently.
  expect((await send(sale(1))).status).toBe(409);
  expect((await send({ ...sale(40), total: 0.5 })).status).toBe(422);
});

test('a refused sale is kept aside, and the rest still go', async ({ browser }) => {
  await admin.query(
    `insert into trial_sale (id, business_id, till, number, total, device_time) values ($1, $2, '3', 1, 1, now())`,
    [randomUUID(), TRIAL_BUSINESS_ID],
  );
  const page = await openTill(browser, '3');
  for (const number of ['1', '2']) {
    await page.getByRole('button', { name: 'Sell' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-last-number', number);
  }
  // The three counts are read together after each round of sending. Saved can only grow, so once it
  // shows 2, the Waiting 0 seen next is from a round that already includes sale 2.
  await expect(page.getByLabel('Saved', { exact: true })).toHaveText('2');
  await expect(page.getByLabel('Refused', { exact: true })).toHaveText('1');
  await expect(page.getByLabel('Waiting', { exact: true })).toHaveText('0');
  expect((await admin.query(`select from trial_sale where till = '3' and number = 2`)).rowCount).toBe(1);
  await page.context().close();
});
