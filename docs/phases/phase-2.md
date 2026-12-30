# Phase 2: Products

Journeys E1, E2 and E3, and the "one product" step of A1. Written by the Lead on 30 December 2026. The shapes the app and the server share are in `packages/shared/src/products.ts`, and the new error codes are in `people.ts`. Change them only through the Lead.

## Decisions made for this phase

1. **Adding and changing products needs internet in phase 2.** `rules.md` lists neither. The device keeps a copy of every product, so scanning and finding work without internet, and selling in phase 3 will too. Adding a product offline can come later, because every id is already made on the device.
2. **Cost is left out of the answer** for anyone who may not see it. Hiding it on the screen is not enough.
3. **A barcode is unique in a business,** across all its products, variants and units, and is stored as `readBarcode` returns it. A 12 digit code and the same code with a leading 0 are one.
4. **Changing a price is its own address,** and adds a `price_change` row. Old rows are never edited. An onboarding helper's price suggestions come in phase 4.
5. **Every business starts with "Other",** the default category. Registering makes it, and migration adds it to businesses made in phase 1.
6. **The device copy** is fetched with `GET /api/products?since=` in pages, kept in IndexedDB, and searched on the device. 5,000 products must be searchable in under 100 ms for each letter.

## Tasks

| # | Task | Agent |
| --- | --- | --- |
| 1 | Shared shapes for phase 2 | Lead |
| 2 | Tables: category, product changes, variant, unit, barcode, price_change; row-level security; "Other" for every business | Server |
| 3 | Addresses for categories, products, variants, prices and barcodes, with rights and cost hidden | Server |
| 4 | Screens for E1, E2, E3 and the A1 product step, from the Figma hi-fi page | Interface |
| 5 | The device copy of products, search on the device, and the Scan button and USB scanner catching | Offline and devices |
| 6 | Tests: Barcode, Default category, cost hidden, rights refused, business A and B through every new address | Tester |
| 7 | Review of rights and data | Security reviewer |

## Finished when

- The Barcode and Default category tests in `tests.md` pass.
- Business A cannot reach business B through any new address.
- Every right refused in `rules.md` for these journeys is refused by the server.

## Changes to phase 1, decided by Joseph on 30 December 2026

1. **Supermarkets only.** `supermarket` is the only kind of business in the MVP, so setup no longer asks for the kind.
2. **Nobody is kept without a role.** Taking away a person's last role removes them from the business. The screen says so first.
3. **The code boxes' corner** is the token `--radius-code` (16px).
4. **Codes and invitation links go by email in the MVP.** SMS comes later. An email is required to register and a phone is optional. Invitations go to an email. Messages go through one sender with an email channel (SMTP, set with `SMTP_URL` and `MAIL_FROM`) and room for an SMS channel later. Without `SMTP_URL`, development and tests use the outbox, and production refuses to send. Test emails go only to the address in `TEST_EMAIL` in the local `.env`, never to a real customer.

## Left for later, found while building the screens

- **Opening stock** ("How many now" in Figma) needs stock movements, so it comes with E4 in phase 4.
- **Our own labels** ("Make one for me") need printing, so they wait for the printer trial.
- **Weighed items** are priced per kilogram or litre. Figma also shows gram and metre; the stored units are piece, gram and millilitre, so metre is not possible.
- **Options and units cannot be changed after a product is saved.** `ProductChange` has no way to yet. To settle with Joseph.
- **No Figma screen** exists for the product list, the product page, a price change or reordering categories. They were built from the stock screens and the existing parts.
- **Only one kind of option** per product, such as size.
- **A helper's new product gets a real price.** The rules say a helper only suggests prices. This is settled in phase 4 with the shelf check (B1) and accepting prices (A3): a product a helper adds will wait as `needs_price` until the owner accepts it.
- **The app goes to sign-in when it is reloaded without internet,** because it asks the server who is signed in. Opening without internet must show the till from the device. This is fixed in phase 3, together with unlocking without internet (phase 1, decision 6).
