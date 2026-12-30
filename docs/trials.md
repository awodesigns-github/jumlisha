# Trial results, phase 0

Run on 30 December 2026 on a development computer (Linux, Chromium 159). The same trials are set up to run on GitHub for every pull request, where the pictures are also read by the engine that Safari uses. **That run has not finished yet.**

| Trial | Result |
| --- | --- |
| Offline sales | Passed |
| Scanning, with drawn pictures | Passed, with limits below |
| Scanning on a real iPhone | **Not tested yet** |
| Scanning on a low-cost Android phone, and with a USB scanner | Not tested. Waiting for the devices |
| Receipt printing | Not tested. Postponed until there is a printer |

## Offline sales

Two tills made 100 sales each. The network was cut and restored at random, about 10 times for each till. While connected, about 1 try in 7 was lost on its way to the server. In about 1 in 5 the server saved the sale but its answer was lost. Each till was closed and opened again twice with no internet.

- The server ended with exactly 200 sales, once each, and each till's sales in order. This passed in 6 runs out of 6, with a different random pattern each time.
- The same sale sent three times was counted once, also when the three arrived at the same moment (30 rounds).
- A sale the server refuses is kept aside, and the next ones still go.
- The app opens without internet after the first visit.

To know that the test can fail, two faults were put in on purpose. A server that counted every arrival gave 255 sales instead of 200, and an app that forgot a sale when the answer was lost also failed. Both faults were removed.

**Not tested:** a real power cut, a phone with full storage, a phone that deletes the app's data, Safari on an iPhone, more than one window of the same till, and a server that is asleep. A trial sale has a number, a time and a total, but no lines, payments or stock movements. Those come in phase 3, and the test must be run again then.

## Scanning

The test puts a drawn barcode in front of the page's camera. The page uses the bundled reader, served from our own address. No request went to any other address, and it also read without internet.

| Barcode | Straight | Tilted 12°, slightly blurred |
| --- | --- | --- |
| 8 digits | Read | Read |
| 12 digits | Read | Read |
| 13 digits | Read | Read |
| Our own label | Read | Read |

Limits found:

- **A barcode turned about 45° was never read,** at any size, even when sharp. Up to 20° works, and so does a quarter turn if the picture is sharp enough.
- Stronger blur stops it. Small 8 digit codes fail first, and bigger bars in the picture help. The first version of this test used more blur, and the 8 digit code failed it, so the blur was lowered to what the reader can do.
- So the Scan screen should ask people to hold the phone straight and close, and typing the number must always be possible.

A picture drawn by a computer is much easier than a real camera in shop light. These results do not show that real phones will read well.

### The iPhone test

It needs a secure (https) address, so it waits for the test version on Railway. Open `/trial/scan` in Safari, tap **Scan**, and allow the camera. Try 10 products: some with 8 digits, some with 13, one shiny, one curved, and one in poor light. Write down which ones failed and the times shown. Then refuse the camera once, and see whether the message is clear.

## Keeping businesses apart

As the server's own database user, business A could not read anything of business B in any of the four tables, and could not change, take, add or delete its products. The server cannot yet write to the other three tables at all. With no business set, nothing is visible. 100 requests at the same time never saw each other's data. With the protection removed from one table on purpose, 5 of the 10 tests failed.

There are no addresses for this data yet, so the same test through the API comes with phase 1.

## Found on the way

- **Sharing a sale discount.** `rules.md` says the last line takes the rounding. With four lines of 1 shilling and a discount of 2, the first three lines take 1 each and the last would get −1. A small change to the rule fixes this. To settle before phase 3.
- **Signing in on an iPhone.** See the end of `hosting.md`. To settle in phase 1.
