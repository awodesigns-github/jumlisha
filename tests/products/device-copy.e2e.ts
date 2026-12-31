import { randomInt, randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import pg from 'pg';
import type { CodeSent, InvitationSent, Me, Product } from '@jumlisha/shared';
import { type Made, removeMade } from '../people/cleanup.js';

// The device copy of products (phase 2 decision 6) holds one business at a time. A person in two
// businesses never sees the other's products or categories, also after a reload; the next person
// on the device sees none; and without internet the list, search and categories still work.

const API = 'http://127.0.0.1:3300/api';
const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 2 });
const made: Made = { people: new Set(), businesses: new Set(), contacts: new Set(), addresses: new Set() };
const tag = randomUUID().slice(0, 6);

/** A client of the server for setting up data, with its own cookie and made-up address. */
class Api {
  cookie = '';
  readonly address = `10.${randomInt(0, 256)}.${randomInt(0, 256)}.${randomInt(1, 255)}`;
  readonly deviceId = randomUUID();
  constructor() {
    made.addresses.add(this.address);
  }
  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': this.address, ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = response.headers.getSetCookie().find((line) => line.startsWith('jumlisha_session='));
    if (set) this.cookie = set.split(';')[0]!;
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }
}

async function outbox(to: string): Promise<string> {
  const response = await fetch(`${API}/test/outbox?to=${encodeURIComponent(to)}`);
  if (!response.ok) throw new Error(`No message to ${to}. Is the server started with SMS_OUTBOX=1?`);
  return ((await response.json()) as { text: string }).text;
}
const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)![1]!;

const newEmail = () => {
  const email = `test-${randomUUID().slice(0, 13)}@example.test`;
  made.contacts.add(email);
  return email;
};
const password = () => `Kahawa-${randomUUID().slice(0, 8)}-Chai`;

interface Owner { api: Api; email: string; password: string; me: Me }

async function registerOwner(businessName: string): Promise<Owner> {
  const api = new Api();
  const email = newEmail();
  const secret = password();
  const start = await api.call<CodeSent>('POST', '/register/start', { fullName: `Test Owner ${tag}`, email, language: 'en' });
  const me = await api.call<Me>('POST', '/register/finish', {
    challengeId: start.challengeId, code: codeIn(await outbox(email)), password: secret, businessName, businessKind: 'supermarket', deviceId: api.deviceId,
  });
  made.people.add(me.person.id);
  made.businesses.add(me.current!.id);
  return { api, email, password: secret, me };
}

async function addProduct(owner: Owner, name: string, categoryId?: string): Promise<Product> {
  return owner.api.call<Product>('POST', '/products', { id: randomUUID(), name, price: 2500, ...(categoryId ? { categoryId } : {}) });
}

/** Signs in through the screens, with the code from the outbox for a new device. */
async function signIn(page: Page, email: string, secret: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Phone number or email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(secret);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText(/This device is new/)).toBeVisible();
  await page.getByLabel('The 6 numbers from the email').fill(codeIn(await outbox(email)));
  await page.getByRole('button', { name: 'Continue' }).click();
}

/** What the product list shows, after the list has loaded with `waitFor`. */
async function listShows(page: Page, waitFor: string) {
  await expect(page.getByText(waitFor).first()).toBeVisible();
  return page.locator('main').innerText();
}

const A = { business: `Test Duka A ${tag}`, category: `Test Aina A ${tag}`, products: [`Test Embe A ${tag}`, `Test Ndizi A ${tag}`] };
const B = { business: `Test Duka B ${tag}`, category: `Test Aina B ${tag}`, products: [`Test Sabuni B ${tag}`, `Test Mchele B ${tag}`] };
const secretsOfA = [...A.products, A.category];

let person: { email: string; password: string };

test.beforeAll(async () => {
  const ownerA = await registerOwner(A.business);
  const ownerB = await registerOwner(B.business);
  const categoryA = await ownerA.api.call<{ id: string }>('POST', '/categories', { id: randomUUID(), name: A.category });
  const categoryB = await ownerB.api.call<{ id: string }>('POST', '/categories', { id: randomUUID(), name: B.category });
  await addProduct(ownerA, A.products[0]!, categoryA.id);
  await addProduct(ownerA, A.products[1]!);
  await addProduct(ownerB, B.products[0]!, categoryB.id);
  await addProduct(ownerB, B.products[1]!);

  // One person, a cashier in both shops.
  const email = newEmail();
  const secret = password();
  await ownerA.api.call<InvitationSent>('POST', '/invitations', { contact: email, roles: ['cashier'] });
  const tokenA = /\/invite\/([A-Za-z0-9_-]+)/.exec(await outbox(email))![1]!;
  const staff = new Api();
  const start = await staff.call<CodeSent>('POST', `/invitations/${tokenA}/register`, { fullName: `Test Staff ${tag}`, language: 'en' });
  const me = await staff.call<Me>('POST', `/invitations/${tokenA}/register/finish`, {
    challengeId: start.challengeId, code: codeIn(await outbox(email)), password: secret, deviceId: staff.deviceId,
  });
  made.people.add(me.person.id);
  await ownerB.api.call<InvitationSent>('POST', '/invitations', { contact: email, roles: ['cashier'] });
  const tokenB = /\/invite\/([A-Za-z0-9_-]+)/.exec(await outbox(email))![1]!;
  await staff.call<Me>('POST', `/invitations/${tokenB}/accept`);
  person = { email, password: secret };
});

test.afterAll(async () => {
  await removeMade(admin, made);
  await admin.end();
});

/**
 * Products from Home. Since phase 4 the rail shows Stock, not Products, to people who may see stock
 * (commit dc514b8), so the Home card is the one way in for every role.
 */
async function openProducts(page: Page): Promise<void> {
  await page.getByRole('main').getByText('Products', { exact: true }).click();
  await expect(page).toHaveURL(/\/products$/);
}

test('a person in two businesses sees only the chosen one, also after a reload and without internet; the next person sees none', async ({ page, context }) => {
  // The browser's own made-up address, passed on by the app's proxy, so the limits per address
  // are not shared with anything else on this computer.
  const browserAddress = new Api().address;
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': browserAddress });
  await signIn(page, person.email, person.password);

  // Choose A, and see A's products.
  await expect(page.getByText('Which business?')).toBeVisible();
  await page.getByText(A.business).click();
  await openProducts(page);
  let shown = await listShows(page, A.products[0]!);
  for (const name of A.products) expect(shown).toContain(name);
  for (const name of [...B.products, B.category]) expect(shown).not.toContain(name);

  // Change to B: never A's products or categories.
  await page.goto('/');
  await page.getByText('Change business').click();
  await page.getByText(B.business).click();
  await openProducts(page);
  shown = await listShows(page, B.products[0]!);
  for (const name of B.products) expect(shown).toContain(name);
  expect(shown).toContain(B.category);
  for (const name of secretsOfA) expect(shown).not.toContain(name);

  // After a reload, still B and only B.
  await page.reload();
  shown = await listShows(page, B.products[1]!);
  for (const name of B.products) expect(shown).toContain(name);
  for (const name of secretsOfA) expect(shown).not.toContain(name);

  // Without internet: the list, search and category chips still show B's products.
  await context.setOffline(true);
  const search = page.getByLabel('Search or scan a barcode');
  await search.fill('Sabuni');
  await expect(page.getByText(B.products[0]!)).toBeVisible();
  await expect(page.getByText(B.products[1]!)).toHaveCount(0);
  await search.fill('Embe');
  await expect(page.getByText(/Nothing matches/)).toBeVisible();
  await search.fill('');
  const chips = page.getByRole('radiogroup', { name: 'Categories' });
  await chips.getByRole('radio', { name: B.category }).click();
  await expect(page.getByText(B.products[0]!)).toBeVisible();
  await expect(page.getByText(B.products[1]!)).toHaveCount(0);
  await chips.getByRole('radio', { name: 'All' }).click();
  await expect(page.getByText(B.products[1]!)).toBeVisible();
  for (const name of secretsOfA) await expect(page.getByText(name)).toHaveCount(0);
  expect(await chips.getByRole('radio').allInnerTexts()).not.toContain(A.category);
  await context.setOffline(false);

  // Sign out. The next person on this device sees no product of A or B.
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  const next = await registerOwner(`Test Duka C ${tag}`);
  await signIn(page, next.email, next.password);
  await openProducts(page);
  await expect(page.getByText('No products yet. Add the first thing you sell.')).toBeVisible();
  shown = await page.locator('main').innerText();
  for (const name of [...secretsOfA, ...B.products, B.category]) expect(shown).not.toContain(name);
});
