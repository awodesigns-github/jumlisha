import { randomInt, randomUUID } from 'node:crypto';
import type { BrowserContext } from '@playwright/test';
import type { CodeSent, Me, Product, ProductNew, SignInResult } from '@jumlisha/shared';
import pg from 'pg';
import { type Made, removeMade } from '../people/cleanup.js';

// Setup for the Playwright tests with real sales: an owner registered straight against the server,
// with only invented data, and the session handed to a browser as its cookie. Imports no test
// runner's helpers, so it works under Playwright as well.

export const API = 'http://127.0.0.1:3300/api';
const SESSION_COOKIE = 'jumlisha_session';

export const made: Made = { people: new Set(), businesses: new Set(), contacts: new Set(), addresses: new Set() };

/** One device: its id, a made-up network address and its own session. */
export class Device {
  cookie: string | null = null;
  readonly address = `10.${randomInt(0, 256)}.${randomInt(0, 256)}.${randomInt(1, 255)}`;
  constructor(readonly id: string = randomUUID()) {
    made.addresses.add(this.address);
  }

  async call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = { 'x-forwarded-for': this.address };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = `${SESSION_COOKIE}=${this.cookie}`;
    const response = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const line of response.headers.getSetCookie()) {
      const match = new RegExp(`^${SESSION_COOKIE}=([^;]*)`).exec(line);
      if (match) this.cookie = decodeURIComponent(match[1]!) || null;
    }
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T };
  }

  /** Gives this device's session and id to a browser context, as if it signed in there. */
  async enter(context: BrowserContext): Promise<void> {
    if (!this.cookie) throw new Error('Not signed in');
    await context.addCookies([{ name: SESSION_COOKIE, value: this.cookie, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await context.addInitScript((id) => localStorage.setItem('jumlisha.deviceId', id), this.id);
  }
}

async function lastCode(to: string): Promise<string> {
  const response = await fetch(`${API}/test/outbox?to=${encodeURIComponent(to)}`);
  if (response.status !== 200) throw new Error(`No message to ${to}: ${response.status}. Is SMS_OUTBOX=1 set for the server?`);
  const { text } = (await response.json()) as { text: string };
  return /\b(\d{6})\b/.exec(text)![1]!;
}

function expectOk(answer: { status: number; body: unknown }, what: string): void {
  if (answer.status < 200 || answer.status >= 300) throw new Error(`${what}: ${answer.status} ${JSON.stringify(answer.body)}`);
}

export interface Owner {
  email: string;
  password: string;
  businessId: string;
  first: Device;
}

/** A new owner and supermarket. The owner is signed in on `first`. */
export async function registerOwner(): Promise<Owner> {
  const email = `test-${randomUUID().slice(0, 13)}@example.test`;
  made.contacts.add(email);
  const password = `Kahawa-${randomUUID().slice(0, 8)}-Chai`;
  const first = new Device();
  const start = await first.call<CodeSent>('POST', '/register/start', { fullName: 'Test Owner', email, language: 'en' });
  expectOk(start, 'register/start');
  const me = await first.call<Me>('POST', '/register/finish', {
    challengeId: start.body.challengeId, code: await lastCode(email), password, businessName: 'Test Duka', businessKind: 'supermarket', deviceId: first.id,
  });
  expectOk(me, 'register/finish');
  made.people.add(me.body.person.id);
  made.businesses.add(me.body.current!.id);
  return { email, password, businessId: me.body.current!.id, first };
}

/** The owner signs in on another device, with the code from the outbox. */
export async function signInOnNewDevice(owner: Owner): Promise<Device> {
  const device = new Device();
  const first = await device.call<SignInResult>('POST', '/sign-in', { login: owner.email, password: owner.password, deviceId: device.id });
  expectOk(first, 'sign-in');
  if (first.body.status === 'needs_code') {
    expectOk(await device.call('POST', '/sign-in/code', { challengeId: first.body.challengeId, code: await lastCode(owner.email) }), 'sign-in/code');
  }
  return device;
}

export async function addProduct(by: Device, more: Partial<ProductNew> = {}): Promise<Product> {
  const answer = await by.call<Product>('POST', '/products', { id: randomUUID(), name: `Test Maji ${randomUUID().slice(0, 6)}`, price: 2500, isCounted: true, ...more });
  expectOk(answer, 'products');
  return answer.body;
}

export const admin = () => new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 2 });

export async function cleanUp(pool: pg.Pool): Promise<void> {
  await removeMade(pool, made);
}

/** A small repeatable source of chance, so that a failure can be run again with the same SEED. */
export function chance(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
