import { randomInt, randomUUID } from 'node:crypto';
import type { ApiError, CodeSent, InvitationSent, Me, Member, Role, SignInResult } from '@jumlisha/shared';
import pg from 'pg';
import { expect, inject } from 'vitest';
import { type Made, removeMade } from './cleanup.js';

// Only invented data. Emails are random addresses at example.test, which can never reach anyone.
// Phones are random +2556 or +2557 numbers. Names say they are tests.

export const SESSION_COOKIE = 'jumlisha_session';

export function baseUrl(): string {
  const url = inject('baseUrl');
  if (!url) throw new Error('No server. Run these tests with: npx vitest run --config tests/people/vitest.config.ts');
  return url;
}

export const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 3 });

/** Everything a test file made, so afterAll can take it away again. */
const made: Made = { people: new Set<string>(), businesses: new Set<string>(), contacts: new Set<string>(), addresses: new Set<string>() };

export function randomEmail(): string {
  const email = `test-${randomUUID().slice(0, 13)}@example.test`;
  made.contacts.add(email);
  return email;
}

export function randomPhone(): string {
  const digits = Array.from({ length: 8 }, () => randomInt(0, 10)).join('');
  const phone = `+255${randomInt(0, 2) === 0 ? 6 : 7}${digits}`;
  made.contacts.add(phone);
  return phone;
}

/** Remembers an address a test chose, so the tries and codes from it are taken away afterwards. */
export function rememberAddress(address: string): string {
  made.addresses.add(address);
  return address;
}

function randomAddress(): string {
  const address = `10.${randomInt(0, 256)}.${randomInt(0, 256)}.${randomInt(1, 255)}`;
  made.addresses.add(address);
  return address;
}

export const strongPassword = (): string => `Kahawa-${randomUUID().slice(0, 8)}-Chai`;

export interface Answer<T> {
  status: number;
  body: T;
  /** The session cookie the answer set: a token, '' when it was cleared, or undefined. */
  cookie: string | undefined;
}

/** One browser on one device: its own cookie, device id and network address. */
export class Client {
  cookie: string | null = null;
  /** Sent as User-Agent when set, as a browser would. */
  agent: string | null = null;

  /** `address` is sent as X-Forwarded-For. A made-up one is chosen when none is given. */
  constructor(
    readonly deviceId: string = randomUUID(),
    readonly address: string = randomAddress(),
  ) {}

  /** Sends a body as it is, with its own content type, to test what the server accepts. */
  async raw(method: string, path: string, body: string, contentType: string): Promise<{ status: number; body: unknown }> {
    const headers: Record<string, string> = { 'x-forwarded-for': this.address, 'content-type': contentType };
    if (this.cookie) headers.cookie = `${SESSION_COOKIE}=${this.cookie}`;
    const response = await fetch(`${baseUrl()}/api${path}`, { method, headers, body });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: kept as text.
    }
    return { status: response.status, body: parsed };
  }

  /** The same device, signed out, as after closing the app and losing the cookie. */
  sameDevice(): Client {
    return new Client(this.deviceId);
  }

  async call<T = unknown>(method: string, path: string, body?: unknown): Promise<Answer<T>> {
    const headers: Record<string, string> = { 'x-forwarded-for': this.address };
    if (this.agent) headers['user-agent'] = this.agent;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = `${SESSION_COOKIE}=${this.cookie}`;
    const response = await fetch(`${baseUrl()}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let cookie: string | undefined;
    for (const line of response.headers.getSetCookie()) {
      const match = new RegExp(`^${SESSION_COOKIE}=([^;]*)`).exec(line);
      if (match) cookie = decodeURIComponent(match[1]!);
    }
    if (cookie !== undefined) this.cookie = cookie === '' ? null : cookie;
    const text = await response.text();
    const parsed = text === '' ? undefined : (JSON.parse(text) as T);
    return { status: response.status, body: parsed as T, cookie };
  }

  get = <T = unknown>(path: string) => this.call<T>('GET', path);
  post = <T = unknown>(path: string, body?: unknown) => this.call<T>('POST', path, body ?? {});
  put = <T = unknown>(path: string, body?: unknown) => this.call<T>('PUT', path, body ?? {});
}

/** Expects a refusal with exactly this status and body. */
export function expectRefused(answer: Answer<unknown>, status: number, code: ApiError['code']): void {
  expect({ status: answer.status, body: answer.body }).toEqual({ status, body: { code } });
}

export interface OutboxMessage {
  to: string;
  subject: string;
  text: string;
  sentAt: string;
}

/** The newest message to a contact, through the test-only outbox. */
export async function lastMessage(to: string): Promise<OutboxMessage> {
  const response = await fetch(`${baseUrl()}/api/test/outbox?to=${encodeURIComponent(to)}`);
  if (response.status !== 200) throw new Error(`No message to ${to} (status ${response.status})`);
  return (await response.json()) as OutboxMessage;
}

export async function lastCode(to: string): Promise<string> {
  const { text } = await lastMessage(to);
  const match = /\b(\d{6})\b/.exec(text);
  if (!match) throw new Error(`No code in: ${text}`);
  return match[1]!;
}

export async function lastInvitationToken(to: string): Promise<string> {
  const { text } = await lastMessage(to);
  const match = /\/invite\/([A-Za-z0-9_-]+)/.exec(text);
  if (!match) throw new Error(`No link in: ${text}`);
  return match[1]!;
}

/** A code that is not the right one. */
export const wrongCode = (right: string): string => String((Number(right) + 1) % 1_000_000).padStart(6, '0');

export function remember(me: Me): Me {
  made.people.add(me.person.id);
  for (const business of [...me.businesses, ...me.waiting]) made.businesses.add(business.id);
  if (me.current) made.businesses.add(me.current.id);
  return me;
}

export interface Person {
  client: Client;
  email: string;
  phone: string | null;
  password: string;
  fullName: string;
  me: Me;
}

/**
 * Registers a new owner with a new supermarket, signed in on its own device. The code goes to the
 * email. A phone is given too, so signing in by phone is tested, unless `phone` is false.
 */
export async function registerOwner(businessName = `Test Duka ${randomUUID().slice(0, 6)}`, { phone: withPhone = true } = {}): Promise<Person> {
  const client = new Client();
  const email = randomEmail();
  const phone = withPhone ? randomPhone() : null;
  const password = strongPassword();
  const fullName = `Test Owner ${randomUUID().slice(0, 6)}`;
  const start = await client.post<CodeSent>('/register/start', { fullName, email, ...(phone ? { phone } : {}), language: 'en' });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const code = await lastCode(email);
  const finish = await client.post<Me>('/register/finish', {
    challengeId: start.body.challengeId, code, password, businessName, businessKind: 'supermarket', deviceId: client.deviceId,
  });
  expect(finish.status, JSON.stringify(finish.body)).toBe(200);
  return { client, email, phone, password, fullName, me: remember(finish.body) };
}

/** The owner (or manager) invites an email. Returns the token from the email. */
export async function invite(by: Client, roles: Role[], contact = randomEmail(), endsAt?: string) {
  const sent = await by.post<InvitationSent>('/invitations', { contact, roles, ...(endsAt ? { endsAt } : {}) });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  return { id: sent.body.id, expiresAt: sent.body.expiresAt, contact, token: await lastInvitationToken(contact) };
}

/**
 * A new person registers through an invitation link and is signed in. The code goes to the
 * invited email. A phone is given too, unless `phone` is false.
 */
export async function registerByInvitation(token: string, email: string, { phone: withPhone = true } = {}): Promise<Person> {
  const client = new Client();
  const phone = withPhone ? randomPhone() : null;
  const password = strongPassword();
  const fullName = `Test Staff ${randomUUID().slice(0, 6)}`;
  const start = await client.post<CodeSent>(`/invitations/${token}/register`, { fullName, ...(phone ? { phone } : {}), language: 'sw' });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const code = await lastCode(email);
  const finish = await client.post<Me>(`/invitations/${token}/register/finish`, {
    challengeId: start.body.challengeId, code, password, deviceId: client.deviceId,
  });
  expect(finish.status, JSON.stringify(finish.body)).toBe(200);
  return { client, email, phone, password, fullName, me: remember(finish.body) };
}

/** Invites and registers a person with these roles. A manager or owner still waits for confirming. */
export async function addStaff(
  owner: Person, roles: Role[], endsAt?: string, options: { phone?: boolean } = {},
): Promise<Person & { membershipId: string }> {
  const sent = await invite(owner.client, roles, randomEmail(), endsAt);
  const person = await registerByInvitation(sent.token, sent.contact, options);
  const businessId = owner.me.current!.id;
  const { rows } = await admin.query<{ id: string }>('select id from membership where business_id = $1 and person_id = $2', [
    businessId, person.me.person.id,
  ]);
  return { ...person, membershipId: rows[0]!.id };
}

/** Adds a manager and has the owner confirm them, then the manager chooses the business. */
export async function addManager(owner: Person): Promise<Person & { membershipId: string }> {
  const manager = await addStaff(owner, ['manager']);
  const confirmed = await owner.client.post<Member>(`/people/${manager.membershipId}/confirm`, { password: owner.password });
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
  const chosen = await manager.client.post<Me>('/business', { businessId: owner.me.current!.id });
  expect(chosen.status).toBe(200);
  return { ...manager, me: chosen.body };
}

export async function signIn(client: Client, login: string, password: string) {
  return client.post<SignInResult>('/sign-in', { login, password, deviceId: client.deviceId });
}

export async function membershipStatus(id: string): Promise<{ status: string; roles: Role[] }> {
  const { rows } = await admin.query<{ status: string; roles: Role[] }>('select status, roles from membership where id = $1', [id]);
  return rows[0]!;
}

/** Takes away every row this file made. Run in afterAll. */
export async function cleanUp(): Promise<void> {
  await removeMade(admin, made);
  await admin.end();
}
