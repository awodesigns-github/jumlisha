# The 17 journeys

Codes and links go by email in the MVP (Joseph, 30 December 2026); SMS comes later. Codes match the sections of the prototype. Numbers such as 4.3 are screens in the designs. PRD codes are product requirements. Addresses are suggestions.

This list is final since 30 December 2026. On 31 December 2026 Joseph added C3, and asked for its screens to be drawn in the designs.

| Code | Journey | Address | Who | Hi-fi screens | PRD | Stage |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | Register and set up the shop | `/register`, `/setup` | New owner | 1.9 to 1.14, 1.22 to 1.25, 2.1 to 2.3 | G1, G2 | 1 |
| C1 | Accept an invitation | `/invite/:token` | Invited person | 1.15 to 1.19 | C1, C2 | 1 |
| C2 | Sign in and unlock | `/sign-in`, `/locked` | Everyone | 1.1 to 1.8, 1.20, 1.21, 1.26 | C1, F8 | 1 |
| A4 | People and roles | `/people`, `/roles` | Owner; manager in part | 8.1 to 8.10 | C2 to C4 | 1 |
| C3 | Forgotten password, a new code, declining an invitation, signing out everywhere | `/forgot`, `/invite/:token` | Everyone | To be drawn in "MVP hi-fi" | C1 | 1 |
| E1 | Add a product | `/products/new` | Stock keeper, manager, owner | 7.2, 7.17 to 7.23, 7.30, 7.35 to 7.37 | I1 to I4, I7, I8 | 1 |
| E2 | Add a barcode | `/products/:id/barcode` | Same as E1, and helper | 7.8 to 7.16, 7.31 to 7.34 | I5 | 1 |
| E3 | Categories | `/categories` | Stock keeper, manager, owner | 7.24 to 7.29, 7.38, 7.39 | I9, I10 | 1 |
| D1 | A sale on a laptop | `/sell`, `/pay` | Cashier, manager, owner | 3.1 to 3.7, 4.1 to 4.5, 6.1 | S1 to S9, P1 to P3, D1, F1 to F8 | 1 |
| D2 | A sale on a phone | `/sell`, `/pay` | Same as D1 | 3.10 to 3.13, 4.8, 4.9 | S1 to S9, P1 to P3 | 1 |
| E4 | Receive, count and correct stock | `/stock`, `/deliveries/new`, `/counts/:id` | Stock keeper, manager, owner | 7.1, 7.3 to 7.7, and Stock on a laptop | K1 to K4, K6, K7 | 2 |
| D3 | Return or swap | `/returns/new` | Cashier, with a manager | 5.1 to 5.4 | R1 to R5 | 2 |
| D4 | Close the day | `/shift/close` | Cashier, with a manager | 6.2 to 6.8 | D1 to D4 | 2 |
| A5 | See the day from anywhere | `/today`, `/sales` | Owner; manager for own branch | 9.1 to 9.4 | O1 to O4 | 2 |
| A6 | Look after the business | `/more` | Owner; "How it looks" is for everyone | 9.5 to 9.8, 10.1 to 10.3 | O5, G3, M3 | 2 |
| A2 | Bring the old product list | `/import` | Owner, manager | 11.1 to 11.5 | I6, B1 to B3 | 2 |
| B1 | Check the shelves | `/shelf-check` | Onboarding helper, stock keeper, manager, owner | 11.6 to 11.12 | B4, B6, B8 | 2 |
| A3 | Invite helpers, accept prices, switch | `/shelf-check/prices`, `/switch` | Owner | 11.13 to 11.15 | B5, B7, B9 | 2 |

Stage 3 is the first live shop. Nothing new is built for it except fixes.

## How each journey runs

**A1.** Name, email, optional phone → 6 digit code by email → password → business name (supermarkets only, so the kind is not asked) → one product → practice sale. Practice sales carry `is_practice = true` and never touch stock, money or reports.

**C1.** The link opens the invitation. No account: a code by email, password, in. Has an account: sign in, accept. Manager or owner role: the person waits until an owner confirms with their password. More than one business: choose one after signing in.

**C2.** Phone or email, and password. A new device asks for a code, sent by email. After 5 idle minutes the till locks and keeps the open sale. "Not you?" signs in another person; the open sale is parked first.

**C3.** Forgot password: email or phone → a code by email → new password → in, and every other device is signed out. The answer never says whether the account exists. A new code can be asked for after 60 seconds. An invitation can be declined without an account. "Sign out everywhere" is in the person's own settings.

**A4.** Attaching works at once, with Undo for 6 seconds. Detaching asks first and names what is lost. Making new roles is not in the MVP; the discount limit on a ready-made role can be changed.

**E1, E2, E3.** Name and price are the only required fields. Everything else is optional. A scan of an unknown barcode opens New product with the number filled in, for people who may add products. A cashier who may not sees "Not in the list. Ask a manager."

**D1, D2.** Start the shift with the counted cash → add items → Pay → choose how → finish → slip → next sale. Park, Discount and Split payment are dialogs on a laptop and drawers on a phone, with the same content. Card works like mobile money: record it, with the slip number from the card machine.

**D3.** Find the sale by slip, item or time → pick items and what happens to each (back on the shelf, or damaged) → money back or swap → a manager or owner signs → slip. An owner may sign their own; a manager may not. A swap charges or refunds only the difference. A swap with no money going out needs no manager.

**D4.** Cash in or out is recorded when it happens. To close: count by note → compare → explain a difference → a manager signs. The expected amount is never shown before the count is saved.

**A2.** Choose file → match columns → fix or leave problem rows → bring in. Rows left out stay in a "Needs a look" list. Undo is possible until the first real sale.

**B1.** Choose a shelf (a category from the list) → scan. Known: "Yes, next" or "Price is different". Unknown: name and price. Checked before: says who and when. Finish the shelf shows what was not found.

**A3.** Invite with an end date → accept or refuse each new price → the switch list: shelves checked, prices accepted, staff signed in, practice sale made, stock counted. "Start selling" stays off until all five are done.

## Not in the MVP

Ordering stock on WhatsApp, "What to buy", finding suppliers, choosing the business's colours and logo, arranging the till, making new roles, mobile money that confirms itself, tax receipts (VFD), moving stock between branches, subscription billing, scanning baskets in the queue, selling on credit, loyalty points, tables and kitchen screens.

Leave room for them in the data (see `rules.md`), but build no screens or empty menu items for them.
