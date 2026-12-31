# Phase 5: Money control

Journeys D3, D4, A5 and A6. Written by the Lead on 31 December 2026. The shared shapes are in `packages/shared/src/day.ts`, with `returnValue()` in `money.ts` and the approvals `refund` and `close_shift` in `sales.ts`.

## Decisions made for this phase

1. **Returns of a sale made on this device work without internet**, as `rules.md` says. A sale from another device needs internet to find.
2. **A return gives back what was really paid.** Each line's paid total (after its share of the sale discount) is shared over its units by `returnValue()`, so returning a line in parts always adds up to its total.
3. **A swap is a return plus a new sale** that is paid in part from the return (`Sale.credit`). The customer pays or gets back only the difference. The first sale never changes. A manager or owner approves only when money goes out.
4. **Closing the day works without internet.** The device counts by note and saves the count, then shows what it expected from its own records. The server recomputes it and its answer wins; if they differ, it is shown under "Needs your attention". The server never sends an expected amount before the count is saved.
5. **A cashier counts their own till; a manager or owner approves the close.** A difference needs an explanation.
6. **"Needs your attention"** lists offline approvals, owner's own refunds, sales by someone whose role was removed, closing and count differences, and payment references used twice.
7. **Today and Sales** are for the owner and managers. Profit is shown only to those who may see it. With one branch, a manager sees the whole shop.
8. **Settings (More):** business details printed on the slip (name, phone, address, TIN, footer), devices and removing one, people and roles (built), download everything as a zip of CSV files (owner, audited), and "How it looks" for everyone, kept on the device.
9. **Backups:** a nightly database dump and a written restore, tested by hand on an empty server. The phone bottom bar (Today, Sales, Stock, More) comes in this phase.

## Tasks

| # | Task | Agent |
| --- | --- | --- |
| 1 | Shared shapes | Lead |
| 2 | Returns and swaps, cash in and out, counting and closing a shift, Today, Sales and a sale's detail, "Needs your attention", business details, devices, the download, backups | Server |
| 3 | Returns, cash movements and closing on the device, sent through the waiting list; the expected amount from the device's own records | Offline and devices |
| 4 | Screens for D3, D4, A5 and A6, and the phone bottom bar | Interface |
| 5 | Tests: Close the day, Return, Discounted return, Swap, Own refund, and the rest of Stage 2 | Tester |
| 6 | Review | Security reviewer |

## Finished when

Every remaining Stage 2 test in `tests.md` passes. Two checks are by hand and are Joseph's: a practice week that ends with cash and stock that match, and restoring yesterday's backup to an empty server.

## Decided while building

- **A damaged return** adds a `return` movement and then a `damage` movement, so stock nets to zero and the loss stays in the history.
- **A swap:** the return must reach the server first (the device sends it before the sale); otherwise the sale is refused with `no_return`. The credit equals the return's swap credit, and a return pays for one sale only. A swap worth 0 is refused.
- **A till is counted once.** Anything made before the count by device time is accepted and flagged; anything at or after it is refused with `shift_counted`. The device also refuses new selling on a counted till until it is closed.
- **Closing** is approved by a manager or owner; a manager may not approve their own close, an owner may. A difference needs an explanation.
- **Profit** leaves out lines sold without a known cost.
- **Removing a device** ends its sessions and approval keys and keeps its till number, so slip numbers never clash. The owner cannot remove the device they are using.
- **Backups:** `apps/api/scripts/backup.sh` and `restore.sh`, see `docs/hosting.md`. **Joseph decided on 31 December 2026 to keep backups by hand for now**; a nightly backup needs paid storage outside Railway.

## Found while building the screens

Built to the docs where Figma differs:
- 6.2 counts coins as one amount; the till is counted by every note and coin.
- 6.3 has "Count again" and an optional explanation; a till is counted once, and a difference needs an explanation.
- 5.3 picks the new item inside Returns; a swap goes on to Sell and Pay.
- Not in the contract, so not built: 9.3 "Selling most" and "Not moving", "Mark as checked" and "Mark as seen", a branch field, a printer section (waits for the printer trial), and 9.8's separate files (one zip is offered).

Left for the fix round: business details on the slip, and opening a return or a till close from "Needs your attention" (only a summary today).

## Decided in the security review

- **An approver's key never reaches another person's session in the clear.** After an online approval the server sends it sealed under the approver's password (`SealedDeviceKey`), so only that password opens it on the till. `POST /api/device-key` still gives the key to its own owner's session.
- **Every approval is bound to its amount:** the discount, the payment, the money going out or the closing difference. An approval for a small refund cannot be used for a larger one.
- **Refunds go back the way the sale was paid:** each method up to what was paid with it, less earlier refunds by that method. A manager cannot turn a mobile money sale into cash from the till.
- **A closed till takes nothing more**, whatever the device time. After the count, only items made on the till's own device before the count are accepted, and flagged.
- **A count may not be dated in the future** beyond a few minutes.
- **Removing a device with an open till or unsent items** needs the owner to confirm; its open till can then be counted and closed by the owner from Today.
- **Backups** take the database password from a password file, never the command line, and `backups/` is kept out of git.
- **Known limit:** the part of a swap sale paid by the return's credit cannot be refunded again, only the part paid in money. To be settled with Joseph.

## Figma fields added (Joseph, 31 December 2026)

Joseph decided that the fields drawn in Figma are built too:
- A **reason for a discount** (with a note for "other"), needed with any discount.
- The **mobile money network** with a mobile money payment: M-Pesa, Mixx by Yas, Airtel Money, HaloPesa, other.
- A **reason for each count difference** (7.5), asked after accepting so the count is never steered, and **sums per reason** on an item's stock (7.6).
- **"Selling most" and "Not moving"** on Today (9.3).
- **"Mark as seen" and "Mark as checked"** on "Needs your attention", kept as a record.
- **Each download file on its own** (9.8), as well as the one zip.

Still left out, because they go against a decision or a rule: the branch field (a shop with one branch never sees the word), inviting a helper by phone (email only in the MVP), "Count again" and an optional explanation on closing (a till is counted once and a difference needs an explanation), and the printer section (waits for the printer trial).
- Where Figma and the Lead's own shapes differed, Figma was followed: the count reasons of 7.5 ("Used in the shop", "Not known") and the This month / This year choice on the download (9.8). "Selling most" and "Not moving" are also shown on Sales, as 9.3 draws them.
- Figma 3.7 draws the discount reason as typed text; it is a choice of reasons, with a note for "Other", so the owner can count them. "Selling most" and "Not moving" are on Today, not yet on Sales.

## Added after phase 5 (Joseph, 31 December 2026)

- **Making a till from the Devices list:** the owner or a manager makes any device of the business a till from More → Devices, with an optional name (`POST /api/devices/:id/till`). Managers now see the Devices list; only the owner removes a device. A cashier on that device finds its till without a manager there (`GET /api/tills/this-device`), when Sell opens or with "Check again".
- **Shelf check in a new shop:** every category is a shelf, also an empty one, so a helper can start scanning before the shop has products.
- **Devices in more detail:** the Devices list shows each device's system, read from its browser (such as "Android 14, Chrome"), and when it was made a till. The system is only for telling devices apart and never decides a right.
- **A removed device set up again:** a removed device stays removed under its id. Signing in on it says "This device was removed" and offers "Set up again": the app makes a new device id, the person signs in again with the email code, and the owner or a manager can make it a till again and remove it again. A till kept on the device for the old id is dropped.
- **New versions:** the app says when a new version is ready and updates when tapped, never by itself during a sale. It looks for one every 30 minutes while open.
- **Removed means no roles (Joseph, 31 December 2026):** removing a person's last role removes them and clears every role they had (migration 023); the audit keeps what they had. Invited back, they get only the new role.
- **Signing in on a removed device:** the app becomes a new device by itself and signs in again, so the person is asked for the email code and reaches the business. Before this, a person invited back on a browser the owner had removed was given the role but refused the business, shown as "Your role does not allow this".
