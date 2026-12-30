import { BUSINESS_KINDS, type BusinessKind, type Language, ROLES, type Role, normalisePhone } from '@jumlisha/shared';
import { fail } from './errors.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * A plain address and nothing else: no display name, quotes, angle brackets, commas, semicolons
 * or spaces, so the mailer can never read a second address out of it.
 */
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Line breaks, NUL and every other control character, also the Unicode line and paragraph breaks. */
// eslint-disable-next-line no-control-regex -- control characters are what it looks for.
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** The body as a plain object, or a refusal. */
export function object(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw fail('invalid');
  return body as Record<string, unknown>;
}

export function text(value: unknown, max = 200): string {
  if (typeof value !== 'string') throw fail('invalid');
  const trimmed = value.trim();
  // Names are one line: they go into emails, slips and lists.
  if (trimmed === '' || trimmed.length > max || NOT_ONE_LINE.test(trimmed)) throw fail('invalid');
  return trimmed;
}

export function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw fail('invalid');
  return value.toLowerCase();
}

export function phone(value: unknown): string {
  const normal = typeof value === 'string' ? normalisePhone(value) : null;
  if (!normal) throw fail('invalid');
  return normal;
}

export function email(value: unknown): string {
  const normal = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normal.length > 254 || normal.indexOf('@') > 64 || !EMAIL.test(normal)) throw fail('invalid');
  return normal;
}

/** Absent, null or empty is no phone. */
export function optionalPhone(value: unknown): string | null {
  return value === undefined || value === null || value === '' ? null : phone(value);
}

/** A phone number or an email, in the form they are stored in. */
export function contact(value: unknown): string {
  if (typeof value !== 'string') throw fail('invalid');
  return value.includes('@') ? email(value) : phone(value);
}

/** Like `contact`, but a login that matches nothing is still a login, so it fails like a wrong password. */
export function login(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254) throw fail('invalid');
  if (value.includes('@')) return value.trim().toLowerCase();
  return normalisePhone(value) ?? value.trim();
}

export function language(value: unknown): Language {
  if (value !== 'en' && value !== 'sw') throw fail('invalid');
  return value;
}

export function businessKind(value: unknown): BusinessKind {
  if (!BUSINESS_KINDS.includes(value as BusinessKind)) throw fail('invalid');
  return value as BusinessKind;
}

export function role(value: unknown): Role {
  if (!ROLES.includes(value as Role)) throw fail('invalid');
  return value as Role;
}

export function roles(value: unknown, { allowEmpty }: { allowEmpty: boolean }): Role[] {
  if (!Array.isArray(value) || value.length > ROLES.length) throw fail('invalid');
  const list = value.map(role);
  if (new Set(list).size !== list.length || (!allowEmpty && list.length === 0)) throw fail('invalid');
  return ROLES.filter((one) => list.includes(one));
}

export function code(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{6}$/.test(value)) throw fail('wrong_code');
  return value;
}

/** Only the type and an upper bound, so the strength check can answer weak_password. */
export function password(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200) throw fail('invalid');
  return value;
}

export function futureTime(value: unknown): Date {
  const time = typeof value === 'string' ? new Date(value) : new Date(NaN);
  if (Number.isNaN(time.getTime()) || time.getTime() <= Date.now()) throw fail('invalid');
  return time;
}
