/**
 * Opening and unlocking without internet, and manager approvals offline (phase 3, decisions 4 and 5;
 * rules.md, Security; security review of phase 3).
 *
 * - Everything is kept per business and person. Changing business never offers another business's
 *   people. The last Me is kept with who is signed in now; when GET /api/me gets no answer from our
 *   server (not a 401), the app opens from it. A 401 or 403 forgets everything kept for that person.
 * - A sealed secret per business and person: PBKDF2-SHA-256 (16-byte random salt, 600,000 rounds)
 *   turns the password into an AES-GCM key, which seals 32 bytes. For a manager or owner those bytes
 *   are the DeviceKey from POST /api/device-key (or POST /api/approvals); for anyone else they are
 *   random. Checking a password offline is opening the seal: AES-GCM refuses a wrong password.
 *   Neither the password nor anything derived from it alone is kept.
 * - Offline approvals are signed with the opened DeviceKey (HMAC-SHA-256), which the server checks.
 * - Tries and expiry sit next to the seal in IndexedDB. A try is counted before the check. After 5
 *   wrong tries, 14 days by the device clock since the server last answered for that person, or a
 *   device clock earlier than the last answer from our server, it needs internet again.
 * - Roles kept with a seal are replaced, never added to, on each online sign-in and each Me.
 * - An onboarding helper's end date (CurrentBusiness.endsAt) is kept with the Me and with the seal.
 *   From that time the device refuses to open or unlock for them, and shelf checks, also offline. The
 *   time is the later of the device clock and the last answer from our server, so setting the clock
 *   back does not give more time (and needs internet anyway, as above).
 * - Signing out keeps only the seals of managers and owners, for offline approvals by the next
 *   person; it keeps nothing else of the person who signed out.
 *
 * Kept in the IndexedDB database `jumlisha-device`.
 */
import { normalisePhone, type DeviceKey, type Me, type Role, type SealedDeviceKey } from '@jumlisha/shared';
import { deviceId } from '../screens/api';
import { done, openDatabase, result } from './idb';
import { ask, onServerAnswer } from './server';

export const OFFLINE_DAYS = 14;
export const OFFLINE_TRIES = 5;
export const PBKDF2_ROUNDS = 600_000;
const DAY_MS = 24 * 3600 * 1000;

interface Seal {
  businessId: string;
  personId: string;
  /** Lower case. */
  email: string | null;
  /** +255… */
  phone: string | null;
  /** In this business, as the server last said. */
  roles: Role[];
  /** The sealed bytes are this person's DeviceKey, and they may approve here. */
  approver: boolean;
  salt: Uint8Array;
  rounds: number;
  iv: Uint8Array;
  sealed: ArrayBuffer;
  /** When our server last answered for this person, by the device clock. */
  onlineAt: number;
  wrongTries: number;
  /** An onboarding helper's end of access in this business (ISO time), as the server last said. */
  endsAt?: string | null;
}

interface KeptMe {
  me: Me;
  /** When our server gave it, by the device clock. */
  at: number;
}

interface Current {
  businessId: string;
  personId: string;
}

const NO_BUSINESS = '';
const businessOf = (me: Me) => me.current?.id ?? NO_BUSINESS;

let opened: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opened ??= openDatabase('jumlisha-device', 2, (database, from) => {
    // Version 1 kept a PBKDF2 hash and records not split by business: drop them.
    if (from >= 1) for (const name of ['me', 'key', 'meta']) if (database.objectStoreNames.contains(name)) database.deleteObjectStore(name);
    database.createObjectStore('me');
    database.createObjectStore('key', { keyPath: ['businessId', 'personId'] }).createIndex('person', 'personId');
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
  const change = database.transaction(store, 'readwrite', { durability: 'strict' });
  const saved = done(change);
  change.objectStore(store).put(value, key);
  await saved;
}

async function sealsOf(personId: string): Promise<Seal[]> {
  const database = await db();
  return result(database.transaction('key').objectStore('key').index('person').getAll(personId) as IDBRequest<Seal[]>);
}

/** Deletes what is kept of a person: their Me, and their seals (all, or those `drop` picks). */
async function forget(personId: string, drop: (seal: Seal) => boolean = () => true): Promise<void> {
  const database = await db();
  const seals = await sealsOf(personId);
  const change = database.transaction(['me', 'key'], 'readwrite');
  const saved = done(change);
  const mes = change.objectStore('me');
  const keys = await result(mes.getAllKeys());
  for (const key of keys) if ((key as string[])[1] === personId) mes.delete(key);
  for (const seal of seals) if (drop(seal)) change.objectStore('key').delete([seal.businessId, seal.personId]);
  await saved;
}

// ---- The device clock ----

let serverAt = 0;
let serverAtWritten = 0;
onServerAnswer((at) => {
  if (at <= serverAt) return;
  serverAt = at;
  // Kept on the device at most every 30 seconds; enough to see a clock set back.
  if (at - serverAtWritten < 30_000) return;
  serverAtWritten = at;
  void (async () => {
    const kept = (await read<number>('meta', 'serverAt')) ?? 0;
    if (at > kept) await write('meta', at, 'serverAt');
  })().catch(() => undefined);
});

async function lastServerAnswer(): Promise<number> {
  return Math.max(serverAt, (await read<number>('meta', 'serverAt').catch(() => undefined)) ?? 0);
}

/** The device clock went back before the last answer from our server, or the 14 days are over. */
async function needsInternet(onlineAt: number): Promise<boolean> {
  const now = Date.now();
  const lastAnswer = await lastServerAnswer();
  return now < lastAnswer || now < onlineAt || now - onlineAt > OFFLINE_DAYS * DAY_MS;
}

// ---- A helper's end date ----

/** True when `endsAt` has passed. `now` must not be earlier than what the device has seen. */
function passed(endsAt: string | null | undefined, now: number): boolean {
  if (!endsAt) return false;
  const end = Date.parse(endsAt);
  // A date the device cannot read is treated as ended: it only ever comes for a helper.
  return Number.isNaN(end) || now >= end;
}

/** The time to compare an end date with: never earlier than an answer our server already gave, nor `seenAt`. */
async function trustedNow(seenAt = 0): Promise<number> {
  return Math.max(Date.now(), await lastServerAnswer(), seenAt);
}

function endsAtIn(me: Me | undefined, businessId: string): string | null {
  return me?.current?.id === businessId ? me.current.endsAt ?? null : null;
}

/** True when this person's access to this business has ended on this device: kept Me or seal. */
async function endedFor(businessId: string, personId: string): Promise<boolean> {
  const kept = await read<KeptMe>('me', [businessId, personId]).catch(() => undefined);
  const seal = await read<Seal>('key', [businessId, personId]).catch(() => undefined);
  const now = await trustedNow(Math.max(kept?.at ?? 0, seal?.onlineAt ?? 0));
  return passed(endsAtIn(kept?.me, businessId), now) || passed(seal?.endsAt, now);
}

/**
 * True when an onboarding helper's time in the chosen business is over, by the end date the server
 * gave (kept on the device), also without internet. For the screens: check it when the app comes
 * back to the front, and use helperEndsIn to stop at the time while it is open.
 */
export async function helperEnded(me: Me): Promise<boolean> {
  if (!me.current) return false;
  try {
    if (passed(me.current.endsAt, await trustedNow())) return true;
    return await endedFor(me.current.id, me.person.id);
  } catch {
    return passed(me.current.endsAt, Date.now());
  }
}

/** Milliseconds until the helper's access ends by the device clock (0 when over), or null without an end date. */
export function helperEndsIn(me: Me): number | null {
  const endsAt = me.current?.endsAt;
  if (!endsAt) return null;
  const end = Date.parse(endsAt);
  return Number.isNaN(end) ? 0 : Math.max(0, end - Date.now());
}

/** For shelf-store.ts: the person signed in here, in this business, may no longer work as a helper. */
export async function accessEnded(businessId: string, personId: string): Promise<boolean> {
  try {
    return await endedFor(businessId, personId);
  } catch {
    return false;
  }
}

// ---- Who is signed in ----

const managing = (roles: readonly Role[]) => roles.includes('manager') || roles.includes('owner');

function rolesIn(me: Me, businessId: string): Role[] | null {
  if (me.current?.id === businessId) return me.current.roles;
  return me.businesses.find((one) => one.id === businessId)?.roles ?? null;
}

function contactOf(me: Me): { email: string | null; phone: string | null } {
  return { email: me.person.email ? me.person.email.trim().toLowerCase() : null, phone: me.person.phone ? normalisePhone(me.person.phone) : null };
}

/**
 * Keeps the Me our server just gave, and who is signed in. Replaces the roles kept with the person's
 * seals, forgets seals of businesses they left, and starts the 14 days again.
 */
export async function rememberMe(me: Me): Promise<void> {
  try {
    const businessId = businessOf(me);
    await write('me', { me, at: Date.now() } satisfies KeptMe, [businessId, me.person.id]);
    await write('meta', { businessId, personId: me.person.id } satisfies Current, 'current');
    const database = await db();
    const seals = await sealsOf(me.person.id);
    const change = database.transaction('key', 'readwrite');
    const saved = done(change);
    for (const seal of seals) {
      const roles = seal.businessId === NO_BUSINESS ? [] : rolesIn(me, seal.businessId);
      if (roles === null) change.objectStore('key').delete([seal.businessId, seal.personId]);
      else {
        const endsAt = seal.businessId === businessId ? endsAtIn(me, businessId) : (seal.endsAt ?? null);
        change.objectStore('key').put({ ...seal, ...contactOf(me), roles, approver: seal.approver && managing(roles), onlineAt: Date.now(), endsAt });
      }
    }
    await saved;
  } catch {
    // A browser without IndexedDB: the app works online only.
  }
}

/**
 * The person signed out. Forgets who is signed in and everything of theirs, except the seal of a
 * manager or owner, kept so they can approve offline for the next person on this till.
 */
export async function forgetSignedIn(): Promise<void> {
  try {
    const current = await read<Current>('meta', 'current');
    if (current) await forget(current.personId, (seal) => !seal.approver);
    const database = await db();
    const change = database.transaction('meta', 'readwrite');
    change.objectStore('meta').delete('current');
    await done(change);
  } catch {
    // Nothing kept.
  }
}

async function lastKept(): Promise<KeptMe | null> {
  try {
    const current = await read<Current>('meta', 'current');
    return current ? ((await read<KeptMe>('me', [current.businessId, current.personId])) ?? null) : null;
  } catch {
    return null;
  }
}

/** The Me kept for whoever is signed in, in the business they had chosen, or null. */
export async function lastMe(): Promise<Me | null> {
  return (await lastKept())?.me ?? null;
}

/**
 * GET /api/me, falling back to the device. `{ me, from: 'server' }` when our server answered,
 * `{ me, from: 'device' }` when it did not and someone is signed in here, `{ me: null }` when nobody is.
 * From the device, `why` says why nobody is signed in: 'ended' (an onboarding helper's end date has
 * passed) or 'expired' (14 days, or the clock went back). A helper whose time is over is not opened.
 */
export async function openMe(): Promise<{ me: Me | null; from: 'server' | 'device'; why?: 'ended' | 'expired' }> {
  const answer = await ask('GET', '/me', undefined, 8_000);
  if (answer.answered && answer.status === 200) {
    const me = answer.body as Me;
    await rememberMe(me);
    return { me, from: 'server' };
  }
  if (answer.answered && (answer.status === 401 || answer.status === 403)) {
    // The session ended, perhaps by a password reset or removal: keep nothing of that person.
    const current = await read<Current>('meta', 'current').catch(() => undefined);
    if (current) {
      await forget(current.personId).catch(() => undefined);
      await write('meta', undefined, 'current').catch(() => undefined);
    }
    return { me: null, from: 'server' };
  }
  const kept = await lastKept();
  if (!kept) return { me: null, from: 'device' };
  if (kept.me.current && (await accessEnded(kept.me.current.id, kept.me.person.id))) return { me: null, from: 'device', why: 'ended' };
  if (await needsInternet(kept.at)) return { me: null, from: 'device', why: 'expired' };
  return { me: kept.me, from: 'device' };
}

// ---- Seals ----

const text = new TextEncoder();

async function aesKey(password: string, salt: Uint8Array, rounds: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', text.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: rounds },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function fromBase64url(value: string): Uint8Array {
  const plain = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='));
  return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

function readDeviceKey(value: unknown, personId: string): Uint8Array | null {
  const key = value as Partial<DeviceKey> | undefined;
  if (!key || key.personId !== personId || key.deviceId !== deviceId() || typeof key.key !== 'string') return null;
  try {
    const bytes = fromBase64url(key.key);
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

async function sealWith(key: CryptoKey, salt: Uint8Array, bytes: Uint8Array, fields: Omit<Seal, 'salt' | 'rounds' | 'iv' | 'sealed' | 'onlineAt' | 'wrongTries'>): Promise<Seal> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, bytes as BufferSource);
  return { ...fields, salt, rounds: PBKDF2_ROUNDS, iv, sealed, onlineAt: Date.now(), wrongTries: 0 };
}

/**
 * Call right after our server accepted this person's password: sign-in (with or without a code),
 * unlock, registering, a password reset. Runs in the background; never wait for it. For a manager
 * or owner it asks POST /api/device-key first. Replaces the person's seals and their roles.
 */
export async function rememberPassword(me: Me, password: string): Promise<void> {
  try {
    const businesses = new Map<string, Role[]>(me.businesses.map((one) => [one.id, one.roles]));
    if (me.current) businesses.set(me.current.id, me.current.roles);
    if (businesses.size === 0) businesses.set(NO_BUSINESS, []);
    let deviceKey: Uint8Array | null = null;
    if ([...businesses.values()].some(managing)) {
      const answer = await ask('POST', '/device-key', { deviceId: deviceId() }, 10_000);
      if (answer.answered && answer.status === 200) deviceKey = readDeviceKey(answer.body, me.person.id);
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await aesKey(password, salt, PBKDF2_ROUNDS);
    const seals: Seal[] = [];
    for (const [businessId, roles] of businesses) {
      const approver = deviceKey !== null && managing(roles);
      const bytes = approver ? deviceKey! : crypto.getRandomValues(new Uint8Array(32));
      const endsAt = endsAtIn(me, businessId);
      seals.push(await sealWith(key, salt, bytes, { businessId, personId: me.person.id, ...contactOf(me), roles, approver, endsAt }));
    }
    const held = await sealsOf(me.person.id);
    const database = await db();
    const change = database.transaction('key', 'readwrite', { durability: 'strict' });
    const saved = done(change);
    for (const old of held) change.objectStore('key').delete([old.businessId, old.personId]);
    for (const seal of seals) change.objectStore('key').put(seal);
    await saved;
  } catch {
    // No WebCrypto or IndexedDB: unlocking and approving offline will not be offered.
  }
}

function readLogin(login: string): { email: string | null; phone: string | null } {
  const trimmed = login.trim();
  if (trimmed.includes('@')) return { email: trimmed.toLowerCase(), phone: null };
  return { email: null, phone: normalisePhone(trimmed) };
}

/**
 * After an online approval: the approver is a manager or owner of `businessId`. Their key for this
 * device came sealed by the server under their password (SealedDeviceKey): AES-256-GCM under
 * PBKDF2-SHA-256(password, salt, 600,000 rounds), `data` = ciphertext then tag. It is opened with the
 * password just typed, which proves both, and kept in that same seal: the same rounds and cipher as
 * the device's own seals. The raw key is never kept outside a seal.
 */
export async function rememberApprover(
  sealedKey: SealedDeviceKey, login: string, businessId: string, password: string,
  /** The approver's roles when known (they are the signed-in person); else what was kept, or manager. */
  known?: Role[],
): Promise<void> {
  try {
    if (!sealedKey || sealedKey.deviceId !== deviceId() || typeof sealedKey.personId !== 'string') return;
    const salt = fromBase64url(sealedKey.salt);
    const iv = fromBase64url(sealedKey.iv);
    const data = fromBase64url(sealedKey.data);
    if (salt.length !== 16 || iv.length !== 12 || data.length !== 32 + 16) return;
    const key = await aesKey(password, salt, PBKDF2_ROUNDS);
    // Refuses a wrong password or a damaged seal. The opened bytes are only checked, not kept.
    const bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, data as BufferSource));
    if (bytes.length !== 32) return;
    bytes.fill(0);
    const held = await read<Seal>('key', [businessId, sealedKey.personId]);
    const contact = readLogin(login);
    const roles: Role[] = known && managing(known) ? known : held && managing(held.roles) ? held.roles : ['manager'];
    const seal: Seal = {
      businessId,
      personId: sealedKey.personId,
      email: held?.email ?? contact.email,
      phone: held?.phone ?? contact.phone,
      roles,
      approver: true,
      salt,
      rounds: PBKDF2_ROUNDS,
      iv,
      sealed: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
      onlineAt: Date.now(),
      wrongTries: 0,
      ...(held?.endsAt !== undefined ? { endsAt: held.endsAt } : {}),
    };
    await write('key', seal);
  } catch {
    // Offline approval by this person will not be offered.
  }
}

/**
 * 'ok', 'wrong', 'locked' (5 wrong tries: needs internet), 'expired' (14 days, or the clock went back:
 * needs internet), 'ended' (an onboarding helper's end date has passed), 'none' (nothing kept).
 */
export type OfflineCheck = 'ok' | 'wrong' | 'locked' | 'expired' | 'ended' | 'none';

type Opened = { check: 'ok'; bytes: Uint8Array } | { check: Exclude<OfflineCheck, 'ok'> };

/** Counts the try first, then opens the seal. */
async function open(at: [string, string], password: string): Promise<Opened> {
  const seal = await read<Seal>('key', at);
  if (!seal) return { check: 'none' };
  if (await endedFor(at[0], at[1])) return { check: 'ended' };
  if (await needsInternet(seal.onlineAt)) return { check: 'expired' };
  if (seal.wrongTries >= OFFLINE_TRIES) return { check: 'locked' };
  const tries = seal.wrongTries + 1;
  await write('key', { ...seal, wrongTries: tries });
  try {
    const key = await aesKey(password, seal.salt, seal.rounds);
    const bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: seal.iv as BufferSource }, key, seal.sealed));
    const now = await read<Seal>('key', at);
    if (now) await write('key', { ...now, wrongTries: 0 });
    return { check: 'ok', bytes };
  } catch {
    return { check: tries >= OFFLINE_TRIES ? 'locked' : 'wrong' };
  }
}

/**
 * Unlocking without internet: the person signed in now, in the business they had chosen.
 * For locked.tsx, only when POST /api/unlock got no answer (ApiFailure code 'offline').
 */
export async function checkOffline(personId: string, password: string): Promise<OfflineCheck> {
  try {
    const current = await read<Current>('meta', 'current');
    if (!current || current.personId !== personId) return 'none';
    return (await open([current.businessId, personId], password)).check;
  } catch {
    return 'none';
  }
}

/** True when this person can unlock offline now. */
export async function canUnlockOffline(personId: string): Promise<boolean> {
  try {
    const current = await read<Current>('meta', 'current');
    const seal = current?.personId === personId ? await read<Seal>('key', [current.businessId, personId]) : undefined;
    return Boolean(seal && seal.wrongTries < OFFLINE_TRIES && !(await needsInternet(seal.onlineAt)) && !(await endedFor(seal.businessId, personId)));
  } catch {
    return false;
  }
}

export type ApproverCheck =
  | {
      ok: true;
      personId: string;
      isOwner: boolean;
      /** Signs `text` with the approver's DeviceKey: hex HMAC-SHA-256. */
      sign: (text: string) => Promise<string>;
    }
  | { ok: false; why: Exclude<OfflineCheck, 'ok'> | 'not_allowed' };

/** An offline approval: a manager or owner of this business whose DeviceKey is sealed on this device. */
export async function checkApproverOffline(login: string, password: string, businessId: string): Promise<ApproverCheck> {
  try {
    const { email, phone } = readLogin(login);
    const database = await db();
    const range = IDBKeyRange.bound([businessId, ''], [businessId, '￿']);
    const seals = await result(database.transaction('key').objectStore('key').getAll(range) as IDBRequest<Seal[]>);
    const seal = seals.find((one) => (email !== null && one.email === email) || (phone !== null && one.phone === phone));
    if (!seal) {
      // About the same time for an unknown person as for a wrong password.
      await aesKey(password, new Uint8Array(16), PBKDF2_ROUNDS);
      return { ok: false, why: 'none' };
    }
    const opened = await open([seal.businessId, seal.personId], password);
    if (opened.check !== 'ok') return { ok: false, why: opened.check };
    if (!seal.approver || !managing(seal.roles)) return { ok: false, why: 'not_allowed' };
    const hmac = await crypto.subtle.importKey('raw', opened.bytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sign = async (value: string) =>
      [...new Uint8Array(await crypto.subtle.sign('HMAC', hmac, text.encode(value)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return { ok: true, personId: seal.personId, isOwner: seal.roles.includes('owner'), sign };
  } catch {
    return { ok: false, why: 'none' };
  }
}
