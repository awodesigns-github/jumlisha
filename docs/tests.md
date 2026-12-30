# What must be true

Each line is one automatic test unless it says "by hand".

## Always, on every change

- Business A can never read or change anything of business B, through every address of the API.
- Every action refused to a role in `rules.md` is refused by the server, not only hidden.
- No address can edit or delete a completed sale, payment or stock movement.

## Stage 1: Sell

- **One item, cash.** Given one item at 2,500, when the cashier takes 5,000, then change is 2,500, the sale is saved, stock drops by 1, and the next sale is ready.
- **Units.** Given a carton of 24, when one carton is sold, then stock drops by 24.
- **Weight.** Given 2,800 a kilogram, when 1.5 kg is sold, then the line is 4,200.
- **Discount above the limit.** Given a 35,500 sale and a 5% limit, when a cashier gives 2,000, then a manager must sign. 1,775 needs nobody.
- **Split.** Given 35,500, when 20,000 is cash, then 15,500 is left for mobile money.
- **Reference used twice.** The second sale with the same reference needs a manager.
- **Offline.** Cut the network at random during 200 sales on two tills. After it returns, the server has exactly 200, in order, once each.
- **Power cut.** Close the app during a sale. When it opens, the unfinished sale is back, and finished sales are safe.
- **Sent twice.** Send the same sale three times. It is counted once.
- **Last item.** Two offline tills sell the last item. Both sales stand, stock is −1, and the item is marked "Check shelf".
- **Sign-in.** A wrong phone number and a wrong password give the same message. The sixth try is refused for 15 minutes.
- **Invitation.** Works once, and not after 24 hours. A person with an account never sees registration.
- **Barcode.** 42449553 is accepted, and 42449554 is refused. A barcode in use names the product that has it.
- **Default category.** Deleting Snacks moves its products to Other. Other cannot be deleted.
- By hand: a new cashier sells alone after 15 minutes. A one-item cash sale takes under 10 seconds.
- By hand: a full cash sale with the keyboard only, and with a screen reader.

## Stage 2: Control

- **Close the day.** Opening 50,000, cash sales 424,500, cash out 10,000, counted 462,000: expected is 464,500 and 2,500 is missing. The expected amount is not in any answer from the server before the count is saved.
- **Return.** 2 of 3 bought can come back, then 1 more, then none.
- **Discounted return.** A returned item gives back what was paid for it, not the full price.
- **Swap.** Swapping 18,000 for 20,000 charges 2,000. The first sale does not change.
- **Own refund.** A manager cannot approve a refund they started. A cashier cannot approve any refund. An owner can approve their own, and it is recorded and shown under "Needs your attention".
- **Count while selling.** Count 10, sell 1 during the count, accept. Stock is 9, with no false difference.
- **Import.** 3,214 rows with 112 problems: 3,102 come in, 112 wait. Undo leaves no products. After a real sale, undo is refused.
- **Leading zeros.** A barcode starting with 0 is the same after import and after download.
- **Helper.** Cannot open Sell, Sales, cost or profit. Loses access on the end date.
- **Same item, two helpers.** The second one sees who checked it.
- **Price.** A helper's new price does not reach the till before the owner accepts it.
- **Switch.** "Start selling" stays off until all five steps are done.
- **Role removed.** Stops working on a connected device within 5 seconds.
- By hand: a practice week ends with cash and stock that match.
- By hand: restore yesterday's backup to an empty server.

## Before a real shop

- The slip prints on the shop's own printer.
- Scanning works on the shop's own scanner and on the helpers' phones.
- Kiswahili wording is checked by a native speaker.
- The shop keeps issuing tax receipts the way it does now.
