/** The table "Who may do what" in docs/rules.md. The server checks every one of these. */

export const ROLES = ['cashier', 'stock_keeper', 'manager', 'owner', 'onboarding_helper'] as const;
export type Role = (typeof ROLES)[number];

const RIGHTS = {
  sell: ['cashier', 'manager', 'owner'],
  run_own_shift: ['cashier', 'manager', 'owner'],
  approve_closing_the_day: ['manager', 'owner'],
  start_return: ['cashier', 'manager', 'owner'],
  /** Outside a shelf check. A helper sees stock only during one. */
  see_stock: ['cashier', 'stock_keeper', 'manager', 'owner'],
  change_stock: ['stock_keeper', 'manager', 'owner'],
  add_products: ['stock_keeper', 'manager', 'owner', 'onboarding_helper'],
  /** Rename, move and delete categories. Adding one goes with add_products. */
  change_categories: ['stock_keeper', 'manager', 'owner'],
  change_price: ['manager', 'owner'],
  suggest_price: ['onboarding_helper'],
  /** Anywhere. A stock keeper also sees it while receiving a delivery. */
  see_cost: ['manager', 'owner'],
  see_cost_when_receiving: ['stock_keeper', 'manager', 'owner'],
  see_profit: ['manager', 'owner'],
  import_list: ['manager', 'owner'],
  invite_cashier_or_stock_keeper: ['manager', 'owner'],
  invite_anyone: ['owner'],
  /** Check the shelves (B1). A helper may only while their end date has not passed. */
  check_shelves: ['onboarding_helper', 'stock_keeper', 'manager', 'owner'],
  /** Make a device a till. */
  set_up_till: ['manager', 'owner'],
  run_business: ['owner'],
} as const satisfies Record<string, readonly Role[]>;

export type Right = keyof typeof RIGHTS;

/** A person with several roles has all their rights together. */
export function can(roles: readonly Role[], right: Right): boolean {
  const allowed: readonly Role[] = RIGHTS[right];
  return roles.some((role) => allowed.includes(role));
}

/** An owner may approve a refund they started. A manager may not. A cashier approves none. */
export function canApproveRefund(roles: readonly Role[], startedByThemselves: boolean): boolean {
  return roles.includes('owner') || (roles.includes('manager') && !startedByThemselves);
}
