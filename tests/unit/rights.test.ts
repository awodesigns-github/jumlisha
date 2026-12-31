import { expect, test } from 'vitest';
import { ROLES, can, canApproveRefund, type Right, type Role } from '@jumlisha/shared';

// Written out again on purpose, from docs/rules.md, so that a slip in the code shows up here.
const table: Record<Right, string> = {
  //                              cashier, stock keeper, manager, owner, helper
  sell: 'Y N Y Y N',
  run_own_shift: 'Y N Y Y N',
  approve_closing_the_day: 'N N Y Y N',
  start_return: 'Y N Y Y N',
  see_stock: 'Y Y Y Y N',
  change_stock: 'N Y Y Y N',
  add_products: 'N Y Y Y Y',
  change_categories: 'N Y Y Y N',
  change_price: 'N N Y Y N',
  suggest_price: 'N N N N Y',
  see_cost: 'N N Y Y N',
  see_cost_when_receiving: 'N Y Y Y N',
  see_profit: 'N N Y Y N',
  import_list: 'N N Y Y N',
  invite_cashier_or_stock_keeper: 'N N Y Y N',
  invite_anyone: 'N N N Y N',
  // Phase 3, docs/phases/phase-3.md and sales.ts: making a device a till is for manager or owner.
  set_up_till: 'N N Y Y N',
  // Not a row of rules.md yet: from docs/phases/phase-4.md (B1), helper while their end date has not passed.
  check_shelves: 'N Y Y Y Y',
  run_business: 'N N N Y N',
};

test.each(Object.entries(table))('%s', (right, row) => {
  expect(ROLES.map((role) => (can([role], right as Right) ? 'Y' : 'N')).join(' ')).toBe(row);
});

test('several roles add up, and no role means no rights', () => {
  expect(can(['cashier', 'stock_keeper'], 'change_stock')).toBe(true);
  expect(can([], 'sell')).toBe(false);
});

test('refunds: only an owner may approve their own', () => {
  const answers = (own: boolean) => ROLES.filter((role: Role) => canApproveRefund([role], own));
  expect(answers(true)).toEqual(['owner']);
  expect(answers(false)).toEqual(['manager', 'owner']);
});
