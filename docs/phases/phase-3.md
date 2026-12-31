# Phase 3: Selling

Journeys D1 and D2, the practice sale of A1, and the follow-ups to phase 2 that Joseph asked for on 31 December 2026. Written by the Lead. The shared shapes are in `packages/shared/src/sales.ts`, the C3 part of `people.ts`, `ProductChange` in `products.ts`, and `shareDiscount` in `money.ts`.

## Follow-ups to phase 2, decided by Joseph on 31 December 2026

1. **Email in development and tests goes to a mock mail server** (Mailpit, in `compose.yaml`). Nothing leaves the computer. Read the mail at http://127.0.0.1:8025. There is no real SMTP server yet.
2. **A product's options and units can be changed after saving.** A variant that is taken away stops being sold but stays in the history.
3. **New journey C3**: forgotten password, a new code after 60 seconds, declining an invitation, and signing out everywhere. Its screens are drawn in Figma first, then built.
4. **The designs follow the move to email**: the Figma screens for registering, codes and invitations ask for an email, with the phone optional.

## Decisions made for this phase

1. **A sale discount is shared by the largest remainder.** Each line gets its share rounded down, and the shillings left over go to the lines with the largest remainders. The old rule could make the last line negative (found in phase 0). `rules.md` is updated.
2. **One till for each device.** A device becomes a till once, with internet, before its first sale. Slip numbers count up on the device, so two devices never share a number.
3. **The device does the sale and the server checks it.** The server recomputes every total from the lines, checks rights and approvals, adds the stock movements, and keeps the cost at the time of sale. A sale it refuses is kept aside on the device and shown to the owner.
4. **Approvals.** Online, a manager's password gives a one-time token for one sale. Offline, the device checks it against what it keeps for a manager who has signed in on it before. The server records offline approvals and shows them to the owner.
5. **Opening and unlocking without internet.** The device keeps who is signed in, and a key to check the password, for up to 14 days without internet (proposal in `rules.md`, to be reviewed by someone who knows security before the pilot). After 5 wrong tries offline, it needs internet.
6. **Stock left** is the sum of stock movements. Product answers carry it for people who may see stock, and an item below zero shows "Check shelf".
7. **The slip is shown on screen** and can be shared as a picture or PDF. It says "Not a tax receipt". Printing waits for the printer.

## Tasks

| # | Task | Agent |
| --- | --- | --- |
| 1 | Shared shapes and `shareDiscount` | Lead |
| 2 | C3 on the server, options and units changes, email through the mock mail server | Server |
| 3 | Figma: draw C3 and change the sign-up and invitation screens to email | Interface |
| 4 | Screens for C3 and for changing options and units | Interface |
| 5 | Tills, shifts, sales, approvals, parked sales and stock left on the server | Server |
| 6 | The sale on the device: saving in one transaction, the waiting list, approvals offline, opening and unlocking without internet | Offline and devices |
| 7 | Sell, Pay and the slip on a laptop and a phone, the practice sale | Interface |
| 8 | Tests: every remaining Stage 1 line in `tests.md` | Tester |
| 9 | Review of money, rights, approvals and the offline unlock | Security reviewer |

## Finished when

Every remaining Stage 1 test in `tests.md` passes, including the offline trial again with real sales, lines, payments and stock movements.

## Decided while building the server

- A sale made offline by someone whose selling role was removed since is still taken, saved and flagged for the owner, but only if the audit trail shows the role was removed after the device signed in, and the device was not removed. Anyone else without the right to sell is refused.
- A manager cannot approve their own sale; an owner can. Approvals given offline are saved and flagged.
- A price the server does not know is flagged. If it is lower, the difference counts towards the cashier's discount limit.
- Every product gets stock movements, but "Check shelf" is set only for counted products. A sale updates the product's change time, so other tills fetch the new stock.
- `cost_at_sale` is the variant's cost per piece, kilogram or litre.
- A retired variant's barcode stops finding it but stays taken. A changed unit size needs the right to change prices.
- Production needs `APPROVAL_SECRET` and `DEVICE_KEY_SECRET` (at least 32 characters each) or the server refuses to start.
- A removed seller's sales are accepted and flagged only if their shift was opened and the sale made before the role changed; later ones are refused and kept aside on the device (replaces the earlier "whatever the device time").
- Offline approvals are signed on the device with a key the server gives each manager and owner on that device; an unsigned or wrong one is refused.

## Found while building the screens

- **Practice sales take the till's real slip numbers**, so the real numbers have a gap. To change with the next round on the device and the server: practice sales get their own numbers.
- **A discount reason and the mobile money provider** are drawn in Figma (3.7, 4.2) but have no field in the sale. Left out until Joseph decides.
- **Bank** has no tile in Figma; it was added because the rules list it. Split payment is a dialog or drawer, as `flows.md` says, not inside the page as Figma 4.4 draws it.
- **Till setup** has no Figma frame.
