import type pg from 'pg';

/** What a test made, so it can be taken away again. */
export interface Made {
  people: Set<string>;
  businesses: Set<string>;
  contacts: Set<string>;
  addresses: Set<string>;
}

/**
 * Deletes every row of these people, businesses, contacts and network addresses, with the admin
 * database user. Used by the Vitest helpers and by the Playwright tests, so it imports no runner.
 */
export async function removeMade(admin: pg.Pool, made: Made): Promise<void> {
  const people = [...made.people];
  const businesses = [...made.businesses];
  const contacts = [...made.contacts];
  const accounts = [...people.map((id) => `p:${id}`), ...contacts.map((contact) => `l:${contact}`)];
  const steps: [string, unknown[]][] = [
    ['delete from audit_event where business_id = any($1) or created_by = any($2)', [businesses, people]],
    // Phase 3: selling. Only ever added for the app, so only the admin user can take them away.
    // Phase 4: stock and bringing in a shop. Before stock_movement, variant, unit, category and person.
    ['delete from price_suggestion where business_id = any($1) or suggested_by = any($2)', [businesses, people]],
    ['delete from shelf_check where business_id = any($1) or checked_by = any($2)', [businesses, people]],
    // Phase 5, from Figma: reasons for count differences, and attention items marked as seen.
    ['delete from count_reason where business_id = any($1) or given_by = any($2)', [businesses, people]],
    ['delete from attention_seen where business_id = any($1) or seen_by = any($2)', [businesses, people]],
    ['delete from count_line where business_id = any($1) or created_by = any($2)', [businesses, people]],
    ['delete from stock_count where business_id = any($1) or opened_by = any($2)', [businesses, people]],
    ['delete from delivery_line where business_id = any($1)', [businesses]],
    ['delete from delivery where business_id = any($1) or created_by = any($2)', [businesses, people]],
    ['delete from import_row where business_id = any($1)', [businesses]],
    ['delete from import_batch where business_id = any($1) or created_by = any($2)', [businesses, people]],
    // Phase 5: money control. Return lines point at sale lines, so they go first.
    ['delete from return_refund where business_id = any($1)', [businesses]],
    ['delete from return_line where business_id = any($1)', [businesses]],
    ['delete from cash_movement where business_id = any($1) or person_id = any($2)', [businesses, people]],
    ['delete from shift_close where business_id = any($1) or closed_by = any($2)', [businesses, people]],
    ['delete from shift_count where business_id = any($1) or counted_by = any($2)', [businesses, people]],
    ['delete from stock_movement where business_id = any($1)', [businesses]],
    ['delete from payment where business_id = any($1)', [businesses]],
    ['delete from sale_line where business_id = any($1)', [businesses]],
    ['delete from approval where business_id = any($1) or asked_by = any($2) or approved_by = any($2)', [businesses, people]],
    // A swap is circular: its sale points at the return (credit_return_id), and the return at the
    // first sale. Both go in one statement, as foreign keys are checked at its end.
    [
      `with gone_return as (delete from sale_return where business_id = any($1) or person_id = any($2))
       delete from sale where business_id = any($1) or person_id = any($2)`,
      [businesses, people],
    ],
    ['delete from parked_sale where business_id = any($1) or parked_by = any($2)', [businesses, people]],
    ['delete from shift where business_id = any($1) or opened_by = any($2)', [businesses, people]],
    ['delete from session where person_id = any($2) or business_id = any($1)', [businesses, people]],
    ['delete from person_device where person_id = any($1)', [people]],
    ['delete from device where business_id = any($1)', [businesses]],
    ['delete from invitation where business_id = any($1) or sent_by = any($2) or used_by = any($2)', [businesses, people]],
    ['delete from role_setting where business_id = any($1)', [businesses]],
    ['delete from till where business_id = any($1)', [businesses]],
    ['delete from branch where business_id = any($1)', [businesses]],
    ['delete from membership where business_id = any($1) or person_id = any($2)', [businesses, people]],
    ['delete from barcode where business_id = any($1)', [businesses]],
    ['delete from price_change where business_id = any($1)', [businesses]],
    ['delete from unit where business_id = any($1)', [businesses]],
    ['delete from variant where business_id = any($1)', [businesses]],
    ['delete from product where business_id = any($1)', [businesses]],
    ['delete from category where business_id = any($1)', [businesses]],
    ['delete from sign_in_code where sent_to = any($1) or address <<= any($2::inet[])', [contacts, [...made.addresses]]],
    ['delete from code_request where sent_to = any($1) or address <<= any($2::inet[])', [contacts, [...made.addresses]]],
    ['delete from sign_in_try where account = any($1) or address <<= any($2::inet[])', [accounts, [...made.addresses]]],
    ['delete from person where id = any($1)', [people]],
    ['delete from business where id = any($1)', [businesses]],
  ];
  for (const [sql, values] of steps) await admin.query(sql, values);
  for (const set of Object.values(made)) set.clear();
}
