import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ApprovalAction, DeviceKey } from '@jumlisha/shared';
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

/**
 * The device's offline approval: hex HMAC-SHA256 with the approver's key for that device over
 * `${approvalId}|${saleId}|${action}|${approvedBy}|${deviceId}`.
 */
export async function offlineApprovalMatches(
  db: pg.PoolClient, token: string, approvalId: string, saleId: string, action: ApprovalAction, approvedBy: string, deviceId: string,
): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(token)) return false;
  const { rows } = await db.query<{ cipher: Buffer | null }>('select device_key_find($1, $2) as cipher', [approvedBy, deviceId]);
  const key = rows[0]?.cipher ? open(rows[0].cipher) : null;
  if (!key) return false;
  const expected = createHmac('sha256', key).update([approvalId, saleId, action, approvedBy, deviceId].join('|')).digest();
  return timingSafeEqual(expected, Buffer.from(token, 'hex'));
}
