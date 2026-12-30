import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Algorithm, hash, verify } from '@node-rs/argon2';
import { CODE_LENGTH, PASSWORD_MIN_LENGTH } from '@jumlisha/shared';
import { COMMON_PASSWORDS } from './common-passwords.js';

// Argon2id with the library's defaults: 19 MiB, 2 passes, 1 thread.
const ARGON = { algorithm: Algorithm.Argon2id } as const;

export const hashPassword = (password: string): Promise<string> => hash(password, ARGON);

// Checked when nobody has the login, so a wrong person takes as long as a wrong password.
const dummy = hash(randomBytes(24).toString('base64url'), ARGON);

/** Always runs one Argon2 check, also when there is no person or no password. */
export async function passwordMatches(stored: string | null | undefined, password: string): Promise<boolean> {
  try {
    if (!stored) {
      await verify(await dummy, password);
      return false;
    }
    return await verify(stored, password);
  } catch {
    return false;
  }
}

/** At least 10 characters, not a common password, not one character repeated, not the phone number. */
export function isStrongPassword(password: string, phone?: string): boolean {
  if ([...password].length < PASSWORD_MIN_LENGTH) return false;
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(lower.trim())) return false;
  if (new Set(lower).size < 3) return false;
  if (phone) {
    const digits = password.replace(/\D/g, '');
    const local = phone.replace(/^\+255/, '');
    if (digits.length === password.length && (digits.endsWith(local) || local.endsWith(digits))) return false;
  }
  return true;
}

export const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

/** 32 random bytes for a cookie or an invitation link. Only its sha256 is stored. */
export const newToken = (): string => randomBytes(32).toString('base64url');

export const newCode = (): string => randomInt(0, 10 ** CODE_LENGTH).toString().padStart(CODE_LENGTH, '0');

/** The code is hashed with its challenge id, so equal codes never have equal hashes. */
export const codeHash = (challengeId: string, code: string): Buffer => sha256(`${challengeId}:${code}`);
