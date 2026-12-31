# Data and rules

## What is stored

Every record has `id` (UUID made on the device), `business_id`, `created_at` (server time), `device_time`, `created_by` and `device_id`. Names below are suggestions.

| Record | Main fields | Notes |
| --- | --- | --- |
| business | name, kind, tin, is_live | `is_live` turns on at "Start selling" |
| branch, till | name; branch_id, number | A shop with one branch never sees the word branch |
| person | full_name, phone, email, password_hash, language, text_size, look | One person can belong to several businesses |
| membership | person_id, roles, ends_at, status | `ends_at` is used by the Onboarding helper |
| invitation | contact, roles, token_hash, expires_at, used_at, sent_by | 24 hours, works once |
| device | name, till_id, last_sent_at, removed_at | |
| category | name, position, is_default | Exactly one default per business, "Other" |
| product | name, category_id, low_at, is_counted, base_unit, tax_category, status | status: ready, needs_price, not_found |
| variant | product_id, option_values, price, cost | A product without options has exactly one variant |
| barcode | code, variant_id, unit_id | Unique for each business |
| unit | variant_id, name, contains, price | A carton of 24 has contains = 24 |
| price_change | variant_id, old, new, reason | Added, never edited |
| shift | till_id, opened_by, opening_cash, counted_cash, expected_cash, closed_by, approved_by, note | |
| sale | number, till_id, shift_id, person_id, total, status, is_practice | status: completed, cancelled |
| sale_line | sale_id, variant_id, unit_id, quantity, unit_price, discount, tax_category, tax_amount, name_at_sale, cost_at_sale | Copies the name, price and cost |
| payment | sale_id, method, amount, reference, verified | method: cash, mobile_money, card, bank |
| parked_sale | name, lines, parked_by | Kept on the device and sent like a sale |
| return, return_line | original_sale_id, sale_line_id, quantity, goes_to, reason, approved_by | goes_to: shelf, damaged |
| cash_movement | shift_id, direction, amount, reason | |
| stock_movement | variant_id, branch_id, quantity, reason, source_id | reason: sale, return, delivery, count, damage, correction, import |
| delivery, delivery_line | supplier_name, quantity, unit_id, unit_cost | |
| stock_count, count_line | scope, expected, counted, accepted_by | |
| approval | action, target_id, asked_by, approved_by, method | |
| import_batch, import_row | file_name, mapping, row, problem, undone_at | |
| shelf_check | variant_id, shelf, seen_price, result, checked_by | result: right, price_different, new |
| price_suggestion | shelf_check_id, old, new, decided_by, decision | |
| audit_event | action, target, before, after | Sign-ins, roles, approvals, downloads, removed devices |

Stock on hand is the sum of `stock_movement`. A saved total may be kept for speed, but must be rebuildable from the movements.

## Who may do what

| Right | Cashier | Stock keeper | Manager | Owner | Onboarding helper |
| --- | --- | --- | --- | --- | --- |
| Sell, park, take payment | Yes | No | Yes | Yes | No |
| Give a discount | Up to 5% | No | Yes | Yes | No |
| Start a shift, count own till | Yes | No | Yes | Yes | No |
| Approve closing the day | No | No | Yes | Yes | No |
| Start a return or swap | Yes | No | Yes | Yes | No |
| Approve a refund or large discount | No | No | Yes, not their own | Yes, including their own refunds | No |
| See stock left | Yes | Yes | Yes | Yes | Only during a shelf check |
| Receive, count, correct stock | No | Yes | Yes | Yes | No |
| Add products and barcodes | No | Yes | Yes | Yes | Yes |
| Change a price | No | No | Yes | Yes | Suggests only |
| See cost price | No | When receiving | Yes | Yes | No |
| See profit | No | No | Yes | Yes | No |
| Import a list | No | No | Yes | Yes | No |
| Check the shelves | No | Yes | Yes | Yes | Yes, until their end date |
| Invite people, attach roles | No | No | Cashier and stock keeper only | Yes | No |
| Change business details, remove devices, download data | No | No | No | Yes | No |

A person with several roles has all their rights together. An owner may approve their own refund; it is recorded and shown under "Needs your attention". **Decided on 30 December 2026. Where the designs still say nobody approves their own refund, this rule wins.** A manager may never approve their own refund, and a cashier never approves one.

## Money and numbers

- Shillings only, as whole numbers. Show commas, no decimals. "TSh" appears on totals and buttons, not on every line.
- Round only at the end of a line: weighed items and percentage discounts round to the nearest shilling, halves up.
- Line total = quantity × unit price − line discount. Sale total = the sum of its lines − sale discount.
- A sale discount is shared over the lines in proportion, so a return gives back what was really paid. Each line gets its share rounded down, and the shillings left over go one each to the lines with the largest remainders, the later line first on a tie. No line gets more than its own total. (Settled on 31 December 2026; the earlier rule, "the last line takes the rounding", could make the last line negative.)
- Payments must equal the total. Only cash may be more, and the difference is the change.
- Expected cash = opening cash + cash sales + cash added − cash refunds − cash taken out.
- Slip numbers count up on each till. A sale is found by till and number together, so two offline tills never clash. Show the till when the shop has more than one.
- Until VFD is connected every slip says "Not a tax receipt".
- Save tax category and tax amount on each line from the first sale.

## Stock

- Count in the smallest unit: pieces, grams or millilitres. Selling a carton of 24 removes 24.
- Stock may go below zero. The sale goes ahead, and the item is marked "Check shelf".
- A count compares with stock at the moment each item was counted, so sales made during the count do not cause a false difference.
- An undone import adds nothing to history. After the first real sale, undo is refused.

## Barcodes

- Accept 8, 12 and 13 digits, and check the last digit. Treat a 12 digit code and the same code with a leading 0 as one.
- Keep barcodes as text. Never as numbers.
- Our own labels are 13 digits starting with 2.
- Camera scanning on iPhone: Safari's own barcode reader is off by default. Never ask a person to turn it on in Settings. Use the browser's reader only if it exists and reads EAN-8, EAN-13 and UPC-A, otherwise the bundled one (for example `barcode-detector`, ponyfill import).
- Serve the bundled reader's `.wasm` file from our own address and save it for offline use. By default it loads from a public CDN, which fails without internet.
- iPhone may ask for the camera again when the page address changes. Keep the camera open and the address the same from one scan to the next.
- Ask for the camera only after the person taps Scan. If it is refused, say how to allow it, and offer typing the number and searching by name.
- A scanner is fast typing that ends in Enter. Catch it anywhere on Sell, Barcode, Delivery, Count and Shelf check, except while a person types in a field.

## Working without internet

1. Save on the device in one transaction: sale, lines, payments, stock movements, and one entry in the waiting list.
2. Send waiting entries in order. The server uses the record's `id` to ignore anything it already has, and answers success.
3. Remove an entry only after the server confirms it.
4. "Online" means our server answered in the last 30 seconds. Change the label to offline after two failed checks, and back after two good ones, so it does not flicker.
5. If the server refuses an entry, keep it, tell the owner, and carry on with the rest. Never drop it silently.
6. Two devices changing a product: the latest change by server time wins, and both stay in the history. Stock never conflicts, because movements are added together.
7. A sale made offline by someone whose role was removed is kept and marked for the owner.
8. Ask the browser for lasting storage. Warn at 80% full. Never let anyone sign out or reset a device with unsent sales without a clear warning.

| Works offline | Needs internet |
| --- | --- |
| Selling, parking, slips, recorded payments, closing a shift, counts, shelf checks, returns of sales on this device | Registering, invitations, roles, importing, downloads, returns of sales from another device, SMS codes |

## Security

- Passwords: at least 10 characters, refuse common ones, store with Argon2id. Nobody else can see or set them.
- Same message and same speed for a wrong person and a wrong password.
- 5 wrong tries pause that account on that device for 15 minutes. Also limit tries for each account and each network address on the server.
- SMS codes: 6 digits, 10 minutes, 5 tries. Store only a hash.
- Invitation links: long random token, store only a hash.
- Sessions can be ended by the server. Removing a role or a device takes effect on the next request.
- Offline unlock needs something stored on the device to check a password against. Encrypt it, limit tries, and make it expire. **Proposal: 14 days without internet. Review this with someone who knows security before the pilot.**
- An approval covers one action, one time. It never changes who is signed in.
- Manager approval works offline only if that manager has signed in on the device before.
- Imported files: size limit, read as data only, and names starting with = + - @ are made safe in downloads.
- Encrypt in transit and at rest. Back up daily, and practise restoring before the first shop.
- Personal details: check the duty to register with Tanzania's data protection commission before collecting real customer or staff data.

## States every screen needs

| State | What it shows |
| --- | --- |
| Loading | The layout at once, from data on the device. A spinner only after 1 second. |
| Empty | One sentence and the one action that fills it |
| Error | What happened and what to do next. Keep what was typed. |
| Offline | The label. If the action needs internet, say so and offer one that works. |
| Not allowed | Hide what a role never uses. If reached by address, say who can help. |
| Large text and Kiswahili | 40% longer text, nothing cut |
| Dark | Same layout, colours from the tokens |

## Speed

| Moment | Target on a low-cost Android phone |
| --- | --- |
| Scan or tap to item shown | Under 100 ms |
| Search 5,000 products | Under 100 ms for each letter |
| Finish to next sale ready | Under 300 ms |
| Open the app with no internet | Under 3 seconds |
