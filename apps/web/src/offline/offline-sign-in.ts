/**
 * Opening and unlocking without internet, and manager approvals offline (phase 3, decisions 4 and 5;
 * rules.md, Security).
 *
 * - The last Me of each person is kept on the device, with who is signed in now. When GET /api/me
 *   gets no answer from our server (not a 401), the app opens from it. A 401 forgets that person's
 *   Me and password key, because the session was ended (for example by a password reset).
 * - A key to check a password: on each online sign-in, unlock or approval, PBKDF2-SHA-256 with a
 *   random 16-byte salt and 600,000 rounds (WebCrypto) gives 32 bytes, and only those are kept.
 *   The password itself never is. The key expires 14 days after the server last answered for that
 *   person. 5 wrong tries offline lock it until the next online sign-in, unlock or approval.
 * - The same key lets a manager or owner who signed in on this device approve offline.
 *
 * Kept in the IndexedDB database `jumlisha-device`, which is not per business.
 */
import { normalisePhone, type Me, type Role } from '@jumlisha/shared';
import { done, openDatabase, result } from './idb';
import { ask } from './server';

export const OFFLINE_DAYS = 14;
export const OFFLINE_TRIES = 5;
export const PBKDF2_ROUNDS = 600_000;
const DAY_MS = 24 * 3600 * 1000;

interface PasswordKey {
  personId: string;
  /** Lower case. */
  email: string | null;
  /** +255… */
  phone: string | null;
  /** Business id to the roles known there, for offline approvals. */
  roles: Record<string, Role[]>;
  salt: Uint8Array;
  rounds: number;
  derived: Uint8Array;
  /** When our server last answered for this person, by the device clock. */
  onlineAt: number;
  wrongTries: number;
}

let opened: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opened ??= openDatabase('jumlisha-device', 1, (database) => {
    database.createObjectStore('me');
    database.createObjectStore('key', { keyPath: 'personId' });
    database.createObjectStore('meta');
  }).catch((error: unknown) => {
    opened = null;
    throw error;
  });
  return opened;
}

async function read<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  const database = await db();
  return result(database.transaction(store).objectStore(store).get(key) as IDBRequest<T | undefined>);
}

async function write(store: string, value: unknown, key?: IDBValidKey): Promise<void> {
  const database = await db();
  const change = database.transaction(store, 'readwrite');
  const saved = done(change);
  change.objectStore(store).put(value, key);
  await saved;
}

async function remove(store: string, key: IDBValidKey): Promise<void> {
  const database = await db();
  const change = database.transaction(store, 'readwrite');
  const saved = done(change);
  change.objectStore(store).delete(key);
  await saved;
}

// ---- Who is signed in ----

/** Keeps the Me our server just gave, and who is signed in. Extends that person's key by 14 days. */
export async function rememberMe(me: Me): Promise<void> {
  try {
    await write('me', { me, at: Date.now() } satisfies KeptMe, me.person.id);
    await write('meta', me.person.id, 'current');
    const key = await read<PasswordKey>('key', me.person.id);
    if (key) await write('key', { ...key, ...contactOf(me), roles: { ...key.roles, ...rolesOf(me) }, onlineAt: Date.now() });
  } catch {
    // A browser without IndexedDB: the app works online only.
  }
}

/** The person signed out: forget who is signed in and their Me. Their key stays for offline approvals. */
export async function forgetSignedIn(): Promise<void> {
  try {
    const current = await read<string>('meta', 'current');
    if (current) await remove('me', current);
    await remove('meta', 'current');
  } catch {
    // Nothing kept.
  }
}

interface KeptMe {
  me: Me;
  /** When our server gave it, by the device clock. */
  at: number;
}

async function lastKept(): Promise<KeptMe | null> {
  try {
    const current = await read<string>('meta', 'current');
    return current ? ((await read<KeptMe>('me', current)) ?? null) : null;
  } catch {
    return null;
  }
}

/** The Me kept for whoever was signed in last, or null. */
export async function lastMe(): Promise<Me | null> {
  return (await lastKept())?.me ?? null;
}

/**
 * GET /api/me, falling back to the device. For session.tsx `refresh`, instead of `api.me()`.
 * Returns `{ me, from: 'server' }` when our server answered, `{ me, from: 'device' }` when it did not
 * and someone was signed in here, and `{ me: null }` when nobody is signed in.
 */
export async function openMe(): Promise<{ me: Me | null; from: 'server' | 'device' }> {
  const answer = await ask('GET', '/me', undefined, 8_000);
  if (answer.answered && answer.status === 200) {
    const me = answer.body as Me;
    await rememberMe(me);
    return { me, from: 'server' };
  }
  if (answer.answered && (answer.status === 401 || answer.status === 403)) {
    // The session ended. Its key may hold an old password.
    const current = await lastMe();
    await forgetSignedIn();
    if (current) await remove('key', current.person.id).catch(() => undefined);
    return { me: null, from: 'server' };
  }
  // No answer, or our server failed: open from the device, for 14 days after the server last answered.
  const kept = await lastKept();
  if (!kept || Date.now() - kept.at > OFFLINE_DAYS * DAY_MS) return { me: null, from: 'device' };
  return { me: kept.me, from: 'device' };
}

// ---- Password keys ----

const text = new TextEncoder();

async function derive(password: string, salt: Uint8Array, rounds: number): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', text.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: rounds }, base, 256);
  return new Uint8Array(bits);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

function contactOf(me: Me): { email: string | null; phone: string | null } {
  return { email: me.person.email ? me.person.email.trim().toLowerCase() : null, phone: me.person.phone ? normalisePhone(me.person.phone) : null };
}

function rolesOf(me: Me): Record<string, Role[]> {
  const roles: Record<string, Role[]> = {};
  for (const business of me.businesses) roles[business.id] = business.roles;
  if (me.current) roles[me.current.id] = me.current.roles;
  return roles;
}

async function keep(personId: string, password: string, more: Partial<PasswordKey>): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await derive(password, salt, PBKDF2_ROUNDS);
  const held = await read<PasswordKey>('key', personId);
  const key: PasswordKey = {
    personId,
    email: held?.email ?? null,
    phone: held?.phone ?? null,
    ...more,
    roles: { ...held?.roles, ...more.roles },
    salt,
    rounds: PBKDF2_ROUNDS,
    derived,
    onlineAt: Date.now(),
    wrongTries: 0,
  };
  await write('key', key);
}

/**
 * Call right after our server accepted this person's password: sign-in (with or without a code),
 * unlock, a password reset. Runs in the background; never wait for it before going on.
 * Clears wrong tries and starts the 14 days again.
 */
export async function rememberPassword(me: Me, password: string): Promise<void> {
  try {
    await keep(me.person.id, password, { ...contactOf(me), roles: rolesOf(me) });
  } catch {
    // No WebCrypto or IndexedDB: unlocking offline will not be offered.
  }
}

/** After an online approval: the approver is a manager or owner of `businessId`. */
export async function rememberApprover(personId: string, login: string, businessId: string, password: string): Promise<void> {
  try {
    const held = await read<PasswordKey>('key', personId);
    const contact = readLogin(login);
    const roles: Role[] = held?.roles[businessId]?.some((role) => role === 'manager' || role === 'owner') ? held.roles[businessId]! : ['manager'];
    await keep(personId, password, {
      email: held?.email ?? contact.email,
      phone: held?.phone ?? contact.phone,
      roles: { [businessId]: roles },
    });
  } catch {
    // Offline approval by this person will not be offered.
  }
}

/** 'ok', 'wrong', 'locked' (5 wrong tries: needs internet), 'expired' (14 days without internet), 'none' (no key here). */
export type OfflineCheck = 'ok' | 'wrong' | 'locked' | 'expired' | 'none';

async function checkKey(key: PasswordKey | undefined, password: string): Promise<OfflineCheck> {
  if (!key) return 'none';
  if (Date.now() - key.onlineAt > OFFLINE_DAYS * DAY_MS) return 'expired';
  if (key.wrongTries >= OFFLINE_TRIES) return 'locked';
  const derived = await derive(password, key.salt, key.rounds);
  if (same(derived, key.derived)) {
    if (key.wrongTries) await write('key', { ...key, wrongTries: 0 });
    return 'ok';
  }
  const wrongTries = key.wrongTries + 1;
  await write('key', { ...key, wrongTries });
  return wrongTries >= OFFLINE_TRIES ? 'locked' : 'wrong';
}

/**
 * Unlocking without internet: checks the password against the key kept for this person.
 * For locked.tsx, only when POST /api/unlock got no answer (ApiFailure code 'offline').
 */
export async function checkOffline(personId: string, password: string): Promise<OfflineCheck> {
  try {
    return await checkKey(await read<PasswordKey>('key', personId), password);
  } catch {
    return 'none';
  }
}

/** True when this person can unlock offline now: a key that has not expired or locked. */
export async function canUnlockOffline(personId: string): Promise<boolean> {
  const key = await read<PasswordKey>('key', personId).catch(() => undefined);
  return Boolean(key && key.wrongTries < OFFLINE_TRIES && Date.now() - key.onlineAt <= OFFLINE_DAYS * DAY_MS);
}

function readLogin(login: string): { email: string | null; phone: string | null } {
  const trimmed = login.trim();
  if (trimmed.includes('@')) return { email: trimmed.toLowerCase(), phone: null };
  return { email: null, phone: normalisePhone(trimmed) };
}

export type ApproverCheck =
  | { ok: true; personId: string; isOwner: boolean }
  | { ok: false; why: Exclude<OfflineCheck, 'ok'> | 'not_allowed' };

/** An offline approval: a manager or owner of the business who signed in on this device before. */
export async function checkApproverOffline(login: string, password: string, businessId: string): Promise<ApproverCheck> {
  try {
    const { email, phone } = readLogin(login);
    const database = await db();
    const keys = await result(database.transaction('key').objectStore('key').getAll() as IDBRequest<PasswordKey[]>);
    const key = keys.find((one) => (email !== null && one.email === email) || (phone !== null && one.phone === phone));
    // Same answer and about the same time for an unknown person as for a wrong password.
    if (!key) {
      await derive(password, new Uint8Array(16), PBKDF2_ROUNDS);
      return { ok: false, why: 'none' };
    }
    const roles = key.roles[businessId] ?? [];
    const checked = await checkKey(key, password);
    if (checked !== 'ok') return { ok: false, why: checked };
    if (!roles.includes('manager') && !roles.includes('owner')) return { ok: false, why: 'not_allowed' };
    return { ok: true, personId: key.personId, isOwner: roles.includes('owner') };
  } catch {
    return { ok: false, why: 'none' };
  }
}
