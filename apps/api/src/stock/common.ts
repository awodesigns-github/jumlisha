import type { Role } from '@jumlisha/shared';
import { can } from '@jumlisha/shared';
import type pg from 'pg';
import { type Auth, inBusiness } from '../auth/session.js';
import { fail } from '../common/errors.js';

/** The largest amount an integer column holds. */
export const MAX_WHOLE = 2_147_483_647;

/**
 * Who checks shelves (B1). Not a right in packages/shared yet: an onboarding helper, while the
 * membership's end date is in the future (the session guard reads it on every request), and the
 * stock keeper, manager and owner.
 */
const SHELF_ROLES: readonly Role[] = ['onboarding_helper', 'stock_keeper', 'manager', 'owner'];

export function needShelfCheck(auth: Auth | undefined): { auth: Auth; id: string; roles: Role[] } {
  const business = inBusiness(auth);
  if (!business.roles.some((role) => SHELF_ROLES.includes(role))) throw fail('not_allowed');
  return business;
}

/** May see stock outside a shelf check. */
export const seesStock = (roles: readonly Role[]): boolean => can(roles, 'see_stock');

/** Positive, negative or zero; never a fraction. */
export function signedWhole(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Math.abs(value) > MAX_WHOLE) throw fail('invalid');
  return value;
}

/** The branch stock lands in: the device's till's, otherwise the business's first. */
export async function branchOf(db: pg.PoolClient, deviceId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `select coalesce(
       (select t.branch_id from device d join till t on t.id = d.till_id where d.id = $1 and d.removed_at is null),
       (select id from branch order by created_at, id limit 1)) as id`,
    [deviceId],
  );
  if (!rows[0]?.id) throw new Error('A business without a branch');
  return rows[0].id;
}

/** The products of these variants changed, so device copies fetch them, and their stock, again. */
export async function touchVariants(db: pg.PoolClient, variantIds: string[]): Promise<void> {
  if (variantIds.length === 0) return;
  await db.query('update product set updated_at = now() where id in (select product_id from variant where id = any($1))', [variantIds]);
}

/** A unique id the device made that another row already has, perhaps in another business. */
export function clash(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === '23505') throw fail('invalid', 409);
  if (code === '23503' || code === '23514') throw fail('invalid');
  throw error;
}
