import { randomInt, randomUUID } from 'node:crypto';
import type { Category, Product, ProductNew, Role } from '@jumlisha/shared';
import { expect } from 'vitest';
import { type Client, type Person, addManager, addStaff, registerOwner } from '../people/helpers.js';

export * from '../people/helpers.js';

// Barcodes are made here with their own check digit, not with the app's readBarcode, so the
// tests do not share a fault with the code they test.

/** The check digit of EAN-8, UPC-A and EAN-13: weights 3 and 1 from the right. */
export function checkDigit(data: string): string {
  let sum = 0;
  [...data].reverse().forEach((digit, i) => (sum += Number(digit) * (i % 2 === 0 ? 3 : 1)));
  return String((10 - (sum % 10)) % 10);
}

const digits = (count: number) => Array.from({ length: count }, () => randomInt(0, 10)).join('');

/** A random valid EAN-13, starting 620 like Tanzanian codes. */
export const ean13 = (): string => {
  const data = `620${digits(9)}`;
  return data + checkDigit(data);
};

/** A random valid 12 digit UPC-A that does not start with 0, so its 13 digit form adds one. */
export const upcA = (): string => {
  const data = `${randomInt(1, 10)}${digits(10)}`;
  return data + checkDigit(data);
};

/** A random valid EAN-8. */
export const ean8 = (): string => {
  const data = `9${digits(6)}`;
  return data + checkDigit(data);
};

export type Staff = Person & { membershipId: string };

export interface Team {
  owner: Person;
  manager: Staff;
  cashier: Staff;
  stockKeeper: Staff;
  helper: Staff;
}

/** A supermarket with one person in each role. */
export async function makeTeam(name?: string): Promise<Team> {
  const owner = await registerOwner(name);
  const manager = await addManager(owner);
  const cashier = await addStaff(owner, ['cashier']);
  const stockKeeper = await addStaff(owner, ['stock_keeper']);
  const helper = await addStaff(owner, ['onboarding_helper'], new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString());
  return { owner, manager, cashier, stockKeeper, helper };
}

export const ROLE_NAMES: [string, (team: Team) => Person][] = [
  ['cashier', (team) => team.cashier],
  ['stock keeper', (team) => team.stockKeeper],
  ['onboarding helper', (team) => team.helper],
  ['manager', (team) => team.manager],
  ['owner', (team) => team.owner],
];

export const roleOf = (label: string): Role =>
  ({ cashier: 'cashier', 'stock keeper': 'stock_keeper', 'onboarding helper': 'onboarding_helper', manager: 'manager', owner: 'owner' })[label] as Role;

/** Adds a product with only a name and a price, unless more is given. */
export async function addProduct(by: Client, more: Partial<ProductNew> = {}): Promise<Product> {
  const body: ProductNew = { id: randomUUID(), name: `Test Bidhaa ${randomUUID().slice(0, 6)}`, price: 1500, ...more };
  const answer = await by.post<Product>('/products', body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

export async function addCategory(by: Client, name = `Test Aina ${randomUUID().slice(0, 6)}`): Promise<Category> {
  const answer = await by.post<Category>('/categories', { id: randomUUID(), name });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

export async function categories(by: Client): Promise<Category[]> {
  const answer = await by.get<Category[]>('/categories');
  expect(answer.status).toBe(200);
  return answer.body;
}

export async function other(by: Client): Promise<Category> {
  const found = (await categories(by)).filter((one) => one.isDefault);
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** True if a JSON answer carries a cost anywhere. */
export const hasCost = (body: unknown): boolean => /"cost"\s*:/.test(JSON.stringify(body));
