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
