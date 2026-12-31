# Phase 4: Stock and bringing in a shop

Journeys E4, A2, B1 and A3, and what earlier phases left for this one. Written by the Lead on 31 December 2026. The shared shapes are in `packages/shared/src/stock.ts`.

## Decisions made for this phase

1. **Counts and shelf checks work without internet,** as `rules.md` says. Receiving a delivery, importing and accepting prices need internet.
2. **A count compares each line with the stock at the moment it was counted.** The server takes the movements up to the line's time, so a sale during the count makes no false difference. Accepting writes one count movement per line for the difference.
3. **Importing reads the file on the device,** CSV or XLSX, at most 10,000 rows and 5 MB. Barcodes stay text. Rows with a problem wait in "Needs a look". Undo removes everything the import added and adds nothing to history; after the first real sale it is refused.
4. **A helper only suggests prices.** A price a helper sees on a shelf, or gives a new product, waits for the owner. A product a helper adds is `needs_price` and cannot be sold until the owner accepts a price. This settles the question left in phase 2.
5. **"How many now"** when adding a product is an `opening` stock movement (left from phase 2).
6. **Practice sales get their own numbers** (P1, P2 …) and never use up the till's real slip numbers (left from phase 3).
7. **Start selling** turns `is_live` on, and stays off until all five steps are done: shelves checked, prices accepted, staff signed in, a practice sale made, and stock counted. "Stock counted" means a count was accepted after the last import.

## Tasks

| # | Task | Agent |
| --- | --- | --- |
| 1 | Shared shapes | Lead |
| 2 | Stock, deliveries, corrections, counts, imports and the download, shelf checks, price suggestions, the switch, practice numbers | Server |
| 3 | Counts and shelf checks on the device, the file reader for imports, the local stock, practice numbers | Offline and devices |
| 4 | Screens for E4, A2, B1 and A3, and "How many now" on a new product | Interface |
| 5 | Tests: Count while selling, Import, Leading zeros, Helper, Same item, Price, Switch, and Role removed within 5 seconds | Tester |
| 6 | Review | Security reviewer |

## Finished when

The Stage 2 tests for these journeys in `tests.md` pass.

## Decided while building the server

- **Delivery cost:** the latest delivery cost becomes the cost, recorded in the price history. A carton's cost is shared over its pieces and rounded: 10,000 for 24 gives 417.
- **Two rows with the same barcode** in one file both wait in "Needs a look".
- **Undo is also refused** once anything was recorded against the imported products, such as a shelf check, a count or a price change.
- **A helper's new product** has status `needs_price` and price 0, with a suggestion, and cannot be sold until the owner accepts. A helper may not add units. A new item found by someone who may change prices is added ready.
- **A helper reads stock** only for the shelf (category) they name.
- **The switch:** shelves = every category with a product is checked; prices = nothing waiting and no `needs_price` product; staff = every active member has signed in, registered, joined or reset a password at least once; stock = a count accepted after the last import.
- **The download** writes barcodes as quoted text. Excel may still drop a leading 0 when it opens a CSV directly; importing it back into Jumlisha keeps it.

## Found while building the screens

- Figma 7.5 asks "Why?" for each difference before accepting a count; the contract shows the differences only after accepting, and has no reason. The contract was followed.
- The phone bottom bar (Today, Sales, Stock, More) waits for phase 5, when Today and Sales exist.
- Figma 11.13 invites a helper by phone or email; the MVP takes email only.
- Added to the contract: `CurrentBusiness.endsAt` (so a helper's device stops at the end date, also offline) and `GET /api/imports/:id/waiting`.

## Decided in the security review

- **Opening stock** needs the right to change stock. A helper may give it only on a product they added that has no stock yet. Corrections, deliveries, counts and imports are capped at 10,000,000 base units.
- **Each option waits for its own price.** A product is sellable only when none of its options waits.
- **Device times** for counts, shelf checks, corrections and deliveries are refused more than 24 hours ahead or 15 days behind the server, and a count line may not be dated more than 10 minutes before its count opened. Offline sales keep their own rules.
- **Undo** is refused once a product, option, barcode or unit changed after the import.
- **A helper changes** only a product they added that still waits for its price. A helper reads stock one shelf at a time until their end date.
- **Staff signed in** counts sign-ins to this business only.
