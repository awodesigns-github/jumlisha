import { randomInt, randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import pg from 'pg';
import type { CodeSent, DeviceRow, InvitationSent, Me } from '@jumlisha/shared';
import { type Made, removeMade } from '../people/cleanup.js';

// A device the owner removed, signed in on again, becomes a new device by itself: the person is
// asked for the email code and reaches the business, and the owner sees a new device to make a till
// (Joseph, 31 December 2026).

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

const deviceOf = (page: Page) => page.evaluate(() => localStorage.getItem('jumlisha.deviceId'));

test.afterAll(async () => {
  await removeMade(admin, made);
  await admin.end();
});

test('a removed device signed in on again becomes a new device, and the cashier reaches the business', async ({ page, context }) => {
  const owner = await registerOwner(`Test Duka ${tag}`);
  const email = newEmail();
  const secret = password();
  await owner.api.call<InvitationSent>('POST', '/invitations', { contact: email, roles: ['cashier'] });
  const token = /\/invite\/([A-Za-z0-9_-]+)/.exec(await outbox(email))![1]!;
  const staff = new Api();
  const start = await staff.call<CodeSent>('POST', `/invitations/${token}/register`, { fullName: `Test Staff ${tag}`, language: 'en' });
  const me = await staff.call<Me>('POST', `/invitations/${token}/register/finish`, {
    challengeId: start.challengeId, code: codeIn(await outbox(email)), password: secret, deviceId: staff.deviceId,
  });
  made.people.add(me.person.id);

  await signIn(page, email, secret);
  await expect(page.getByText('Sell').first()).toBeVisible();
  const first = await deviceOf(page);
  expect(first).toBeTruthy();
  await owner.api.call('DELETE', `/devices/${first}`);

  // The session ended with the removal; the cashier signs in again on the same browser.
  await context.clearCookies();
  await signIn(page, email, secret);
  await expect(page.getByText('Your role does not allow this')).toHaveCount(0);
  await expect(page.getByText('This device was removed')).toHaveCount(0);
  await expect(page.getByText('Sell').first()).toBeVisible();
  const second = await deviceOf(page);
  expect(second).not.toBe(first);

  const devices = await owner.api.call<DeviceRow[]>('GET', '/devices');
  expect(devices.find((one) => one.id === first)).toBeUndefined();
  expect(devices.find((one) => one.id === second)).toMatchObject({ tillNumber: null });
  await owner.api.call('POST', `/devices/${second}/till`, {});
});
