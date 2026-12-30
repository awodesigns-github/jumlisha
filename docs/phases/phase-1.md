# Phase 1: People

Journeys A1, C1, C2 and A4. Written by the Lead on 30 December 2026. The shapes the app and the server share are in `packages/shared/src/people.ts`. Change them only through the Lead.

## Decisions made for this phase

Joseph should confirm or change each one.

1. **One address for app and server.** The app and the server are served from one site, with the server under `/api`. The session is an httpOnly cookie with `SameSite=Lax`, so Safari on an iPhone keeps it. In development, Vite already sends `/api` to the server. This settles the question at the end of `hosting.md`.
2. **Sessions are kept on the server.** Each one is a row the server can end. Removing a role or a device takes effect on the next request.
3. **No SMS provider yet.** Choosing one costs money and sends messages to real people, so Joseph decides. Until then the server uses an outbox: codes and links are written to the server log, and in tests (`SMS_OUTBOX=1` only) they can be read back. The outbox is refused when `NODE_ENV=production`.
4. **Passwords** use Argon2id through `@node-rs/argon2`, at least 10 characters, and a bundled list of common passwords is refused.
5. **The rest of setup comes later.** A1's "one product" step comes in phase 2, and the practice sale in phase 3. Setup in phase 1 ends after the business name and kind.
6. **Unlocking without internet comes in phase 3**, together with the till that it protects. Phase 1 locks after 5 idle minutes and unlocks with the password online.
7. **Server limits, confirmed by Joseph on 30 December 2026.** At most 20 wrong passwords for each account and 100 for each network address in 15 minutes. At most 5 codes for each contact and 30 for each address in an hour. A session lasts 30 days. These are on top of the pause of 15 minutes after 5 wrong tries on one device.

## Tasks

| # | Task | Agent | Branch |
| --- | --- | --- | --- |
| 1 | Shared shapes for phase 1 | Lead | `p1/people` |
| 2 | Tables: session, device, invitation, sign-in code, sign-in try, role setting, audit event, branch, till; rights for `jumlisha_app` | Server | `p1/people` |
| 3 | Register, codes, sign in, unlock, sign out, me, choose business | Server | `p1/people` |
| 4 | Invitations, people, roles | Server | `p1/people` |
| 5 | Interface base: Tailwind, shadcn/ui and Sonner on the tokens, the text files in English and Kiswahili | Interface | `p1/people` |
| 6 | Screens for A1, C1, C2 and A4 from the Figma hi-fi page | Interface | `p1/people` |
| 7 | Tests: Sign-in, Invitation, Role removed, business A and B through every address, refused rights | Tester | `p1/people` |
| 8 | Review of sign-in, rights and data | Security reviewer | review notes |

The work is on one branch because the phase is small enough to read in one pull request. Each agent touches only its own folders.

## Finished when

- The Sign-in, Invitation and Role removed tests in `tests.md` pass.
- Business A cannot reach business B through any address.
- Every right refused in `rules.md` for these journeys is refused by the server.
- Joseph has clicked through registering, inviting a cashier, and signing in on a second device.

## Known limits, from the security review

- Anyone who knows a phone number can pause that account everywhere with 20 wrong tries every 15 minutes. The pause also blocks unlocking and owner confirmation.
- Row-level security protects against faults in queries, not against a leaked database password for `jumlisha_app`: with it, the narrow functions can be called for any person.
- The 5 minute lock is kept on the device only. The session stays valid on the server while the screen is locked.
- Registering says whether a phone already has an account. It is counted against the limit for each address, so it cannot be used to check many phones.
