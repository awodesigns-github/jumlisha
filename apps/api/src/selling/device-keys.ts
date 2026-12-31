import { createCipheriv, createDecipheriv, createHmac, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { ApprovalAction, DeviceKey, SealedDeviceKey } from '@jumlisha/shared';
import type pg from 'pg';
import { settings } from '../settings.js';

/** iv (12 bytes), tag (16 bytes), then the key, with AES-256-GCM under the server's setting. */
function seal(key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', settings.deviceKeySecret, iv);
  const body = Buffer.concat([cipher.update(key), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(sealed: Buffer): Buffer | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', settings.deviceKeySecret, sealed.subarray(0, 12));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
  } catch {
    return null;
  }
}

/** A new key for the person on the device. It replaces the old one. */
export async function newDeviceKey(db: pg.PoolClient, personId: string, deviceId: string): Promise<DeviceKey> {
  const key = randomBytes(32);
  await db.query('select device_key_put($1, $2, $3)', [personId, deviceId, seal(key)]);
  return { personId, deviceId, key: key.toString('base64url') };
}

const derive = promisify(pbkdf2);
/** As the device seals keys itself (apps/web/src/offline/offline-sign-in.ts). */
const SEAL_ROUNDS = 600_000;

/**
 * The key sealed under the approver's password, for a till signed in as someone else. The device
 * opens it with WebCrypto: PBKDF2-SHA-256 over the password's UTF-8 bytes with `salt` (16 bytes),
 * 600,000 rounds, to an AES-256-GCM key; then decrypt with `iv` (12 bytes) and no additional data.
 * `data` is the ciphertext followed by the 16-byte tag, as WebCrypto's AES-GCM gives and takes it.
 */
export async function sealForPassword(key: DeviceKey, password: string): Promise<SealedDeviceKey> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const aes = await derive(Buffer.from(password, 'utf8'), salt, SEAL_ROUNDS, 32, 'sha256');
  const cipher = createCipheriv('aes-256-gcm', aes, iv);
  const data = Buffer.concat([cipher.update(Buffer.from(key.key, 'base64url')), cipher.final(), cipher.getAuthTag()]);
  return { personId: key.personId, deviceId: key.deviceId, salt: salt.toString('base64url'), iv: iv.toString('base64url'), data: data.toString('base64url') };
}

/**
 * The device's offline approval: hex HMAC-SHA256 with the approver's key for that device over
 * `${approvalId}|${saleId}|${action}|${approvedBy}|${deviceId}|${amount}`.
 */
export async function offlineApprovalMatches(
  db: pg.PoolClient, token: string, approvalId: string, saleId: string, action: ApprovalAction, approvedBy: string, deviceId: string,
  amount: number,
): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(token)) return false;
  const { rows } = await db.query<{ cipher: Buffer | null }>('select device_key_find($1, $2) as cipher', [approvedBy, deviceId]);
  const key = rows[0]?.cipher ? open(rows[0].cipher) : null;
  if (!key) return false;
  const expected = createHmac('sha256', key).update([approvalId, saleId, action, approvedBy, deviceId, String(amount)].join('|')).digest();
  return timingSafeEqual(expected, Buffer.from(token, 'hex'));
}
